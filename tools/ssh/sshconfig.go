package main

import (
	"bufio"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// sshConfigPath is the per-user OpenSSH client config, the file that turns a
// short "Host vps" alias into a real address.
func sshConfigPath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".ssh", "config")
}

// resolveTarget expands one ssh_config Host alias into an address and port.
//
// Only HostName and Port are read: ProxyCommand, ProxyJump, IdentityFile,
// LocalCommand, Include and Match blocks are ignored, so a name from the config
// never adds a tunnel, a key or local execution. An explicit --port still wins,
// and an IP address or unknown name is returned unchanged.
func resolveTarget(host string, port int, portExplicit bool) (string, int) {
	if host == "" || net.ParseIP(host) != nil {
		return host, port
	}
	name, configuredPort, ok := lookupSSHConfig(sshConfigPath(), host)
	if !ok {
		return host, port
	}
	if name == "" {
		name = host
	}
	if configuredPort > 0 && !portExplicit {
		port = configuredPort
	}
	return name, port
}

// lookupSSHConfig returns the first block that matches alias, mirroring the
// "first obtained value wins" rule of ssh_config.
func lookupSSHConfig(file, alias string) (string, int, bool) {
	if file == "" {
		return "", 0, false
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return "", 0, false
	}
	for _, block := range parseSSHConfig(string(data)) {
		if matchSSHConfigHost(block.patterns, alias) {
			return block.hostname, block.port, true
		}
	}
	return "", 0, false
}

type sshConfigBlock struct {
	patterns []string
	hostname string
	port     int
}

// parseSSHConfig keeps the Host, HostName and Port keywords. Keys are
// case-insensitive and "Key=Value" is accepted next to "Key Value".
func parseSSHConfig(text string) []sshConfigBlock {
	var blocks []sshConfigBlock
	current := -1
	scanner := bufio.NewScanner(strings.NewReader(text))
	scanner.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for scanner.Scan() {
		line := strings.TrimSpace(stripSSHConfigComment(scanner.Text()))
		if line == "" {
			continue
		}
		if equals := strings.IndexByte(line, '='); equals > 0 &&
			!strings.ContainsAny(line[:equals], " \t") {
			line = line[:equals] + " " + line[equals+1:]
		}
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		key := strings.ToLower(fields[0])
		value := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line[len(fields[0]):]), "="))
		switch key {
		case "host":
			blocks = append(blocks, sshConfigBlock{patterns: strings.Fields(value)})
			current = len(blocks) - 1
		case "hostname":
			if current >= 0 && blocks[current].hostname == "" {
				blocks[current].hostname = value
			}
		case "port":
			if current >= 0 && blocks[current].port == 0 {
				if port, err := strconv.Atoi(value); err == nil && port > 0 && port < 65536 {
					blocks[current].port = port
				}
			}
		}
	}
	return blocks
}

// stripSSHConfigComment drops a "#" comment that starts a word, so a "#" inside
// a value is kept.
func stripSSHConfigComment(line string) string {
	for index := 0; index < len(line); index++ {
		if line[index] != '#' {
			continue
		}
		if index == 0 || line[index-1] == ' ' || line[index-1] == '\t' {
			return line[:index]
		}
	}
	return line
}

// matchSSHConfigHost applies the Host pattern list, including "!" negation.
func matchSSHConfigHost(patterns []string, alias string) bool {
	matched := false
	for _, pattern := range patterns {
		negated := strings.HasPrefix(pattern, "!")
		if negated {
			pattern = strings.TrimPrefix(pattern, "!")
		}
		if !globHostMatch(pattern, alias) {
			continue
		}
		if negated {
			return false
		}
		matched = true
	}
	return matched
}

func globHostMatch(pattern, alias string) bool {
	if pattern == "" {
		return false
	}
	ok, err := filepath.Match(strings.ToLower(pattern), strings.ToLower(alias))
	return err == nil && ok
}

// hostHint names the usual cause when a short name does not resolve: it is an
// ssh_config alias whose block has no HostName.
func hostHint(host string, err error) string {
	var dnsErr *net.DNSError
	if net.ParseIP(host) != nil || !errors.As(err, &dnsErr) || !dnsErr.IsNotFound {
		return ""
	}
	return fmt.Sprintf(
		" (no such host: if %q is an ssh_config alias, add its HostName or pass the address)",
		host,
	)
}
