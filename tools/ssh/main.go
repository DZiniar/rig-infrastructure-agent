// Package ssh implements Rig's remote workspace tools.
//
// The file tools use the SFTP subsystem, so paths are resolved on the server
// without a remote shell. `run` executes one allowlisted binary through the
// remote login shell, but every argument is single-quoted and the command name
// itself must be a bare name from the project allowlist.
package ssh

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

const (
	version       = "0.1.0"
	defaultMax    = 256 << 10
	maxOutput     = 4 << 20
	maxList       = 500
	maxReadSize   = 4 << 20
	maxReadLine   = 2000
	maxReadOut    = 256 << 10
	maxSearch     = 500
	maxFileSize   = 2 << 20
	maxWriteSize  = 256 << 10
	matchWidth    = 300
	defaultLimit  = 60 * time.Second
	maxLimit      = 10 * time.Minute
	chunkSize     = 32 << 10
	maxCommandArg = 512
	maxArgv       = 32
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

var forbiddenCommands = map[string]bool{
	"ash": true, "bash": true, "cmd": true, "csh": true, "dash": true,
	"doas": true, "env": true, "eval": true, "exec": true, "fish": true,
	"ksh": true, "powershell": true, "pwsh": true, "sh": true, "su": true,
	"tcsh": true, "xargs": true, "zsh": true,
}

var shellTokens = map[string]bool{
	";": true, "|": true, "||": true, "&": true, "&&": true, ">": true,
	">>": true, "<": true, "<<": true, "`": true,
}

type remote struct {
	ssh   *ssh.Client
	files *sftp.Client
	root  string
}

func (r *remote) Close() {
	if r.files != nil {
		_ = r.files.Close()
	}
	if r.ssh != nil {
		_ = r.ssh.Close()
	}
}

type connection struct {
	host       string
	port       int
	user       string
	workspace  string
	identity   string
	knownHosts string
	timeout    time.Duration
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

type checkResult struct {
	Host          string `json:"host"`
	Port          int    `json:"port"`
	User          string `json:"user"`
	Workspace     string `json:"workspace"`
	Root          string `json:"root"`
	ServerVersion string `json:"serverVersion"`
	ConnectedAt   string `json:"connectedAt"`
}

type commandResult struct {
	Argv       []string `json:"argv"`
	ExitCode   int      `json:"exitCode"`
	Stdout     string   `json:"stdout"`
	Stderr     string   `json:"stderr"`
	Truncated  bool     `json:"truncated"`
	TimedOut   bool     `json:"timedOut"`
	DurationMs int64    `json:"durationMs"`
}

type streamStart struct {
	Type string   `json:"type"`
	Argv []string `json:"argv"`
	Root string   `json:"root"`
}

type streamOutput struct {
	Type   string `json:"type"`
	Stream string `json:"stream"`
	Data   string `json:"data"`
}

type streamExit struct {
	Type       string `json:"type"`
	ExitCode   int    `json:"exitCode"`
	Truncated  bool   `json:"truncated"`
	TimedOut   bool   `json:"timedOut"`
	DurationMs int64  `json:"durationMs"`
}

// Check opens the connection once and reports the resolved workspace.
func Check(args []string, stdout, stderr io.Writer) int {
	return runCheck(args, stdout, stderr)
}

// List runs the remote list command.
func List(args []string, stdout, stderr io.Writer) int {
	return runList(args, stdout, stderr)
}

// Read runs the remote read command.
func Read(args []string, stdout, stderr io.Writer) int {
	return runRead(args, stdout, stderr)
}

// Search runs the remote search command.
func Search(args []string, stdout, stderr io.Writer) int {
	return runSearch(args, stdout, stderr)
}

// Write runs the remote write command; stdin carries the content.
func Write(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	return runWrite(args, stdin, stdout, stderr)
}

// Command runs one allowlisted command on the remote host.
func Command(args []string, stdout, stderr io.Writer) int {
	return runCommand(args, stdout, stderr)
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return 2
	}

	switch args[0] {
	case "help", "-h", "--help":
		usage(stdout)
		return 0
	case "version", "-v", "--version":
		fmt.Fprintln(stdout, "rig-ssh", version)
		return 0
	case "check":
		return runCheck(args[1:], stdout, stderr)
	case "list":
		return runList(args[1:], stdout, stderr)
	case "read":
		return runRead(args[1:], stdout, stderr)
	case "search":
		return runSearch(args[1:], stdout, stderr)
	case "write":
		return runWrite(args[1:], stdin, stdout, stderr)
	case "run":
		return runCommand(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "rig-ssh: unknown command %q\n\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `rig-ssh — run Rig's workspace tools on one remote host.

Usage:
  rig-ssh check  [CONN]
  rig-ssh list   [CONN] [--depth N] [--max N] [PATH]
  rig-ssh read   [CONN] [--offset N] [--limit N] PATH
  rig-ssh search [CONN] [--glob GLOB] [--regex] [--case-sensitive] [--max N] QUERY [PATH]
  rig-ssh write  [CONN] [--max-bytes N] PATH < CONTENT
  rig-ssh run    [CONN] [--allow LIST] [--timeout DURATION] [--max-bytes N] [--stream] -- CMD [ARG...]

Connection flags:
  --host HOST          required; a name, address or ~/.ssh/config alias
  --port N             default 22
  --user NAME          required
  --workspace DIR      required absolute remote folder; every file path stays in it
  --identity FILE      private key on this host; empty uses ssh-agent/default keys
  --known-hosts FILE   default ~/.ssh/known_hosts; the host key must be known
  --connect-timeout D  default 10s

File tools use SFTP. run executes one allowlisted bare binary through the remote
login shell; arguments are quoted, no stdin or PTY is allocated. check opens the
connection once and reports the resolved remote workspace without touching
files. There is no password authentication and host keys are never skipped.
`)
}

func addConnectionFlags(flags *flag.FlagSet, c *connection) {
	flags.StringVar(&c.host, "host", "", "remote host")
	flags.IntVar(&c.port, "port", 22, "remote SSH port")
	flags.StringVar(&c.user, "user", "", "remote user")
	flags.StringVar(&c.workspace, "workspace", "", "absolute remote workspace")
	flags.StringVar(&c.identity, "identity", "", "private key file")
	flags.StringVar(&c.knownHosts, "known-hosts", "", "known_hosts file")
	flags.DurationVar(&c.timeout, "connect-timeout", 10*time.Second, "connection timeout")
}

func (c *connection) validate() error {
	if strings.TrimSpace(c.host) == "" {
		return errors.New("--host is required")
	}
	if strings.ContainsAny(c.host, "\x00\n\r /@") || strings.HasPrefix(c.host, "-") {
		return errors.New("--host must be a plain host name or address")
	}
	if c.port < 1 || c.port > 65535 {
		return errors.New("--port must be between 1 and 65535")
	}
	if strings.TrimSpace(c.user) == "" {
		return errors.New("--user is required")
	}
	if !regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$`).MatchString(c.user) {
		return errors.New("--user must be a plain account name")
	}
	if !path.IsAbs(c.workspace) {
		return errors.New("--workspace must be an absolute remote path")
	}
	if strings.ContainsAny(c.workspace, "\x00\n\r") {
		return errors.New("--workspace may not contain NUL or newlines")
	}
	if c.identity != "" && strings.ContainsAny(c.identity, "\x00\n\r") {
		return errors.New("--identity may not contain NUL or newlines")
	}
	if c.knownHosts != "" && strings.ContainsAny(c.knownHosts, "\x00\n\r") {
		return errors.New("--known-hosts may not contain NUL or newlines")
	}
	if c.timeout <= 0 || c.timeout > time.Minute {
		return errors.New("--connect-timeout must be between 1s and 1m")
	}
	return nil
}

// runCheck opens one connection and returns the resolved target. It never
// touches remote files: the desktop uses it to verify a session before the
// agent runs.
func runCheck(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("check", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var c connection
	addConnectionFlags(flags, &c)
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("check takes no positional arguments"))
	}

	conn, err := open(&c)
	if err != nil {
		return fail(stderr, err)
	}
	defer conn.Close()

	return writeJSON(stdout, stderr, checkResult{
		Host:          c.host,
		Port:          c.port,
		User:          c.user,
		Workspace:     c.workspace,
		Root:          conn.root,
		ServerVersion: string(conn.ssh.ServerVersion()),
		ConnectedAt:   time.Now().UTC().Format(time.RFC3339),
	})
}

func runList(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("list", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var c connection
	addConnectionFlags(flags, &c)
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

	conn, err := open(&c)
	if err != nil {
		return fail(stderr, err)
	}
	defer conn.Close()
	client := conn.files
	root := conn.root

	target, rel, err := resolvePath(client, root, flags.Arg(0))
	if err != nil {
		return fail(stderr, err)
	}
	if info, err := client.Stat(target); err != nil {
		return fail(stderr, err)
	} else if !info.IsDir() {
		return fail(stderr, fmt.Errorf("%s is not a directory", rel))
	}

	result := listResult{
		Root:    root,
		Path:    rel,
		Depth:   *depth,
		Entries: []entry{},
	}
	if err := walkDir(client, root, rel, *depth, *max, &result); err != nil {
		return fail(stderr, err)
	}
	return writeJSON(stdout, stderr, result)
}

func walkDir(client *sftp.Client, root, rel string, depth, max int, result *listResult) error {
	if len(result.Entries) >= max {
		result.Truncated = true
		return nil
	}

	items, err := client.ReadDir(path.Join(root, rel))
	if err != nil {
		return err
	}
	sort.Slice(items, func(a, b int) bool { return items[a].Name() < items[b].Name() })

	for _, item := range items {
		if len(result.Entries) >= max {
			result.Truncated = true
			return nil
		}
		if item.IsDir() && ignoredDirs[item.Name()] {
			continue
		}

		childRel := path.Join(rel, item.Name())
		result.Entries = append(result.Entries, entry{
			Name:     item.Name(),
			Path:     childRel,
			Type:     entryType(item),
			Size:     item.Size(),
			Modified: item.ModTime().UTC().Format(time.RFC3339),
		})

		if item.IsDir() && depth > 1 {
			if err := walkDir(client, root, childRel, depth-1, max, result); err != nil {
				return err
			}
		}
	}
	return nil
}

func runRead(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("read", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var c connection
	addConnectionFlags(flags, &c)
	offset := flags.Int("offset", 1, "first line, 1-based")
	limit := flags.Int("limit", 400, "maximum lines, 1-2000")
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

	conn, err := open(&c)
	if err != nil {
		return fail(stderr, err)
	}
	defer conn.Close()
	client := conn.files
	root := conn.root

	target, rel, err := resolvePath(client, root, flags.Arg(0))
	if err != nil {
		return fail(stderr, err)
	}
	info, err := client.Stat(target)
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

	handle, err := client.Open(target)
	if err != nil {
		return fail(stderr, err)
	}
	defer handle.Close()
	data, err := io.ReadAll(io.LimitReader(handle, maxReadSize+1))
	if err != nil {
		return fail(stderr, err)
	}
	if len(data) > maxReadSize {
		return fail(stderr, fmt.Errorf("%s is larger than %d bytes", rel, maxReadSize))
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

	return writeJSON(stdout, stderr, readResult{
		Root:       root,
		Path:       rel,
		Content:    content.String(),
		FromLine:   from,
		ToLine:     to,
		TotalLines: total,
		Truncated:  truncated,
	})
}

func runSearch(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("search", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var c connection
	addConnectionFlags(flags, &c)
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
		if _, err := path.Match(*glob, "probe"); err != nil {
			return fail(stderr, fmt.Errorf("invalid glob: %w", err))
		}
	}

	conn, err := open(&c)
	if err != nil {
		return fail(stderr, err)
	}
	defer conn.Close()
	client := conn.files
	root := conn.root

	target, rel, err := resolvePath(client, root, flags.Arg(1))
	if err != nil {
		return fail(stderr, err)
	}

	matcher, err := makeMatcher(query, needle, pattern, *caseSensitive, *useRegexp)
	if err != nil {
		return fail(stderr, err)
	}

	result := searchResult{
		Root:    root,
		Path:    rel,
		Query:   query,
		Matches: []match{},
	}
	info, err := client.Stat(target)
	if err != nil {
		return fail(stderr, err)
	}
	if info.IsDir() {
		if err := searchDir(client, root, rel, *glob, matcher, *max, &result); err != nil {
			return fail(stderr, err)
		}
	} else {
		if err := searchFile(client, root, rel, *glob, matcher, *max, &result); err != nil {
			return fail(stderr, err)
		}
	}
	return writeJSON(stdout, stderr, result)
}

func searchDir(client *sftp.Client, root, rel, glob string, matcher func(string) bool, max int, result *searchResult) error {
	if len(result.Matches) >= max {
		result.Truncated = true
		return nil
	}
	items, err := client.ReadDir(path.Join(root, rel))
	if err != nil {
		return err
	}
	sort.Slice(items, func(a, b int) bool { return items[a].Name() < items[b].Name() })

	for _, item := range items {
		if len(result.Matches) >= max {
			result.Truncated = true
			return nil
		}
		childRel := path.Join(rel, item.Name())
		if item.IsDir() {
			if ignoredDirs[item.Name()] {
				continue
			}
			if err := searchDir(client, root, childRel, glob, matcher, max, result); err != nil {
				return err
			}
			continue
		}
		if item.Mode()&fs.ModeSymlink != 0 || isSecretFile(childRel) {
			continue
		}
		if err := searchFile(client, root, childRel, glob, matcher, max, result); err != nil {
			return err
		}
	}
	return nil
}

func searchFile(client *sftp.Client, root, rel, glob string, matcher func(string) bool, max int, result *searchResult) error {
	if glob != "" {
		matched, err := path.Match(glob, path.Base(rel))
		if err != nil || !matched {
			return err
		}
	}
	full := path.Join(root, rel)
	info, err := client.Stat(full)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > maxFileSize {
		return nil
	}

	handle, err := client.Open(full)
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
	return scanner.Err()
}

func runWrite(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("write", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var c connection
	addConnectionFlags(flags, &c)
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

	conn, err := open(&c)
	if err != nil {
		return fail(stderr, err)
	}
	defer conn.Close()
	client := conn.files
	root := conn.root

	target, rel, exists, err := resolveWritePath(client, root, flags.Arg(0))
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

	handle, err := client.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return fail(stderr, err)
	}
	if _, err := handle.Write(content); err != nil {
		_ = handle.Close()
		return fail(stderr, err)
	}
	if err := handle.Close(); err != nil {
		return fail(stderr, err)
	}
	return writeJSON(stdout, stderr, writeResult{
		Root:    root,
		Path:    rel,
		Bytes:   len(content),
		Created: !exists,
	})
}

func runCommand(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var c connection
	addConnectionFlags(flags, &c)
	allow := flags.String("allow", "", "comma-separated binary names")
	timeout := flags.Duration("timeout", defaultLimit, "hard time limit")
	maxBytes := flags.Int("max-bytes", defaultMax, "output kept per stream")
	stream := flags.Bool("stream", false, "emit NDJSON chunks")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() == 0 {
		return fail(stderr, errors.New("no command given"))
	}
	if *timeout <= 0 {
		*timeout = defaultLimit
	}
	if *timeout > maxLimit {
		*timeout = maxLimit
	}
	if *maxBytes < 1024 {
		*maxBytes = 1024
	}
	if *maxBytes > maxOutput {
		*maxBytes = maxOutput
	}

	argv := flags.Args()
	if err := validateArgv(argv, parseAllow(*allow)); err != nil {
		return fail(stderr, err)
	}

	conn, err := open(&c)
	if err != nil {
		return fail(stderr, err)
	}
	defer conn.Close()
	root := conn.root

	command, err := remoteCommand(root, argv)
	if err != nil {
		return fail(stderr, err)
	}
	session, err := conn.ssh.NewSession()
	if err != nil {
		return fail(stderr, err)
	}
	defer session.Close()
	session.Stdin = nil

	outPipe, err := session.StdoutPipe()
	if err != nil {
		return fail(stderr, err)
	}
	errPipe, err := session.StderrPipe()
	if err != nil {
		return fail(stderr, err)
	}

	started := time.Now()
	if err := session.Start(command); err != nil {
		return fail(stderr, err)
	}

	outBuffer := newCappedBuffer(*maxBytes)
	errBuffer := newCappedBuffer(*maxBytes)
	var writer *streamWriter
	if *stream {
		writer = &streamWriter{encoder: json.NewEncoder(stdout)}
		if err := writer.emit(streamStart{Type: "start", Argv: argv, Root: root}); err != nil {
			_ = session.Close()
			return fail(stderr, err)
		}
	}

	var wait sync.WaitGroup
	wait.Add(2)
	go consume(outPipe, "stdout", outBuffer, writer, &wait)
	go consume(errPipe, "stderr", errBuffer, writer, &wait)

	waitErr := make(chan error, 1)
	go func() { waitErr <- session.Wait() }()

	timer := time.NewTimer(*timeout)
	defer timer.Stop()
	var runErr error
	timedOut := false
	select {
	case runErr = <-waitErr:
	case <-timer.C:
		timedOut = true
		_ = session.Signal(ssh.SIGKILL)
		_ = session.Close()
		runErr = <-waitErr
	}
	wait.Wait()
	duration := time.Since(started)

	exitCode := 0
	if runErr != nil {
		var exit *ssh.ExitError
		if errors.As(runErr, &exit) {
			exitCode = exit.ExitStatus()
		} else if !timedOut {
			return fail(stderr, runErr)
		}
	}
	if timedOut {
		exitCode = 124
	}

	if *stream {
		if err := writer.emit(streamExit{
			Type:       "exit",
			ExitCode:   exitCode,
			Truncated:  outBuffer.Truncated() || errBuffer.Truncated(),
			TimedOut:   timedOut,
			DurationMs: duration.Milliseconds(),
		}); err != nil {
			return fail(stderr, err)
		}
		return 0
	}

	return writeJSON(stdout, stderr, commandResult{
		Argv:       argv,
		ExitCode:   exitCode,
		Stdout:     outBuffer.String(),
		Stderr:     errBuffer.String(),
		Truncated:  outBuffer.Truncated() || errBuffer.Truncated(),
		TimedOut:   timedOut,
		DurationMs: duration.Milliseconds(),
	})
}

func remoteCommand(root string, argv []string) (string, error) {
	for _, arg := range argv {
		if len(arg) > maxCommandArg {
			return "", fmt.Errorf("one argument is longer than %d characters", maxCommandArg)
		}
		if strings.ContainsAny(arg, "\x00\n\r") {
			return "", errors.New("arguments may not contain NUL or newlines")
		}
	}
	var line strings.Builder
	line.WriteString("cd ")
	line.WriteString(quote(root))
	line.WriteString(" && exec ")
	for index, arg := range argv {
		if index > 0 {
			line.WriteByte(' ')
		}
		line.WriteString(quote(arg))
	}
	return line.String(), nil
}

// quote makes one value inert inside a POSIX shell word.
func quote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}

// resolveHostname expands one ~/.ssh/config Host alias through the local ssh
// client. It never connects; on any failure the original value wins.
func resolveHostname(host string) string {
	if host == "" || net.ParseIP(host) != nil {
		return host
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ssh", "-G", host).Output()
	if err != nil {
		return host
	}
	return parseHostname(string(out), host)
}

// parseHostname pulls the first `hostname` value out of `ssh -G` output.
func parseHostname(output, fallback string) string {
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 || !strings.EqualFold(fields[0], "hostname") {
			continue
		}
		name := fields[1]
		if name != "" && !strings.HasPrefix(name, "-") {
			return name
		}
	}
	return fallback
}

func open(c *connection) (*remote, error) {
	if err := c.validate(); err != nil {
		return nil, err
	}

	// The project file stores what the user typed. An ~/.ssh/config Host alias
	// is not a DNS name, so ask the local client to expand it without opening
	// a connection. Explicit hosts and IP addresses pass through unchanged.
	dialHost := resolveHostname(c.host)

	knownHostsPath := expandHome(c.knownHosts)
	if knownHostsPath == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, errors.New("cannot find the home folder for known_hosts")
		}
		knownHostsPath = filepath.Join(home, ".ssh", "known_hosts")
	}
	hostKeyCallback, err := knownhosts.New(knownHostsPath)
	if err != nil {
		return nil, fmt.Errorf(
			"known_hosts %s: %w (add the host key with ssh-keyscan first)",
			knownHostsPath, err,
		)
	}

	auth, err := authMethods(expandHome(c.identity))
	if err != nil {
		return nil, err
	}

	client, err := ssh.Dial("tcp", net.JoinHostPort(dialHost, strconv.Itoa(c.port)), &ssh.ClientConfig{
		User:            c.user,
		Auth:            auth,
		HostKeyCallback: hostKeyCallback,
		Timeout:         c.timeout,
	})
	if err != nil {
		return nil, fmt.Errorf("ssh %s@%s: %w", c.user, c.host, err)
	}

	sftpClient, err := sftp.NewClient(client)
	if err != nil {
		_ = client.Close()
		return nil, fmt.Errorf("sftp: %w", err)
	}
	closeAll := func() {
		_ = sftpClient.Close()
		_ = client.Close()
	}

	root, err := sftpClient.RealPath(c.workspace)
	if err != nil {
		closeAll()
		return nil, fmt.Errorf("remote workspace %s: %w", c.workspace, err)
	}
	info, err := sftpClient.Stat(root)
	if err != nil {
		closeAll()
		return nil, fmt.Errorf("remote workspace %s: %w", c.workspace, err)
	}
	if !info.IsDir() {
		closeAll()
		return nil, fmt.Errorf("remote workspace %s is not a directory", c.workspace)
	}
	return &remote{ssh: client, files: sftpClient, root: path.Clean(root)}, nil
}

func authMethods(identity string) ([]ssh.AuthMethod, error) {
	if identity != "" {
		data, err := os.ReadFile(identity)
		if err != nil {
			return nil, fmt.Errorf("identity %s: %w", identity, err)
		}
		signer, err := ssh.ParsePrivateKey(data)
		if err != nil {
			return nil, fmt.Errorf("identity %s: %w", identity, err)
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, nil
	}

	methods := []ssh.AuthMethod{}
	if socket := os.Getenv("SSH_AUTH_SOCK"); socket != "" {
		conn, err := net.Dial("unix", socket)
		if err == nil {
			methods = append(methods, ssh.PublicKeysCallback(agent.NewClient(conn).Signers))
		}
	}

	home, err := os.UserHomeDir()
	if err == nil {
		for _, name := range []string{"id_ed25519", "id_ecdsa", "id_rsa"} {
			data, readErr := os.ReadFile(filepath.Join(home, ".ssh", name))
			if readErr != nil {
				continue
			}
			signer, parseErr := ssh.ParsePrivateKey(data)
			if parseErr != nil {
				continue
			}
			methods = append(methods, ssh.PublicKeys(signer))
		}
	}
	if len(methods) == 0 {
		return nil, errors.New(
			"no SSH identity: set --identity, start ssh-agent, or add ~/.ssh/id_ed25519",
		)
	}
	return methods, nil
}

func expandHome(raw string) string {
	if !strings.HasPrefix(raw, "~/") {
		return raw
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return raw
	}
	return filepath.Join(home, raw[2:])
}

func resolvePath(client *sftp.Client, root, raw string) (string, string, error) {
	if strings.TrimSpace(raw) == "" {
		raw = "."
	}
	if path.IsAbs(raw) {
		return "", "", errors.New("path must be relative to the remote workspace")
	}
	clean := path.Clean(raw)
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return "", "", fmt.Errorf("path %q escapes the remote workspace", raw)
	}

	real, err := client.RealPath(path.Join(root, clean))
	if err != nil {
		return "", "", err
	}
	if !within(root, real) {
		return "", "", fmt.Errorf("path %q escapes the remote workspace", raw)
	}
	rel := strings.TrimPrefix(real, root)
	rel = strings.TrimPrefix(rel, "/")
	if rel == "" {
		rel = "."
	}
	return real, rel, nil
}

func resolveWritePath(client *sftp.Client, root, raw string) (string, string, bool, error) {
	if strings.TrimSpace(raw) == "" || strings.TrimSpace(raw) == "." {
		return "", "", false, errors.New("write needs a file path")
	}
	if path.IsAbs(raw) {
		return "", "", false, errors.New("path must be relative to the remote workspace")
	}
	clean := path.Clean(raw)
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return "", "", false, fmt.Errorf("path %q escapes the remote workspace", raw)
	}
	if isSecretFile(clean) {
		return "", "", false, fmt.Errorf("%s looks like a secret; refusing to write it", clean)
	}
	for _, part := range strings.Split(clean, "/") {
		if part == ".git" {
			return "", "", false, errors.New("refusing to write inside .git")
		}
	}

	full := path.Join(root, clean)
	parent, err := client.RealPath(path.Dir(full))
	if err != nil {
		return "", "", false, err
	}
	if !within(root, parent) {
		return "", "", false, fmt.Errorf("path %q escapes the remote workspace", raw)
	}
	target := path.Join(parent, path.Base(clean))

	info, err := client.Lstat(target)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", "", false, err
	}
	exists := err == nil
	if exists {
		if info.Mode()&fs.ModeSymlink != 0 {
			return "", "", false, fmt.Errorf("%s is a symlink; refusing to write through it", clean)
		}
		if info.IsDir() {
			return "", "", false, fmt.Errorf("%s is a directory", clean)
		}
	}
	rel := strings.TrimPrefix(target, root)
	rel = strings.TrimPrefix(rel, "/")
	return target, rel, exists, nil
}

