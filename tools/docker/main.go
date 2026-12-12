// Package docker implements read-only Docker inspection.
//
// It talks to the Docker Engine HTTP API over the local socket (or DOCKER_HOST
// when it is a unix:// or tcp:// address) and only ever issues GET requests.
// There is no way to start, stop, remove or exec into a container, and the
// inspect projection deliberately drops Config.Env so secrets do not reach the
// model.
//
// Every command prints one JSON object. The agent binds the tool only when the
// project's `.rig/permissions.json` turns the `infra.docker` switch on.
package docker

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	golangssh "golang.org/x/crypto/ssh"
	golangagent "golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

const (
	version   = "0.1.0"
	maxLogs   = 512 * 1024
	maxBody   = 8 << 20
	apiTimout = 12 * time.Second
)

var containerRef = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
var projectName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
var sshUser = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$`)

type client struct {
	http  *http.Client
	base  string
	close func()
}

// Close tears down the transport, which kills an SSH proxy when one is used.
func (c *client) Close() {
	if c.close != nil {
		c.close()
	}
}

type containerPort struct {
	IP          string `json:"ip,omitempty"`
	PrivatePort int    `json:"privatePort"`
	PublicPort  int    `json:"publicPort,omitempty"`
	Type        string `json:"type"`
}

type containerSummary struct {
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Image          string          `json:"image"`
	State          string          `json:"state"`
	Status         string          `json:"status"`
	Health         string          `json:"health,omitempty"`
	Created        string          `json:"created"`
	ComposeProject string          `json:"composeProject,omitempty"`
	ComposeService string          `json:"composeService,omitempty"`
	Ports          []containerPort `json:"ports"`
}

type containersResult struct {
	Containers []containerSummary `json:"containers"`
	Total      int                `json:"total"`
	All        bool               `json:"all"`
	Project    string             `json:"project,omitempty"`
}

type inspectResult struct {
	ID           string                   `json:"id"`
	Name         string                   `json:"name"`
	Image        string                   `json:"image"`
	Created      string                   `json:"created"`
	Path         string                   `json:"path,omitempty"`
	Args         []string                 `json:"args,omitempty"`
	WorkingDir   string                   `json:"workingDir,omitempty"`
	State        stateResult              `json:"state"`
	Restart      restartPolicy            `json:"restart"`
	Platform     string                   `json:"platform,omitempty"`
	Mounts       []mountResult            `json:"mounts"`
	Networks     []networkResult          `json:"networks"`
	PortBindings map[string][]portBinding `json:"portBindings,omitempty"`
}

type stateResult struct {
	Status     string `json:"status"`
	Running    bool   `json:"running"`
	Paused     bool   `json:"paused"`
	Restarting bool   `json:"restarting"`
	OOMKilled  bool   `json:"oomKilled"`
	ExitCode   int    `json:"exitCode"`
	Error      string `json:"error,omitempty"`
	StartedAt  string `json:"startedAt,omitempty"`
	FinishedAt string `json:"finishedAt,omitempty"`
	Restarts   int    `json:"restartCount"`
	Health     string `json:"health,omitempty"`
}

type restartPolicy struct {
	Name              string `json:"name"`
	MaximumRetryCount int    `json:"maximumRetryCount"`
}

type mountResult struct {
	Type        string `json:"type"`
	Source      string `json:"source,omitempty"`
	Destination string `json:"destination"`
	ReadOnly    bool   `json:"readOnly"`
}

type networkResult struct {
	Name      string   `json:"name"`
	IPAddress string   `json:"ipAddress,omitempty"`
	NetworkID string   `json:"networkId,omitempty"`
	Aliases   []string `json:"aliases,omitempty"`
}

type portBinding struct {
	HostIP   string `json:"hostIp,omitempty"`
	HostPort string `json:"hostPort,omitempty"`
}

type logsResult struct {
	Container  string `json:"container"`
	Logs       string `json:"logs"`
	Lines      int    `json:"lines"`
	Truncated  bool   `json:"truncated"`
	Timestamps bool   `json:"timestamps"`
}

type statsResult struct {
	Container   string  `json:"container"`
	CPUPercent  float64 `json:"cpuPercent"`
	MemoryBytes uint64  `json:"memoryBytes"`
	MemoryLimit uint64  `json:"memoryLimit"`
	MemoryPct   float64 `json:"memoryPercent"`
	NetworkRx   uint64  `json:"networkRxBytes"`
	NetworkTx   uint64  `json:"networkTxBytes"`
	BlockRead   uint64  `json:"blockReadBytes"`
	BlockWrite  uint64  `json:"blockWriteBytes"`
	PIDs        uint64  `json:"pids"`
}

type imageSummary struct {
	ID         string   `json:"id"`
	RepoTags   []string `json:"repoTags"`
	Created    string   `json:"created"`
	Size       int64    `json:"size"`
	Containers int64    `json:"containers"`
}

type imagesResult struct {
	Images []imageSummary `json:"images"`
	Total  int            `json:"total"`
}

type networkSummary struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Driver     string   `json:"driver"`
	Scope      string   `json:"scope"`
	Internal   bool     `json:"internal"`
	Attachable bool     `json:"attachable"`
	Subnets    []string `json:"subnets,omitempty"`
	Gateways   []string `json:"gateways,omitempty"`
	Containers int      `json:"containers"`
}

type networksResult struct {
	Networks []networkSummary `json:"networks"`
	Total    int              `json:"total"`
}

type volumeSummary struct {
	Name       string `json:"name"`
	Driver     string `json:"driver"`
	Mountpoint string `json:"mountpoint"`
	Scope      string `json:"scope"`
	CreatedAt  string `json:"createdAt,omitempty"`
}

type volumesResult struct {
	Volumes []volumeSummary `json:"volumes"`
	Total   int             `json:"total"`
}

type overviewResult struct {
	Socket            string `json:"socket"`
	ServerVersion     string `json:"serverVersion"`
	APIVersion        string `json:"apiVersion"`
	OperatingSystem   string `json:"operatingSystem,omitempty"`
	Architecture      string `json:"architecture,omitempty"`
	KernelVersion     string `json:"kernelVersion,omitempty"`
	Driver            string `json:"driver,omitempty"`
	CgroupDriver      string `json:"cgroupDriver,omitempty"`
	CPUs              int    `json:"cpus"`
	MemoryTotalBytes  uint64 `json:"memoryTotalBytes"`
	Containers        int    `json:"containers"`
	ContainersRunning int    `json:"containersRunning"`
	ContainersPaused  int    `json:"containersPaused"`
	ContainersStopped int    `json:"containersStopped"`
	Images            int    `json:"images"`
}

// Overview reports the Docker daemon version and counts.
func Overview(args []string, stdout, stderr io.Writer) int {
	return runOverview(args, stdout, stderr)
}

// Containers lists containers.
func Containers(args []string, stdout, stderr io.Writer) int {
	return runContainers(args, stdout, stderr)
}

// Inspect shows one container.
func Inspect(args []string, stdout, stderr io.Writer) int {
	return runInspect(args, stdout, stderr)
}

// Logs tail one container's logs.
func Logs(args []string, stdout, stderr io.Writer) int {
	return runLogs(args, stdout, stderr)
}

// Stats snapshots container resource usage.
func Stats(args []string, stdout, stderr io.Writer) int {
	return runStats(args, stdout, stderr)
}

// Images lists local images.
func Images(args []string, stdout, stderr io.Writer) int {
	return runImages(args, stdout, stderr)
}

// Networks lists Docker networks.
func Networks(args []string, stdout, stderr io.Writer) int {
	return runNetworks(args, stdout, stderr)
}

// Volumes lists Docker volumes.
func Volumes(args []string, stdout, stderr io.Writer) int {
	return runVolumes(args, stdout, stderr)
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
		fmt.Fprintln(stdout, "rig-docker", version)
		return 0
	case "overview":
		return runOverview(args[1:], stdout, stderr)
	case "containers":
		return runContainers(args[1:], stdout, stderr)
	case "inspect":
		return runInspect(args[1:], stdout, stderr)
	case "logs":
		return runLogs(args[1:], stdout, stderr)
	case "stats":
		return runStats(args[1:], stdout, stderr)
	case "images":
		return runImages(args[1:], stdout, stderr)
	case "networks":
		return runNetworks(args[1:], stdout, stderr)
	case "volumes":
		return runVolumes(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "rig-docker: unknown command %q\n\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `rig-docker — read-only Docker state for the Rig agent.

