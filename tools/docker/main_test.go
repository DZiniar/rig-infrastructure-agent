package docker

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func runTool(t *testing.T, args ...string) (string, string, int) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := run(args, &stdout, &stderr)
	return stdout.String(), stderr.String(), code
}

func fakeDaemon(t *testing.T, routes map[string]string) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, ok := routes[request.URL.Path]
		if !ok {
			http.NotFound(writer, request)
			return
		}
		writer.Header().Set("Content-Type", "application/json")
		_, _ = writer.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(server.URL, "http://"))
}

func TestDecodeLogStream(t *testing.T) {
	var buffer bytes.Buffer
	for _, frame := range []struct {
		stream byte
		text   string
	}{{1, "hello\n"}, {2, "warn\n"}} {
		header := make([]byte, 8)
		header[0] = frame.stream
		binary.BigEndian.PutUint32(header[4:], uint32(len(frame.text)))
		buffer.Write(header)
		buffer.WriteString(frame.text)
	}
	text, truncated := decodeLogStream(buffer.Bytes(), 1024)
	if truncated {
		t.Fatal("did not expect truncation")
	}
	if text != "hello\nwarn\n" {
		t.Fatalf("text = %q", text)
	}

	raw, truncated := decodeLogStream([]byte("plain logs\n"), 10)
	if !truncated || raw != "plain logs" {
		t.Fatalf("raw = %q truncated=%v", raw, truncated)
	}
}

func TestContainerReferenceValidation(t *testing.T) {
	valid := []string{"web", "web-1", "abc123", "my_app.1"}
	for _, ref := range valid {
		if !containerRef.MatchString(ref) {
			t.Errorf("%q should be valid", ref)
		}
	}
	invalid := []string{"", "-web", "../etc/passwd", "web/../../x", strings.Repeat("a", 129)}
	for _, ref := range invalid {
		if containerRef.MatchString(ref) {
			t.Errorf("%q should be invalid", ref)
		}
	}
}

func TestContainersProjection(t *testing.T) {
	fakeDaemon(t, map[string]string{
		"/containers/json": `[{
			"Id": "0123456789abcdef0123456789abcdef",
			"Names": ["/checkout-web-1"],
			"Image": "checkout/web:latest",
			"State": "running",
			"Status": "Up 2 hours (healthy)",
			"Created": 1765000000,
			"Labels": {
				"com.docker.compose.project": "checkout",
				"com.docker.compose.service": "web",
				"secret.label": "should not leak"
			},
			"Ports": [{"PrivatePort": 80, "PublicPort": 8080, "Type": "tcp", "IP": "0.0.0.0"}]
		}]`,
	})

	out, stderr, code := runTool(t, "containers", "--project", "checkout")
	if code != 0 {
		t.Fatalf("containers failed: %s", stderr)
	}
	var result containersResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Total != 1 || result.Project != "checkout" || !result.All {
		t.Fatalf("result: %+v", result)
	}
	container := result.Containers[0]
	if container.ID != "0123456789ab" || container.Name != "checkout-web-1" ||
		container.State != "running" || container.Health != "healthy" ||
		container.ComposeProject != "checkout" || container.ComposeService != "web" {
		t.Fatalf("container: %+v", container)
	}
	if len(container.Ports) != 1 || container.Ports[0].PublicPort != 8080 {
		t.Fatalf("ports: %+v", container.Ports)
	}
	if strings.Contains(out, "should not leak") {
		t.Fatal("unrelated labels leaked into the answer")
	}
}

func TestInspectDropsEnvironment(t *testing.T) {
	fakeDaemon(t, map[string]string{
		"/containers/web/json": `{
			"Id": "abcdef0123456789",
			"Name": "/web",
			"Created": "2026-12-10T10:00:00Z",
			"Path": "/bin/sh",
			"Args": ["-c", "serve"],
			"Config": {
				"Image": "web:1",
				"Env": ["DATABASE_URL=postgres://user:secret@db/app"],
				"Cmd": ["serve"]
			},
			"State": {"Status": "running", "Running": true, "RestartCount": 2,
				"Health": {"Status": "healthy"}},
			"RestartCount": 2,
			"HostConfig": {"RestartPolicy": {"Name": "unless-stopped", "MaximumRetryCount": 0}},
			"Mounts": [{"Type": "volume", "Source": "data", "Destination": "/data", "RW": false}],
			"NetworkSettings": {"Networks": {"checkout_default": {"NetworkID": "ffffffffffff", "IPAddress": "172.18.0.2"}}}
		}`,
	})

	out, stderr, code := runTool(t, "inspect", "web")
	if code != 0 {
		t.Fatalf("inspect failed: %s", stderr)
	}
	if strings.Contains(out, "secret") || strings.Contains(out, "DATABASE_URL") {
		t.Fatal("environment leaked into inspect output")
	}
	var result inspectResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Name != "web" || result.State.Health != "healthy" ||
		result.State.Restarts != 2 || result.Restart.Name != "unless-stopped" {
		t.Fatalf("inspect: %+v", result)
	}
	if len(result.Mounts) != 1 || !result.Mounts[0].ReadOnly {
		t.Fatalf("mounts: %+v", result.Mounts)
	}
	if len(result.Networks) != 1 || result.Networks[0].IPAddress != "172.18.0.2" {
		t.Fatalf("networks: %+v", result.Networks)
	}
}

