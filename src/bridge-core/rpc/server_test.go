package rpc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
)

type harness struct {
	t        *testing.T
	srv      *Server
	in       *io.PipeWriter
	lines    chan map[string]any
	served   chan error
	stderr   *syncBuffer
	shutdown atomic.Int32
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func newHarness(t *testing.T, cfg Config, setup func(*Server)) *harness {
	t.Helper()
	h := &harness{t: t, lines: make(chan map[string]any, 1024), served: make(chan error, 1), stderr: &syncBuffer{}}
	if cfg.Info.Bridge == "" {
		cfg.Info = Info{Bridge: "echo", Version: "1.2.3", Capabilities: []string{"echo"}}
	}
	cfg.Logger = redact.NewLogger(h.stderr, "test")
	userHook := cfg.OnShutdown
	cfg.OnShutdown = func(ctx context.Context) {
		h.shutdown.Add(1)
		if userHook != nil {
			userHook(ctx)
		}
	}
	h.srv = NewServer(cfg)
	if setup != nil {
		setup(h.srv)
	}
	inReader, inWriter := io.Pipe()
	outReader, outWriter := io.Pipe()
	h.in = inWriter
	go func() {
		scanner := bufio.NewScanner(outReader)
		scanner.Buffer(make([]byte, 1<<20), 1<<20)
		for scanner.Scan() {
			var msg map[string]any
			if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
				t.Errorf("stdout line is not JSON: %q", scanner.Text())
				continue
			}
			h.lines <- msg
		}
	}()
	go func() {
		h.served <- h.srv.Serve(context.Background(), inReader, outWriter)
		_ = outWriter.Close()
	}()
	t.Cleanup(func() { _ = inWriter.Close() })
	return h
}

func (h *harness) send(line string) {
	h.t.Helper()
	if _, err := io.WriteString(h.in, line+"\n"); err != nil {
		h.t.Fatalf("write: %v", err)
	}
}

func (h *harness) call(id int, method string, params any) {
	h.t.Helper()
	encoded, _ := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	h.send(string(encoded))
}

func (h *harness) next() map[string]any {
	h.t.Helper()
	select {
	case msg := <-h.lines:
		return msg
	case <-time.After(5 * time.Second):
		h.t.Fatal("timed out waiting for a stdout line")
		return nil
	}
}

func (h *harness) responses(n int) map[int]map[string]any {
	h.t.Helper()
	out := make(map[int]map[string]any, n)
	for len(out) < n {
		msg := h.next()
		if id, ok := msg["id"].(float64); ok {
			out[int(id)] = msg
		}
	}
	return out
}

func expectError(t *testing.T, msg map[string]any, id int, code string) {
	t.Helper()
	if msg["ok"] != false || msg["errorCode"] != code || int(msg["id"].(float64)) != id {
		t.Fatalf("expected %s for id %d, got %v", code, id, msg)
	}
	if text, _ := msg["error"].(string); text == "" {
		t.Fatalf("error text missing: %v", msg)
	}
}

func TestHelloPingAndBuiltins(t *testing.T) {
	h := newHarness(t, Config{}, func(s *Server) {
		s.Register("echo", func(ctx context.Context, p json.RawMessage) (any, error) { return p, nil })
	})
	h.call(1, "hello", nil)
	hello := h.next()
	data := hello["data"].(map[string]any)
	if hello["ok"] != true || data["protocolVersion"].(float64) != 3 || data["bridge"] != "echo" || data["bridgeVersion"] != "1.2.3" {
		t.Fatalf("bad hello: %v", hello)
	}
	if data["limits"].(map[string]any)["maxLineBytes"].(float64) != MaxLineBytes {
		t.Fatalf("hello limits miss maxLineBytes: %v", data)
	}
	if methods := data["methods"].([]any); len(methods) != 1 || methods[0] != "echo" {
		t.Fatalf("hello methods: %v", data["methods"])
	}

	before := time.Now().UnixMilli()
	h.call(2, "ping", nil)
	ping := h.next()
	if now := int64(ping["data"].(map[string]any)["now"].(float64)); now < before {
		t.Fatalf("ping now too small: %v", ping)
	}

	h.call(3, "echo", map[string]any{"a": "b"})
	echo := h.next()
	if echo["data"].(map[string]any)["a"] != "b" {
		t.Fatalf("echo: %v", echo)
	}
}

