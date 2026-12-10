// Command noise is the checkout-lab log generator.
//
// It prints one random structured log line to stdout on a jittered interval and
// mirrors the same event to the logger sink, so the stack always has fresh,
// plausible-looking activity to inspect. The service is deliberately tiny: a
// static Go binary on a scratch image, with an internal health endpoint.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	serviceName  = "noise"
	defaultPort  = 8090
	defaultMinMS = 800
	defaultMaxMS = 4000
	postTimeout  = 3 * time.Second
)

// Event is one generated log record. The logger accepts the same shape.
type Event struct {
	Timestamp string         `json:"ts"`
	Service   string         `json:"service"`
	Level     string         `json:"level"`
	Message   string         `json:"message"`
	Meta      map[string]any `json:"meta,omitempty"`
}

type config struct {
	healthPort    int
	loggerURL     string
	internalToken string
	minDelay      time.Duration
	maxDelay      time.Duration
	seed          uint64
}

func loadConfig(getenv func(string) string) (config, error) {
	cfg := config{
		healthPort:    defaultPort,
		loggerURL:     "http://127.0.0.1:8085",
		internalToken: "dev-internal-token",
		minDelay:      defaultMinMS * time.Millisecond,
		maxDelay:      defaultMaxMS * time.Millisecond,
	}
	if value := getenv("HEALTH_PORT"); value != "" {
		port, err := strconv.Atoi(value)
		if err != nil || port < 1 || port > 65535 {
			return config{}, fmt.Errorf("HEALTH_PORT must be a port, got %q", value)
		}
		cfg.healthPort = port
	}
	if value := getenv("LOGGER_URL"); value != "" {
		cfg.loggerURL = value
	}
	if value := getenv("INTERNAL_TOKEN"); value != "" {
		cfg.internalToken = value
	}
	if value := getenv("NOISE_MIN_MS"); value != "" {
		ms, err := strconv.Atoi(value)
		if err != nil || ms < 0 {
			return config{}, fmt.Errorf("NOISE_MIN_MS must be a non-negative integer, got %q", value)
		}
		cfg.minDelay = time.Duration(ms) * time.Millisecond
	}
	if value := getenv("NOISE_MAX_MS"); value != "" {
		ms, err := strconv.Atoi(value)
		if err != nil || ms < 0 {
			return config{}, fmt.Errorf("NOISE_MAX_MS must be a non-negative integer, got %q", value)
		}
		cfg.maxDelay = time.Duration(ms) * time.Millisecond
	}
	if cfg.maxDelay < cfg.minDelay {
		return config{}, errors.New("NOISE_MAX_MS must be greater than or equal to NOISE_MIN_MS")
	}
	if value := getenv("NOISE_SEED"); value != "" {
		if value == "0" {
			return cfg, nil
		}
		seed, err := strconv.ParseUint(value, 10, 64)
		if err != nil {
			return config{}, fmt.Errorf("NOISE_SEED must be an unsigned integer, got %q", value)
		}
		cfg.seed = seed
	}
	return cfg, nil
}

// randomSeed returns a different stream per container start unless NOISE_SEED
// pins it for a reproducible demo or a test.
func randomSeed() uint64 {
	return uint64(time.Now().UnixNano()) ^ uint64(os.Getpid())<<32
}

type generator struct {
	rng      *rand.Rand
	minDelay time.Duration
	maxDelay time.Duration
}

func newGenerator(seed uint64, minDelay, maxDelay time.Duration) *generator {
	if seed == 0 {
		seed = randomSeed()
	}
	return &generator{
		rng:      rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15)),
		minDelay: minDelay,
		maxDelay: maxDelay,
	}
}

var levels = []struct {
	name   string
	weight int
}{
	{"debug", 20},
	{"info", 55},
	{"warn", 18},
	{"error", 7},
}

var routes = []string{
	"/api/orders",
	"/api/products",
	"/api/checkout",
	"/api/notifications",
	"/healthz",
}

var skus = []string{"SKU-MUG", "SKU-TEE", "SKU-STICKER", "SKU-NOTEBOOK"}

var channels = []string{"email", "sms", "webhook"}

var upstreams = []string{"payments", "catalog", "notifications", "logger"}

type template struct {
	message string
	meta    func(*rand.Rand) map[string]any
}

var templates = []template{
	{
		message: "request completed",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"method":      pick(rng, []string{"GET", "POST"}),
				"route":       pick(rng, routes),
				"status":      pick(rng, []int{200, 200, 201, 204, 404, 429, 500}),
				"duration_ms": 5 + rng.IntN(900),
			}
		},
	},
	{
		message: "cache lookup",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"key":     fmt.Sprintf("product:%s", pick(rng, skus)),
				"hit":     rng.IntN(4) != 0,
				"ttl_s":   30 + rng.IntN(300),
				"entries": rng.IntN(500),
			}
		},
	},
	{
		message: "order pipeline tick",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"pending":     rng.IntN(12),
				"duration_ms": 3 + rng.IntN(160),
			}
		},
	},
	{
		message: "payment retry scheduled",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"attempt":    1 + rng.IntN(3),
				"backoff_ms": 250 * (1 + rng.IntN(4)),
				"provider":   "stubpay",
				"order_id":   fmt.Sprintf("ord_%08x", rng.Uint32()),
			}
		},
	},
	{
		message: "catalog price refresh",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"sku":         pick(rng, skus),
				"price_cents": 500 + rng.IntN(4000),
				"source":      "in-memory",
			}
		},
	},
	{
		message: "notification dispatch",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"channel": pick(rng, channels),
				"queued":  rng.IntN(20),
				"msg_id":  fmt.Sprintf("msg_%08x", rng.Uint32()),
			}
		},
	},
	{
		message: "health probe",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"target":  pick(rng, []string{"catalog", "orders", "payments", "notifications", "logger"}),
				"up":      rng.IntN(10) != 0,
				"latency": 1 + rng.IntN(40),
			}
		},
	},
	{
		message: "worker heartbeat",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"worker":      fmt.Sprintf("worker-%d", 1+rng.IntN(4)),
				"queue_depth": rng.IntN(64),
				"memory_mb":   24 + rng.IntN(120),
			}
		},
	},
	{
		message: "rate limit applied",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"client":      fmt.Sprintf("10.0.%d.%d", rng.IntN(8), 1+rng.IntN(254)),
				"tokens_left": rng.IntN(5),
				"window_s":    60,
			}
		},
	},
	{
		message: "upstream timeout",
		meta: func(rng *rand.Rand) map[string]any {
			return map[string]any{
				"upstream":   pick(rng, upstreams),
				"timeout_ms": 500 + rng.IntN(2500),
				"retrying":   true,
			}
		},
	},
}

