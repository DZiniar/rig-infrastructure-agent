// Package infra implements read-only host inventory.
//
// Every command prints one JSON object and changes nothing. The tool reads
// /proc and /sys directly, so it does not need a shell, a daemon or root; when
// a fact is unavailable (for example a process owned by another user) the
// command simply omits it instead of failing the whole report.
//
// It is deliberately narrow: there is no arbitrary file access, no command
// runner and no write path. The agent binds it only when the project's
// `.rig/permissions.json` turns the `infra` block on.
package infra

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	version     = "0.1.0"
	maxDisks    = 64
	maxRoutes   = 64
	maxAddrs    = 32
	maxPorts    = 500
	maxProcs    = 500
	maxServices = 500
	cpuSample   = 250 * time.Millisecond
)

// pageSize and clockTicks match Linux: stat reports RSS in pages and CPU time
// in USER_HZ ticks. Both are constants on the platforms Rig targets.
var clockTicks = 100.0

type memorySummary struct {
	TotalBytes     uint64  `json:"totalBytes"`
	AvailableBytes uint64  `json:"availableBytes"`
	UsedBytes      uint64  `json:"usedBytes"`
	UsedPercent    float64 `json:"usedPercent"`
	SwapTotalBytes uint64  `json:"swapTotalBytes"`
	SwapUsedBytes  uint64  `json:"swapUsedBytes"`
}

type loadSummary struct {
	One     float64 `json:"one"`
	Five    float64 `json:"five"`
	Fifteen float64 `json:"fifteen"`
}

type overviewResult struct {
	Hostname       string        `json:"hostname"`
	OS             string        `json:"os,omitempty"`
	Kernel         string        `json:"kernel"`
	Arch           string        `json:"arch"`
	Containerized  bool          `json:"containerized"`
	UptimeSeconds  float64       `json:"uptimeSeconds"`
	BootedAt       string        `json:"bootedAt,omitempty"`
	CPUs           int           `json:"cpus"`
	CPUModel       string        `json:"cpuModel,omitempty"`
	Load           loadSummary   `json:"load"`
	Memory         memorySummary `json:"memory"`
	FilesystemRoot diskUsage     `json:"filesystemRoot"`
	DiskTotalBytes uint64        `json:"diskTotalBytes"`
	DiskFreeBytes  uint64        `json:"diskFreeBytes"`
}

type cpuUsage struct {
	TotalPercent float64   `json:"totalPercent"`
	UserPercent  float64   `json:"userPercent"`
	SystemPct    float64   `json:"systemPercent"`
	WaitPercent  float64   `json:"waitPercent"`
	IdlePercent  float64   `json:"idlePercent"`
	PerCorePct   []float64 `json:"perCorePercent"`
	SampleMs     int64     `json:"sampleMs"`
}

type diskUsage struct {
	Device      string  `json:"device"`
	Mount       string  `json:"mount"`
	Filesystem  string  `json:"filesystem"`
	TotalBytes  uint64  `json:"totalBytes"`
	UsedBytes   uint64  `json:"usedBytes"`
	FreeBytes   uint64  `json:"freeBytes"`
	UsedPercent float64 `json:"usedPercent"`
}

type resourcesResult struct {
	Hostname string        `json:"hostname"`
	CPU      cpuUsage      `json:"cpu"`
	Memory   memorySummary `json:"memory"`
	Uptime   float64       `json:"uptimeSeconds"`
	Load     loadSummary   `json:"load"`
	Disks    []diskUsage   `json:"disks"`
	Warnings []string      `json:"warnings,omitempty"`
}

type interfaceAddr struct {
	Family  string `json:"family"`
	Address string `json:"address"`
}

type networkInterface struct {
	Name       string          `json:"name"`
	Index      int             `json:"index"`
	MTU        int             `json:"mtu"`
	Flags      string          `json:"flags"`
	Up         bool            `json:"up"`
	Loopback   bool            `json:"loopback"`
	Mac        string          `json:"mac,omitempty"`
	Addresses  []interfaceAddr `json:"addresses"`
	BytesSent  uint64          `json:"bytesSent,omitempty"`
	BytesRecv  uint64          `json:"bytesRecv,omitempty"`
	PacketsIn  uint64          `json:"packetsIn,omitempty"`
	PacketsOut uint64          `json:"packetsOut,omitempty"`
}

type routeEntry struct {
	Interface   string `json:"interface"`
	Destination string `json:"destination"`
	Gateway     string `json:"gateway,omitempty"`
	Metric      int    `json:"metric"`
	Default     bool   `json:"default"`
}

type networkResult struct {
	Hostname   string             `json:"hostname"`
	Interfaces []networkInterface `json:"interfaces"`
	Routes     []routeEntry       `json:"routes"`
	DNS        []string           `json:"dns,omitempty"`
}

