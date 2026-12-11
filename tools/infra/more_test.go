package infra

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func processStat(utime, stime uint64, threads, rss int) string {
	fields := []string{
		"S", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10",
		"150", "50", "13", "14", "15", "16", "7", "18", "500", "20", "100",
	}
	fields[11] = itoa(utime)
	fields[12] = itoa(stime)
	fields[17] = itoa(uint64(threads))
	fields[21] = itoa(uint64(rss))
	return "1234 (my proc) " + strings.Join(fields, " ")
}

func itoa(value uint64) string {
	if value == 0 {
		return "0"
	}
	digits := []byte{}
	for value > 0 {
		digits = append([]byte{byte('0' + value%10)}, digits...)
		value /= 10
	}
	return string(digits)
}

func TestReadCPUInfo(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "cpuinfo", `processor	: 0
model name	: Test CPU 9000
processor	: 1
model name	: Test CPU 9000
`)
	count, model := readCPUInfo(proc)
	if count != 2 || model != "Test CPU 9000" {
		t.Fatalf("count=%d model=%q", count, model)
	}
	if count, model := readCPUInfo(filepath.Join(proc, "missing")); count != 0 || model != "" {
		t.Fatalf("missing cpuinfo: %d %q", count, model)
	}
}

func TestReadCPUSampleAndUsage(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "stat", `cpu  100 20 50 800 30 0 0 0 0 0
cpu0 50 10 25 400 15 0 0 0 0 0
cpu1 50 10 25 400 15 0 0 0 0 0
intr 0
`)
	first, err := readCPUSample(proc)
	if err != nil {
		t.Fatal(err)
	}
	if first.total != 1000 || first.user != 120 || first.idle != 800 || len(first.perCPU) != 2 {
		t.Fatalf("first sample: %+v", first)
	}

	writeFixture(t, proc, "stat", `cpu  200 20 100 1650 30 0 0 0 0 0
cpu0 100 10 50 825 15 0 0 0 0 0
cpu1 100 10 50 825 15 0 0 0 0 0
`)
	second, err := readCPUSample(proc)
	if err != nil {
		t.Fatal(err)
	}
	usage := cpuUsageFromSamples(first, second)
	if usage.TotalPercent != 15 || usage.IdlePercent != 85 ||
		usage.UserPercent != 10 || usage.SystemPct != 5 {
		t.Fatalf("usage: %+v", usage)
	}
	if len(usage.PerCorePct) != 2 || usage.PerCorePct[0] != 15 {
		t.Fatalf("per core: %+v", usage.PerCorePct)
	}
	if empty := cpuUsageFromSamples(first, first); empty.TotalPercent != 0 {
		t.Fatalf("zero delta: %+v", empty)
	}
}

func TestReadCPUSampleRejectsEmptyFile(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "stat", "intr 1\n")
	if _, err := readCPUSample(proc); err == nil {
		t.Fatal("expected an error without cpu lines")
	}
}

func TestHexAddressHelpers(t *testing.T) {
	cases := map[string]string{
		"0100007F": "127.0.0.1",
		"00000000": "0.0.0.0",
		"0102A8C0": "192.168.2.1",
		"nonsense": "",
	}
	for input, want := range cases {
		if got := hexIPv4(input); got != want {
			t.Errorf("hexIPv4(%q) = %q, want %q", input, got, want)
		}
	}
	if got := decodeAddress("0100007F"); got != "127.0.0.1" {
		t.Fatalf("decodeAddress ipv4 = %q", got)
	}
	got := decodeAddress("0000000000000000FFFF00000100007F")
	if got != "0000:0000:0000:0000:ffff:0000:0100:007f" {
		t.Fatalf("decodeAddress ipv6 = %q", got)
	}
	if got := decodeAddress("zz"); got != "zz" {
		t.Fatalf("invalid address changed: %q", got)
	}
}

func TestUnescapeMountAndRealFilesystem(t *testing.T) {
	if got := unescapeMount(`/mnt/my\040disk`); got != "/mnt/my disk" {
		t.Fatalf("space: %q", got)
	}
	if got := unescapeMount(`/mnt/a\011b\134c`); got != "/mnt/a\tb\\c" {
		t.Fatalf("escape: %q", got)
	}
}

func TestParseStatusUser(t *testing.T) {
	if got := parseStatusUser("Name:\tnode\nUid:\t1000\t1000\t1000\t1000\n"); got != "1000" {
		t.Fatalf("user = %q", got)
	}
	if got := parseStatusUser("Name:\tnode\n"); got != "" {
		t.Fatalf("missing uid = %q", got)
	}
}

func TestReadProcess(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "1234/stat", processStat(150, 50, 7, 100)+"\n")
	writeFixture(t, proc, "1234/status", "Name:\tmy proc\nUid:\t1000\t1000\t1000\t1000\nVmSize:\t2048 kB\n")
	writeFixture(t, proc, "1234/cmdline", "my\x00proc\x00--flag")

	info, ok := readProcess(proc, 1234, 1000)
	if !ok {
		t.Fatal("process was not read")
	}
	if info.PID != 1234 || info.PPID != 1 || info.Name != "my proc" || info.State != "S" {
		t.Fatalf("identity: %+v", info)
	}
	if info.CPUSeconds != 2 || info.Threads != 7 || info.User != "1000" {
		t.Fatalf("counters: %+v", info)
	}
	if info.RSSBytes != 100*uint64(os.Getpagesize()) || info.VSZBytes != 2048*1024 {
		t.Fatalf("memory: %+v", info)
	}
	if info.CPUPercent != 0.2 || info.Command != "my proc --flag" || info.StartedAt == "" {
		t.Fatalf("derived: %+v", info)
	}

	if _, ok := readProcess(proc, 999, 0); ok {
		t.Fatal("a missing process should not be returned")
	}
	writeFixture(t, proc, "9/stat", "garbage")
	if _, ok := readProcess(proc, 9, 0); ok {
		t.Fatal("a malformed stat should not be returned")
	}
}

