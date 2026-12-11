package ssh

import (
	"strings"
	"testing"
)

func TestQuoteKeepsOneShellWord(t *testing.T) {
	cases := map[string]string{
		"simple":     "'simple'",
		"two words":  "'two words'",
		"it's":       `'it'\''s'`,
		"$(rm -rf)":  "'$(rm -rf)'",
		"a;b":        "'a;b'",
		"back`tick`": "'back`tick`'",
	}
	for value, want := range cases {
		if got := quote(value); got != want {
			t.Fatalf("quote(%q) = %q, want %q", value, got, want)
		}
	}
}

func TestRemoteCommandQuotesEveryArgument(t *testing.T) {
	command, err := remoteCommand("/srv/app", []string{"git", "log", "--format=%s"})
	if err != nil {
		t.Fatal(err)
	}
	want := "cd '/srv/app' && exec 'git' 'log' '--format=%s'"
	if command != want {
		t.Fatalf("command = %q, want %q", command, want)
	}
}

func TestRemoteCommandRejectsNewlines(t *testing.T) {
	if _, err := remoteCommand("/srv/app", []string{"git", "a\nb"}); err == nil {
		t.Fatal("newline in an argument should be rejected")
	}
}

func TestValidateArgv(t *testing.T) {
	allowed := map[string]bool{"git": true, "docker": true}
	if err := validateArgv([]string{"git", "status"}, allowed); err != nil {
		t.Fatal(err)
	}
	for _, argv := range [][]string{
		{"rm", "-rf", "/"},
		{"/usr/bin/git", "status"},
		{"bash", "-c", "id"},
		{"git", "status", "|"},
		{"git", "a\nb"},
	} {
		if err := validateArgv(argv, allowed); err == nil {
			t.Fatalf("%v should be rejected", argv)
		}
	}
}

func TestWithinAndSecrets(t *testing.T) {
	if !within("/srv/app", "/srv/app") || !within("/srv/app", "/srv/app/src") {
		t.Fatal("inside paths should be accepted")
	}
	for _, path := range []string{"/srv", "/srv/app2", "/etc/passwd"} {
		if within("/srv/app", path) {
			t.Fatalf("%s should be outside the workspace", path)
		}
	}
	for _, name := range []string{".env", ".env.local", "id_ed25519", "deploy.pem"} {
		if !isSecretFile(name) {
			t.Fatalf("%s should be a secret", name)
		}
	}
	for _, name := range []string{".env.example", "README.md", "main.go"} {
		if isSecretFile(name) {
			t.Fatalf("%s should not be a secret", name)
		}
	}
}

func TestConnectionValidation(t *testing.T) {
	ok := connection{
		host: "deploy.example.com", port: 22, user: "rig",
		workspace: "/srv/app", timeout: defaultLimit,
	}
	if err := ok.validate(); err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*connection){
		"host":      func(c *connection) { c.host = "user@host" },
		"option":    func(c *connection) { c.host = "-oProxyCommand=x" },
		"port":      func(c *connection) { c.port = 0 },
		"user":      func(c *connection) { c.user = "rig;rm" },
		"workspace": func(c *connection) { c.workspace = "relative" },
		"newline":   func(c *connection) { c.workspace = "/srv\nProxyCommand=x" },
	} {
		broken := ok
		mutate(&broken)
		if err := broken.validate(); err == nil {
			t.Fatalf("%s should be rejected", name)
		}
	}
}

func TestUsageMentionsKnownHosts(t *testing.T) {
	var out strings.Builder
	usage(&out)
	if !strings.Contains(out.String(), "known_hosts") {
		t.Fatal("usage should explain host key verification")
	}
	if !strings.Contains(out.String(), "rig-ssh check") {
		t.Fatal("usage should list the session check command")
	}
}

func TestCheckRejectsStrayArguments(t *testing.T) {
	var out, errOut strings.Builder
	if code := run([]string{"check", "extra"}, strings.NewReader(""), &out, &errOut); code == 0 {
		t.Fatal("check should reject positional arguments")
	}
}

func TestParseHostnameExpandsAlias(t *testing.T) {
	output := "user admin\nhostname 203.0.113.10\nport 22\n"
	if got := parseHostname(output, "vps"); got != "203.0.113.10" {
		t.Fatalf("parseHostname = %q", got)
	}
	if got := parseHostname("hostname not-an-option\n", "vps"); got != "not-an-option" {
		t.Fatalf("parseHostname = %q", got)
	}
	if got := parseHostname("port 22\n", "vps"); got != "vps" {
		t.Fatalf("fallback = %q", got)
	}
	if got := parseHostname("", "vps"); got != "vps" {
		t.Fatalf("empty fallback = %q", got)
	}
}

func TestResolveHostnameLeavesAddresses(t *testing.T) {
	for _, host := range []string{"", "203.0.113.10", "2001:db8::1"} {
		if got := resolveHostname(host); got != host {
			t.Fatalf("resolveHostname(%q) = %q", host, got)
		}
	}
}
