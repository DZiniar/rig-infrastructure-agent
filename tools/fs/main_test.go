package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func runTool(t *testing.T, args ...string) (string, string, int) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := run(args, &stdout, &stderr)
	return stdout.String(), stderr.String(), code
}

func runWriteTool(t *testing.T, input string, args ...string) (string, string, int) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := runWrite(args, strings.NewReader(input), &stdout, &stderr)
	return stdout.String(), stderr.String(), code
}

func workspace(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	mustWrite(t, filepath.Join(root, "README.md"), "# Demo\nfirst line\nsecond line\n")
	mustWrite(t, filepath.Join(root, "src", "main.go"), "package main\n// searchable needle\n")
	mustWrite(t, filepath.Join(root, "node_modules", "pkg", "index.js"), "needle\n")
	mustWrite(t, filepath.Join(root, "binary.bin"), "\x00needle\n")
	return root
}

func mustWrite(t *testing.T, file, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestListSkipsHeavyDirectories(t *testing.T) {
	root := workspace(t)

	out, stderr, code := runTool(t, "list", "--root", root)
	if code != 0 {
		t.Fatalf("list failed: %s", stderr)
	}

	var result listResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	names := make(map[string]bool)
	for _, item := range result.Entries {
		names[item.Path] = true
	}
	if !names["README.md"] || !names["src"] {
		t.Fatalf("expected README.md and src in %#v", names)
	}
	if names["node_modules"] {
		t.Fatal("node_modules should be skipped")
	}
}

func TestListDepth(t *testing.T) {
	root := workspace(t)

	out, stderr, code := runTool(t, "list", "--root", root, "--depth", "2")
	if code != 0 {
		t.Fatalf("list failed: %s", stderr)
	}

	var result listResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range result.Entries {
		if item.Path == "src/main.go" {
			found = true
		}
	}
	if !found {
		t.Fatal("depth 2 should include src/main.go")
	}
}

func TestReadOffsetAndLimit(t *testing.T) {
	root := workspace(t)

	out, stderr, code := runTool(t, "read", "--root", root, "--offset", "2", "--limit", "1", "README.md")
	if code != 0 {
		t.Fatalf("read failed: %s", stderr)
	}

	var result readResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Content != "first line\n" {
		t.Fatalf("unexpected content %q", result.Content)
	}
	if result.FromLine != 2 || result.ToLine != 2 || result.TotalLines != 3 {
		t.Fatalf("unexpected range %#v", result)
	}
}

func TestReadRejectsSecretFiles(t *testing.T) {
	root := workspace(t)
	mustWrite(t, filepath.Join(root, ".env"), "TOKEN=secret\n")
	mustWrite(t, filepath.Join(root, ".env.example"), "TOKEN=\n")

	if _, stderr, code := runTool(t, "read", "--root", root, ".env"); code == 0 {
		t.Fatal(".env should be rejected")
	} else if !strings.Contains(stderr, "secret") {
		t.Fatalf("unexpected error %q", stderr)
	}

	out, stderr, code := runTool(t, "read", "--root", root, ".env.example")
	if code != 0 {
		t.Fatalf(".env.example should be readable: %s", stderr)
	}
	if !strings.Contains(out, "TOKEN=") {
		t.Fatalf("unexpected output %q", out)
	}
}

func TestReadRejectsBinary(t *testing.T) {
	root := workspace(t)

	_, stderr, code := runTool(t, "read", "--root", root, "binary.bin")
	if code == 0 {
		t.Fatal("binary file should be rejected")
	}
	if !strings.Contains(stderr, "UTF-8") {
		t.Fatalf("unexpected error %q", stderr)
	}
}

func TestSearchSkipsIgnoredAndBinary(t *testing.T) {
	root := workspace(t)

	out, stderr, code := runTool(t, "search", "--root", root, "needle")
	if code != 0 {
		t.Fatalf("search failed: %s", stderr)
	}

	var result searchResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Matches) != 1 {
		t.Fatalf("expected one match, got %#v", result.Matches)
	}
	if result.Matches[0].Path != "src/main.go" || result.Matches[0].Line != 2 {
		t.Fatalf("unexpected match %#v", result.Matches[0])
	}
}

func TestSearchRegexAndGlob(t *testing.T) {
	root := workspace(t)

	out, stderr, code := runTool(t, "search", "--root", root, "--regex", "--glob", "*.go", "need(le|dle)")
	if code != 0 {
		t.Fatalf("search failed: %s", stderr)
	}

	var result searchResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Matches) != 1 || result.Matches[0].Path != "src/main.go" {
		t.Fatalf("unexpected matches %#v", result.Matches)
	}
}

func TestPathTraversalRejected(t *testing.T) {
	root := workspace(t)

	for _, args := range [][]string{
		{"list", "--root", root, ".."},
		{"read", "--root", root, "../outside.txt"},
		{"read", "--root", root, "/etc/passwd"},
	} {
		_, stderr, code := runTool(t, args...)
		if code == 0 {
			t.Fatalf("%v should be rejected", args)
		}
		if !strings.Contains(stderr, "relative") && !strings.Contains(stderr, "escapes") {
			t.Fatalf("unexpected error for %v: %s", args, stderr)
		}
	}
}

