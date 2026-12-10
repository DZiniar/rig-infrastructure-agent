package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"io/fs"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeInfo struct {
	name string
	mode fs.FileMode
	dir  bool
}

func (f fakeInfo) Name() string       { return f.name }
func (f fakeInfo) Size() int64        { return 0 }
func (f fakeInfo) Mode() fs.FileMode  { return f.mode }
func (f fakeInfo) ModTime() time.Time { return time.Unix(0, 0) }
func (f fakeInfo) IsDir() bool        { return f.dir }
func (f fakeInfo) Sys() any           { return nil }

func TestSplitLines(t *testing.T) {
	if lines := splitLines(""); lines != nil {
		t.Fatalf("empty text = %#v", lines)
	}
	got := splitLines("one\ntwo\n")
	if len(got) != 2 || got[0] != "one" || got[1] != "two" {
		t.Fatalf("lines = %#v", got)
	}
	if got := splitLines("one\ntwo"); len(got) != 2 {
		t.Fatalf("unterminated lines = %#v", got)
	}
}

func TestTrimText(t *testing.T) {
	short := strings.Repeat("a", matchWidth)
	if got := trimText(short); got != short {
		t.Fatal("short text was trimmed")
	}
	long := strings.Repeat("a", matchWidth+10)
	got := trimText(long)
	if !strings.HasSuffix(got, "…") {
		t.Fatalf("long text = %q", got)
	}
	if len([]rune(got)) != matchWidth+1 {
		t.Fatalf("length = %d", len([]rune(got)))
	}
}

func TestMakeMatcher(t *testing.T) {
	plain, err := makeMatcher("Hello", "hello", "", false, false)
	if err != nil {
		t.Fatal(err)
	}
	if !plain("say HELLO there") || plain("goodbye") {
		t.Fatal("case-insensitive matcher is wrong")
	}

	sensitive, err := makeMatcher("Hello", "", "", true, false)
	if err != nil {
		t.Fatal(err)
	}
	if !sensitive("Hello") || sensitive("hello") {
		t.Fatal("case-sensitive matcher is wrong")
	}

	re, err := makeMatcher("", "", `^v\d+\.`, false, true)
	if err != nil {
		t.Fatal(err)
	}
	if !re("v1.2") || re("release v1.2") {
		t.Fatal("regexp matcher is wrong")
	}

	if _, err := makeMatcher("", "", "([", false, true); err == nil {
		t.Fatal("a broken regular expression should fail")
	}
}

func TestParseAllow(t *testing.T) {
	allowed := parseAllow("git, docker ,, go")
	if len(allowed) != 3 || !allowed["git"] || !allowed["docker"] || !allowed["go"] {
		t.Fatalf("allow = %#v", allowed)
	}
	if got := parseAllow(""); len(got) != 0 {
		t.Fatalf("empty allow = %#v", got)
	}
}

func TestCappedBuffer(t *testing.T) {
	buffer := newCappedBuffer(5)
	buffer.Write([]byte("abc"))
	if buffer.String() != "abc" || buffer.Truncated() {
		t.Fatalf("buffer = %q truncated=%v", buffer.String(), buffer.Truncated())
	}
	buffer.Write([]byte("defg"))
	if buffer.String() != "abcde" || !buffer.Truncated() {
		t.Fatalf("buffer = %q truncated=%v", buffer.String(), buffer.Truncated())
	}
	buffer.Write([]byte("more"))
	if buffer.String() != "abcde" {
		t.Fatalf("buffer grew after the cap: %q", buffer.String())
	}

	empty := newCappedBuffer(0)
	empty.Write([]byte("x"))
	if empty.String() != "" || !empty.Truncated() {
		t.Fatalf("zero buffer = %q truncated=%v", empty.String(), empty.Truncated())
	}
}

func TestEntryType(t *testing.T) {
	if got := entryType(fakeInfo{name: "dir", dir: true}); got != "dir" {
		t.Fatalf("dir = %q", got)
	}
	if got := entryType(fakeInfo{name: "link", mode: fs.ModeSymlink}); got != "symlink" {
		t.Fatalf("symlink = %q", got)
	}
	if got := entryType(fakeInfo{name: "file", mode: 0o644}); got != "file" {
		t.Fatalf("file = %q", got)
	}
	if got := entryType(fakeInfo{name: "socket", mode: fs.ModeSocket}); got != "other" {
		t.Fatalf("other = %q", got)
	}
}

func TestExpandHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	if got := expandHome("~/keys/id"); got != filepath.Join(home, "keys/id") {
		t.Fatalf("expandHome = %q", got)
	}
	for _, value := range []string{"/absolute", "relative", "~user/x"} {
		if got := expandHome(value); got != value {
			t.Fatalf("expandHome(%q) = %q", value, got)
		}
	}
}

