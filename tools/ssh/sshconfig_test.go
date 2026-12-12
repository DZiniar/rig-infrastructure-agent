package main

import (
	"os"
	"path/filepath"
	"testing"
)

func writeSSHConfig(t *testing.T, body string) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, ".ssh", "config")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestResolveTargetExpandsAlias(t *testing.T) {
	writeSSHConfig(t, `
# the VPS
Host vps
    HostName 136.148.211.95
    Port 2222
    HostName ignored.example.com
`)
	host, port := resolveTarget("vps", 22, false)
	if host != "136.148.211.95" || port != 2222 {
		t.Fatalf("alias = %q:%d", host, port)
	}
	if host, port := resolveTarget("vps", 2200, true); host != "136.148.211.95" || port != 2200 {
		t.Fatalf("explicit port = %q:%d", host, port)
	}
}

func TestResolveTargetLeavesAddressesAndUnknownNames(t *testing.T) {
	writeSSHConfig(t, "Host other\n    HostName other.example.com\n")
	for _, host := range []string{"136.148.211.95", "::1", "unknown"} {
		if got, port := resolveTarget(host, 22, false); got != host || port != 22 {
			t.Fatalf("resolveTarget(%q) = %q:%d", host, got, port)
		}
	}
}

func TestResolveTargetWithoutConfig(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	if host, port := resolveTarget("vps", 22, false); host != "vps" || port != 22 {
		t.Fatalf("missing config = %q:%d", host, port)
	}
}

func TestSSHConfigPatterns(t *testing.T) {
	writeSSHConfig(t, `
Host *.example.com !prod.example.com
    HostName staging.example.com
Host vps prod.example.com
	hOsTnAmE=10.0.0.5
	port = 2200
Host *
    HostName fallback.example.com
`)
	cases := map[string]struct {
		host string
		port int
	}{
		"deploy.example.com": {"staging.example.com", 0},
		"prod.example.com":   {"10.0.0.5", 2200},
		"vps":                {"10.0.0.5", 2200},
		"other":              {"fallback.example.com", 0},
	}
	for alias, want := range cases {
		host, port := resolveTarget(alias, 22, false)
		if host != want.host {
			t.Fatalf("%s host = %q, want %q", alias, host, want.host)
		}
		if want.port != 0 && port != want.port {
			t.Fatalf("%s port = %d, want %d", alias, port, want.port)
		}
	}
}

func TestSSHConfigFirstMatchWins(t *testing.T) {
	writeSSHConfig(t, `
Host vps
    HostName first.example.com
Host vps
    HostName second.example.com
`)
	if host, _ := resolveTarget("vps", 22, false); host != "first.example.com" {
		t.Fatalf("host = %q", host)
	}
}

func TestSSHConfigBlockWithoutHostNameKeepsName(t *testing.T) {
	writeSSHConfig(t, "Host vps\n    Port 2200\n")
	if host, port := resolveTarget("vps", 22, false); host != "vps" || port != 2200 {
		t.Fatalf("host = %q:%d", host, port)
	}
}

func TestGlobHostMatch(t *testing.T) {
	for pattern, alias := range map[string]string{
		"*":             "anything",
		"*.example.com": "A.Example.com",
		"web?":          "web1",
		"deploy-*.lan":  "deploy-db.lan",
		"[abc].example": "b.example",
		"other.example": "other.example",
	} {
		if !globHostMatch(pattern, alias) {
			t.Fatalf("%q should match %q", pattern, alias)
		}
	}
	for pattern, alias := range map[string]string{
		"*.example.com": "example.org",
		"web?":          "web12",
	} {
		if globHostMatch(pattern, alias) {
			t.Fatalf("%q should not match %q", pattern, alias)
		}
	}
}

func TestParseSSHConfigIgnoresUnsupportedKeys(t *testing.T) {
	blocks := parseSSHConfig(`
Host vps
    ProxyCommand ssh -W %h:%p jump
    ProxyJump jump
    IdentityFile ~/.ssh/other
    LocalCommand touch /tmp/pwned
    Port 2200
`)
	if len(blocks) != 1 || blocks[0].hostname != "" || blocks[0].port != 2200 {
		t.Fatalf("blocks = %+v", blocks)
	}
}

func TestPortFlagRecordsExplicitValue(t *testing.T) {
	var c connection
	value := portFlag{&c}
	if value.String() != "0" {
		t.Fatalf("zero port = %q", value.String())
	}
	if err := value.Set(" 2200 "); err != nil {
		t.Fatal(err)
	}
	if c.port != 2200 || !c.portExplicit {
		t.Fatalf("port = %d explicit = %v", c.port, c.portExplicit)
	}
	if err := value.Set("ssh"); err == nil {
		t.Fatal("a non-number should be rejected")
	}
}