func TestOverview(t *testing.T) {
	fakeDaemon(t, map[string]string{
		"/info": `{"ServerVersion":"28.0.1","OperatingSystem":"Linux","Architecture":"x86_64",
			"Driver":"overlay2","CgroupDriver":"systemd","NCPU":8,"MemTotal":17179869184,
			"Containers":4,"ContainersRunning":3,"ContainersPaused":0,"ContainersStopped":1,"Images":12}`,
		"/version": `{"ApiVersion":"1.48"}`,
	})

	out, stderr, code := runTool(t, "overview")
	if code != 0 {
		t.Fatalf("overview failed: %s", stderr)
	}
	var result overviewResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.ServerVersion != "28.0.1" || result.APIVersion != "1.48" ||
		result.ContainersRunning != 3 || result.CPUs != 8 {
		t.Fatalf("overview: %+v", result)
	}
}

func TestLogsAcceptReferenceFirst(t *testing.T) {
	fakeDaemon(t, map[string]string{
		"/containers/web/logs": "hello\nworld\n",
	})

	out, stderr, code := runTool(t, "logs", "web", "--tail", "5")
	if code != 0 {
		t.Fatalf("logs failed: %s", stderr)
	}
	var result logsResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Logs != "hello\nworld\n" || result.Lines != 2 {
		t.Fatalf("logs: %+v", result)
	}
}

func TestDaemonErrorIsReadable(t *testing.T) {
	fakeDaemon(t, map[string]string{})
	_, stderr, code := runTool(t, "containers")
	if code == 0 || !strings.Contains(stderr, "rig-docker:") {
		t.Fatalf("expected a daemon error, got code %d: %s", code, stderr)
	}
}

func TestSSHTargetFromEnv(t *testing.T) {
	t.Setenv("RIG_DOCKER_SSH_HOST", "")
	t.Setenv("RIG_DOCKER_SSH_USER", "")
	target, err := sshTargetFromEnv()
	if err != nil || target != nil {
		t.Fatalf("empty env should mean local: %+v %v", target, err)
	}

	t.Setenv("RIG_DOCKER_SSH_HOST", "vps")
	t.Setenv("RIG_DOCKER_SSH_USER", "admin")
	t.Setenv("RIG_DOCKER_SSH_PORT", "2222")
	t.Setenv("RIG_DOCKER_SSH_IDENTITY", "~/.ssh/vps_admin_ed25519")
	t.Setenv("RIG_DOCKER_SSH_KNOWN_HOSTS", "~/.ssh/known_hosts")
	target, err = sshTargetFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if target.host != "vps" || target.user != "admin" || target.port != 2222 {
		t.Fatalf("target: %+v", target)
	}
	if target.identity != "~/.ssh/vps_admin_ed25519" {
		t.Fatalf("identity: %+v", target)
	}
	if expandHome("~/.ssh/known_hosts") == "~/.ssh/known_hosts" {
		t.Fatal("expected ~ to expand or the home lookup to fail")
	}
}

func TestSSHTargetRejectsUnsafeValues(t *testing.T) {
	cases := map[string]map[string]string{
		"host with space": {"RIG_DOCKER_SSH_HOST": "vps extra"},
		"host flag":       {"RIG_DOCKER_SSH_HOST": "-oProxyCommand=id"},
		"missing user":    {"RIG_DOCKER_SSH_HOST": "vps"},
		"bad user":        {"RIG_DOCKER_SSH_HOST": "vps", "RIG_DOCKER_SSH_USER": "admin;id"},
		"bad port":        {"RIG_DOCKER_SSH_HOST": "vps", "RIG_DOCKER_SSH_USER": "admin", "RIG_DOCKER_SSH_PORT": "0"},
	}
	for name, env := range cases {
		t.Run(name, func(t *testing.T) {
			t.Setenv("RIG_DOCKER_SSH_HOST", "")
			t.Setenv("RIG_DOCKER_SSH_USER", "")
			t.Setenv("RIG_DOCKER_SSH_PORT", "")
			for key, value := range env {
				t.Setenv(key, value)
			}
			if _, err := sshTargetFromEnv(); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}