type listeningPort struct {
	Protocol string `json:"protocol"`
	Address  string `json:"address"`
	Port     int    `json:"port"`
	State    string `json:"state"`
	Inode    uint64 `json:"inode,omitempty"`
	PID      int    `json:"pid,omitempty"`
	Process  string `json:"process,omitempty"`
	User     string `json:"user,omitempty"`
}

type portsResult struct {
	Ports     []listeningPort `json:"ports"`
	Truncated bool            `json:"truncated"`
}

type processInfo struct {
	PID        int     `json:"pid"`
	PPID       int     `json:"ppid"`
	User       string  `json:"user,omitempty"`
	Name       string  `json:"name"`
	State      string  `json:"state"`
	CPUPercent float64 `json:"cpuPercent"`
	CPUSeconds float64 `json:"cpuSeconds"`
	RSSBytes   uint64  `json:"rssBytes"`
	VSZBytes   uint64  `json:"vszBytes"`
	Threads    int     `json:"threads"`
	StartedAt  string  `json:"startedAt,omitempty"`
	Command    string  `json:"command,omitempty"`
}

type processesResult struct {
	Processes []processInfo `json:"processes"`
	Total     int           `json:"total"`
	Sort      string        `json:"sort"`
}

type serviceEntry struct {
	Unit        string `json:"unit"`
	Load        string `json:"load"`
	Active      string `json:"active"`
	Sub         string `json:"sub"`
	Description string `json:"description"`
}

type servicesResult struct {
	Units []serviceEntry `json:"units"`
	User  bool           `json:"user"`
	Total int            `json:"total"`
}

// Overview reports hostname, OS, CPU, load and memory.
func Overview(args []string, stdout, stderr io.Writer) int {
	return runOverview(args, stdout, stderr)
}

// Resources reports live CPU, memory and disk usage.
func Resources(args []string, stdout, stderr io.Writer) int {
	return runResources(args, stdout, stderr)
}

// Network reports interfaces, addresses, routes and DNS.
func Network(args []string, stdout, stderr io.Writer) int {
	return runNetwork(args, stdout, stderr)
}

// Ports reports listening sockets.
func Ports(args []string, stdout, stderr io.Writer) int {
	return runPorts(args, stdout, stderr)
}

// Processes reports the top processes.
func Processes(args []string, stdout, stderr io.Writer) int {
	return runProcesses(args, stdout, stderr)
}

