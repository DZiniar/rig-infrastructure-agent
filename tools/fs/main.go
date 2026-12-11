// Package fs implements Rig's workspace file tools.
//
// It is a small, dependency-free CLI that the agent service runs against one
// project folder. Every command takes the folder as `--root` (or
// `RIG_WORKSPACE`) and only accepts paths inside it. Output is JSON so the
// caller can format it for the model or for a person. Read commands never
// touch the disk; `write` creates or replaces one file and refuses secrets,
// `.git` and symlinks.
package fs

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	version      = "0.2.0"
	maxList      = 500
	maxReadSize  = 4 << 20
	maxReadLine  = 2000
	maxReadOut   = 256 << 10
	maxSearch    = 500
	maxFileSize  = 2 << 20
	maxWriteSize = 256 << 10
	matchWidth   = 300
)

var ignoredDirs = map[string]bool{
	".git":         true,
	".cache":       true,
	".dev":         true,
	".venv":        true,
	"node_modules": true,
	"__pycache__":  true,
	"dist":         true,
	"out":          true,
	"release":      true,
	"target":       true,
}

type entry struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Type     string `json:"type"`
	Size     int64  `json:"size,omitempty"`
	Modified string `json:"modified,omitempty"`
}

type listResult struct {
	Root      string  `json:"root"`
	Path      string  `json:"path"`
	Depth     int     `json:"depth"`
	Entries   []entry `json:"entries"`
	Truncated bool    `json:"truncated"`
}

type readResult struct {
	Root       string `json:"root"`
	Path       string `json:"path"`
	Content    string `json:"content"`
	FromLine   int    `json:"fromLine"`
	ToLine     int    `json:"toLine"`
	TotalLines int    `json:"totalLines"`
	Truncated  bool   `json:"truncated"`
}

type match struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

type searchResult struct {
	Root      string  `json:"root"`
	Path      string  `json:"path"`
	Query     string  `json:"query"`
	Matches   []match `json:"matches"`
	Truncated bool    `json:"truncated"`
}

type writeResult struct {
	Root    string `json:"root"`
	Path    string `json:"path"`
	Bytes   int    `json:"bytes"`
	Created bool   `json:"created"`
}

// List runs the list command.
func List(args []string, stdout, stderr io.Writer) int {
	return runList(args, stdout, stderr)
}

// Read runs the read command.
func Read(args []string, stdout, stderr io.Writer) int {
	return runRead(args, stdout, stderr)
}

// Search runs the search command.
func Search(args []string, stdout, stderr io.Writer) int {
	return runSearch(args, stdout, stderr)
}