func within(root, target string) bool {
	return target == root || strings.HasPrefix(target, root+"/")
}

func isSecretFile(name string) bool {
	base := strings.ToLower(path.Base(name))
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
	case info.Mode()&fs.ModeSymlink != 0:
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
	if len(text) <= matchWidth {
		return text
	}
	return text[:matchWidth] + "…"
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

func parseAllow(raw string) map[string]bool {
	allowed := make(map[string]bool)
	for _, item := range strings.Split(raw, ",") {
		name := strings.TrimSpace(item)
		if name != "" {
			allowed[name] = true
		}
	}
	return allowed
}

func validateArgv(argv []string, allowed map[string]bool) error {
	if len(argv) > maxArgv {
		return fmt.Errorf("argv is limited to %d items", maxArgv)
	}
	name := argv[0]
	if name == "" {
		return errors.New("the command name is empty")
	}
	if strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return fmt.Errorf("%q must be a bare binary name, not a path", name)
	}
	if !allowed[name] {
		return fmt.Errorf("%q is not in the project's command allowlist", name)
	}
	if forbiddenCommands[strings.ToLower(name)] {
		return fmt.Errorf("%q is not allowed: shells, su and process wrappers are refused", name)
	}
	for _, arg := range argv {
		if strings.ContainsAny(arg, "\x00\n\r") {
			return errors.New("arguments may not contain NUL or newlines")
		}
		if shellTokens[arg] {
			return fmt.Errorf("argument %q looks like a shell operator; run one command per call", arg)
		}
	}
	return nil
}

