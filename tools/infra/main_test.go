package infra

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

func writeFixture(t *testing.T, root, name, content string) {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseSocketAddress(t *testing.T) {
	address, port, err := parseSocketAddress("0100007F:1F90")
	if err != nil {
		t.Fatal(err)
	}
	if address != "127.0.0.1" || port != 8080 {
		t.Fatalf("got %s:%d", address, port)
	}

	address, port, err = parseSocketAddress("00000000000000000000000000000000:0016")
	if err != nil {
		t.Fatal(err)
	}
	if address != "0000:0000:0000:0000:0000:0000:0000:0000" || port != 22 {
		t.Fatalf("got %s:%d", address, port)
	}

	if _, _, err := parseSocketAddress("nonsense"); err == nil {
		t.Fatal("expected an error for a missing port")
	}
}

func TestReadMemory(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "meminfo", `MemTotal:       1000000 kB
MemFree:         100000 kB
MemAvailable:    400000 kB
Buffers:          20000 kB
Cached:          200000 kB
SwapTotal:       500000 kB
SwapFree:        300000 kB
`)

	mem, err := readMemory(proc)
	if err != nil {
		t.Fatal(err)
	}
	if mem.TotalBytes != 1_024_000_000 {
		t.Fatalf("total = %d", mem.TotalBytes)
	}
	if mem.UsedBytes != 614_400_000 || mem.UsedPercent != 60 {
		t.Fatalf("used = %d %.2f", mem.UsedBytes, mem.UsedPercent)
	}
	if mem.SwapUsedBytes != 204_800_000 {
		t.Fatalf("swap = %d", mem.SwapUsedBytes)
	}
}

func TestReadPortsResolvesOwner(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "net/tcp", `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0 0 10 0
   1: 0100007F:0035 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 777 1 0 0 10 0
`)
	writeFixture(t, proc, "4242/comm", "node\n")
	writeFixture(t, proc, "4242/status", "Name:\tnode\nUid:\t1000\t1000\t1000\t1000\n")
	if err := os.MkdirAll(filepath.Join(proc, "4242", "fd"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("socket:[12345]", filepath.Join(proc, "4242", "fd", "3")); err != nil {
		t.Fatal(err)
	}

	result, err := readPorts(proc, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Ports) != 2 {
		t.Fatalf("ports = %d", len(result.Ports))
	}
	if result.Ports[1].Port != 8080 || result.Ports[1].Process != "node" ||
		result.Ports[1].PID != 4242 || result.Ports[1].User != "1000" {
		t.Fatalf("owner was not resolved: %+v", result.Ports[1])
	}
	if result.Ports[0].Process != "" {
		t.Fatalf("port without an owner got a process: %+v", result.Ports[0])
	}
}

func TestReadPortsTruncates(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "net/tcp", `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0 0 10 0
   1: 00000000:0017 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2 1 0 0 10 0
`)
	result, err := readPorts(proc, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Ports) != 1 || !result.Truncated {
		t.Fatalf("expected one truncated port, got %+v", result)
	}
}

func TestReadRoutes(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "net/route", `Iface	Destination	Gateway 	Flags	RefCnt	Use	Metric	Mask		MTU	Window	IRTT
eth0	00000000	0102A8C0	0003	0	0	100	00000000	0	0	0
eth0	0002A8C0	00000000	0001	0	0	0	00FFFFFF	0	0	0
`)
	routes := readRoutes(proc)
	if len(routes) != 2 {
		t.Fatalf("routes = %d", len(routes))
	}
	if !routes[0].Default || routes[0].Gateway != "192.168.2.1" {
		t.Fatalf("default route: %+v", routes[0])
	}
	if routes[1].Destination != "192.168.2.0" || routes[1].Gateway != "" {
		t.Fatalf("subnet route: %+v", routes[1])
	}
}

func TestIsRealFilesystem(t *testing.T) {
	cases := []struct {
		device, filesystem, mount string
		want                      bool
	}{
		{"/dev/sda1", "ext4", "/", true},
		{"overlay", "overlay", "/", true},
		{"overlay", "overlay", "/var/lib/docker/overlay2/x", false},
		{"proc", "proc", "/proc", false},
		{"tmpfs", "tmpfs", "/run", false},
		{"server:/export", "nfs4", "/mnt/data", true},
	}
	for _, test := range cases {
		if got := isRealFilesystem(test.device, test.filesystem, test.mount); got != test.want {
			t.Errorf("isRealFilesystem(%q, %q, %q) = %v", test.device, test.filesystem, test.mount, got)
		}
	}
}

func TestParseServices(t *testing.T) {
	output := []byte(`ssh.service loaded active running OpenBSD Secure Shell server
cron.service loaded active running Regular background program processing daemon
old.service loaded inactive dead Old unit that is gone
`)
	units := parseServices(output, 10)
	if len(units) != 3 {
		t.Fatalf("units = %d", len(units))
	}
	if units[0].Unit != "ssh.service" || units[0].Active != "active" ||
		units[0].Description != "OpenBSD Secure Shell server" {
		t.Fatalf("unit: %+v", units[0])
	}
}

func TestOverviewOnThisHost(t *testing.T) {
	out, stderr, code := runTool(t, "overview")
	if code != 0 {
		t.Skipf("overview is unavailable here: %s", stderr)
	}
	var result overviewResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.CPUs == 0 || result.Memory.TotalBytes == 0 || result.Kernel == "" {
		t.Fatalf("overview is missing basics: %+v", result)
	}
	if !strings.Contains(result.Arch, "64") && result.Arch == "" {
		t.Fatalf("arch is empty: %+v", result)
	}
}