// Services reports systemd units.
func Services(args []string, stdout, stderr io.Writer) int {
	return runServices(args, stdout, stderr)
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
		fmt.Fprintln(stdout, "rig-infra", version)
		return 0
	case "overview":
		return runOverview(args[1:], stdout, stderr)
	case "resources":
		return runResources(args[1:], stdout, stderr)
	case "network":
		return runNetwork(args[1:], stdout, stderr)
	case "ports":
		return runPorts(args[1:], stdout, stderr)
	case "processes":
		return runProcesses(args[1:], stdout, stderr)
	case "services":
		return runServices(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "rig-infra: unknown command %q\n\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `rig-infra — read-only facts about the local host.

Usage:
  rig-infra overview   [--proc DIR]
  rig-infra resources  [--proc DIR]
  rig-infra network    [--proc DIR] [--sys DIR]
  rig-infra ports      [--proc DIR] [--max N]
  rig-infra processes  [--proc DIR] [--limit N] [--sort rss|cpu]
  rig-infra services   [--user] [--all]

Every command prints one JSON object. The tool never changes the host, never
opens a shell and never accepts a path to read. --proc exists for tests and
defaults to /proc.
`)
}

func runOverview(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("overview", flag.ContinueOnError)
	flags.SetOutput(stderr)
	proc := flags.String("proc", "/proc", "proc filesystem")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("overview takes no arguments"))
	}

	hostname, _ := os.Hostname()
	osName := readOSName()
	kernel, arch := uname()
	uptime, _ := readUptime(*proc)
	mem, _ := readMemory(*proc)
	cpus, model := readCPUInfo(*proc)
	load, _ := readLoad(*proc)
	rootDisk, diskTotal, diskFree := rootDiskUsage()

	result := overviewResult{
		Hostname:       hostname,
		OS:             osName,
		Kernel:         kernel,
		Arch:           arch,
		Containerized:  isContainerized(*proc),
		UptimeSeconds:  round2(uptime),
		CPUs:           cpus,
		CPUModel:       model,
		Load:           load,
		Memory:         mem,
		FilesystemRoot: rootDisk,
		DiskTotalBytes: diskTotal,
		DiskFreeBytes:  diskFree,
	}
	if uptime > 0 {
		result.BootedAt = time.Now().Add(-time.Duration(uptime * float64(time.Second))).
			UTC().Format(time.RFC3339)
	}
	return writeJSON(stdout, stderr, result)
}

func runResources(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("resources", flag.ContinueOnError)
	flags.SetOutput(stderr)
	proc := flags.String("proc", "/proc", "proc filesystem")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("resources takes no arguments"))
	}

	first, err := readCPUSample(*proc)
	if err != nil {
		return fail(stderr, err)
	}
	time.Sleep(cpuSample)
	second, err := readCPUSample(*proc)
	if err != nil {
		return fail(stderr, err)
	}

	mem, err := readMemory(*proc)
	if err != nil {
		return fail(stderr, err)
	}
	uptime, _ := readUptime(*proc)
	load, _ := readLoad(*proc)
	disks, warnings := readDisks(*proc)

	hostname, _ := os.Hostname()
	result := resourcesResult{
		Hostname: hostname,
		CPU:      cpuUsageFromSamples(first, second),
		Memory:   mem,
		Uptime:   round2(uptime),
		Load:     load,
		Disks:    disks,
		Warnings: warnings,
	}
	return writeJSON(stdout, stderr, result)
}

func runNetwork(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("network", flag.ContinueOnError)
	flags.SetOutput(stderr)
	proc := flags.String("proc", "/proc", "proc filesystem")
	sys := flags.String("sys", "/sys", "sys filesystem")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("network takes no arguments"))
	}

	hostname, _ := os.Hostname()
	interfaces, err := readInterfaces(*proc, *sys)
	if err != nil {
		return fail(stderr, err)
	}
	routes := readRoutes(*proc)
	result := networkResult{
		Hostname:   hostname,
		Interfaces: interfaces,
		Routes:     routes,
		DNS:        readDNS(),
	}
	return writeJSON(stdout, stderr, result)
}

func runPorts(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("ports", flag.ContinueOnError)
	flags.SetOutput(stderr)
	proc := flags.String("proc", "/proc", "proc filesystem")
	max := flags.Int("max", 200, "maximum ports, 1-500")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("ports takes no arguments"))
	}
	if *max < 1 {
		*max = 1
	}
	if *max > maxPorts {
		*max = maxPorts
	}

	result, err := readPorts(*proc, *max)
	if err != nil {
		return fail(stderr, err)
	}
	return writeJSON(stdout, stderr, result)
}

func runProcesses(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("processes", flag.ContinueOnError)
	flags.SetOutput(stderr)
	proc := flags.String("proc", "/proc", "proc filesystem")
	limit := flags.Int("limit", 15, "maximum processes, 1-100")
	sortBy := flags.String("sort", "rss", "sort by rss or cpu")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("processes takes no arguments"))
	}
	if *limit < 1 {
		*limit = 1
	}
	if *limit > 100 {
		*limit = 100
	}
	if *sortBy != "rss" && *sortBy != "cpu" {
		return fail(stderr, errors.New("--sort must be rss or cpu"))
	}

	result, err := readProcesses(*proc, *limit, *sortBy)
	if err != nil {
		return fail(stderr, err)
	}
	return writeJSON(stdout, stderr, result)
}

func runServices(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("services", flag.ContinueOnError)
	flags.SetOutput(stderr)
	user := flags.Bool("user", false, "list the user manager instead of the system manager")
	all := flags.Bool("all", true, "include inactive units")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("services takes no arguments"))
	}

	result, err := readServices(*user, *all)
	if err != nil {
		return fail(stderr, err)
	}
	return writeJSON(stdout, stderr, result)
}

func readServices(user, all bool) (servicesResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	args := []string{"list-units", "--type=service", "--no-pager", "--plain", "--no-legend"}
	if all {
		args = append(args, "--all")
	}
	if user {
		args = append(args, "--user")
	}

	command := exec.CommandContext(ctx, "systemctl", args...)
	output, err := command.Output()
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return servicesResult{}, errors.New("systemctl is not installed; services need systemd")
		}
		if ctx.Err() != nil {
			return servicesResult{}, errors.New("systemctl list-units timed out")
		}
		return servicesResult{}, fmt.Errorf("systemctl list-units failed: %w", err)
	}

	units := parseServices(output, maxServices)
	return servicesResult{Units: units, User: user, Total: len(units)}, nil
}

func parseServices(output []byte, max int) []serviceEntry {
	scanner := bufio.NewScanner(bytes.NewReader(output))
	scanner.Buffer(make([]byte, 64*1024), 1<<20)
	units := make([]serviceEntry, 0, 64)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		// systemctl prints: UNIT LOAD ACTIVE SUB DESCRIPTION...
		units = append(units, serviceEntry{
			Unit:        fields[0],
			Load:        fields[1],
			Active:      fields[2],
			Sub:         fields[3],
			Description: strings.Join(fields[4:], " "),
		})
		if len(units) >= max {
			break
		}
	}
	return units
}

func readOSName() string {
	data, err := os.ReadFile("/etc/os-release")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "PRETTY_NAME=") {
			return strings.Trim(strings.TrimPrefix(line, "PRETTY_NAME="), `"`)
		}
	}
	return ""
}