// Write runs the write command; stdin carries the content.
func Write(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	return runWrite(args, stdin, stdout, stderr)
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return 2
	}

	switch args[0] {
	case "help", "-h", "--help":
		usage(stdout)
		return 0
	case "version", "-v", "--version":
		fmt.Fprintln(stdout, "rig-fs", version)
		return 0
	case "list":
		return runList(args[1:], stdout, stderr)
	case "read":
		return runRead(args[1:], stdout, stderr)
	case "search":
		return runSearch(args[1:], stdout, stderr)
	case "write":
		return runWrite(args[1:], os.Stdin, stdout, stderr)
	default:
		fmt.Fprintf(stderr, "rig-fs: unknown command %q\n\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `rig-fs — read and write one workspace folder.

Usage:
  rig-fs list   [--root DIR] [--depth N] [--max N] [PATH]
  rig-fs read   [--root DIR] [--offset N] [--limit N] [--allow-workspace=BOOL] [--allow-external] PATH
  rig-fs search [--root DIR] [--glob GLOB] [--regex] [--case-sensitive] [--max N] QUERY [PATH]
  rig-fs write  [--root DIR] [--max-bytes N] PATH < CONTENT

The root defaults to $RIG_WORKSPACE, then the current directory. PATH is
relative to the root; absolute paths and paths escaping the root are rejected
unless the project permissions allow it. Read commands never write to disk.

  list    one level by default; --depth walks deeper, skipping .git,
          node_modules, .venv and build output
  read    UTF-8 text with 1-based --offset and --limit lines. Reads inside the
          root are on by default; --allow-workspace=false turns them off and
          --allow-external accepts absolute paths and paths outside the root.
  search  literal text by default, --regex for a regular expression
  write   create or replace one UTF-8 file inside the root with stdin as the
          content. Secrets, .git and symlinks are refused.
`)
}

func runList(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("list", flag.ContinueOnError)
	flags.SetOutput(stderr)
	rootFlag := flags.String("root", "", "workspace root (default $RIG_WORKSPACE or cwd)")
	depth := flags.Int("depth", 1, "levels to walk, 1-5")
	max := flags.Int("max", 200, "maximum entries, 1-500")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *depth < 1 || *depth > 5 {
		return fail(stderr, errors.New("--depth must be between 1 and 5"))
	}
	if *max < 1 {
		*max = 1
	}
	if *max > maxList {
		*max = maxList
	}
	if flags.NArg() > 1 {
		return fail(stderr, errors.New("list takes at most one path"))
	}

	root, err := resolveRoot(*rootFlag)
	if err != nil {
		return fail(stderr, err)
	}
	target, rel, err := resolvePath(root, flags.Arg(0))
	if err != nil {
		return fail(stderr, err)
	}
	info, err := os.Stat(target)
	if err != nil {
		return fail(stderr, err)
	}
	if !info.IsDir() {
		return fail(stderr, fmt.Errorf("%s is not a directory", rel))
	}

	result := listResult{
		Root:    root,
		Path:    rel,
		Depth:   *depth,
		Entries: []entry{},
	}
	if err := walkDir(root, rel, *depth, *max, &result); err != nil {
		return fail(stderr, err)
	}
	return writeJSON(stdout, stderr, result)
}

func walkDir(root, rel string, depth, max int, result *listResult) error {
	if len(result.Entries) >= max {
		result.Truncated = true
		return nil
	}

	dir := filepath.Join(root, filepath.FromSlash(rel))
	items, err := os.ReadDir(dir)
	if err != nil {
		return err
	}

	for _, item := range items {
		if len(result.Entries) >= max {
			result.Truncated = true
			return nil
		}
		if item.IsDir() && ignoredDirs[item.Name()] {
			continue
		}

		childRel := path.Join(rel, item.Name())
		info, err := item.Info()
		if err != nil {
			return err
		}

		result.Entries = append(result.Entries, entry{
			Name:     item.Name(),
			Path:     childRel,
			Type:     entryType(info),
			Size:     info.Size(),
			Modified: info.ModTime().UTC().Format(time.RFC3339),
		})

		if item.IsDir() && depth > 1 {
			if err := walkDir(root, childRel, depth-1, max, result); err != nil {
				return err
			}
		}
	}
	return nil
}

func runRead(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("read", flag.ContinueOnError)
	flags.SetOutput(stderr)
	rootFlag := flags.String("root", "", "workspace root (default $RIG_WORKSPACE or cwd)")
	offset := flags.Int("offset", 1, "first line, 1-based")
	limit := flags.Int("limit", 400, "maximum lines, 1-2000")
	allowWorkspace := flags.Bool("allow-workspace", true, "allow reads inside the workspace root")
	allowExternal := flags.Bool("allow-external", false, "allow absolute paths and paths outside the workspace root")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 1 {
		return fail(stderr, errors.New("read needs exactly one path"))
	}
	if *offset < 1 {
		*offset = 1
	}
	if *limit < 1 {
		*limit = 1
	}
	if *limit > maxReadLine {
		*limit = maxReadLine
	}

	root, err := resolveRoot(*rootFlag)
	if err != nil {
		return fail(stderr, err)
	}
	target, rel, err := resolveReadPath(root, flags.Arg(0), *allowWorkspace, *allowExternal)
	if err != nil {
		return fail(stderr, err)
	}
	info, err := os.Stat(target)
	if err != nil {
		return fail(stderr, err)
	}
	if info.IsDir() {
		return fail(stderr, fmt.Errorf("%s is a directory, use list", rel))
	}
	if isSecretFile(rel) {
		return fail(stderr, fmt.Errorf(
			"%s looks like a secret; read .env.example instead", rel,
		))
	}
	if info.Size() > maxReadSize {
		return fail(stderr, fmt.Errorf("%s is larger than %d bytes", rel, maxReadSize))
	}

	data, err := os.ReadFile(target)
	if err != nil {
		return fail(stderr, err)
	}
	if !utf8.Valid(data) || bytes.IndexByte(data[:min(len(data), 8192)], 0) >= 0 {
		return fail(stderr, fmt.Errorf("%s is not UTF-8 text", rel))
	}

	lines := splitLines(string(data))
	total := len(lines)
	start := *offset - 1
	if start > total {
		start = total
	}
	end := start + *limit
	if end > total {
		end = total
	}

	var content strings.Builder
	truncated := end < total
	for _, line := range lines[start:end] {
		if content.Len()+len(line)+1 > maxReadOut {
			truncated = true
			break
		}
		content.WriteString(line)
		content.WriteByte('\n')
	}

	from := start + 1
	to := end
	if from > total {
		from = total + 1
		to = total
	}
	if content.Len() == 0 {
		to = from - 1
	}

	result := readResult{
		Root:       root,
		Path:       rel,
		Content:    content.String(),
		FromLine:   from,
		ToLine:     to,
		TotalLines: total,
		Truncated:  truncated,
	}
	return writeJSON(stdout, stderr, result)
}

func runSearch(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("search", flag.ContinueOnError)
	flags.SetOutput(stderr)
	rootFlag := flags.String("root", "", "workspace root (default $RIG_WORKSPACE or cwd)")
	glob := flags.String("glob", "", "only files whose name matches this glob")
	useRegexp := flags.Bool("regex", false, "treat the query as a regular expression")
	caseSensitive := flags.Bool("case-sensitive", false, "match case-sensitively")
	max := flags.Int("max", 50, "maximum matches, 1-500")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() < 1 || flags.NArg() > 2 {
		return fail(stderr, errors.New("search needs QUERY and an optional PATH"))
	}
	if *max < 1 {
		*max = 1
	}
	if *max > maxSearch {
		*max = maxSearch
	}

	query := flags.Arg(0)
	needle := query
	pattern := ""
	if !*caseSensitive {
		needle = strings.ToLower(query)
		if *useRegexp {
			pattern = "(?i)" + query
		}
	}
	if *useRegexp {
		if _, err := regexp.Compile(pattern); err != nil {
			return fail(stderr, fmt.Errorf("invalid regular expression: %w", err))
		}
	}
	if *glob != "" {
		if _, err := filepath.Match(*glob, "probe"); err != nil {
			return fail(stderr, fmt.Errorf("invalid glob: %w", err))
		}
	}

	root, err := resolveRoot(*rootFlag)
	if err != nil {
		return fail(stderr, err)
	}
	target, rel, err := resolvePath(root, flags.Arg(1))
	if err != nil {
		return fail(stderr, err)
	}

	result := searchResult{
		Root:    root,
		Path:    rel,
		Query:   query,
		Matches: []match{},
	}

	matcher, err := makeMatcher(query, needle, pattern, *caseSensitive, *useRegexp)
	if err != nil {
		return fail(stderr, err)
	}

	walkErr := filepath.WalkDir(target, func(current string, item fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if current != target && item.IsDir() && ignoredDirs[item.Name()] {
			return filepath.SkipDir
		}
		if item.IsDir() {
			return nil
		}
		// WalkDir does not follow symlinks; a link to a file would still be
		// opened below, so skip links instead of reading their target.
		if item.Type()&fs.ModeSymlink != 0 || isSecretFile(current) {
			return nil
		}
		if *glob != "" {
			matched, err := filepath.Match(*glob, item.Name())
			if err != nil {
				return err
			}
			if !matched {
				return nil
			}
		}
		if len(result.Matches) >= *max {
			result.Truncated = true
			return filepath.SkipAll
		}
		return searchFile(root, current, matcher, *max, &result)
	})
	if walkErr != nil {
		return fail(stderr, walkErr)
	}
	return writeJSON(stdout, stderr, result)
}

func makeMatcher(query, needle, pattern string, caseSensitive, useRegexp bool) (func(string) bool, error) {
	if useRegexp {
		re, err := regexp.Compile(pattern)
		if err != nil {
			return nil, fmt.Errorf("invalid regular expression: %w", err)
		}
		return re.MatchString, nil
	}
	if caseSensitive {
		return func(line string) bool { return strings.Contains(line, query) }, nil
	}
	return func(line string) bool { return strings.Contains(strings.ToLower(line), needle) }, nil
}

func searchFile(root, file string, matcher func(string) bool, max int, result *searchResult) error {
	info, err := os.Stat(file)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > maxFileSize {
		return nil
	}

	handle, err := os.Open(file)
	if err != nil {
		return err
	}
	defer handle.Close()

	prefix := make([]byte, min(info.Size(), 8192))
	if _, err := io.ReadFull(handle, prefix); err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return err
	}
	if bytes.IndexByte(prefix, 0) >= 0 || !utf8.Valid(prefix) {
		return nil
	}
	if _, err := handle.Seek(0, io.SeekStart); err != nil {
		return err
	}

	rel, err := filepath.Rel(root, file)
	if err != nil {
		return err
	}
	rel = filepath.ToSlash(rel)

	scanner := bufio.NewScanner(handle)
	scanner.Buffer(make([]byte, 0, 64<<10), 1<<20)
	line := 0
	for scanner.Scan() {
		line++
		text := strings.TrimSuffix(scanner.Text(), "\r")
		if !matcher(text) {
			continue
		}
		if len(result.Matches) >= max {
			result.Truncated = true
			return nil
		}
		result.Matches = append(result.Matches, match{
			Path: rel,
			Line: line,
			Text: trimText(text),
		})
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return nil
}

func runWrite(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("write", flag.ContinueOnError)
	flags.SetOutput(stderr)
	rootFlag := flags.String("root", "", "workspace root (default $RIG_WORKSPACE or cwd)")
	maxBytes := flags.Int("max-bytes", maxWriteSize, "maximum content size")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 1 {
		return fail(stderr, errors.New("write needs exactly one path"))
	}
	if *maxBytes < 1 {
		*maxBytes = 1
	}
	if *maxBytes > maxWriteSize {
		*maxBytes = maxWriteSize
	}

	root, err := resolveRoot(*rootFlag)
	if err != nil {
		return fail(stderr, err)
	}
	target, rel, exists, err := resolveWritePath(root, flags.Arg(0))
	if err != nil {
		return fail(stderr, err)
	}

	content, err := io.ReadAll(io.LimitReader(stdin, int64(*maxBytes)+1))
	if err != nil {
		return fail(stderr, err)
	}
	if len(content) > *maxBytes {
		return fail(stderr, fmt.Errorf("content is larger than %d bytes", *maxBytes))
	}
	if !utf8.Valid(content) || bytes.IndexByte(content, 0) >= 0 {
		return fail(stderr, errors.New("content is not UTF-8 text"))
	}

	if err := os.WriteFile(target, content, 0o644); err != nil {
		return fail(stderr, err)
	}
	return writeJSON(stdout, stderr, writeResult{
		Root:    root,
		Path:    rel,
		Bytes:   len(content),
		Created: !exists,
	})
}

// resolveWritePath applies the write boundary to one new or replaced file.
// The path must stay inside the root, the existing parent chain must not be a
// symlink that leaves it, and secret or .git paths are rejected.
func resolveWritePath(root, raw string) (string, string, bool, error) {
	if strings.TrimSpace(raw) == "" || strings.TrimSpace(raw) == "." {
		return "", "", false, errors.New("write needs a file path")
	}
	if filepath.IsAbs(raw) {
		return "", "", false, errors.New("path must be relative to the workspace root")
	}

	clean := filepath.Clean(raw)
	if clean == ".." || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
		return "", "", false, fmt.Errorf("path %q escapes the workspace root", raw)
	}
	if isSecretFile(clean) {
		return "", "", false, fmt.Errorf("%s looks like a secret; refusing to write it", clean)
	}
	for _, part := range strings.Split(filepath.ToSlash(clean), "/") {
		if part == ".git" {
			return "", "", false, errors.New("refusing to write inside .git")
		}
	}

	parent, err := filepath.EvalSymlinks(filepath.Dir(filepath.Join(root, clean)))
	if err != nil {
		return "", "", false, err
	}
	if !within(root, parent) {
		return "", "", false, fmt.Errorf("path %q escapes the workspace root", raw)
	}
	target := filepath.Join(parent, filepath.Base(clean))

	info, err := os.Lstat(target)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", "", false, err
	}
	exists := err == nil
	if exists {
		if info.Mode()&os.ModeSymlink != 0 {
			return "", "", false, fmt.Errorf("%s is a symlink; refusing to write through it", clean)
		}
		if info.IsDir() {
			return "", "", false, fmt.Errorf("%s is a directory", clean)
		}
	}
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return "", "", false, err
	}
	return target, filepath.ToSlash(rel), exists, nil
}

func resolveRoot(raw string) (string, error) {
	if raw == "" {
		raw = os.Getenv("RIG_WORKSPACE")
	}
	if raw == "" {
		cwd, err := os.Getwd()
		if err != nil {
			return "", err
		}
		raw = cwd
	}

	abs, err := filepath.Abs(raw)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", fmt.Errorf("workspace root: %w", err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("workspace root %s is not a directory", abs)
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	return real, nil
}

// resolvePath returns the real path (symlinks followed) and its slash-separated
// path relative to the workspace root. Anything outside the root is rejected.
func resolvePath(root, raw string) (string, string, error) {
	if strings.TrimSpace(raw) == "" {
		raw = "."
	}
	if filepath.IsAbs(raw) {
		return "", "", errors.New("path must be relative to the workspace root")
	}

	clean := filepath.Clean(raw)
	if clean == ".." || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
		return "", "", fmt.Errorf("path %q escapes the workspace root", raw)
	}

	abs := filepath.Join(root, clean)
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", "", err
	}
	if !within(root, real) {
		return "", "", fmt.Errorf("path %q escapes the workspace root", raw)
	}

	rel, err := filepath.Rel(root, real)
	if err != nil {
		return "", "", err
	}
	return real, filepath.ToSlash(rel), nil
}

// resolveReadPath applies the project's read permissions to one path. A read
// inside the root needs `allowWorkspace`; anything else, including a symlink
// that leaves the root, needs `allowExternal`. The returned relative path can
// start with ".." for an external file, which is fine for display.
func resolveReadPath(root, raw string, allowWorkspace, allowExternal bool) (string, string, error) {
	if strings.TrimSpace(raw) == "" {
		raw = "."
	}

	var abs string
	if filepath.IsAbs(raw) {
		abs = filepath.Clean(raw)
	} else {
		abs = filepath.Join(root, filepath.Clean(raw))
	}

	// Reject a lexical escape before touching the disk: a missing outside path
	// should report the permission error, not a stat error.
	if !allowExternal && !within(root, abs) {
		return "", "", fmt.Errorf("path %q escapes the workspace root and external access is disabled", raw)
	}

	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", "", err
	}

	rel, err := filepath.Rel(root, real)
	if err != nil {
		return "", "", err
	}
	inside := rel != ".." &&
		!strings.HasPrefix(rel, ".."+string(os.PathSeparator)) &&
		!filepath.IsAbs(rel)

	if inside {
		if !allowWorkspace {
			return "", "", fmt.Errorf("path %q is inside the workspace root, but workspace reads are disabled", raw)
		}
	} else if !allowExternal {
		return "", "", fmt.Errorf("path %q escapes the workspace root and external access is disabled", raw)
	}

	return real, filepath.ToSlash(rel), nil
}

func within(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil || filepath.IsAbs(rel) {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator))
}

// isSecretFile keeps env files and private keys away from the model. The
// dotenv template stays readable because it documents the variables.
func isSecretFile(name string) bool {
	base := strings.ToLower(filepath.Base(name))
	if base == ".env" {
		return true
	}
	if strings.HasPrefix(base, ".env.") && !strings.HasSuffix(base, ".example") {
		return true
	}
	if base == "id_rsa" || base == "id_ed25519" || base == "id_ecdsa" {
		return true
	}
	for _, suffix := range []string{".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"} {
		if strings.HasSuffix(base, suffix) {
			return true
		}
	}
	return false
}

func entryType(info fs.FileInfo) string {
	switch {
	case info.IsDir():
		return "dir"
	case info.Mode()&os.ModeSymlink != 0:
		return "symlink"
	case info.Mode().IsRegular():
		return "file"
	default:
		return "other"
	}
}

func splitLines(text string) []string {
	if text == "" {
		return nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}

func trimText(text string) string {
	if len(text) > matchWidth {
		return text[:matchWidth] + "…"
	}
	return text
}

func writeJSON(stdout, stderr io.Writer, value any) int {
	encoder := json.NewEncoder(stdout)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return fail(stderr, err)
	}
	return 0
}

func fail(stderr io.Writer, err error) int {
	fmt.Fprintln(stderr, "rig-fs:", err)
	return 2
}
