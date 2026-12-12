// Command activity simulates shoppers in the checkout-lab store.
//
// Every ACTIVITY_INTERVAL_MS it picks a customer and a small cart from the
// catalog, places a real order through the orders service and writes one
// structured log line about the outcome. Because the order is real, the demo
// shows the whole chain: orders calls payments, payments calls notifications,
// and every service posts its own event to the logger.
//
// The service is a static Go binary on a scratch image with an internal health
// endpoint, so it stays small next to the Node images.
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
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	serviceName     = "activity"
	defaultPort     = 8090
	defaultInterval = 60 * time.Second
	defaultStart    = 3 * time.Second
	requestTimeout  = 5 * time.Second
	postTimeout     = 3 * time.Second
	defaultCard     = "4242 4242 4242 4242"
	declinedCard    = "4000 0000 0000 0002"
)

// Event is one generated log record. The logger accepts the same shape.
type Event struct {
	Timestamp string         `json:"ts"`
	Service   string         `json:"service"`
	Level     string         `json:"level"`
	Message   string         `json:"message"`
	Meta      map[string]any `json:"meta,omitempty"`
}

// Product mirrors one item of the catalog response.
type Product struct {
	SKU        string `json:"sku"`
	Name       string `json:"name"`
	PriceCents int    `json:"priceCents"`
	Currency   string `json:"currency"`
}

type productList struct {
	Products []Product `json:"products"`
}

// OrderItem is what the orders service expects in a checkout request.
type OrderItem struct {
	SKU string `json:"sku"`
	Qty int    `json:"qty"`
}

type orderRequest struct {
	Customer string      `json:"customer"`
	Items    []OrderItem `json:"items"`
	Card     string      `json:"card"`
}

type orderResponse struct {
	ID          string `json:"id"`
	Status      string `json:"status"`
	TotalCents  int    `json:"totalCents"`
	Currency    string `json:"currency"`
	FailureCode string `json:"failureCode"`
}

type config struct {
	healthPort    int
	catalogURL    string
	ordersURL     string
	loggerURL     string
	internalToken string
	interval      time.Duration
	startDelay    time.Duration
	seed          uint64
}

func loadConfig(getenv func(string) string) (config, error) {
	cfg := config{
		healthPort:    defaultPort,
		catalogURL:    "http://127.0.0.1:8084",
		ordersURL:     "http://127.0.0.1:8081",
		loggerURL:     "http://127.0.0.1:8085",
		internalToken: "dev-internal-token",
		interval:      defaultInterval,
		startDelay:    defaultStart,
	}
	if value := getenv("HEALTH_PORT"); value != "" {
		port, err := strconv.Atoi(value)
		if err != nil || port < 1 || port > 65535 {
			return config{}, fmt.Errorf("HEALTH_PORT must be a port, got %q", value)
		}
		cfg.healthPort = port
	}
	if value := getenv("CATALOG_URL"); value != "" {
		cfg.catalogURL = value
	}
	if value := getenv("ORDERS_URL"); value != "" {
		cfg.ordersURL = value
	}
	if value := getenv("LOGGER_URL"); value != "" {
		cfg.loggerURL = value
	}
	if value := getenv("INTERNAL_TOKEN"); value != "" {
		cfg.internalToken = value
	}
	if value := getenv("ACTIVITY_INTERVAL_MS"); value != "" {
		ms, err := strconv.Atoi(value)
		if err != nil || ms <= 0 {
			return config{}, fmt.Errorf("ACTIVITY_INTERVAL_MS must be a positive integer, got %q", value)
		}
		cfg.interval = time.Duration(ms) * time.Millisecond
	}
	if value := getenv("ACTIVITY_START_MS"); value != "" {
		ms, err := strconv.Atoi(value)
		if err != nil || ms < 0 {
			return config{}, fmt.Errorf("ACTIVITY_START_MS must be a non-negative integer, got %q", value)
		}
		cfg.startDelay = time.Duration(ms) * time.Millisecond
	}
	if value := getenv("ACTIVITY_SEED"); value != "" {
		if value == "0" {
			return cfg, nil
		}
		seed, err := strconv.ParseUint(value, 10, 64)
		if err != nil {
			return config{}, fmt.Errorf("ACTIVITY_SEED must be an unsigned integer, got %q", value)
		}
		cfg.seed = seed
	}
	return cfg, nil
}

// randomSeed returns a different stream per container start unless
// ACTIVITY_SEED pins it for a reproducible demo or a test.
func randomSeed() uint64 {
	return uint64(time.Now().UnixNano()) ^ uint64(os.Getpid())<<32
}