func uname() (kernel, arch string) {
	var info syscall.Utsname
	if err := syscall.Uname(&info); err != nil {
		return "", ""
	}
	return charsToString(info.Release[:]), charsToString(info.Machine[:])
}

func charsToString(chars []int8) string {
	var builder strings.Builder
	for _, char := range chars {
		if char == 0 {
			break
		}
		builder.WriteByte(byte(char))
	}
	return builder.String()
}

func isContainerized(proc string) bool {
	if _, err := os.Stat("/.dockerenv"); err == nil {
		return true
	}
	if _, err := os.Stat("/run/.containerenv"); err == nil {
		return true
	}
	data, err := os.ReadFile(filepath.Join(proc, "1", "cgroup"))
	if err != nil {
		return false
	}
	text := string(data)
	for _, marker := range []string{"docker", "kubepods", "containerd", "lxc", "podman"} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func readUptime(proc string) (float64, error) {
	data, err := os.ReadFile(filepath.Join(proc, "uptime"))
	if err != nil {
		return 0, err
	}
	fields := strings.Fields(string(data))
	if len(fields) < 1 {
		return 0, errors.New("unexpected uptime format")
	}
	value, err := strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return 0, err
	}
	return value, nil
}

func readLoad(proc string) (loadSummary, error) {
	data, err := os.ReadFile(filepath.Join(proc, "loadavg"))
	if err != nil {
		return loadSummary{}, err
	}
	fields := strings.Fields(string(data))
	if len(fields) < 3 {
		return loadSummary{}, errors.New("unexpected loadavg format")
	}
	one, _ := strconv.ParseFloat(fields[0], 64)
	five, _ := strconv.ParseFloat(fields[1], 64)
	fifteen, _ := strconv.ParseFloat(fields[2], 64)
	return loadSummary{One: one, Five: five, Fifteen: fifteen}, nil
}

func readMemory(proc string) (memorySummary, error) {
	data, err := os.ReadFile(filepath.Join(proc, "meminfo"))
	if err != nil {
		return memorySummary{}, err
	}
	values := map[string]uint64{}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		key := strings.TrimSuffix(fields[0], ":")
		value, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
			continue
		}
		values[key] = value * 1024
	}
	mem := memorySummary{
		TotalBytes:     values["MemTotal"],
		AvailableBytes: values["MemAvailable"],
		SwapTotalBytes: values["SwapTotal"],
	}
	if mem.AvailableBytes == 0 && mem.TotalBytes > 0 {
		mem.AvailableBytes = values["MemFree"] + values["Buffers"] + values["Cached"]
	}
	if mem.TotalBytes > 0 {
		mem.UsedBytes = mem.TotalBytes - mem.AvailableBytes
		mem.UsedPercent = percent(mem.UsedBytes, mem.TotalBytes)
	}
	if mem.SwapTotalBytes > 0 {
		mem.SwapUsedBytes = mem.SwapTotalBytes - values["SwapFree"]
	}
	return mem, nil
}

func readCPUInfo(proc string) (int, string) {
	data, err := os.ReadFile(filepath.Join(proc, "cpuinfo"))
	if err != nil {
		return 0, ""
	}
	count := 0
	model := ""
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "processor") {
			count++
		}
		if model == "" {
			fields := strings.SplitN(line, ":", 2)
			if len(fields) == 2 {
				key := strings.TrimSpace(fields[0])
				if key == "model name" || key == "Model" {
					model = strings.TrimSpace(fields[1])
				}
			}
		}
	}
	if count == 0 {
		count = runtime.NumCPU()
	}
	return count, model
}

func rootDiskUsage() (diskUsage, uint64, uint64) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs("/", &stat); err != nil {
		return diskUsage{}, 0, 0
	}
	total := stat.Blocks * uint64(stat.Bsize)
	free := stat.Bavail * uint64(stat.Bsize)
	used := total - stat.Bfree*uint64(stat.Bsize)
	disk := diskUsage{
		Device:      "/",
		Mount:       "/",
		Filesystem:  "root",
		TotalBytes:  total,
		UsedBytes:   used,
		FreeBytes:   free,
		UsedPercent: percent(used, total),
	}
	return disk, total, free
}

type cpuTimes struct {
	total  uint64
	user   uint64
	system uint64
	idle   uint64
	wait   uint64
	perCPU []cpuLine
}