Usage:
  rig-docker overview
  rig-docker containers [--all] [--project NAME] [--limit N]
  rig-docker inspect  REF
  rig-docker logs     REF [--tail N] [--timestamps] [--since TIME] [--until TIME]
  rig-docker stats    [REF]
  rig-docker images   [--limit N]
  rig-docker networks
  rig-docker volumes

The tool talks to the Docker Engine API over the local socket, or DOCKER_HOST
when it is a unix:// or tcp:// address. When RIG_DOCKER_SSH_HOST is set, it
proxies the same read-only API through "ssh HOST docker system dial-stdio"
instead. Every request is a GET; there is no way to mutate a container.
Inspect output drops Config.Env on purpose.

REF is a container ID or name, letters, digits, dot, dash and underscore only.
`)
}

type sshTarget struct {
	host       string
	port       int
	user       string
	identity   string
	knownHosts string
}

// sshTargetFromEnv reads the remote target that the agent sets for a project
// with an enabled SSH session. Empty means the local daemon.
func sshTargetFromEnv() (*sshTarget, error) {
	host := strings.TrimSpace(os.Getenv("RIG_DOCKER_SSH_HOST"))
	if host == "" {
		return nil, nil
	}
	if strings.ContainsAny(host, "\x00\n\r /@") || strings.HasPrefix(host, "-") {
		return nil, errors.New("RIG_DOCKER_SSH_HOST must be a plain host name or address")
	}
	user := strings.TrimSpace(os.Getenv("RIG_DOCKER_SSH_USER"))
	if user == "" {
		return nil, errors.New("RIG_DOCKER_SSH_USER is required for an SSH target")
	}
	if !sshUser.MatchString(user) {
		return nil, errors.New("RIG_DOCKER_SSH_USER must be a plain account name")
	}
	port := 22
	if raw := strings.TrimSpace(os.Getenv("RIG_DOCKER_SSH_PORT")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 65535 {
			return nil, errors.New("RIG_DOCKER_SSH_PORT must be between 1 and 65535")
		}
		port = value
	}
	identity := strings.TrimSpace(os.Getenv("RIG_DOCKER_SSH_IDENTITY"))
	knownHosts := strings.TrimSpace(os.Getenv("RIG_DOCKER_SSH_KNOWN_HOSTS"))
	for name, value := range map[string]string{
		"RIG_DOCKER_SSH_IDENTITY":    identity,
		"RIG_DOCKER_SSH_KNOWN_HOSTS": knownHosts,
	} {
		if strings.ContainsAny(value, "\x00\n\r") {
			return nil, fmt.Errorf("%s may not contain NUL or newlines", name)
		}
	}
	return &sshTarget{
		host:       host,
		port:       port,
		user:       user,
		identity:   identity,
		knownHosts: knownHosts,
	}, nil
}

func expandHome(path string) string {
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err == nil {
			return filepath.Join(home, path[2:])
		}
	}
	return path
}

func sshAuthMethods(identity string) ([]golangssh.AuthMethod, error) {
	if identity != "" {
		data, err := os.ReadFile(identity)
		if err != nil {
			return nil, fmt.Errorf("identity %s: %w", identity, err)
		}
		signer, err := golangssh.ParsePrivateKey(data)
		if err != nil {
			return nil, fmt.Errorf("identity %s: %w", identity, err)
		}
		return []golangssh.AuthMethod{golangssh.PublicKeys(signer)}, nil
	}

	methods := []golangssh.AuthMethod{}
	if socket := os.Getenv("SSH_AUTH_SOCK"); socket != "" {
		conn, err := net.Dial("unix", socket)
		if err == nil {
			methods = append(
				methods,
				golangssh.PublicKeysCallback(golangagent.NewClient(conn).Signers),
			)
		}
	}
	home, err := os.UserHomeDir()
	if err == nil {
		for _, name := range []string{"id_ed25519", "id_ecdsa", "id_rsa"} {
			data, readErr := os.ReadFile(filepath.Join(home, ".ssh", name))
			if readErr != nil {
				continue
			}
			signer, parseErr := golangssh.ParsePrivateKey(data)
			if parseErr != nil {
				continue
			}
			methods = append(methods, golangssh.PublicKeys(signer))
		}
	}
	if len(methods) == 0 {
		return nil, errors.New(
			"no SSH identity: set identityFile, start ssh-agent, or add ~/.ssh/id_ed25519",
		)
	}
	return methods, nil
}

// resolveHostname expands an ~/.ssh/config Host alias without opening a
// connection. Explicit hosts and IP addresses pass through unchanged.
func resolveHostname(host string) string {
	if host == "" || net.ParseIP(host) != nil {
		return host
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ssh", "-G", host).Output()
	if err != nil {
		return host
	}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && strings.EqualFold(fields[0], "hostname") {
			name := fields[1]
			if name != "" && !strings.HasPrefix(name, "-") {
				return name
			}
		}
	}
	return host
}

func openSSHClient(ctx context.Context, target *sshTarget) (*golangssh.Client, error) {
	knownHostsPath := expandHome(target.knownHosts)
	if knownHostsPath == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, errors.New("cannot find the home folder for known_hosts")
		}
		knownHostsPath = filepath.Join(home, ".ssh", "known_hosts")
	}
	hostKeyCallback, err := knownhosts.New(knownHostsPath)
	if err != nil {
		return nil, fmt.Errorf(
			"known_hosts %s: %w (add the host key with ssh-keyscan first)",
			knownHostsPath, err,
		)
	}
	auth, err := sshAuthMethods(expandHome(target.identity))
	if err != nil {
		return nil, err
	}
	config := &golangssh.ClientConfig{
		User:            target.user,
		Auth:            auth,
		HostKeyCallback: hostKeyCallback,
		Timeout:         10 * time.Second,
	}
	address := net.JoinHostPort(resolveHostname(target.host), strconv.Itoa(target.port))
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "tcp", address)
	if err != nil {
		return nil, fmt.Errorf("ssh %s@%s: %w", target.user, target.host, err)
	}
	clientConn, chans, reqs, err := golangssh.NewClientConn(conn, address, config)
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("ssh %s@%s: %w", target.user, target.host, err)
	}
	return golangssh.NewClient(clientConn, chans, reqs), nil
}

type sshDialer struct {
	target *sshTarget
}

func (d *sshDialer) DialContext(ctx context.Context, _, _ string) (net.Conn, error) {
	client, err := openSSHClient(ctx, d.target)
	if err != nil {
		return nil, err
	}
	session, err := client.NewSession()
	if err != nil {
		_ = client.Close()
		return nil, fmt.Errorf("ssh session: %w", err)
	}
	stdin, err := session.StdinPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, err
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, err
	}
	session.Stderr = os.Stderr
	if err := session.Start("docker system dial-stdio"); err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, fmt.Errorf("remote docker: %w", err)
	}

	local, remote := net.Pipe()
	go func() {
		_, _ = io.Copy(stdin, remote)
		_ = stdin.Close()
	}()
	go func() {
		_, _ = io.Copy(remote, stdout)
		_ = remote.Close()
	}()
	return &sshConn{Conn: local, session: session, client: client}, nil
}

// sshConn makes one remote Docker API stream look like a local socket.
type sshConn struct {
	net.Conn
	session *golangssh.Session
	client  *golangssh.Client
	once    sync.Once
}

func (c *sshConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(func() {
		_ = c.session.Close()
		_ = c.client.Close()
	})
	return err
}

func connectSSH(target *sshTarget) *client {
	dialer := &sshDialer{target: target}
	transport := &http.Transport{
		DialContext:        dialer.DialContext,
		DisableCompression: true,
	}
	return &client{
		http: &http.Client{Transport: transport, Timeout: apiTimout},
		base: "http://docker",
		close: func() {
			transport.CloseIdleConnections()
		},
	}
}

func connect() (*client, error) {
	target, err := sshTargetFromEnv()
	if err != nil {
		return nil, err
	}
	if target != nil {
		return connectSSH(target), nil
	}

	host := strings.TrimSpace(os.Getenv("DOCKER_HOST"))
	socket := "/var/run/docker.sock"
	if host == "" {
		transport := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var dialer net.Dialer
				return dialer.DialContext(ctx, "unix", socket)
			},
			DisableCompression: true,
		}
		return &client{http: &http.Client{Transport: transport, Timeout: apiTimout}, base: "http://docker"}, nil
	}

	switch {
	case strings.HasPrefix(host, "unix://"):
		socket = strings.TrimPrefix(host, "unix://")
		if socket == "" || !filepath.IsAbs(socket) {
			return nil, errors.New("DOCKER_HOST has an empty unix socket path")
		}
		transport := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var dialer net.Dialer
				return dialer.DialContext(ctx, "unix", socket)
			},
			DisableCompression: true,
		}
		return &client{http: &http.Client{Transport: transport, Timeout: apiTimout}, base: "http://docker"}, nil
	case strings.HasPrefix(host, "tcp://"):
		address := strings.TrimPrefix(host, "tcp://")
		if address == "" {
			return nil, errors.New("DOCKER_HOST has an empty tcp address")
		}
		return &client{
			http: &http.Client{Timeout: apiTimout},
			base: "http://" + address,
		}, nil
	default:
		return nil, fmt.Errorf("unsupported DOCKER_HOST %q; use unix:// or tcp://", host)
	}
}

func (c *client) get(ctx context.Context, path string, query url.Values) ([]byte, error) {
	endpoint := c.base + path
	if len(query) > 0 {
		endpoint += "?" + query.Encode()
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	response, err := c.http.Do(request)
	if err != nil {
		return nil, fmt.Errorf("cannot reach the Docker daemon: %w", err)
	}
	defer response.Body.Close()

	body, err := io.ReadAll(io.LimitReader(response.Body, maxBody))
	if err != nil {
		return nil, err
	}
	if response.StatusCode != http.StatusOK {
		var message struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(body, &message) == nil && message.Message != "" {
			return nil, fmt.Errorf("docker: %s", message.Message)
		}
		return nil, fmt.Errorf("docker returned HTTP %d", response.StatusCode)
	}
	return body, nil
}

func runOverview(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("overview", flag.ContinueOnError)
	flags.SetOutput(stderr)
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("overview takes no arguments"))
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout)
	defer cancel()

	var info struct {
		ServerVersion     string `json:"ServerVersion"`
		OperatingSystem   string `json:"OperatingSystem"`
		Architecture      string `json:"Architecture"`
		KernelVersion     string `json:"KernelVersion"`
		Driver            string `json:"Driver"`
		CgroupDriver      string `json:"CgroupDriver"`
		NCPU              int    `json:"NCPU"`
		MemTotal          uint64 `json:"MemTotal"`
		Containers        int    `json:"Containers"`
		ContainersRunning int    `json:"ContainersRunning"`
		ContainersPaused  int    `json:"ContainersPaused"`
		ContainersStopped int    `json:"ContainersStopped"`
		Images            int    `json:"Images"`
	}
	if err := client.getJSON(ctx, "/info", nil, &info); err != nil {
		return fail(stderr, err)
	}
	var version struct {
		APIVersion string `json:"ApiVersion"`
	}
	_ = client.getJSON(ctx, "/version", nil, &version)

	socket := "/var/run/docker.sock"
	if host := strings.TrimSpace(os.Getenv("DOCKER_HOST")); host != "" {
		socket = host
	}
	if target, _ := sshTargetFromEnv(); target != nil {
		socket = "ssh://" + target.user + "@" + target.host
	}
	return writeJSON(stdout, stderr, overviewResult{
		Socket:            socket,
		ServerVersion:     info.ServerVersion,
		APIVersion:        version.APIVersion,
		OperatingSystem:   info.OperatingSystem,
		Architecture:      info.Architecture,
		KernelVersion:     info.KernelVersion,
		Driver:            info.Driver,
		CgroupDriver:      info.CgroupDriver,
		CPUs:              info.NCPU,
		MemoryTotalBytes:  info.MemTotal,
		Containers:        info.Containers,
		ContainersRunning: info.ContainersRunning,
		ContainersPaused:  info.ContainersPaused,
		ContainersStopped: info.ContainersStopped,
		Images:            info.Images,
	})
}

func (c *client) getJSON(ctx context.Context, path string, query url.Values, target any) error {
	body, err := c.get(ctx, path, query)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(body, target); err != nil {
		return fmt.Errorf("docker returned invalid JSON: %w", err)
	}
	return nil
}

func runContainers(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("containers", flag.ContinueOnError)
	flags.SetOutput(stderr)
	all := flags.Bool("all", true, "include stopped containers")
	project := flags.String("project", "", "only one Compose project")
	limit := flags.Int("limit", 100, "maximum containers, 1-500")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("containers takes no arguments"))
	}
	if *limit < 1 {
		*limit = 1
	}
	if *limit > 500 {
		*limit = 500
	}
	if *project != "" && !projectName.MatchString(*project) {
		return fail(stderr, errors.New("--project must be a Compose project name"))
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout)
	defer cancel()

	query := url.Values{}
	if *all {
		query.Set("all", "1")
	}
	if *project != "" {
		filters, _ := json.Marshal(map[string][]string{
			"label": {"com.docker.compose.project=" + *project},
		})
		query.Set("filters", string(filters))
	}

	var raw []struct {
		ID      string            `json:"Id"`
		Names   []string          `json:"Names"`
		Image   string            `json:"Image"`
		State   string            `json:"State"`
		Status  string            `json:"Status"`
		Created int64             `json:"Created"`
		Labels  map[string]string `json:"Labels"`
		Ports   []struct {
			IP          string `json:"IP"`
			PrivatePort int    `json:"PrivatePort"`
			PublicPort  int    `json:"PublicPort"`
			Type        string `json:"Type"`
		} `json:"Ports"`
	}
	if err := client.getJSON(ctx, "/containers/json", query, &raw); err != nil {
		return fail(stderr, err)
	}

	result := containersResult{All: *all, Project: *project}
	for _, item := range raw {
		name := ""
		if len(item.Names) > 0 {
			name = strings.TrimPrefix(item.Names[0], "/")
		}
		health := ""
		if index := strings.Index(item.Status, "(healthy)"); index >= 0 {
			health = "healthy"
		} else if index := strings.Index(item.Status, "(unhealthy)"); index >= 0 {
			health = "unhealthy"
		} else if index := strings.Index(item.Status, "(health: starting)"); index >= 0 {
			health = "starting"
		}
		ports := make([]containerPort, 0, len(item.Ports))
		for _, port := range item.Ports {
			ports = append(ports, containerPort{
				IP:          port.IP,
				PrivatePort: port.PrivatePort,
				PublicPort:  port.PublicPort,
				Type:        port.Type,
			})
		}
		sort.SliceStable(ports, func(i, j int) bool {
			return ports[i].PrivatePort < ports[j].PrivatePort
		})
		result.Containers = append(result.Containers, containerSummary{
			ID:             shortID(item.ID),
			Name:           name,
			Image:          item.Image,
			State:          item.State,
			Status:         item.Status,
			Health:         health,
			Created:        time.Unix(item.Created, 0).UTC().Format(time.RFC3339),
			ComposeProject: item.Labels["com.docker.compose.project"],
			ComposeService: item.Labels["com.docker.compose.service"],
			Ports:          ports,
		})
	}
	result.Total = len(result.Containers)
	if len(result.Containers) > *limit {
		result.Containers = result.Containers[:*limit]
	}
	return writeJSON(stdout, stderr, result)
}

func runInspect(args []string, stdout, stderr io.Writer) int {
	ref, code, err := oneRef("inspect", args, stderr)
	if err != nil {
		return code
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout)
	defer cancel()

	var raw struct {
		ID      string   `json:"Id"`
		Name    string   `json:"Name"`
		Created string   `json:"Created"`
		Path    string   `json:"Path"`
		Args    []string `json:"Args"`
		Config  struct {
			Image      string   `json:"Image"`
			WorkingDir string   `json:"WorkingDir"`
			Cmd        []string `json:"Cmd"`
		} `json:"Config"`
		State struct {
			Status     string `json:"Status"`
			Running    bool   `json:"Running"`
			Paused     bool   `json:"Paused"`
			Restarting bool   `json:"Restarting"`
			OOMKilled  bool   `json:"OOMKilled"`
			ExitCode   int    `json:"ExitCode"`
			Error      string `json:"Error"`
			StartedAt  string `json:"StartedAt"`
			FinishedAt string `json:"FinishedAt"`
			Health     *struct {
				Status string `json:"Status"`
			} `json:"Health"`
		} `json:"State"`
		RestartCount int `json:"RestartCount"`
		HostConfig   struct {
			RestartPolicy struct {
				Name              string `json:"Name"`
				MaximumRetryCount int    `json:"MaximumRetryCount"`
			} `json:"RestartPolicy"`
			PortBindings map[string][]struct {
				HostIP   string `json:"HostIp"`
				HostPort string `json:"HostPort"`
			} `json:"PortBindings"`
		} `json:"HostConfig"`
		Mounts []struct {
			Type        string `json:"Type"`
			Source      string `json:"Source"`
			Destination string `json:"Destination"`
			RW          bool   `json:"RW"`
		} `json:"Mounts"`
		NetworkSettings struct {
			Networks map[string]struct {
				NetworkID string   `json:"NetworkID"`
				IPAddress string   `json:"IPAddress"`
				Aliases   []string `json:"Aliases"`
			} `json:"Networks"`
		} `json:"NetworkSettings"`
		Platform string `json:"Platform"`
	}
	if err := client.getJSON(ctx, "/containers/"+url.PathEscape(ref)+"/json", nil, &raw); err != nil {
		return fail(stderr, err)
	}

	result := inspectResult{
		ID:         shortID(raw.ID),
		Name:       strings.TrimPrefix(raw.Name, "/"),
		Image:      raw.Config.Image,
		Created:    raw.Created,
		Path:       raw.Path,
		Args:       raw.Args,
		WorkingDir: raw.Config.WorkingDir,
		Platform:   raw.Platform,
		State: stateResult{
			Status:     raw.State.Status,
			Running:    raw.State.Running,
			Paused:     raw.State.Paused,
			Restarting: raw.State.Restarting,
			OOMKilled:  raw.State.OOMKilled,
			ExitCode:   raw.State.ExitCode,
			Error:      raw.State.Error,
			StartedAt:  raw.State.StartedAt,
			FinishedAt: raw.State.FinishedAt,
			Restarts:   raw.RestartCount,
		},
		Restart: restartPolicy{
			Name:              raw.HostConfig.RestartPolicy.Name,
			MaximumRetryCount: raw.HostConfig.RestartPolicy.MaximumRetryCount,
		},
		Mounts:       []mountResult{},
		Networks:     []networkResult{},
		PortBindings: map[string][]portBinding{},
	}
	if raw.State.Health != nil {
		result.State.Health = raw.State.Health.Status
	}
	for _, mount := range raw.Mounts {
		result.Mounts = append(result.Mounts, mountResult{
			Type:        mount.Type,
			Source:      mount.Source,
			Destination: mount.Destination,
			ReadOnly:    !mount.RW,
		})
	}
	names := make([]string, 0, len(raw.NetworkSettings.Networks))
	for name := range raw.NetworkSettings.Networks {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		network := raw.NetworkSettings.Networks[name]
		result.Networks = append(result.Networks, networkResult{
			Name:      name,
			IPAddress: network.IPAddress,
			NetworkID: shortID(network.NetworkID),
			Aliases:   network.Aliases,
		})
	}
	for key, bindings := range raw.HostConfig.PortBindings {
		converted := make([]portBinding, 0, len(bindings))
		for _, binding := range bindings {
			converted = append(converted, portBinding{
				HostIP:   binding.HostIP,
				HostPort: binding.HostPort,
			})
		}
		result.PortBindings[key] = converted
	}
	return writeJSON(stdout, stderr, result)
}

func runLogs(args []string, stdout, stderr io.Writer) int {
	// The reference comes first in the documented form, while Go's flag
	// package stops at the first positional argument. Peel it off before
	// parsing the optional flags so `logs web --tail 20` works.
	ref := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		ref = args[0]
		args = args[1:]
	}

	flags := flag.NewFlagSet("logs", flag.ContinueOnError)
	flags.SetOutput(stderr)
	tail := flags.Int("tail", 200, "lines from the end, 1-2000")
	timestamps := flags.Bool("timestamps", false, "prefix each line with its timestamp")
	since := flags.String("since", "", "start time, RFC3339 or unix seconds")
	until := flags.String("until", "", "end time, RFC3339 or unix seconds")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() > 1 {
		return fail(stderr, errors.New("logs takes one container reference"))
	}
	if ref == "" && flags.NArg() == 1 {
		ref = flags.Arg(0)
	}
	if ref == "" {
		return fail(stderr, errors.New("logs needs one container reference"))
	}
	if !containerRef.MatchString(ref) {
		return fail(stderr, errors.New("invalid container reference"))
	}
	if *tail < 1 {
		*tail = 1
	}
	if *tail > 2000 {
		*tail = 2000
	}
	startAt, start, err := parseLogTime(*since)
	if err != nil {
		return fail(stderr, err)
	}
	endAt, end, err := parseLogTime(*until)
	if err != nil {
		return fail(stderr, err)
	}
	if !startAt.IsZero() && !endAt.IsZero() && startAt.After(endAt) {
		return fail(stderr, errors.New("since must be earlier than until"))
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout)
	defer cancel()

	query := url.Values{}
	query.Set("stdout", "1")
	query.Set("stderr", "1")
	query.Set("tail", strconv.Itoa(*tail))
	if *timestamps {
		query.Set("timestamps", "1")
	}
	if start != "" {
		query.Set("since", start)
	}
	if end != "" {
		query.Set("until", end)
	}
	body, err := client.get(ctx, "/containers/"+url.PathEscape(ref)+"/logs", query)
	if err != nil {
		return fail(stderr, err)
	}
	text, truncated := decodeLogStream(body, maxLogs)
	return writeJSON(stdout, stderr, logsResult{
		Container:  ref,
		Logs:       text,
		Lines:      strings.Count(text, "\n"),
		Truncated:  truncated,
		Timestamps: *timestamps,
	})
}

// parseLogTime validates one --since/--until value and returns it in the form
// the Docker API accepts: RFC3339Nano for timestamps, plain seconds for unix.
func parseLogTime(value string) (time.Time, string, error) {
	text := strings.TrimSpace(value)
	if text == "" {
		return time.Time{}, "", nil
	}
	if len(text) > 40 {
		return time.Time{}, "", errors.New("log time is too long")
	}
	if seconds, err := strconv.ParseInt(text, 10, 64); err == nil {
		if seconds < 0 {
			return time.Time{}, "", errors.New("log time must not be negative")
		}
		return time.Unix(seconds, 0).UTC(), strconv.FormatInt(seconds, 10), nil
	}
	parsed, err := time.Parse(time.RFC3339Nano, text)
	if err != nil {
		return time.Time{}, "", errors.New("log time must be RFC3339 or unix seconds")
	}
	parsed = parsed.UTC()
	return parsed, parsed.Format(time.RFC3339Nano), nil
}

// decodeLogStream handles Docker's multiplexed stream: an 8-byte header carries
// the stream and frame length. Containers with a TTY send raw bytes instead.
func decodeLogStream(body []byte, max int) (string, bool) {
	if len(body) < 8 || !validFrameHeader(body) {
		text := string(body)
		if len(text) > max {
			return text[:max], true
		}
		return text, false
	}
	var builder strings.Builder
	truncated := false
	for len(body) >= 8 {
		size := int(binary.BigEndian.Uint32(body[4:8]))
		body = body[8:]
		if size < 0 || size > len(body) {
			break
		}
		frame := body[:size]
		body = body[size:]
		if builder.Len()+len(frame) > max {
			remaining := max - builder.Len()
			if remaining > 0 {
				builder.Write(frame[:remaining])
			}
			truncated = true
			break
		}
		builder.Write(frame)
	}
	if !truncated && len(body) > 0 && builder.Len() < max {
		remaining := max - builder.Len()
		if len(body) > remaining {
			body = body[:remaining]
			truncated = true
		}
		builder.Write(body)
	}
	return builder.String(), truncated
}

func validFrameHeader(body []byte) bool {
	stream := body[0]
	if stream != 0 && stream != 1 && stream != 2 {
		return false
	}
	size := int(binary.BigEndian.Uint32(body[4:8]))
	return size >= 0 && size <= len(body)-8
}

func runStats(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("stats", flag.ContinueOnError)
	flags.SetOutput(stderr)
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() > 1 {
		return fail(stderr, errors.New("stats takes at most one container reference"))
	}
	ref := ""
	if flags.NArg() == 1 {
		ref = flags.Arg(0)
		if !containerRef.MatchString(ref) {
			return fail(stderr, errors.New("invalid container reference"))
		}
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout*2)
	defer cancel()

	refs := []string{ref}
	if ref == "" {
		query := url.Values{}
		query.Set("all", "0")
		var running []struct {
			ID    string   `json:"Id"`
			Names []string `json:"Names"`
		}
		if err := client.getJSON(ctx, "/containers/json", query, &running); err != nil {
			return fail(stderr, err)
		}
		refs = refs[:0]
		for _, item := range running {
			if len(item.Names) > 0 {
				refs = append(refs, strings.TrimPrefix(item.Names[0], "/"))
			} else {
				refs = append(refs, item.ID)
			}
		}
	}

	results := make([]statsResult, 0, len(refs))
	for _, name := range refs {
		item, err := readStats(ctx, client, name)
		if err != nil {
			return fail(stderr, err)
		}
		results = append(results, item)
	}
	if ref != "" {
		return writeJSON(stdout, stderr, results[0])
	}
	return writeJSON(stdout, stderr, results)
}

func readStats(ctx context.Context, client *client, ref string) (statsResult, error) {
	var raw struct {
		CPUStats struct {
			CPUUsage struct {
				TotalUsage  uint64   `json:"total_usage"`
				PercpuUsage []uint64 `json:"percpu_usage"`
			} `json:"cpu_usage"`
			SystemUsage uint64 `json:"system_cpu_usage"`
			OnlineCPUs  uint32 `json:"online_cpus"`
		} `json:"cpu_stats"`
		PreCPUStats struct {
			CPUUsage struct {
				TotalUsage uint64 `json:"total_usage"`
			} `json:"cpu_usage"`
			SystemUsage uint64 `json:"system_cpu_usage"`
		} `json:"precpu_stats"`
		MemoryStats struct {
			Usage uint64            `json:"usage"`
			Limit uint64            `json:"limit"`
			Stats map[string]uint64 `json:"stats"`
		} `json:"memory_stats"`
		Networks map[string]struct {
			RxBytes uint64 `json:"rx_bytes"`
			TxBytes uint64 `json:"tx_bytes"`
		} `json:"networks"`
		BlkioStats struct {
			IoServiceBytesRecursive []struct {
				Op    string `json:"op"`
				Value uint64 `json:"value"`
			} `json:"io_service_bytes_recursive"`
		} `json:"blkio_stats"`
		PidsStats struct {
			Current uint64 `json:"current"`
		} `json:"pids_stats"`
	}
	query := url.Values{}
	query.Set("stream", "false")
	path := "/containers/" + url.PathEscape(ref) + "/stats"
	if err := client.getJSON(ctx, path, query, &raw); err != nil {
		return statsResult{}, err
	}

	result := statsResult{
		Container:   ref,
		MemoryBytes: raw.MemoryStats.Usage,
		MemoryLimit: raw.MemoryStats.Limit,
		PIDs:        raw.PidsStats.Current,
	}
	if cache := raw.MemoryStats.Stats["cache"]; result.MemoryBytes > cache {
		result.MemoryBytes -= cache
	}
	if result.MemoryLimit > 0 {
		result.MemoryPct = percent(result.MemoryBytes, result.MemoryLimit)
	}

	cpuDelta := raw.CPUStats.CPUUsage.TotalUsage - raw.PreCPUStats.CPUUsage.TotalUsage
	systemDelta := raw.CPUStats.SystemUsage - raw.PreCPUStats.SystemUsage
	if systemDelta > 0 && cpuDelta > 0 {
		cores := raw.CPUStats.OnlineCPUs
		if cores == 0 {
			cores = uint32(len(raw.CPUStats.CPUUsage.PercpuUsage))
		}
		if cores == 0 {
			cores = 1
		}
		result.CPUPercent = round2(float64(cpuDelta) / float64(systemDelta) * float64(cores) * 100)
	}
	for _, network := range raw.Networks {
		result.NetworkRx += network.RxBytes
		result.NetworkTx += network.TxBytes
	}
	for _, entry := range raw.BlkioStats.IoServiceBytesRecursive {
		switch strings.ToLower(entry.Op) {
		case "read":
			result.BlockRead += entry.Value
		case "write":
			result.BlockWrite += entry.Value
		}
	}
	return result, nil
}

func runImages(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("images", flag.ContinueOnError)
	flags.SetOutput(stderr)
	limit := flags.Int("limit", 100, "maximum images, 1-500")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("images takes no arguments"))
	}
	if *limit < 1 {
		*limit = 1
	}
	if *limit > 500 {
		*limit = 500
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout)
	defer cancel()

	var raw []struct {
		ID         string   `json:"Id"`
		RepoTags   []string `json:"RepoTags"`
		Created    int64    `json:"Created"`
		Size       int64    `json:"Size"`
		Containers int64    `json:"Containers"`
	}
	if err := client.getJSON(ctx, "/images/json", nil, &raw); err != nil {
		return fail(stderr, err)
	}
	result := imagesResult{Images: make([]imageSummary, 0, len(raw))}
	for _, item := range raw {
		result.Images = append(result.Images, imageSummary{
			ID:         shortID(item.ID),
			RepoTags:   item.RepoTags,
			Created:    time.Unix(item.Created, 0).UTC().Format(time.RFC3339),
			Size:       item.Size,
			Containers: item.Containers,
		})
	}
	result.Total = len(result.Images)
	if len(result.Images) > *limit {
		result.Images = result.Images[:*limit]
	}
	return writeJSON(stdout, stderr, result)
}

func runNetworks(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("networks", flag.ContinueOnError)
	flags.SetOutput(stderr)
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("networks takes no arguments"))
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout)
	defer cancel()

	var raw []struct {
		ID         string `json:"Id"`
		Name       string `json:"Name"`
		Driver     string `json:"Driver"`
		Scope      string `json:"Scope"`
		Internal   bool   `json:"Internal"`
		Attachable bool   `json:"Attachable"`
		IPAM       struct {
			Config []struct {
				Subnet  string `json:"Subnet"`
				Gateway string `json:"Gateway"`
			} `json:"Config"`
		} `json:"IPAM"`
		Containers map[string]any `json:"Containers"`
	}
	if err := client.getJSON(ctx, "/networks", nil, &raw); err != nil {
		return fail(stderr, err)
	}
	result := networksResult{Networks: make([]networkSummary, 0, len(raw))}
	for _, item := range raw {
		entry := networkSummary{
			ID:         shortID(item.ID),
			Name:       item.Name,
			Driver:     item.Driver,
			Scope:      item.Scope,
			Internal:   item.Internal,
			Attachable: item.Attachable,
			Containers: len(item.Containers),
		}
		for _, config := range item.IPAM.Config {
			if config.Subnet != "" {
				entry.Subnets = append(entry.Subnets, config.Subnet)
			}
			if config.Gateway != "" {
				entry.Gateways = append(entry.Gateways, config.Gateway)
			}
		}
		result.Networks = append(result.Networks, entry)
	}
	sort.SliceStable(result.Networks, func(i, j int) bool {
		return result.Networks[i].Name < result.Networks[j].Name
	})
	result.Total = len(result.Networks)
	return writeJSON(stdout, stderr, result)
}

func runVolumes(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("volumes", flag.ContinueOnError)
	flags.SetOutput(stderr)
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		return fail(stderr, errors.New("volumes takes no arguments"))
	}

	client, err := connect()
	if err != nil {
		return fail(stderr, err)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), apiTimout)
	defer cancel()

	var raw struct {
		Volumes []struct {
			Name       string `json:"Name"`
			Driver     string `json:"Driver"`
			Mountpoint string `json:"Mountpoint"`
			Scope      string `json:"Scope"`
			CreatedAt  string `json:"CreatedAt"`
		} `json:"Volumes"`
	}
	if err := client.getJSON(ctx, "/volumes", nil, &raw); err != nil {
		return fail(stderr, err)
	}
	result := volumesResult{Volumes: make([]volumeSummary, 0, len(raw.Volumes))}
	for _, item := range raw.Volumes {
		result.Volumes = append(result.Volumes, volumeSummary{
			Name:       item.Name,
			Driver:     item.Driver,
			Mountpoint: item.Mountpoint,
			Scope:      item.Scope,
			CreatedAt:  item.CreatedAt,
		})
	}
	sort.SliceStable(result.Volumes, func(i, j int) bool {
		return result.Volumes[i].Name < result.Volumes[j].Name
	})
	result.Total = len(result.Volumes)
	return writeJSON(stdout, stderr, result)
}

func oneRef(command string, args []string, stderr io.Writer) (string, int, error) {
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	flags.SetOutput(stderr)
	if err := flags.Parse(args); err != nil {
		return "", 2, err
	}
	if flags.NArg() != 1 {
		return "", 2, fmt.Errorf("%s needs one container reference", command)
	}
	ref := flags.Arg(0)
	if !containerRef.MatchString(ref) {
		return "", 2, errors.New("invalid container reference")
	}
	return ref, 0, nil
}

func shortID(id string) string {
	clean := strings.TrimPrefix(id, "sha256:")
	if len(clean) > 12 {
		return clean[:12]
	}
	return clean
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
	fmt.Fprintln(stderr, "rig-docker:", err)
	return 2
}