var customers = []string{
	"alice@example.test",
	"bob@example.test",
	"carol@example.test",
	"dave@example.test",
	"erin@example.test",
}

type generator struct {
	rng *rand.Rand
}

func newGenerator(seed uint64) *generator {
	if seed == 0 {
		seed = randomSeed()
	}
	return &generator{rng: rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15))}
}

func pick[T any](rng *rand.Rand, values []T) T {
	return values[rng.IntN(len(values))]
}

// cart returns one customer and the order body for a plausible basket: one to
// three different products, one or two of each, and now and then the test card
// that always declines.
func (g *generator) cart(products []Product) (string, orderRequest) {
	customer := pick(g.rng, customers)
	items := make([]OrderItem, 0, 3)
	if len(products) > 0 {
		count := 1 + g.rng.IntN(3)
		if count > len(products) {
			count = len(products)
		}
		for _, index := range g.rng.Perm(len(products))[:count] {
			items = append(items, OrderItem{
				SKU: products[index].SKU,
				Qty: 1 + g.rng.IntN(2),
			})
		}
	}
	card := defaultCard
	if g.rng.IntN(8) == 0 {
		card = declinedCard
	}
	return customer, orderRequest{Customer: customer, Items: items, Card: card}
}

func itemSummary(items []OrderItem, products []Product) string {
	names := make(map[string]string, len(products))
	for _, product := range products {
		names[product.SKU] = product.Name
	}
	parts := make([]string, 0, len(items))
	for _, item := range items {
		name := names[item.SKU]
		if name == "" {
			name = item.SKU
		}
		parts = append(parts, fmt.Sprintf("%d× %s", item.Qty, name))
	}
	return strings.Join(parts, ", ")
}

func itemsMeta(items []OrderItem) []map[string]any {
	meta := make([]map[string]any, 0, len(items))
	for _, item := range items {
		meta = append(meta, map[string]any{"sku": item.SKU, "qty": item.Qty})
	}
	return meta
}

func last4(card string) string {
	digits := strings.ReplaceAll(card, " ", "")
	if len(digits) <= 4 {
		return digits
	}
	return digits[len(digits)-4:]
}

func successEvent(now time.Time, customer string, req orderRequest, products []Product, order orderResponse) Event {
	message := fmt.Sprintf(
		"%s ordered %s for %.2f %s (%s)",
		customer,
		itemSummary(req.Items, products),
		float64(order.TotalCents)/100,
		order.Currency,
		order.ID,
	)
	return Event{
		Timestamp: now.UTC().Format(time.RFC3339Nano),
		Service:   serviceName,
		Level:     "info",
		Message:   message,
		Meta: map[string]any{
			"customer":   customer,
			"items":      itemsMeta(req.Items),
			"orderId":    order.ID,
			"totalCents": order.TotalCents,
			"currency":   order.Currency,
			"cardLast4":  last4(req.Card),
			"status":     order.Status,
		},
	}
}

func declinedEvent(now time.Time, customer string, req orderRequest, products []Product, order orderResponse) Event {
	return Event{
		Timestamp: now.UTC().Format(time.RFC3339Nano),
		Service:   serviceName,
		Level:     "warn",
		Message: fmt.Sprintf(
			"payment declined for %s: %s (card ending %s)",
			customer,
			itemSummary(req.Items, products),
			last4(req.Card),
		),
		Meta: map[string]any{
			"customer":  customer,
			"items":     itemsMeta(req.Items),
			"orderId":   order.ID,
			"cardLast4": last4(req.Card),
			"code":      order.FailureCode,
		},
	}
}

func failureEvent(now time.Time, customer string, req orderRequest, reason error) Event {
	return Event{
		Timestamp: now.UTC().Format(time.RFC3339Nano),
		Service:   serviceName,
		Level:     "error",
		Message:   fmt.Sprintf("checkout failed for %s: %v", customer, reason),
		Meta: map[string]any{
			"customer": customer,
			"items":    itemsMeta(req.Items),
			"error":    reason.Error(),
		},
	}
}

type shop struct {
	catalogURL string
	ordersURL  string
	token      string
	client     *http.Client
}

func newShop(cfg config) *shop {
	return &shop{
		catalogURL: cfg.catalogURL,
		ordersURL:  cfg.ordersURL,
		token:      cfg.internalToken,
		client:     &http.Client{Timeout: requestTimeout},
	}
}

func (s *shop) call(ctx context.Context, method, url string, payload any) ([]byte, int, error) {
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return nil, 0, err
		}
		body = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, body)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("accept", "application/json")
	req.Header.Set("x-internal-token", s.token)
	if payload != nil {
		req.Header.Set("content-type", "application/json")
	}
	response, err := s.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return nil, response.StatusCode, err
	}
	return raw, response.StatusCode, nil
}

