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
	if cfg.interval != defaultInterval || cfg.startDelay != defaultStart {
		t.Fatalf("schedule = %s after %s", cfg.interval, cfg.startDelay)
	}
	if cfg.loggerURL != "http://127.0.0.1:8085" {
		t.Fatalf("loggerURL = %q", cfg.loggerURL)
	}
	if cfg.ordersURL != "http://127.0.0.1:8081" || cfg.catalogURL != "http://127.0.0.1:8084" {
		t.Fatalf("unexpected urls: %+v", cfg)
	}
}

func TestLoadConfigOverrides(t *testing.T) {
	env := map[string]string{
		"HEALTH_PORT":          "9100",
		"CATALOG_URL":          "http://catalog:8084",
		"ORDERS_URL":           "http://orders:8081",
		"LOGGER_URL":           "http://logger:8085",
		"INTERNAL_TOKEN":       "secret",
		"ACTIVITY_INTERVAL_MS": "60000",
		"ACTIVITY_START_MS":    "500",
		"ACTIVITY_SEED":        "42",
	}
	cfg, err := loadConfig(func(key string) string { return env[key] })
	if err != nil {
		t.Fatalf("loadConfig: %v", err)
	}
	if cfg.healthPort != 9100 || cfg.interval != time.Minute || cfg.startDelay != 500*time.Millisecond {
		t.Fatalf("unexpected config: %+v", cfg)
	}
	if cfg.seed != 42 || cfg.loggerURL != "http://logger:8085" || cfg.internalToken != "secret" {
		t.Fatalf("unexpected config: %+v", cfg)
	}
	if cfg.catalogURL != "http://catalog:8084" || cfg.ordersURL != "http://orders:8081" {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func TestLoadConfigRejectsBadValues(t *testing.T) {
	cases := []map[string]string{
		{"HEALTH_PORT": "nope"},
		{"HEALTH_PORT": "70000"},
		{"ACTIVITY_INTERVAL_MS": "0"},
		{"ACTIVITY_INTERVAL_MS": "-1"},
		{"ACTIVITY_INTERVAL_MS": "text"},
		{"ACTIVITY_START_MS": "-1"},
		{"ACTIVITY_SEED": "abc"},
	}
	for _, env := range cases {
		if _, err := loadConfig(func(key string) string { return env[key] }); err == nil {
			t.Fatalf("loadConfig(%v) accepted invalid input", env)
		}
	}
}

func testProducts() []Product {
	return []Product{
		{SKU: "SKU-MUG", Name: "Rig mug", PriceCents: 1200, Currency: "EUR"},
		{SKU: "SKU-TSHIRT", Name: "Rig T-shirt", PriceCents: 1900, Currency: "EUR"},
		{SKU: "SKU-CAP", Name: "Rig cap", PriceCents: 2400, Currency: "EUR"},
	}
}

func TestGeneratorBuildsPlausibleCarts(t *testing.T) {
	gen := newGenerator(7)
	products := testProducts()
	cards := map[string]bool{}

	for i := 0; i < 500; i++ {
		customer, order := gen.cart(products)
		if !strings.Contains(customer, "@example.test") {
			t.Fatalf("unknown customer %q", customer)
		}
		if len(order.Items) < 1 || len(order.Items) > 3 {
			t.Fatalf("cart has %d items", len(order.Items))
		}
		seen := map[string]bool{}
		for _, item := range order.Items {
			if seen[item.SKU] {
				t.Fatalf("duplicate sku %q in cart", item.SKU)
			}
			seen[item.SKU] = true
			if item.Qty < 1 || item.Qty > 2 {
				t.Fatalf("qty %d outside 1..2", item.Qty)
			}
		}
		if order.Customer != customer {
			t.Fatalf("order customer %q differs from %q", order.Customer, customer)
		}
		cards[order.Card] = true
	}

	if !cards[defaultCard] || !cards[declinedCard] {
		t.Fatalf("both cards should appear, got %v", cards)
	}
}

func TestCartIsDeterministicForSeed(t *testing.T) {
	first := newGenerator(99)
	second := newGenerator(99)
	for i := 0; i < 50; i++ {
		aCustomer, a := first.cart(testProducts())
		bCustomer, b := second.cart(testProducts())
		if aCustomer != bCustomer || a.Card != b.Card || len(a.Items) != len(b.Items) {
			t.Fatalf("cart %d differs for the same seed", i)
		}
		for j := range a.Items {
			if a.Items[j] != b.Items[j] {
				t.Fatalf("cart %d differs for the same seed", i)
			}
		}
	}
}

func TestCyclePlacesARealOrder(t *testing.T) {
	products := testProducts()
	var got orderRequest
	var gotToken string

	catalog := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/products" {
			t.Errorf("catalog path = %q", r.URL.Path)
		}
		_ = json.NewEncoder(w).Encode(productList{Products: products})
	}))
	defer catalog.Close()

	orders := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/orders" || r.Method != http.MethodPost {
			t.Errorf("orders call = %s %s", r.Method, r.URL.Path)
		}
		gotToken = r.Header.Get("x-internal-token")
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Errorf("decode order: %v", err)
		}
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(orderResponse{
			ID:         "ord_test",
			Status:     "paid",
			TotalCents: 3600,
			Currency:   "EUR",
		})
	}))
	defer orders.Close()

	cfg := config{
		catalogURL:    catalog.URL,
		ordersURL:     orders.URL,
		internalToken: "test-token",
	}
	event := newShop(cfg).cycle(context.Background(), newGenerator(5), time.Now())

	if gotToken != "test-token" {
		t.Fatalf("internal token = %q", gotToken)
	}
	if got.Customer == "" || len(got.Items) == 0 {
		t.Fatalf("orders received an empty checkout: %+v", got)
	}
	if event.Service != serviceName || event.Level != "info" {
		t.Fatalf("unexpected event: %+v", event)
	}
	if !strings.Contains(event.Message, "ordered") {
		t.Fatalf("message does not describe the order: %q", event.Message)
	}
	if event.Meta["orderId"] != "ord_test" || len(event.Meta) == 0 {
		t.Fatalf("event meta = %v", event.Meta)
	}
}