type cpuLine struct {
	user, nice, system, idle, iowait, irq, softirq, steal uint64
}

func (line cpuLine) total() uint64 {
	return line.user + line.nice + line.system + line.idle + line.iowait +
		line.irq + line.softirq + line.steal
}

func readCPUSample(proc string) (cpuTimes, error) {
	data, err := os.ReadFile(filepath.Join(proc, "stat"))
	if err != nil {
		return cpuTimes{}, err
	}
	sample := cpuTimes{}
	for _, line := range strings.Split(string(data), "\n") {
		if !strings.HasPrefix(line, "cpu") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 8 {
			continue
		}
		values := make([]uint64, 8)
		for i := 0; i < 8; i++ {
			value, _ := strconv.ParseUint(fields[i+1], 10, 64)
			values[i] = value
		}
		entry := cpuLine{
			user: values[0], nice: values[1], system: values[2],
			idle: values[3], iowait: values[4], irq: values[5],
			softirq: values[6], steal: values[7],
		}
		if fields[0] == "cpu" {
			sample.user = entry.user + entry.nice
			sample.system = entry.system + entry.irq + entry.softirq
			sample.idle = entry.idle
			sample.wait = entry.iowait
			sample.total = entry.total()
		} else {
			sample.perCPU = append(sample.perCPU, entry)
		}
	}
	if sample.total == 0 {
		return cpuTimes{}, errors.New("no cpu lines in /proc/stat")
	}
	return sample, nil
}

func cpuUsageFromSamples(first, second cpuTimes) cpuUsage {
	delta := second.total - first.total
	result := cpuUsage{SampleMs: cpuSample.Milliseconds()}
	if delta == 0 {
		return result
	}
	ratio := func(a, b uint64) float64 {
		if b <= a {
			return 0
		}
		return float64(b-a) / float64(delta) * 100
	}
	result.TotalPercent = percent(delta-(second.idle-first.idle), delta)
	result.UserPercent = ratio(first.user, second.user)
	result.SystemPct = ratio(first.system, second.system)
	result.WaitPercent = ratio(first.wait, second.wait)
	result.IdlePercent = ratio(first.idle, second.idle)

	count := min(len(first.perCPU), len(second.perCPU))
	result.PerCorePct = make([]float64, 0, count)
	for i := 0; i < count; i++ {
		total := second.perCPU[i].total() - first.perCPU[i].total()
		idle := second.perCPU[i].idle - first.perCPU[i].idle
		result.PerCorePct = append(result.PerCorePct, round2(percent(total-idle, total)))
	}
	result.TotalPercent = round2(result.TotalPercent)
	result.UserPercent = round2(result.UserPercent)
	result.SystemPct = round2(result.SystemPct)
	result.WaitPercent = round2(result.WaitPercent)
	result.IdlePercent = round2(result.IdlePercent)
	return result
}

func readDisks(proc string) ([]diskUsage, []string) {
	data, err := os.ReadFile(filepath.Join(proc, "mounts"))
	if err != nil {
		return []diskUsage{}, []string{"could not read mounts: " + err.Error()}
	}
	seen := map[string]bool{}
	disks := make([]diskUsage, 0, 8)
	warnings := []string{}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 {
			continue
		}
		device, mount, filesystem := fields[0], unescapeMount(fields[1]), fields[2]
		if !isRealFilesystem(device, filesystem, mount) {
			continue
		}
		if seen[device] {
			continue
		}
		seen[device] = true
		var stat syscall.Statfs_t
		if err := syscall.Statfs(mount, &stat); err != nil {
			warnings = append(warnings, fmt.Sprintf("could not stat %s: %v", mount, err))
			continue
		}
		total := stat.Blocks * uint64(stat.Bsize)
		free := stat.Bavail * uint64(stat.Bsize)
		used := total - stat.Bfree*uint64(stat.Bsize)
		disks = append(disks, diskUsage{
			Device:      device,
			Mount:       mount,
			Filesystem:  filesystem,
			TotalBytes:  total,
			UsedBytes:   used,
			FreeBytes:   free,
			UsedPercent: percent(used, total),
		})
		if len(disks) >= maxDisks {
			break
		}
	}
	sort.SliceStable(disks, func(i, j int) bool {
		return disks[i].TotalBytes > disks[j].TotalBytes
	})
	return disks, warnings
}