func (s *shop) products(ctx context.Context) ([]Product, error) {
	raw, status, err := s.call(ctx, http.MethodGet, s.catalogURL+"/products", nil)
	if err != nil {
		return nil, err
	}
	if status < 200 || status > 299 {
		return nil, fmt.Errorf("catalog returned %d", status)
	}
	var list productList
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, fmt.Errorf("catalog response: %w", err)
	}
	return list.Products, nil
}

func (s *shop) placeOrder(ctx context.Context, order orderRequest) (orderResponse, error) {
	raw, status, err := s.call(ctx, http.MethodPost, s.ordersURL+"/orders", order)
	if err != nil {
		return orderResponse{}, err
	}
	if status < 200 || status > 299 {
		return orderResponse{}, fmt.Errorf("orders returned %d", status)
	}
	var placed orderResponse
	if err := json.Unmarshal(raw, &placed); err != nil {
		return orderResponse{}, fmt.Errorf("orders response: %w", err)
	}
	return placed, nil
}

// cycle runs one simulated shopping session and returns the event that
// describes it. A non-nil error only means the session could not be started.
func (s *shop) cycle(ctx context.Context, gen *generator, now time.Time) Event {
	products, err := s.products(ctx)
	if err != nil {
		customer := pick(gen.rng, customers)
		return failureEvent(now, customer, orderRequest{Customer: customer}, err)
	}
	if len(products) == 0 {
		customer := pick(gen.rng, customers)
		return failureEvent(now, customer, orderRequest{Customer: customer}, errors.New("catalog is empty"))
	}

	customer, req := gen.cart(products)
	order, err := s.placeOrder(ctx, req)
	if err != nil {
		return failureEvent(now, customer, req, err)
	}
	if order.Status == "payment_failed" {
		return declinedEvent(now, customer, req, products, order)
	}
	return successEvent(now, customer, req, products, order)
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
	orders    atomic.Int64
}

func healthHandler(c *counters, interval time.Duration, started time.Time) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json; charset=utf-8")
		w.Header().Set("cache-control", "no-store")
		body := map[string]any{
			"status":     "ok",
			"service":    serviceName,
			"uptime_s":   int(time.Since(started).Seconds()),
			"emitted":    c.emitted.Load(),
			"delivered":  c.delivered.Load(),
			"failed":     c.failed.Load(),
			"orders":     c.orders.Load(),
			"interval_s": int(interval.Seconds()),
		}
		_ = json.NewEncoder(w).Encode(body)
	}
}

func serveHealth(port int, c *counters, interval time.Duration, started time.Time) *http.Server {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", healthHandler(c, interval, started))
	server := &http.Server{
		Addr:              fmt.Sprintf(":%d", port),
		Handler:           mux,
		ReadHeaderTimeout: 3 * time.Second,
	}
	go func() {
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("activity: health server failed: %v", err)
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

func run(ctx context.Context, cfg config, out io.Writer, post *poster, gen *generator, shop *shop, c *counters) {
	delay := cfg.startDelay
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = cfg.interval

		event := shop.cycle(ctx, gen, time.Now())
		line, err := encodeLine(event)
		if err != nil {
			log.Printf("activity: encode event: %v", err)
		} else if _, err := out.Write(line); err != nil {
			log.Printf("activity: write event: %v", err)
		}
		c.emitted.Add(1)
		if event.Level == "info" {
			c.orders.Add(1)
		}

		postCtx, cancel := context.WithTimeout(ctx, postTimeout)
		err = post.send(postCtx, event)
		cancel()
		if err != nil {
			c.failed.Add(1)
			log.Printf("activity: deliver event: %v", err)
		} else {
			c.delivered.Add(1)
		}
	}
}

func main() {
	check := flag.Bool("check", false, "probe the local health endpoint and exit")
	flag.Parse()

	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		log.Fatalf("activity: %v", err)
	}
	if *check {
		if err := checkHealth(cfg); err != nil {
			log.Printf("activity: health check failed: %v", err)
			os.Exit(1)
		}
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	started := time.Now()
	var c counters
	server := serveHealth(cfg.healthPort, &c, cfg.interval, started)
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
	}()

	log.Printf(
		"activity: placing a simulated order every %s after %s, orders %s, catalog %s, health :%d",
		cfg.interval, cfg.startDelay, cfg.ordersURL, cfg.catalogURL, cfg.healthPort,
	)
	run(ctx, cfg, os.Stdout, newPoster(cfg), newGenerator(cfg.seed), newShop(cfg), &c)
}
