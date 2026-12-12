// Package exec implements Rig's allowlisted command tool.
//
// It is deliberately small: no shell, no PTY, no stdin, a fixed working
// directory and a hard timeout. The caller supplies the binary allowlist; the
// agent builds that list from the project's `.rig/permissions.json`.
package exec

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	version      = "0.1.0"
	defaultMax   = 256 << 10
	maxOutput    = 4 << 20
	defaultLimit = 60 * time.Second
	maxLimit     = 10 * time.Minute
	chunkSize    = 32 << 10
)

var forbiddenCommands = map[string]bool{
	"ash":        true,
	"bash":       true,
	"cmd":        true,
	"csh":        true,
	"dash":       true,
	"doas":       true,
	"env":        true,
	"eval":       true,
	"exec":       true,
	"fish":       true,
	"ksh":        true,
	"powershell": true,
	"pwsh":       true,
	"sh":         true,
	"su":         true,
	"sudo":       true,
	"tcsh":       true,
	"xargs":      true,
	"zsh":        true,
}

// Shell operators are rejected as standalone arguments. Inside an argument they
// are inert because no shell ever parses the argv, but rejecting the obvious
// tokens stops copy-pasted pipelines from looking supported.
var shellTokens = map[string]bool{
	";":  true,
	"|":  true,
	"||": true,
	"&":  true,
	"&&": true,
	">":  true,
	">>": true,
	"<":  true,
	"<<": true,
	"`":  true,
}

type result struct {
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

// Command runs one allowlisted command.
func Command(args []string, stdout, stderr io.Writer) int {
	return runCommand(args, stdout, stderr)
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
		fmt.Fprintln(stdout, "rig-exec", version)
		return 0
	case "run":
		return runCommand(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "rig-exec: unknown command %q\n\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `rig-exec — run one allowlisted command without a shell.

Usage:
  rig-exec run [--root DIR] [--allow LIST] [--timeout DURATION]
               [--max-bytes N] [--stream] -- CMD [ARG...]

  --root       working directory; defaults to $RIG_WORKSPACE, then cwd
  --allow      comma-separated binary names; empty denies every command
  --timeout    hard limit, default 60s, maximum 10m
  --max-bytes  output kept per stream, default 256 KiB, maximum 4 MiB
  --stream     emit NDJSON output chunks and a final exit line

CMD must be a bare binary name resolved through PATH. Paths, sudo, shells and
process wrappers such as env or xargs are refused. The command gets no stdin and
no PTY, so interactive prompts fail instead of hanging.
`)
}

func runCommand(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	flags.SetOutput(stderr)
	rootFlag := flags.String("root", "", "working directory (default $RIG_WORKSPACE or cwd)")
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

	root, err := resolveRoot(*rootFlag)
	if err != nil {
		return fail(stderr, err)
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

	binary, err := exec.LookPath(argv[0])
	if err != nil {
		return fail(stderr, fmt.Errorf("%s is not installed or not on PATH", argv[0]))
	}

	ctx, cancel := context.WithTimeout(context.Background(), *timeout)
	defer cancel()

	command := exec.CommandContext(ctx, binary, argv[1:]...)
	command.Dir = root
	command.Stdin = nil
	// Do not leak the agent's Go runtime environment knobs into the command.
	command.Env = os.Environ()

	stdoutPipe, err := command.StdoutPipe()
	if err != nil {
		return fail(stderr, err)
	}
	stderrPipe, err := command.StderrPipe()
	if err != nil {
		return fail(stderr, err)
	}

	started := time.Now()
	if err := command.Start(); err != nil {
		return fail(stderr, err)
	}

	outBuffer := newCappedBuffer(*maxBytes)
	errBuffer := newCappedBuffer(*maxBytes)
	var writer *streamWriter
	if *stream {
		writer = &streamWriter{encoder: json.NewEncoder(stdout)}
		if err := writer.emit(streamStart{Type: "start", Argv: argv, Root: root}); err != nil {
			_ = command.Process.Kill()
			_, _ = command.Process.Wait()
			return fail(stderr, err)
		}
	}

	var wait sync.WaitGroup
	wait.Add(2)
	go consume(stdoutPipe, "stdout", outBuffer, writer, &wait)
	go consume(stderrPipe, "stderr", errBuffer, writer, &wait)

	// Read both pipes to EOF before Wait: with StdoutPipe the caller must not
	// call Wait while reads are still in flight. On timeout, close the pipes so
	// a child that inherited them cannot keep the readers alive forever.
	readersDone := make(chan struct{})
	go func() {
		wait.Wait()
		close(readersDone)
	}()
	select {
	case <-readersDone:
	case <-ctx.Done():
		_ = command.Process.Kill()
		_ = stdoutPipe.Close()
		_ = stderrPipe.Close()
		<-readersDone
	}
	waitErr := command.Wait()
	duration := time.Since(started)

	timedOut := errors.Is(ctx.Err(), context.DeadlineExceeded)
	exitCode := 0
	if waitErr != nil {
		var exit *exec.ExitError
		if errors.As(waitErr, &exit) {
			exitCode = exit.ExitCode()
		} else {
			return fail(stderr, waitErr)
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

	return writeJSON(stdout, stderr, result{
		Argv:       argv,
		ExitCode:   exitCode,
		Stdout:     outBuffer.String(),
		Stderr:     errBuffer.String(),
		Truncated:  outBuffer.Truncated() || errBuffer.Truncated(),
		TimedOut:   timedOut,
		DurationMs: duration.Milliseconds(),
	})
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
		return fmt.Errorf("%q is not allowed: shells, sudo and process wrappers are refused", name)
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
	fmt.Fprintln(stderr, "rig-exec:", err)
	return 2
}