func TestConnectionValidationBounds(t *testing.T) {
	base := connection{
		host: "deploy.example.com", port: 22, user: "rig",
		workspace: "/srv/app", timeout: defaultLimit,
	}
	if err := base.validate(); err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*connection){
		"port high":       func(c *connection) { c.port = 65536 },
		"timeout zero":    func(c *connection) { c.timeout = 0 },
		"timeout long":    func(c *connection) { c.timeout = 2 * time.Minute },
		"host space":      func(c *connection) { c.host = "two hosts" },
		"host dash":       func(c *connection) { c.host = "-oProxyCommand=x" },
		"user space":      func(c *connection) { c.user = "deploy user" },
		"identity nul":    func(c *connection) { c.identity = "key\x00" },
		"known hosts nul": func(c *connection) { c.knownHosts = "known\x00" },
	} {
		broken := base
		mutate(&broken)
		if err := broken.validate(); err == nil {
			t.Fatalf("%s should be rejected", name)
		}
	}
}

func TestConnectionFlagDefaults(t *testing.T) {
	flags := flag.NewFlagSet("test", flag.ContinueOnError)
	var connection connection
	addConnectionFlags(flags, &connection)
	if err := flags.Parse(nil); err != nil {
		t.Fatal(err)
	}
	if connection.port != 22 || connection.timeout != 10*time.Second {
		t.Fatalf("defaults: %+v", connection)
	}
}

func TestRunDispatch(t *testing.T) {
	var out, errOut strings.Builder
	if code := run([]string{"version"}, strings.NewReader(""), &out, &errOut); code != 0 ||
		!strings.Contains(out.String(), version) {
		t.Fatalf("version: code=%d out=%q", code, out.String())
	}

	out.Reset()
	errOut.Reset()
	if code := run([]string{"help"}, strings.NewReader(""), &out, &errOut); code != 0 ||
		!strings.Contains(out.String(), "rig-ssh") {
		t.Fatalf("help: code=%d out=%q", code, out.String())
	}

	errOut.Reset()
	if code := run([]string{"deploy"}, strings.NewReader(""), &out, &errOut); code != 2 ||
		!strings.Contains(errOut.String(), `unknown command "deploy"`) {
		t.Fatalf("unknown: code=%d stderr=%q", code, errOut.String())
	}

	errOut.Reset()
	if code := run(nil, strings.NewReader(""), &out, &errOut); code != 2 ||
		!strings.Contains(errOut.String(), "Usage:") {
		t.Fatalf("no command: code=%d stderr=%q", code, errOut.String())
	}
}

func TestConsumeStreamsAndCaps(t *testing.T) {
	var encoded bytes.Buffer
	buffer := newCappedBuffer(4)
	writer := &streamWriter{encoder: json.NewEncoder(&encoded)}
	var wait sync.WaitGroup
	wait.Add(1)
	consume(strings.NewReader("abcdef"), "stdout", buffer, writer, &wait)
	wait.Wait()

	if buffer.String() != "abcd" || !buffer.Truncated() {
		t.Fatalf("buffer = %q truncated=%v", buffer.String(), buffer.Truncated())
	}
	line := strings.TrimSpace(encoded.String())
	var event streamOutput
	if err := json.Unmarshal([]byte(line), &event); err != nil {
		t.Fatal(err)
	}
	if event.Type != "output" || event.Stream != "stdout" || event.Data != "abcdef" {
		t.Fatalf("event: %+v", event)
	}
}

func TestWriteJSONAndFail(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := writeJSON(&out, &errOut, map[string]string{"key": "a < b"}); code != 0 {
		t.Fatalf("writeJSON failed: %s", errOut.String())
	}
	if !strings.Contains(out.String(), "a < b") {
		t.Fatalf("unexpected escaping: %s", out.String())
	}
	if code := fail(&errOut, errors.New("boom")); code != 2 ||
		!strings.Contains(errOut.String(), "rig-ssh: boom") {
		t.Fatalf("fail: code=%d stderr=%q", code, errOut.String())
	}
}

func TestSecretFilePatterns(t *testing.T) {
	for _, name := range []string{"server.p12", "keystore.jks", "id_rsa", ".env.production"} {
		if !isSecretFile(name) {
			t.Fatalf("%s should be secret", name)
		}
	}
	for _, name := range []string{".env.example", "README.md", "cert.pub"} {
		if isSecretFile(name) {
			t.Fatalf("%s should not be secret", name)
		}
	}
}

func TestWriteJSONReportsEncoderError(t *testing.T) {
	var errOut bytes.Buffer
	if code := writeJSON(failingWriter{}, &errOut, map[string]string{"a": "b"}); code != 2 {
		t.Fatalf("code = %d", code)
	}
	if !strings.Contains(errOut.String(), "rig-ssh:") {
		t.Fatalf("stderr = %q", errOut.String())
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("closed") }