func (g *generator) next(now time.Time) (Event, time.Duration) {
	level := pickLevel(g.rng)
	tpl := templates[g.rng.IntN(len(templates))]
	event := Event{
		Timestamp: now.UTC().Format(time.RFC3339Nano),
		Service:   serviceName,
		Level:     level,
		Message:   tpl.message,
		Meta:      tpl.meta(g.rng),
	}
	span := int64(g.maxDelay - g.minDelay)
	delay := g.minDelay
	if span > 0 {
		delay += time.Duration(g.rng.Int64N(span + 1))
	}
	return event, delay
}

func pickLevel(rng *rand.Rand) string {
	total := 0
	for _, level := range levels {
		total += level.weight
	}
	roll := rng.IntN(total)
	for _, level := range levels {
		roll -= level.weight
		if roll < 0 {
			return level.name
		}
	}
	return "info"
}

func pick[T any](rng *rand.Rand, values []T) T {
	return values[rng.IntN(len(values))]
}

func encodeLine(event Event) ([]byte, error) {
	payload, err := json.Marshal(event)
	if err != nil {
		return nil, err
	}
	return append(payload, '\n'), nil
}

type poster struct {
	url    string
	token  string
	client *http.Client
}

func newPoster(cfg config) *poster {
	return &poster{
		url:    cfg.loggerURL,
		token:  cfg.internalToken,
		client: &http.Client{Timeout: postTimeout},
	}
}

func (p *poster) send(ctx context.Context, event Event) error {
	payload, err := json.Marshal(event)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.url+"/logs", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("x-internal-token", p.token)
	response, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, response.Body)
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return fmt.Errorf("logger returned %s", response.Status)
	}
	return nil
}

type counters struct {
	emitted   atomic.Int64
	delivered atomic.Int64
	failed    atomic.Int64
}

func healthHandler(c *counters, started time.Time) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json; charset=utf-8")
		w.Header().Set("cache-control", "no-store")
		body := map[string]any{
			"status":    "ok",
			"service":   serviceName,
			"uptime_s":  int(time.Since(started).Seconds()),
			"emitted":   c.emitted.Load(),
			"delivered": c.delivered.Load(),
			"failed":    c.failed.Load(),
		}
		_ = json.NewEncoder(w).Encode(body)
	}
}

func serveHealth(port int, c *counters, started time.Time) *http.Server {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", healthHandler(c, started))
	server := &http.Server{
		Addr:              fmt.Sprintf(":%d", port),
		Handler:           mux,
		ReadHeaderTimeout: 3 * time.Second,
	}
	go func() {
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("noise: health server failed: %v", err)
		}
	}()
	return server
}

func checkHealth(cfg config) error {
	client := &http.Client{Timeout: 2 * time.Second}
	url := fmt.Sprintf("http://127.0.0.1:%d/healthz", cfg.healthPort)
	response, err := client.Get(url)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("health returned %s", response.Status)
	}
	return nil
}

func run(ctx context.Context, cfg config, out io.Writer, post *poster, gen *generator, c *counters) {
	for {
		event, delay := gen.next(time.Now())
		line, err := encodeLine(event)
		if err != nil {
			log.Printf("noise: encode event: %v", err)
		} else if _, err := out.Write(line); err != nil {
			log.Printf("noise: write event: %v", err)
		}
		c.emitted.Add(1)

		postCtx, cancel := context.WithTimeout(ctx, postTimeout)
		err = post.send(postCtx, event)
		cancel()
		if err != nil {
			c.failed.Add(1)
			log.Printf("noise: deliver event: %v", err)
		} else {
			c.delivered.Add(1)
		}

		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}

func main() {
	check := flag.Bool("check", false, "probe the local health endpoint and exit")
	flag.Parse()

	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		log.Fatalf("noise: %v", err)
	}
	if *check {
		if err := checkHealth(cfg); err != nil {
			log.Printf("noise: health check failed: %v", err)
			os.Exit(1)
		}
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	started := time.Now()
	var c counters
	server := serveHealth(cfg.healthPort, &c, started)
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
	}()

	log.Printf(
		"noise: generating logs every %s..%s, logger %s, health :%d",
		cfg.minDelay, cfg.maxDelay, cfg.loggerURL, cfg.healthPort,
	)
	run(ctx, cfg, os.Stdout, newPoster(cfg), newGenerator(cfg.seed, cfg.minDelay, cfg.maxDelay), &c)
}