func TestFramingErrors(t *testing.T) {
	h := newHarness(t, Config{MaxLineBytes: 1024}, nil)

	h.send(`{"id":7,"method":`)
	expectError(t, h.next(), 7, CodeBadRequest)

	h.send(`not json at all`)
	expectError(t, h.next(), 0, CodeBadRequest)

	h.send(`{"method":"ping"}`)
	expectError(t, h.next(), 0, CodeBadRequest)

	h.send(`{"id":"4","method":"ping"}`)
	expectError(t, h.next(), 0, CodeBadRequest)

	h.send(`{"id":5}`)
	expectError(t, h.next(), 5, CodeBadRequest)

	h.call(6, "nope", nil)
	expectError(t, h.next(), 6, CodeUnknownMethod)

	// Oversized line, written in several chunks, then a normal request.
	huge := `{"id":9,"method":"echo","params":{"x":"` + strings.Repeat("a", 5000) + `"}}`
	for i := 0; i < len(huge); i += 700 {
		end := min(i+700, len(huge))
		if _, err := io.WriteString(h.in, huge[i:end]); err != nil {
			t.Fatal(err)
		}
	}
	h.send("")
	expectError(t, h.next(), 9, CodeBadRequest)

	h.send("")
	h.call(10, "ping", nil)
	if msg := h.next(); msg["ok"] != true || msg["id"].(float64) != 10 {
		t.Fatalf("server did not recover after oversized line: %v", msg)
	}
}

func TestOrderedSameKeyKeepsArrivalOrder(t *testing.T) {
	var mu sync.Mutex
	var order []int
	h := newHarness(t, Config{}, func(s *Server) {
		s.Register("send", func(ctx context.Context, p json.RawMessage) (any, error) {
			var params struct {
				Chat  string `json:"chat"`
				Seq   int    `json:"seq"`
				Delay int    `json:"delay"`
			}
			_ = json.Unmarshal(p, &params)
			time.Sleep(time.Duration(params.Delay) * time.Millisecond)
			mu.Lock()
			order = append(order, params.Seq)
			mu.Unlock()
			return nil, nil
		}, Ordered(KeyField("chat")))
	})
	for i := 0; i < 5; i++ {
		h.call(i+1, "send", map[string]any{"chat": "a", "seq": i, "delay": (5 - i) * 15})
	}
	h.responses(5)
	mu.Lock()
	defer mu.Unlock()
	for i, seq := range order {
		if seq != i {
			t.Fatalf("same-key requests ran out of order: %v", order)
		}
	}
}

func TestDifferentKeysAndUnorderedRunConcurrently(t *testing.T) {
	const n = 4
	var entered sync.WaitGroup
	entered.Add(n)
	allIn := make(chan struct{})
	go func() { entered.Wait(); close(allIn) }()
	barrier := func(ctx context.Context, p json.RawMessage) (any, error) {
		entered.Done()
		select {
		case <-allIn:
			return map[string]bool{"together": true}, nil
		case <-time.After(3 * time.Second):
			return nil, errors.New("handlers did not run concurrently")
		}
	}
	h := newHarness(t, Config{}, func(s *Server) {
		s.Register("keyed", barrier, Ordered(KeyField("chat")))
		s.Register("free", barrier)
	})
	h.call(1, "keyed", map[string]any{"chat": "a"})
	h.call(2, "keyed", map[string]any{"chat": "b"})
	h.call(3, "free", nil)
	h.call(4, "free", nil)
	for id, msg := range h.responses(n) {
		if msg["ok"] != true {
			t.Fatalf("request %d: %v", id, msg)
		}
	}
}

func TestPanicIsInternalAndRedacted(t *testing.T) {
	h := newHarness(t, Config{}, func(s *Server) {
		s.Register("boom", func(ctx context.Context, p json.RawMessage) (any, error) {
			panic("leaked c_user=100012345678901 token")
		})
	})
	h.call(1, "boom", nil)
	expectError(t, h.next(), 1, CodeInternal)
	h.call(2, "ping", nil)
	if msg := h.next(); msg["ok"] != true {
		t.Fatalf("server died after panic: %v", msg)
	}
	logs := h.stderr.String()
	if !strings.Contains(logs, "recovered panic") {
		t.Fatalf("panic not logged: %s", logs)
	}
	if strings.Contains(logs, "100012345678901") {
		t.Fatalf("panic log leaked a secret: %s", logs)
	}
}

func TestErrorMapping(t *testing.T) {
	h := newHarness(t, Config{}, func(s *Server) {
		s.Register("notFound", func(ctx context.Context, p json.RawMessage) (any, error) {
			return nil, Errorf(CodeNotFound, "chat %s missing", "84912345678")
		})
		s.Register("plain", func(ctx context.Context, p json.RawMessage) (any, error) {
			return nil, fmt.Errorf("dial failed for sessionid=abcdef123")
		})
	})
	h.call(1, "notFound", nil)
	msg := h.next()
	expectError(t, msg, 1, CodeNotFound)
	if text := msg["error"].(string); strings.Contains(text, "84912345678") || !strings.Contains(text, "678") {
		t.Fatalf("phone not masked to last 3 digits: %q", text)
	}
	h.call(2, "plain", nil)
	msg = h.next()
	expectError(t, msg, 2, CodeInternal)
	if strings.Contains(msg["error"].(string), "abcdef123") {
		t.Fatalf("cookie leaked: %v", msg)
	}
}

