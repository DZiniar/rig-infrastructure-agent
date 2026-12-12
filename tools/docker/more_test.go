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

// queryDaemon serves one route and records the query of the last request, so
// tests can assert that flags reach the Docker API as expected.
func queryDaemon(t *testing.T, path, body string) *[]string {
	t.Helper()
	queries := []string{}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != path {
			http.NotFound(writer, request)
			return
		}
		queries = append(queries, request.URL.RawQuery)
		writer.Header().Set("Content-Type", "application/json")
		_, _ = writer.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(server.URL, "http://"))
	return &queries
}

func muxedLog(body string) []byte {
	header := make([]byte, 8)
	header[0] = 1
	binary.BigEndian.PutUint32(header[4:], uint32(len(body)))
	return append(header, body...)
}

func TestHelpVersionAndUnknownCommands(t *testing.T) {
	if out, _, code := runTool(t, "version"); code != 0 || !strings.Contains(out, version) {
		t.Fatalf("version: code=%d out=%q", code, out)
	}
	if out, _, code := runTool(t, "help"); code != 0 || !strings.Contains(out, "rig-docker") {
		t.Fatalf("help: code=%d out=%q", code, out)
	}
	if _, stderr, code := runTool(t, "restart", "web"); code != 2 ||
		!strings.Contains(stderr, `unknown command "restart"`) {
		t.Fatalf("unknown command: code=%d stderr=%q", code, stderr)
	}
	if _, stderr, code := runTool(t); code != 2 || !strings.Contains(stderr, "Usage:") {
		t.Fatalf("missing command: code=%d stderr=%q", code, stderr)
	}
}

func TestLogsReadsMultiplexedStream(t *testing.T) {
	queries := queryDaemon(t, "/containers/web/logs", string(muxedLog("first\nsecond\n")))
	out, stderr, code := runTool(t, "logs", "--tail", "50", "--timestamps", "web")
	if code != 0 {
		t.Fatalf("logs failed: %s", stderr)
	}
	if len(*queries) != 1 {
		t.Fatalf("requests = %d", len(*queries))
	}
	for _, want := range []string{"stdout=1", "stderr=1", "tail=50", "timestamps=1"} {
		if !strings.Contains((*queries)[0], want) {
			t.Fatalf("query %q is missing %q", (*queries)[0], want)
		}
	}
	var result logsResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Logs != "first\nsecond\n" || result.Lines != 2 || result.Truncated || !result.Timestamps {
		t.Fatalf("logs: %+v", result)
	}
}

func TestLogsClampTailAndRejectBadReference(t *testing.T) {
	queries := queryDaemon(t, "/containers/web/logs", string(muxedLog("x\n")))
	if _, stderr, code := runTool(t, "logs", "--tail", "0", "web"); code != 0 {
		t.Fatalf("logs failed: %s", stderr)
	}
	if !strings.Contains((*queries)[0], "tail=1") {
		t.Fatalf("tail was not clamped: %q", (*queries)[0])
	}
	if _, stderr, code := runTool(t, "logs", "../etc/passwd"); code != 2 ||
		!strings.Contains(stderr, "invalid container reference") {
		t.Fatalf("bad ref: code=%d stderr=%q", code, stderr)
	}
	if _, _, code := runTool(t, "logs"); code != 2 {
		t.Fatal("logs without a reference should fail")
	}
}

func TestLogsPassesSinceAndUntil(t *testing.T) {
	queries := queryDaemon(t, "/containers/web/logs", string(muxedLog("x\n")))
	_, stderr, code := runTool(t, "logs", "web",
		"--since", "1733870000", "--until", "2026-12-11T10:00:00Z")
	if code != 0 {
		t.Fatalf("logs failed: %s", stderr)
	}
	query := (*queries)[0]
	for _, want := range []string{
		"since=1733870000",
		"until=2026-12-11T10%3A00%3A00Z",
	} {
		if !strings.Contains(query, want) {
			t.Fatalf("query %q is missing %q", query, want)
		}
	}
}

func TestLogsRejectsBadAndInvertedTimes(t *testing.T) {
	queryDaemon(t, "/containers/web/logs", string(muxedLog("x\n")))
	if _, stderr, code := runTool(t, "logs", "web", "--since", "yesterday"); code != 2 ||
		!strings.Contains(stderr, "RFC3339") {
		t.Fatalf("bad time: code=%d stderr=%q", code, stderr)
	}
	if _, stderr, code := runTool(t, "logs", "web",
		"--since", "2026-12-11T11:00:00Z", "--until", "2026-12-11T10:00:00Z"); code != 2 ||
		!strings.Contains(stderr, "since must be earlier") {
		t.Fatalf("inverted range: code=%d stderr=%q", code, stderr)
	}
}