func TestReadProcessesSortAndLimit(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "uptime", "1000.00 1.00 1.00\n")
	for pid, rss := range map[string]int{"1": 10, "2": 300, "4": 20} {
		writeFixture(t, proc, pid+"/stat", processStat(10, 10, 1, rss)+"\n")
	}
	if err := os.MkdirAll(filepath.Join(proc, "notapid"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(proc, "3"), 0o755); err != nil {
		t.Fatal(err)
	}

	result, err := readProcesses(proc, 2, "rss")
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 3 || len(result.Processes) != 2 || result.Sort != "rss" {
		t.Fatalf("result: %+v", result)
	}
	if result.Processes[0].PID != 2 || result.Processes[1].PID != 4 {
		t.Fatalf("rss order: %+v", result.Processes)
	}

	result, err = readProcesses(proc, 1, "cpu")
	if err != nil {
		t.Fatal(err)
	}
	if result.Sort != "cpu" || len(result.Processes) != 1 {
		t.Fatalf("cpu result: %+v", result)
	}
	if _, err := readProcesses(filepath.Join(proc, "missing"), 5, "rss"); err == nil {
		t.Fatal("missing proc should fail")
	}
}

func TestReadLoadUptimeAndMemoryFallback(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "uptime", "123.45 1.00 1.00\n")
	writeFixture(t, proc, "loadavg", "0.50 0.25 0.10 1/100 123\n")
	writeFixture(t, proc, "meminfo", `MemTotal:       1000000 kB
MemFree:         100000 kB
Buffers:          20000 kB
Cached:          200000 kB
SwapTotal:       500000 kB
SwapFree:        400000 kB
`)
	uptime, err := readUptime(proc)
	if err != nil || uptime != 123.45 {
		t.Fatalf("uptime = %v, %v", uptime, err)
	}
	load, err := readLoad(proc)
	if err != nil || load.One != 0.5 || load.Five != 0.25 || load.Fifteen != 0.1 {
		t.Fatalf("load = %+v, %v", load, err)
	}
	mem, err := readMemory(proc)
	if err != nil {
		t.Fatal(err)
	}
	if mem.AvailableBytes != 320_000*1024 || mem.UsedBytes != 680_000*1024 {
		t.Fatalf("fallback memory: %+v", mem)
	}
	if mem.SwapUsedBytes != 100_000*1024 {
		t.Fatalf("swap: %+v", mem)
	}

	writeFixture(t, proc, "uptime", "\n")
	if _, err := readUptime(proc); err == nil {
		t.Fatal("empty uptime should fail")
	}
	writeFixture(t, proc, "loadavg", "1.0 2.0\n")
	if _, err := readLoad(proc); err == nil {
		t.Fatal("short loadavg should fail")
	}
}

func TestSmallHelpers(t *testing.T) {
	if got := charsToString([]int8{'a', 'b', 0, 'c'}); got != "ab" {
		t.Fatalf("charsToString = %q", got)
	}
	if !isNumeric("123") || isNumeric("") || isNumeric("12a") || isNumeric("-1") {
		t.Fatal("isNumeric is wrong")
	}
	long := strings.Repeat("x", 301)
	if got := clipCommand("  " + long + "  "); !strings.HasSuffix(got, "…") || len([]rune(got)) != 301 {
		t.Fatalf("clipCommand length = %d", len([]rune(got)))
	}
	if clipCommand(" short ") != "short" {
		t.Fatal("short command was not trimmed")
	}
	if percent(1, 4) != 25 || percent(1, 0) != 0 {
		t.Fatalf("percent: %v %v", percent(1, 4), percent(1, 0))
	}
	if round2(1.006) != 1.01 || round2(2.344) != 2.34 {
		t.Fatalf("round2: %v %v", round2(1.006), round2(2.344))
	}
}

func TestCommandsRejectStrayArguments(t *testing.T) {
	for _, args := range [][]string{
		{"overview", "extra"},
		{"resources", "extra"},
		{"network", "extra"},
		{"ports", "extra"},
		{"processes", "extra"},
		{"services", "extra"},
		{"processes", "--sort", "pid"},
		{"unknown"},
	} {
		if _, stderr, code := runTool(t, args...); code != 2 || stderr == "" {
			t.Errorf("%v: code=%d stderr=%q", args, code, stderr)
		}
	}
}

func TestProcessesCommandWithFixtureProc(t *testing.T) {
	proc := t.TempDir()
	writeFixture(t, proc, "uptime", "1000.00 1.00 1.00\n")
	writeFixture(t, proc, "1/stat", processStat(10, 10, 1, 5)+"\n")
	out, stderr, code := runTool(t, "processes", "--proc", proc, "--limit", "1")
	if code != 0 {
		t.Fatalf("processes failed: %s", stderr)
	}
	var result processesResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Total != 1 || len(result.Processes) != 1 || result.Processes[0].PID != 1 {
		t.Fatalf("processes: %+v", result)
	}
}