func unescapeMount(value string) string {
	return strings.NewReplacer(`\040`, " ", `\011`, "\t", `\134`, `\`).Replace(value)
}

func isRealFilesystem(device, filesystem, mount string) bool {
	switch filesystem {
	case "proc", "sysfs", "devtmpfs", "devpts", "cgroup", "cgroup2", "tmpfs",
		"ramfs", "squashfs", "mqueue", "debugfs", "tracefs",
		"securityfs", "pstore", "bpf", "autofs", "fusectl", "configfs",
		"hugetlbfs", "binfmt_misc", "nsfs", "rpc_pipefs", "efivarfs":
		return false
	case "overlay":
		// In a container the root filesystem is overlay; other overlay mounts
		// are build layers or snapshots and would only add noise.
		return mount == "/"
	}
	if strings.HasPrefix(mount, "/snap/") || strings.HasPrefix(mount, "/run/") {
		return false
	}
	if strings.HasPrefix(filesystem, "fuse.") {
		return false
	}
	return strings.HasPrefix(device, "/dev/") || strings.Contains(device, ":/")
}

func readInterfaces(proc, sys string) ([]networkInterface, error) {
	networks, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	result := make([]networkInterface, 0, len(networks))
	for _, link := range networks {
		item := networkInterface{
			Name:      link.Name,
			Index:     link.Index,
			MTU:       link.MTU,
			Flags:     link.Flags.String(),
			Up:        link.Flags&net.FlagUp != 0,
			Loopback:  link.Flags&net.FlagLoopback != 0,
			Mac:       link.HardwareAddr.String(),
			Addresses: []interfaceAddr{},
		}
		addrs, _ := link.Addrs()
		for _, addr := range addrs {
			item.Addresses = append(item.Addresses, interfaceAddr{
				Family:  familyOf(addr),
				Address: addr.String(),
			})
			if len(item.Addresses) >= maxAddrs {
				break
			}
		}
		readInterfaceCounters(proc, sys, &item)
		result = append(result, item)
	}
	return result, nil
}

func familyOf(addr net.Addr) string {
	text := addr.String()
	if strings.Contains(text, ":") {
		return "ipv6"
	}
	return "ipv4"
}

func readInterfaceCounters(proc, sys string, item *networkInterface) {
	base := filepath.Join(sys, "class", "net", item.Name, "statistics")
	read := func(name string) uint64 {
		data, err := os.ReadFile(filepath.Join(base, name))
		if err != nil {
			// Some sandboxes only expose /proc; try the same counters there.
			data, err = os.ReadFile(filepath.Join(proc, "net", item.Name, "statistics", name))
			if err != nil {
				return 0
			}
		}
		value, _ := strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64)
		return value
	}
	item.BytesRecv = read("rx_bytes")
	item.BytesSent = read("tx_bytes")
	item.PacketsIn = read("rx_packets")
	item.PacketsOut = read("tx_packets")
}

func readRoutes(proc string) []routeEntry {
	data, err := os.ReadFile(filepath.Join(proc, "net", "route"))
	if err != nil {
		return []routeEntry{}
	}
	routes := make([]routeEntry, 0, 16)
	scanner := bufio.NewScanner(bytes.NewReader(data))
	first := true
	for scanner.Scan() {
		if first {
			first = false
			continue
		}
		fields := strings.Fields(scanner.Text())
		if len(fields) < 8 {
			continue
		}
		destination := hexIPv4(fields[1])
		gateway := hexIPv4(fields[2])
		metric, _ := strconv.Atoi(fields[6])
		entry := routeEntry{
			Interface:   fields[0],
			Destination: destination,
			Gateway:     gateway,
			Metric:      metric,
		}
		if destination == "0.0.0.0" && fields[7] == "00000000" {
			entry.Default = true
		}
		if gateway == "0.0.0.0" {
			entry.Gateway = ""
		}
		routes = append(routes, entry)
		if len(routes) >= maxRoutes {
			break
		}
	}
	return routes
}

func hexIPv4(value string) string {
	if len(value) != 8 {
		return ""
	}
	number, err := strconv.ParseUint(value, 16, 32)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%d.%d.%d.%d",
		byte(number), byte(number>>8), byte(number>>16), byte(number>>24))
}

func readDNS() []string {
	data, err := os.ReadFile("/etc/resolv.conf")
	if err != nil {
		return nil
	}
	servers := make([]string, 0, 4)
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && fields[0] == "nameserver" {
			servers = append(servers, fields[1])
			if len(servers) >= 5 {
				break
			}
		}
	}
	return servers
}

var tcpStates = map[string]string{
	"01": "ESTABLISHED", "02": "SYN_SENT", "03": "SYN_RECV",
	"04": "FIN_WAIT1", "05": "FIN_WAIT2", "06": "TIME_WAIT",
	"07": "CLOSE", "08": "CLOSE_WAIT", "09": "LAST_ACK",
	"0A": "LISTEN", "0B": "CLOSING", "0C": "NEW_SYN_RECV",
}

func readPorts(proc string, max int) (portsResult, error) {
	files := []struct {
		name     string
		protocol string
	}{
		{"tcp", "tcp"}, {"tcp6", "tcp6"}, {"udp", "udp"}, {"udp6", "udp6"},
	}
	ports := make([]listeningPort, 0, 32)
	readable := false
	for _, file := range files {
		data, err := os.ReadFile(filepath.Join(proc, "net", file.name))
		if err != nil {
			continue
		}
		readable = true
		scanner := bufio.NewScanner(bytes.NewReader(data))
		first := true
		for scanner.Scan() {
			if first {
				first = false
				continue
			}
			fields := strings.Fields(scanner.Text())
			if len(fields) < 10 {
				continue
			}
			address, port, err := parseSocketAddress(fields[1])
			if err != nil {
				continue
			}
			state := tcpStates[fields[3]]
			if file.protocol == "udp" || file.protocol == "udp6" {
				state = "LISTEN"
			}
			inode, _ := strconv.ParseUint(fields[9], 10, 64)
			ports = append(ports, listeningPort{
				Protocol: file.protocol,
				Address:  address,
				Port:     port,
				State:    state,
				Inode:    inode,
			})
		}
	}
	if !readable {
		return portsResult{}, errors.New("no socket tables in /proc/net")
	}

	owners := socketOwners(proc, ports)
	for index := range ports {
		if owner, ok := owners[ports[index].Inode]; ok {
			ports[index].PID = owner.pid
			ports[index].Process = owner.process
			ports[index].User = owner.user
		}
	}

	sort.SliceStable(ports, func(i, j int) bool {
		if (ports[i].State == "LISTEN") != (ports[j].State == "LISTEN") {
			return ports[i].State == "LISTEN"
		}
		if ports[i].Port != ports[j].Port {
			return ports[i].Port < ports[j].Port
		}
		return ports[i].Protocol < ports[j].Protocol
	})
	truncated := false
	if len(ports) > max {
		ports = ports[:max]
		truncated = true
	}
	return portsResult{Ports: ports, Truncated: truncated}, nil
}

type socketOwner struct {
	pid     int
	process string
	user    string
}

func socketOwners(proc string, ports []listeningPort) map[uint64]socketOwner {
	owners := map[uint64]socketOwner{}
	wanted := map[uint64]bool{}
	for _, port := range ports {
		if port.Inode > 0 && port.State == "LISTEN" {
			wanted[port.Inode] = true
		}
	}
	if len(wanted) == 0 {
		return owners
	}

	entries, err := os.ReadDir(proc)
	if err != nil {
		return owners
	}
	for _, entry := range entries {
		if len(owners) >= len(wanted) {
			break
		}
		if !entry.IsDir() || !isNumeric(entry.Name()) {
			continue
		}
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		fdDir := filepath.Join(proc, entry.Name(), "fd")
		fds, err := os.ReadDir(fdDir)
		if err != nil {
			continue
		}
		for _, fd := range fds {
			target, err := os.Readlink(filepath.Join(fdDir, fd.Name()))
			if err != nil {
				continue
			}
			inode, ok := socketInode(target)
			if !ok || !wanted[inode] || owners[inode].pid != 0 {
				continue
			}
			name, user := processIdentity(proc, entry.Name())
			owners[inode] = socketOwner{pid: pid, process: name, user: user}
			if len(owners) >= len(wanted) {
				break
			}
		}
	}
	return owners
}

func socketInode(target string) (uint64, bool) {
	if !strings.HasPrefix(target, "socket:[") || !strings.HasSuffix(target, "]") {
		return 0, false
	}
	inode, err := strconv.ParseUint(strings.TrimSuffix(strings.TrimPrefix(target, "socket:["), "]"), 10, 64)
	return inode, err == nil
}

func processIdentity(proc, pid string) (string, string) {
	name := ""
	user := ""
	if data, err := os.ReadFile(filepath.Join(proc, pid, "comm")); err == nil {
		name = strings.TrimSpace(string(data))
	}
	if data, err := os.ReadFile(filepath.Join(proc, pid, "status")); err == nil {
		user = parseStatusUser(string(data))
	}
	return name, user
}

func parseStatusUser(data string) string {
	for _, line := range strings.Split(data, "\n") {
		if strings.HasPrefix(line, "Uid:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				return fields[1]
			}
		}
	}
	return ""
}

func parseSocketAddress(value string) (string, int, error) {
	host, portHex, ok := strings.Cut(value, ":")
	if !ok {
		return "", 0, errors.New("bad socket address")
	}
	port, err := strconv.ParseUint(portHex, 16, 16)
	if err != nil {
		return "", 0, err
	}
	return decodeAddress(host), int(port), nil
}

func decodeAddress(hex string) string {
	if len(hex) == 8 {
		number, err := strconv.ParseUint(hex, 16, 32)
		if err != nil {
			return hex
		}
		return fmt.Sprintf("%d.%d.%d.%d",
			byte(number), byte(number>>8), byte(number>>16), byte(number>>24))
	}
	if len(hex) == 32 {
		parts := make([]string, 0, 8)
		for i := 0; i < 32; i += 4 {
			part, err := strconv.ParseUint(hex[i:i+4], 16, 16)
			if err != nil {
				return hex
			}
			parts = append(parts, fmt.Sprintf("%04x", part))
		}
		return strings.Join(parts, ":")
	}
	return hex
}

func readProcesses(proc string, limit int, sortBy string) (processesResult, error) {
	entries, err := os.ReadDir(proc)
	if err != nil {
		return processesResult{}, err
	}
	uptime, _ := readUptime(proc)
	processes := make([]processInfo, 0, 128)
	for _, entry := range entries {
		if len(processes) >= maxProcs {
			break
		}
		if !entry.IsDir() || !isNumeric(entry.Name()) {
			continue
		}
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		info, ok := readProcess(proc, pid, uptime)
		if !ok {
			continue
		}
		processes = append(processes, info)
	}

	sort.SliceStable(processes, func(i, j int) bool {
		if sortBy == "cpu" {
			return processes[i].CPUSeconds > processes[j].CPUSeconds
		}
		return processes[i].RSSBytes > processes[j].RSSBytes
	})
	total := len(processes)
	if len(processes) > limit {
		processes = processes[:limit]
	}
	return processesResult{Processes: processes, Total: total, Sort: sortBy}, nil
}

func readProcess(proc string, pid int, uptime float64) (processInfo, bool) {
	dir := filepath.Join(proc, strconv.Itoa(pid))
	statData, err := os.ReadFile(filepath.Join(dir, "stat"))
	if err != nil {
		return processInfo{}, false
	}
	stat := string(statData)
	open := strings.Index(stat, "(")
	close := strings.LastIndex(stat, ")")
	if open < 0 || close < open {
		return processInfo{}, false
	}
	name := stat[open+1 : close]
	fields := strings.Fields(stat[close+1:])
	if len(fields) < 22 {
		return processInfo{}, false
	}
	// fields[0] is state (field 3 of stat).
	ppid, _ := strconv.Atoi(fields[1])
	utime, _ := strconv.ParseUint(fields[11], 10, 64)
	stime, _ := strconv.ParseUint(fields[12], 10, 64)
	threads, _ := strconv.Atoi(fields[17])
	startTicks, _ := strconv.ParseUint(fields[19], 10, 64)
	rssPages, _ := strconv.ParseInt(fields[21], 10, 64)
	if rssPages < 0 {
		rssPages = 0
	}

	info := processInfo{
		PID:        pid,
		PPID:       ppid,
		Name:       name,
		State:      fields[0],
		CPUSeconds: round2(float64(utime+stime) / clockTicks),
		RSSBytes:   uint64(rssPages) * uint64(os.Getpagesize()),
		Threads:    threads,
	}
	if uptime > 0 && startTicks > 0 {
		elapsed := uptime - float64(startTicks)/clockTicks
		if elapsed > 0 {
			info.CPUPercent = round2(info.CPUSeconds / elapsed * 100)
		}
	}
	if data, err := os.ReadFile(filepath.Join(dir, "status")); err == nil {
		info.User = parseStatusUser(string(data))
		for _, line := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(line, "VmSize:") {
				fields := strings.Fields(line)
				if len(fields) >= 2 {
					value, _ := strconv.ParseUint(fields[1], 10, 64)
					info.VSZBytes = value * 1024
				}
			}
		}
	}
	if data, err := os.ReadFile(filepath.Join(dir, "cmdline")); err == nil {
		info.Command = clipCommand(strings.ReplaceAll(string(data), "\x00", " "))
	}
	if startTicks > 0 && uptime > 0 {
		started := time.Now().Add(-time.Duration((uptime - float64(startTicks)/clockTicks) * float64(time.Second)))
		info.StartedAt = started.UTC().Format(time.RFC3339)
	}
	return info, true
}

func clipCommand(command string) string {
	command = strings.TrimSpace(command)
	if len(command) > 300 {
		return command[:300] + "…"
	}
	return command
}

func isNumeric(value string) bool {
	if value == "" {
		return false
	}
	for _, char := range value {
		if char < '0' || char > '9' {
			return false
		}
	}
	return true
}

func percent(part, total uint64) float64 {
	if total == 0 {
		return 0
	}
	return round2(float64(part) / float64(total) * 100)
}

func round2(value float64) float64 {
	return float64(int(value*100+0.5)) / 100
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
	fmt.Fprintln(stderr, "rig-infra:", err)
	return 2
}