func TestSymlinkEscapeRejected(t *testing.T) {
	root := workspace(t)
	outside := filepath.Join(t.TempDir(), "secret.txt")
	mustWrite(t, outside, "top secret\n")
	if err := os.Symlink(outside, filepath.Join(root, "link.txt")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	_, stderr, code := runTool(t, "read", "--root", root, "link.txt")
	if code == 0 {
		t.Fatal("symlink outside the root should be rejected")
	}
	if !strings.Contains(stderr, "escapes") {
		t.Fatalf("unexpected error %q", stderr)
	}
}

func TestReadExternalPermission(t *testing.T) {
	root := workspace(t)
	outside := filepath.Join(t.TempDir(), "outside.txt")
	mustWrite(t, outside, "external text\n")

	if _, stderr, code := runTool(t, "read", "--root", root, outside); code == 0 {
		t.Fatal("absolute paths should be rejected without --allow-external")
	} else if !strings.Contains(stderr, "external access is disabled") {
		t.Fatalf("unexpected error %q", stderr)
	}

	out, stderr, code := runTool(t, "read", "--root", root, "--allow-external", outside)
	if code != 0 {
		t.Fatalf("external read failed: %s", stderr)
	}

	var result readResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Content != "external text\n" {
		t.Fatalf("unexpected content %q", result.Content)
	}
}

func TestReadExternalRelativeEscape(t *testing.T) {
	root := workspace(t)
	parent := filepath.Join(t.TempDir(), "outside.txt")
	mustWrite(t, parent, "parent text\n")
	nested := filepath.Join(root, "nested")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	rel, err := filepath.Rel(nested, parent)
	if err != nil {
		t.Fatal(err)
	}

	out, stderr, code := runTool(t, "read", "--root", nested, "--allow-external", rel)
	if code != 0 {
		t.Fatalf("relative external read failed: %s", stderr)
	}
	if !strings.Contains(out, "parent text") {
		t.Fatalf("unexpected output %q", out)
	}
}

func TestReadWorkspaceDisabled(t *testing.T) {
	root := workspace(t)

	_, stderr, code := runTool(t, "read", "--root", root, "--allow-workspace=false", "README.md")
	if code == 0 {
		t.Fatal("workspace reads should be rejected when disabled")
	}
	if !strings.Contains(stderr, "workspace reads are disabled") {
		t.Fatalf("unexpected error %q", stderr)
	}
}

func TestReadExternalStillRejectsSecrets(t *testing.T) {
	root := workspace(t)
	outside := filepath.Join(t.TempDir(), ".env")
	mustWrite(t, outside, "TOKEN=secret\n")

	_, stderr, code := runTool(t, "read", "--root", root, "--allow-external", outside)
	if code == 0 {
		t.Fatal("secret files should stay refused with external access")
	}
	if !strings.Contains(stderr, "secret") {
		t.Fatalf("unexpected error %q", stderr)
	}
}

func TestWriteCreatesAndReplacesAFile(t *testing.T) {
	root := workspace(t)

	out, stderr, code := runWriteTool(t, "first\n", "--root", root, "src/new.txt")
	if code != 0 {
		t.Fatalf("write failed: %s", stderr)
	}
	var created writeResult
	if err := json.Unmarshal([]byte(out), &created); err != nil {
		t.Fatal(err)
	}
	if created.Path != "src/new.txt" || !created.Created || created.Bytes != 6 {
		t.Fatalf("unexpected result %#v", created)
	}

	out, _, code = runWriteTool(t, "second\n", "--root", root, "src/new.txt")
	if code != 0 {
		t.Fatal("replace failed")
	}
	var replaced writeResult
	if err := json.Unmarshal([]byte(out), &replaced); err != nil {
		t.Fatal(err)
	}
	if replaced.Created {
		t.Fatal("an existing file should not be reported as created")
	}
	data, err := os.ReadFile(filepath.Join(root, "src", "new.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "second\n" {
		t.Fatalf("unexpected content %q", data)
	}
}

func TestWriteRefusesEscapesSecretsAndSymlinks(t *testing.T) {
	root := workspace(t)
	outside := t.TempDir()
	mustWrite(t, filepath.Join(root, ".env"), "TOKEN=secret\n")
	if err := os.Symlink(filepath.Join(outside, "escape.txt"), filepath.Join(root, "link.txt")); err != nil {
		t.Fatal(err)
	}

	for _, target := range []string{"../escape.txt", "/tmp/escape.txt", ".env", "link.txt"} {
		if _, stderr, code := runWriteTool(t, "x", "--root", root, target); code == 0 {
			t.Fatalf("%s should be rejected", target)
		} else if stderr == "" {
			t.Fatalf("%s should explain the rejection", target)
		}
	}
}

func TestWriteRejectsOversizedAndBinaryContent(t *testing.T) {
	root := workspace(t)

	if _, _, code := runWriteTool(t, strings.Repeat("x", 20), "--root", root, "--max-bytes", "10", "big.txt"); code == 0 {
		t.Fatal("oversized content should be rejected")
	}
	if _, _, code := runWriteTool(t, "a\x00b", "--root", root, "binary.txt"); code == 0 {
		t.Fatal("binary content should be rejected")
	}
}
