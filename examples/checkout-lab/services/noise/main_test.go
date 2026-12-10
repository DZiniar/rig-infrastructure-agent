package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLoadConfigDefaults(t *testing.T) {
	cfg, err := loadConfig(func(string) string { return "" })
	if err != nil {
		t.Fatalf("loadConfig: %v", err)
	}
	if cfg.healthPort != defaultPort {
		t.Fatalf("healthPort = %d, want %d", cfg.healthPort, defaultPort)
	}
	if cfg.minDelay != defaultMinMS*time.Millisecond || cfg.maxDelay != defaultMaxMS*time.Millisecond {
		t.Fatalf("delay range = %s..%s", cfg.minDelay, cfg.maxDelay)
	}
	if cfg.loggerURL != "http://127.0.0.1:8085" {
		t.Fatalf("loggerURL = %q", cfg.loggerURL)
	}
}

func TestLoadConfigOverrides(t *testing.T) {
	env := map[string]string{
		"HEALTH_PORT":    "9100",
		"LOGGER_URL":     "http://logger:8085",
		"INTERNAL_TOKEN": "secret",
		"NOISE_MIN_MS":   "100",
		"NOISE_MAX_MS":   "200",
		"NOISE_SEED":     "42",
	}
	cfg, err := loadConfig(func(key string) string { return env[key] })
	if err != nil {
		t.Fatalf("loadConfig: %v", err)
	}
	if cfg.healthPort != 9100 || cfg.minDelay != 100*time.Millisecond || cfg.maxDelay != 200*time.Millisecond {
		t.Fatalf("unexpected config: %+v", cfg)
	}
	if cfg.seed != 42 || cfg.loggerURL != "http://logger:8085" || cfg.internalToken != "secret" {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func TestLoadConfigRejectsBadValues(t *testing.T) {
	cases := []map[string]string{
		{"HEALTH_PORT": "nope"},
		{"HEALTH_PORT": "70000"},
		{"NOISE_MIN_MS": "-1"},
		{"NOISE_MAX_MS": "text"},
		{"NOISE_MIN_MS": "500", "NOISE_MAX_MS": "100"},
		{"NOISE_SEED": "abc"},
	}
	for _, env := range cases {
		if _, err := loadConfig(func(key string) string { return env[key] }); err == nil {
			t.Fatalf("loadConfig(%v) accepted invalid input", env)
		}
	}
}

func TestNextProducesValidEventsInRange(t *testing.T) {
	cfg := config{minDelay: 100 * time.Millisecond, maxDelay: 300 * time.Millisecond}
	gen := newGenerator(7, 100*time.Millisecond, 300*time.Millisecond)
	validLevels := map[string]bool{"debug": true, "info": true, "warn": true, "error": true}
	seen := map[string]bool{}
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)

	for i := 0; i < 2000; i++ {
		event, delay := gen.next(now)
		if delay < cfg.minDelay || delay > cfg.maxDelay {
			t.Fatalf("delay %s outside %s..%s", delay, cfg.minDelay, cfg.maxDelay)
		}
		if !validLevels[event.Level] {
			t.Fatalf("unknown level %q", event.Level)
		}
		if event.Service != serviceName || event.Message == "" || len(event.Meta) == 0 {
			t.Fatalf("incomplete event: %+v", event)
		}
		if _, err := time.Parse(time.RFC3339Nano, event.Timestamp); err != nil {
			t.Fatalf("bad timestamp %q: %v", event.Timestamp, err)
		}
		seen[event.Level] = true
	}
	for level := range validLevels {
		if !seen[level] {
			t.Fatalf("level %q never generated", level)
		}
	}
}

func TestGeneratorIsDeterministicForSeed(t *testing.T) {
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	first := newGenerator(99, 100*time.Millisecond, 300*time.Millisecond)
	second := newGenerator(99, 100*time.Millisecond, 300*time.Millisecond)
	for i := 0; i < 50; i++ {
		a, da := first.next(now)
		b, db := second.next(now)
		if da != db || a.Level != b.Level || a.Message != b.Message {
			t.Fatalf("event %d differs for the same seed", i)
		}
	}
}

func TestEncodeLineIsOneJSONObject(t *testing.T) {
	gen := newGenerator(3, 100*time.Millisecond, 300*time.Millisecond)
	event, _ := gen.next(time.Now())
	line, err := encodeLine(event)
	if err != nil {
		t.Fatalf("encodeLine: %v", err)
	}
	if !strings.HasSuffix(string(line), "\n") || strings.Count(string(line), "\n") != 1 {
		t.Fatalf("line is not a single newline-terminated record: %q", line)
	}
	var decoded Event
	if err := json.Unmarshal(line, &decoded); err != nil {
		t.Fatalf("event is not valid JSON: %v", err)
	}
	if decoded.Service != serviceName || decoded.Level != event.Level {
		t.Fatalf("round trip changed the event: %+v", decoded)
	}
}

func TestPosterSendsTokenAndEvent(t *testing.T) {
	var gotPath, gotToken string
	var got Event
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotToken = r.Header.Get("x-internal-token")
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.WriteHeader(http.StatusAccepted)
	}))
	defer server.Close()

	post := newPoster(config{loggerURL: server.URL, internalToken: "test-token"})
	event := Event{Timestamp: time.Now().UTC().Format(time.RFC3339Nano), Service: serviceName, Level: "info", Message: "request completed"}
	if err := post.send(context.Background(), event); err != nil {
		t.Fatalf("send: %v", err)
	}
	if gotPath != "/logs" || gotToken != "test-token" {
		t.Fatalf("path = %q, token = %q", gotPath, gotToken)
	}
	if got.Message != event.Message || got.Service != serviceName || got.Level != "info" {
		t.Fatalf("unexpected body: %+v", got)
	}
}

func TestPosterReportsRejectedEvent(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()

	post := newPoster(config{loggerURL: server.URL, internalToken: "token"})
	err := post.send(context.Background(), Event{Service: serviceName, Level: "info", Message: "x"})
	if err == nil || !strings.Contains(err.Error(), "500") {
		t.Fatalf("expected a 500 error, got %v", err)
	}
}