func TestCycleReportsDeclinedPayment(t *testing.T) {
	catalog := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(productList{Products: testProducts()})
	}))
	defer catalog.Close()

	orders := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(orderResponse{
			ID:          "ord_declined",
			Status:      "payment_failed",
			FailureCode: "card_declined",
		})
	}))
	defer orders.Close()

	event := newShop(config{catalogURL: catalog.URL, ordersURL: orders.URL}).
		cycle(context.Background(), newGenerator(3), time.Now())
	if event.Level != "warn" || !strings.Contains(event.Message, "declined") {
		t.Fatalf("unexpected event: %+v", event)
	}
	if event.Meta["code"] != "card_declined" {
		t.Fatalf("event meta = %v", event.Meta)
	}
}

func TestCycleReportsCatalogFailure(t *testing.T) {
	catalog := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer catalog.Close()

	event := newShop(config{catalogURL: catalog.URL, ordersURL: "http://127.0.0.1:1"}).
		cycle(context.Background(), newGenerator(3), time.Now())
	if event.Level != "error" || !strings.Contains(event.Message, "checkout failed") {
		t.Fatalf("unexpected event: %+v", event)
	}
	if !strings.Contains(event.Message, "500") {
		t.Fatalf("message should carry the failure: %q", event.Message)
	}
}

func TestEncodeLineIsOneJSONObject(t *testing.T) {
	event := successEvent(time.Now(), "alice@example.test", orderRequest{
		Customer: "alice@example.test",
		Items:    []OrderItem{{SKU: "SKU-MUG", Qty: 2}},
		Card:     defaultCard,
	}, testProducts(), orderResponse{ID: "ord_1", Status: "paid", TotalCents: 2400, Currency: "EUR"})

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
	event := Event{Timestamp: time.Now().UTC().Format(time.RFC3339Nano), Service: serviceName, Level: "info", Message: "alice@example.test ordered Rig mug"}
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