func TestDecodeLogStreamTruncates(t *testing.T) {
	payload := muxedLog("0123456789")
	text, truncated := decodeLogStream(payload, 4)
	if !truncated || text != "0123" {
		t.Fatalf("text=%q truncated=%v", text, truncated)
	}
	// A short frame length is not a valid header, so it falls back to raw text.
	text, truncated = decodeLogStream([]byte("short"), 100)
	if truncated || text != "short" {
		t.Fatalf("raw: text=%q truncated=%v", text, truncated)
	}
}

func TestStatsComputesCPUAndMemory(t *testing.T) {
	queryDaemon(t, "/containers/web/stats", `{
		"cpu_stats": {
			"cpu_usage": {"total_usage": 200000000, "percpu_usage": [1, 2]},
			"system_cpu_usage": 1000000000,
			"online_cpus": 2
		},
		"precpu_stats": {
			"cpu_usage": {"total_usage": 100000000},
			"system_cpu_usage": 500000000
		},
		"memory_stats": {"usage": 300, "limit": 1000, "stats": {"cache": 100}},
		"networks": {"eth0": {"rx_bytes": 10, "tx_bytes": 20}, "eth1": {"rx_bytes": 1, "tx_bytes": 2}},
		"blkio_stats": {"io_service_bytes_recursive": [
			{"op": "Read", "value": 7}, {"op": "write", "value": 9}, {"op": "Sync", "value": 5}
		]},
		"pids_stats": {"current": 4}
	}`)
	out, stderr, code := runTool(t, "stats", "web")
	if code != 0 {
		t.Fatalf("stats failed: %s", stderr)
	}
	var result statsResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.CPUPercent != 40 {
		t.Fatalf("cpu = %v", result.CPUPercent)
	}
	if result.MemoryBytes != 200 || result.MemoryPct != 20 {
		t.Fatalf("memory = %d %.2f", result.MemoryBytes, result.MemoryPct)
	}
	if result.NetworkRx != 11 || result.NetworkTx != 22 {
		t.Fatalf("network = %d/%d", result.NetworkRx, result.NetworkTx)
	}
	if result.BlockRead != 7 || result.BlockWrite != 9 || result.PIDs != 4 {
		t.Fatalf("io/pids: %+v", result)
	}
}

func TestStatsWithoutReferenceWalksRunningContainers(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		requests++
		switch request.URL.Path {
		case "/containers/json":
			if request.URL.Query().Get("all") != "0" {
				t.Errorf("running containers must use all=0")
			}
			_, _ = writer.Write([]byte(`[{"Id":"abc"},{"Id":"def","Names":["/web"]}]`))
		case "/containers/abc/stats", "/containers/web/stats":
			_, _ = writer.Write([]byte(`{}`))
		default:
			http.NotFound(writer, request)
		}
	}))
	t.Cleanup(server.Close)
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(server.URL, "http://"))

	out, stderr, code := runTool(t, "stats")
	if code != 0 {
		t.Fatalf("stats failed: %s", stderr)
	}
	var results []statsResult
	if err := json.Unmarshal([]byte(out), &results); err != nil {
		t.Fatal(err)
	}
	if len(results) != 2 || results[0].Container != "abc" || results[1].Container != "web" {
		t.Fatalf("stats results: %+v", results)
	}
	if requests != 3 {
		t.Fatalf("requests = %d", requests)
	}
}

func TestImagesLimitKeepsTotal(t *testing.T) {
	fakeDaemon(t, map[string]string{
		"/images/json": `[
			{"Id":"sha256:aaaaaaaaaaaaaaaa","RepoTags":["a:1"],"Created":1,"Size":10},
			{"Id":"bbbbbbbbbbbbbbbb","RepoTags":["b:1"],"Created":2,"Size":20},
			{"Id":"cccccccccccccccc","RepoTags":["c:1"],"Created":3,"Size":30}
		]`,
	})
	out, stderr, code := runTool(t, "images", "--limit", "2")
	if code != 0 {
		t.Fatalf("images failed: %s", stderr)
	}
	var result imagesResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if result.Total != 3 || len(result.Images) != 2 || result.Images[0].ID != "aaaaaaaaaaaa" {
		t.Fatalf("images: %+v", result)
	}
}