func TestTimeout(t *testing.T) {
	h := newHarness(t, Config{}, func(s *Server) {
		s.Register("slow", func(ctx context.Context, p json.RawMessage) (any, error) {
			time.Sleep(2 * time.Second) // ignores ctx on purpose
			return nil, nil
		}, Timeout(50*time.Millisecond))
		s.Register("slowCtx", func(ctx context.Context, p json.RawMessage) (any, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		}, Timeout(50*time.Millisecond))
	})
	start := time.Now()
	h.call(1, "slow", nil)
	expectError(t, h.next(), 1, CodeTimeout)
	h.call(2, "slowCtx", nil)
	expectError(t, h.next(), 2, CodeTimeout)
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("timeouts took %s", elapsed)
	}
}

func TestEmitEvent(t *testing.T) {
	h := newHarness(t, Config{}, func(s *Server) {
		s.Register("go", func(ctx context.Context, p json.RawMessage) (any, error) {
			return nil, s.Emit("tick", map[string]int{"index": 0})
		})
	})
	h.call(1, "go", nil)
	event := h.next()["event"].(map[string]any)
	if event["type"] != "tick" || event["data"].(map[string]any)["index"].(float64) != 0 || event["timestamp"].(float64) <= 0 {
		t.Fatalf("bad event: %v", event)
	}
	if msg := h.next(); msg["ok"] != true {
		t.Fatalf("handler reply: %v", msg)
	}
}

func TestShutdownRequest(t *testing.T) {
	h := newHarness(t, Config{}, nil)
	h.call(1, "shutdown", nil)
	if msg := h.next(); msg["ok"] != true {
		t.Fatalf("shutdown reply: %v", msg)
	}
	select {
	case err := <-h.served:
		if err != nil {
			t.Fatalf("Serve returned %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Serve did not return after shutdown")
	}
	if h.shutdown.Load() != 1 {
		t.Fatalf("OnShutdown ran %d times", h.shutdown.Load())
	}
	if err := h.srv.Emit("late", nil); !errors.Is(err, ErrClosed) {
		t.Fatalf("Emit after Serve returned %v", err)
	}
}

func TestEOFShutsDownAndCancelsInflight(t *testing.T) {
	started := make(chan struct{})
	h := newHarness(t, Config{ShutdownGrace: time.Second}, func(s *Server) {
		s.Register("wait", func(ctx context.Context, p json.RawMessage) (any, error) {
			close(started)
			<-ctx.Done()
			return nil, ctx.Err()
		})
	})
	h.call(1, "wait", nil)
	<-started
	_ = h.in.Close()
	expectError(t, h.next(), 1, CodeNotConnected)
	select {
	case err := <-h.served:
		if err != nil {
			t.Fatalf("Serve returned %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Serve did not return on EOF")
	}
	if h.shutdown.Load() != 1 {
		t.Fatal("OnShutdown not called on EOF")
	}
}

func TestShutdownGraceBoundsStuckHandlers(t *testing.T) {
	h := newHarness(t, Config{ShutdownGrace: 200 * time.Millisecond, OnShutdown: func(ctx context.Context) {
		<-ctx.Done() // a hook that never finishes on its own
	}}, func(s *Server) {
		s.Register("stuck", func(ctx context.Context, p json.RawMessage) (any, error) {
			time.Sleep(10 * time.Second)
			return nil, nil
		})
	})
	h.call(1, "stuck", nil)
	time.Sleep(20 * time.Millisecond)
	start := time.Now()
	h.call(2, "shutdown", nil)
	select {
	case <-h.served:
	case <-time.After(3 * time.Second):
		t.Fatal("Serve did not return within the grace period")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("shutdown took %s", elapsed)
	}
}

func TestRegisterRejectsReservedAndDuplicate(t *testing.T) {
	s := NewServer(Config{})
	mustPanic := func(f func()) {
		t.Helper()
		defer func() {
			if recover() == nil {
				t.Fatal("expected panic")
			}
		}()
		f()
	}
	handler := func(ctx context.Context, p json.RawMessage) (any, error) { return nil, nil }
	mustPanic(func() { s.Register("hello", handler) })
	s.Register("x", handler)
	mustPanic(func() { s.Register("x", handler) })
}

func TestDecodeBadParams(t *testing.T) {
	var v struct{ N int }
	err := Decode(json.RawMessage(`{"N":"x"}`), &v)
	if CodeOf(err) != CodeBadRequest {
		t.Fatalf("Decode error code = %s", CodeOf(err))
	}
}