type cappedBuffer struct {
	mu        sync.Mutex
	buffer    strings.Builder
	max       int
	truncated bool
}

func newCappedBuffer(max int) *cappedBuffer {
	return &cappedBuffer{max: max}
}

func (b *cappedBuffer) Write(data []byte) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.buffer.Len() >= b.max {
		b.truncated = true
		return
	}
	remaining := b.max - b.buffer.Len()
	if len(data) > remaining {
		data = data[:remaining]
		b.truncated = true
	}
	b.buffer.Write(data)
}

func (b *cappedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buffer.String()
}

func (b *cappedBuffer) Truncated() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.truncated
}

type streamWriter struct {
	mu      sync.Mutex
	encoder *json.Encoder
}

func (w *streamWriter) emit(value any) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.encoder.Encode(value)
}

func consume(reader io.Reader, name string, buffer *cappedBuffer, writer *streamWriter, wait *sync.WaitGroup) {
	defer wait.Done()
	chunk := make([]byte, chunkSize)
	for {
		count, err := reader.Read(chunk)
		if count > 0 {
			data := chunk[:count]
			buffer.Write(data)
			if writer != nil {
				_ = writer.emit(streamOutput{
					Type:   "output",
					Stream: name,
					Data:   strings.ToValidUTF8(string(data), "\uFFFD"),
				})
			}
		}
		if err != nil {
			return
		}
	}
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
	fmt.Fprintln(stderr, "rig-ssh:", err)
	return 2
}