func TestNetworksAndVolumesAreSorted(t *testing.T) {
	fakeDaemon(t, map[string]string{
		"/networks": `[
			{"Id":"zzzzzzzzzzzzzzzz","Name":"zeta","Driver":"bridge","IPAM":{"Config":[{"Subnet":"10.0.0.0/24","Gateway":"10.0.0.1"}]},"Containers":{"a":{}}},
			{"Id":"aaaaaaaaaaaaaaaa","Name":"alpha","Driver":"bridge","Internal":true}
		]`,
		"/volumes": `{"Volumes":[
			{"Name":"zeta","Driver":"local"},
			{"Name":"alpha","Driver":"local","Mountpoint":"/var/lib/docker/volumes/alpha"}
		]}`,
	})
	out, stderr, code := runTool(t, "networks")
	if code != 0 {
		t.Fatalf("networks failed: %s", stderr)
	}
	var networks networksResult
	if err := json.Unmarshal([]byte(out), &networks); err != nil {
		t.Fatal(err)
	}
	if networks.Total != 2 || networks.Networks[0].Name != "alpha" ||
		networks.Networks[1].Name != "zeta" || !networks.Networks[0].Internal {
		t.Fatalf("networks: %+v", networks)
	}
	if got := networks.Networks[1]; len(got.Subnets) != 1 || got.Subnets[0] != "10.0.0.0/24" ||
		len(got.Gateways) != 1 || got.Containers != 1 {
		t.Fatalf("zeta: %+v", got)
	}

	out, stderr, code = runTool(t, "volumes")
	if code != 0 {
		t.Fatalf("volumes failed: %s", stderr)
	}
	var volumes volumesResult
	if err := json.Unmarshal([]byte(out), &volumes); err != nil {
		t.Fatal(err)
	}
	if volumes.Total != 2 || volumes.Volumes[0].Name != "alpha" || volumes.Volumes[1].Name != "zeta" {
		t.Fatalf("volumes: %+v", volumes)
	}
}

func TestDaemonStatusMessage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.WriteHeader(http.StatusInternalServerError)
		_, _ = writer.Write([]byte(`{"message":"container is not running"}`))
	}))
	t.Cleanup(server.Close)
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(server.URL, "http://"))
	_, stderr, code := runTool(t, "overview")
	if code == 0 || !strings.Contains(stderr, "container is not running") {
		t.Fatalf("code=%d stderr=%q", code, stderr)
	}
}

func TestUnsupportedDockerHost(t *testing.T) {
	t.Setenv("DOCKER_HOST", "ssh://deploy.example.com")
	if _, err := connect(); err == nil || !strings.Contains(err.Error(), "unsupported DOCKER_HOST") {
		t.Fatalf("connect error = %v", err)
	}
	t.Setenv("DOCKER_HOST", "unix://")
	if _, err := connect(); err == nil {
		t.Fatal("empty unix socket should fail")
	}
	t.Setenv("DOCKER_HOST", "tcp://")
	if _, err := connect(); err == nil {
		t.Fatal("empty tcp address should fail")
	}
}

func TestShortIDAndRounding(t *testing.T) {
	if shortID("sha256:0123456789abcdef") != "0123456789ab" {
		t.Fatal("sha256 prefix was not trimmed")
	}
	if shortID("0123456789abcdef") != "0123456789ab" {
		t.Fatal("long id was not shortened")
	}
	if shortID("abc") != "abc" {
		t.Fatal("short id changed")
	}
	if percent(1, 3) != 33.33 || percent(1, 0) != 0 {
		t.Fatalf("percent: %v %v", percent(1, 3), percent(1, 0))
	}
	if round2(1.006) != 1.01 || round2(2.344) != 2.34 {
		t.Fatalf("round2: %v %v", round2(1.006), round2(2.344))
	}
}

func TestCommandArgumentValidation(t *testing.T) {
	for _, args := range [][]string{
		{"containers", "--project", "../escape"},
		{"containers", "stray"},
		{"overview", "stray"},
		{"inspect"},
		{"inspect", "a", "b"},
		{"stats", "a", "b"},
	} {
		if _, _, code := runTool(t, args...); code != 2 {
			t.Errorf("%v: code=%d", args, code)
		}
	}
}

func TestWriteJSONEscapesHTMLDisabled(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := writeJSON(&stdout, &stderr, map[string]string{"cmd": "a && b < c"}); code != 0 {
		t.Fatalf("writeJSON failed: %s", stderr.String())
	}
	if !strings.Contains(stdout.String(), "a && b < c") {
		t.Fatalf("unexpected escaping: %s", stdout.String())
	}
}
