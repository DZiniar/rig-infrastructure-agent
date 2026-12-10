package main

import (
	"bytes"
	"encoding/json"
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

func TestRequiresAllowlist(t *testing.T) {
	_, stderr, code := runTool(t, "run", "--root", t.TempDir(), "--", "echo", "hi")
	if code == 0 {
		t.Fatal("an empty allowlist must reject the command")
	}
	if !strings.Contains(stderr, "allowlist") {
		t.Fatalf("unexpected error %q", stderr)
	}
}

func TestRefusesPathsAndShells(t *testing.T) {
	root := t.TempDir()
	for _, command := range [][]string{
		{"/bin/echo", "hi"},
		{"./echo", "hi"},
		{"sh", "-c", "echo hi"},
		{"sudo", "echo", "hi"},
		{"env", "echo", "hi"},
	} {
		args := []string{"run", "--root", root, "--allow", "echo,sh,sudo,env,/bin/echo", "--", command[0]}
		args = append(args, command[1:]...)
		_, stderr, code := runTool(t, args...)
		if code == 0 {
			t.Fatalf("%v should be refused", command)
		}
		if !strings.Contains(stderr, "refused") && !strings.Contains(stderr, "bare binary") {
			t.Fatalf("unexpected error for %v: %s", command, stderr)
		}
	}
}

func TestRefusesShellOperatorArguments(t *testing.T) {
	_, stderr, code := runTool(t, "run", "--root", t.TempDir(), "--allow", "echo", "--", "echo", ";", "rm", "-rf", "/")
	if code == 0 {
		t.Fatal("a shell operator argument must be refused")
	}
	if !strings.Contains(stderr, "shell operator") {
		t.Fatalf("unexpected error %q", stderr)
	}
}

func TestRunsWithCwdAndCapturesOutput(t *testing.T) {
	root := t.TempDir()
	out, stderr, code := runTool(t, "run", "--root", root, "--allow", "echo,pwd", "--", "pwd")
	if code != 0 {
		t.Fatalf("run failed: %s", stderr)
	}

	var result result
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(result.Stdout) != filepath.Clean(root) {
		t.Fatalf("expected cwd %q, got %q", root, result.Stdout)
	}
	if result.ExitCode != 0 || result.Truncated || result.TimedOut {
		t.Fatalf("unexpected result %#v", result)
	}
}

func TestReturnsNonZeroExitCodeWithoutFailing(t *testing.T) {
	out, stderr, code := runTool(t, "run", "--root", t.TempDir(), "--allow", "false", "--", "false")
	if code != 0 {
		t.Fatalf("rig-exec should report the command, not fail: %s", stderr)
	}

	var result result
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.ExitCode == 0 {
		t.Fatal("false should report a non-zero exit code")
	}
}

func TestTruncatesOutput(t *testing.T) {
	out, stderr, code := runTool(
		t, "run", "--root", t.TempDir(), "--allow", "echo",
		"--max-bytes", "1024", "--", "echo", strings.Repeat("x", 4096),
	)
	if code != 0 {
		t.Fatalf("run failed: %s", stderr)
	}

	var result result
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if !result.Truncated {
		t.Fatal("output should be marked truncated")
	}
	if len(result.Stdout) > 1024 {
		t.Fatalf("stdout kept %d bytes", len(result.Stdout))
	}
}

func TestStreamsNDJSON(t *testing.T) {
	out, stderr, code := runTool(
		t, "run", "--root", t.TempDir(), "--allow", "echo", "--stream", "--", "echo", "hello",
	)
	if code != 0 {
		t.Fatalf("run failed: %s", stderr)
	}

	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) < 3 {
		t.Fatalf("expected start, output and exit lines, got %q", out)
	}

	var start streamStart
	if err := json.Unmarshal([]byte(lines[0]), &start); err != nil || start.Type != "start" {
		t.Fatalf("unexpected start line %q", lines[0])
	}

	sawOutput := false
	for _, line := range lines[1:] {
		var generic map[string]any
		if err := json.Unmarshal([]byte(line), &generic); err != nil {
			t.Fatal(err)
		}
		if generic["type"] == "output" && strings.Contains(generic["data"].(string), "hello") {
			sawOutput = true
		}
	}
	if !sawOutput {
		t.Fatalf("no output chunk in %q", out)
	}

	var exit streamExit
	if err := json.Unmarshal([]byte(lines[len(lines)-1]), &exit); err != nil {
		t.Fatal(err)
	}
	if exit.Type != "exit" || exit.ExitCode != 0 {
		t.Fatalf("unexpected exit line %#v", exit)
	}
}

func TestTimeout(t *testing.T) {
	out, stderr, code := runTool(
		t, "run", "--root", t.TempDir(), "--allow", "sleep",
		"--timeout", "50ms", "--", "sleep", "5",
	)
	if code != 0 {
		t.Fatalf("run failed: %s", stderr)
	}

	var result result
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if !result.TimedOut || result.ExitCode != 124 {
		t.Fatalf("expected a timeout, got %#v", result)
	}
}
