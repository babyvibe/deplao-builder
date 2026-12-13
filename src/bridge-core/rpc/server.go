// Package rpc implements the protocol v3 JSON-lines server used by every new
// Deplao bridge. See the bridgecore package doc for the wire format.
//
// Typical main:
//
//	srv := rpc.NewServer(rpc.Config{Info: rpc.Info{Bridge: "whatsapp", Version: bridgeVersion}, Logger: log})
//	srv.Register("sendText", handleSendText, rpc.Ordered(rpc.KeyField("chatId")), rpc.Timeout(time.Minute))
//	srv.Emit("connected", map[string]any{})            // safe from any goroutine once Serve runs
//	err := srv.Serve(ctx, os.Stdin, os.Stdout)        // returns on shutdown, stdin EOF or ctx done
package rpc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"runtime/debug"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
)

const (
	// ProtocolVersion is reported by hello.
	ProtocolVersion = 3
	// MaxLineBytes is the longest request line accepted (64 MiB).
	MaxLineBytes = 64 << 20
	// DefaultShutdownGrace bounds shutdown so the process exits within 5 s.
	DefaultShutdownGrace = 4 * time.Second
)

// ErrClosed is returned by Emit before Serve starts or after it returned.
var ErrClosed = errors.New("rpc: server is not serving")

// Handler answers one request. The returned value is encoded as "data"
// (nil becomes {}). Return *Error for a specific error code.
type Handler func(ctx context.Context, params json.RawMessage) (any, error)

// Option configures one registered method.
type Option func(*method)

type method struct {
	handler  Handler
	orderKey func(json.RawMessage) string
	timeout  time.Duration
}

// Ordered makes requests whose key is equal run one after another in arrival
// order. An empty key means no ordering for that request.
func Ordered(key func(params json.RawMessage) string) Option {
	return func(m *method) { m.orderKey = key }
}

// KeyField is an Ordered key reading a top-level string or number field.
func KeyField(name string) func(json.RawMessage) string {
	return func(params json.RawMessage) string {
		var fields map[string]json.RawMessage
		if json.Unmarshal(params, &fields) != nil {
			return ""
		}
		raw, ok := fields[name]
		if !ok {
			return ""
		}
		var text string
		if json.Unmarshal(raw, &text) == nil {
			return text
		}
		return string(bytes.TrimSpace(raw))
	}
}

// Timeout bounds the handler run time (TIMEOUT reply on expiry).
func Timeout(d time.Duration) Option {
	return func(m *method) { m.timeout = d }
}

// Info feeds the built-in hello method.
type Info struct {
	Bridge       string         // "whatsapp", "instagram", "echo"
	Version      string         // bridge version, x.y.z
	Capabilities []string       // feature names Node may rely on
	Limits       map[string]any // e.g. {"maxUploadBytes": ...}; maxLineBytes is added
}

// Config configures a Server.
type Config struct {
	Info Info
	// OnShutdown runs once when the server stops (shutdown request, stdin EOF
	// or ctx done). Disconnect from the platform here; ctx expires with the
	// shutdown grace period.
	OnShutdown func(ctx context.Context)
	// Logger receives redacted diagnostics. Nil discards them.
	Logger *redact.Logger
	// DefaultTimeout applies to methods registered without Timeout (0 = none).
	DefaultTimeout time.Duration
	// ShutdownGrace bounds OnShutdown plus waiting for in-flight requests
	// (default DefaultShutdownGrace).
	ShutdownGrace time.Duration
	// MaxLineBytes overrides the request line limit (default MaxLineBytes).
	MaxLineBytes int
}

// Server is a protocol v3 server. Register methods before or while serving.
type Server struct {
	cfg Config
	log *redact.Logger

	mu      sync.RWMutex
	methods map[string]*method

	outMu  sync.Mutex
	out    io.Writer
	closed bool

	orderMu    sync.Mutex
	orderTails map[string]chan struct{}

	inflight     sync.WaitGroup
	serving      atomic.Bool
	shutdownOnce sync.Once
	shutdownCh   chan struct{}
}

var reservedMethods = map[string]bool{"hello": true, "ping": true, "shutdown": true}

// NewServer creates a server.
func NewServer(cfg Config) *Server {
	if cfg.ShutdownGrace <= 0 {
		cfg.ShutdownGrace = DefaultShutdownGrace
	}
	if cfg.MaxLineBytes <= 0 {
		cfg.MaxLineBytes = MaxLineBytes
	}
	return &Server{
		cfg:        cfg,
		log:        cfg.Logger,
		methods:    make(map[string]*method),
		orderTails: make(map[string]chan struct{}),
		shutdownCh: make(chan struct{}),
	}
}

// Register adds a method. It panics on a reserved or duplicate name, which is
// a programming error.
func (s *Server) Register(name string, handler Handler, opts ...Option) {
	if name == "" || handler == nil {
		panic("rpc: Register needs a name and a handler")
	}
	if reservedMethods[name] {
		panic("rpc: method name is built in: " + name)
	}
	m := &method{handler: handler}
	for _, opt := range opts {
		opt(m)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.methods[name]; exists {
		panic("rpc: method registered twice: " + name)
	}
	s.methods[name] = m
}

// Emit writes an event line. Safe for concurrent use.
func (s *Server) Emit(eventType string, data any) error {
	if data == nil {
		data = struct{}{}
	}
	return s.writeLine(map[string]any{"event": map[string]any{
		"type":      eventType,
		"data":      data,
		"timestamp": time.Now().UnixMilli(),
	}})
}

// Shutdown asks a running Serve to stop, as a shutdown request would.
func (s *Server) Shutdown() {
	s.shutdownOnce.Do(func() { close(s.shutdownCh) })
}

// Serve reads requests from in and writes replies and events to out. It
// returns nil after a shutdown request, end of input or ctx cancellation,
// once OnShutdown ran and in-flight requests finished or the grace period
// ran out. It returns an error only when reading in fails.
func (s *Server) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	if !s.serving.CompareAndSwap(false, true) {
		return errors.New("rpc: Serve called twice")
	}
	s.outMu.Lock()
	s.out = out
	s.outMu.Unlock()

	handlerCtx, cancelHandlers := context.WithCancel(context.Background())
	defer cancelHandlers()

	readDone := make(chan error, 1)
	go func() { readDone <- s.readLoop(handlerCtx, in) }()

	var result error
	select {
	case <-ctx.Done():
	case <-s.shutdownCh:
	case err := <-readDone:
		if err != nil {
			s.log.Log(redact.LevelError, "reading stdin failed: "+err.Error(), nil)
			result = err
		}
	}
	s.Shutdown()

	// Phase 1: requests that arrived before the shutdown get up to half the
	// grace period to finish normally. Phase 2: OnShutdown disconnects, the
	// remaining handlers are cancelled and get the rest of the period.
	deadline := time.Now().Add(s.cfg.ShutdownGrace)
	waited := make(chan struct{})
	go func() { s.inflight.Wait(); close(waited) }()
	select {
	case <-waited:
	case <-time.After(s.cfg.ShutdownGrace / 2):
	}

	if s.cfg.OnShutdown != nil {
		hookCtx, cancelHook := context.WithDeadline(context.Background(), deadline)
		hookDone := make(chan struct{})
		go func() {
			defer close(hookDone)
			defer func() {
				if r := recover(); r != nil {
					s.logPanic("OnShutdown", r)
				}
			}()
			s.cfg.OnShutdown(hookCtx)
		}()
		select {
		case <-hookDone:
		case <-hookCtx.Done():
			s.log.Log(redact.LevelWarn, "OnShutdown did not finish within the grace period", nil)
		}
		cancelHook()
	}

	cancelHandlers()
	select {
	case <-waited:
	case <-time.After(time.Until(deadline)):
		s.log.Log(redact.LevelWarn, "in-flight requests did not finish within the grace period", nil)
	}

	s.outMu.Lock()
	s.closed = true
	s.outMu.Unlock()
	return result
}

func (s *Server) stopping() bool {
	select {
	case <-s.shutdownCh:
		return true
	default:
		return false
	}
}

// readLoop splits input into lines without ever buffering more than
// MaxLineBytes, and dispatches them in arrival order.
func (s *Server) readLoop(ctx context.Context, in io.Reader) error {
	limit := s.cfg.MaxLineBytes
	reader := bufio.NewReaderSize(in, 64<<10)
	var line []byte
	var oversizedPrefix []byte
	discarding := false
	for {
		chunk, err := reader.ReadSlice('\n')
		if len(chunk) > 0 && !s.stopping() {
			complete := chunk[len(chunk)-1] == '\n'
			content := chunk
			if complete {
				content = chunk[:len(chunk)-1]
			}
			switch {
			case discarding:
			case len(line)+len(content) > limit:
				oversizedPrefix = append(line[:min(len(line), 64):min(len(line), 64)], content[:min(len(content), 64)]...)
				line = nil
				discarding = true
			default:
				line = append(line, content...)
			}
			if complete {
				if discarding {
					s.rejectOversized(oversizedPrefix)
					discarding, oversizedPrefix = false, nil
				} else {
					s.dispatch(ctx, line)
				}
				if cap(line) > 1<<20 {
					line = nil
				} else {
					line = line[:0]
				}
			}
		}
		if err != nil {
			if errors.Is(err, bufio.ErrBufferFull) {
				continue
			}
			if errors.Is(err, io.EOF) {
				if !s.stopping() {
					if discarding {
						s.rejectOversized(oversizedPrefix)
					} else if len(bytes.TrimSpace(line)) > 0 {
						s.dispatch(ctx, line)
					}
				}
				return nil
			}
			return err
		}
	}
}

var idPrefix = regexp.MustCompile(`^\s*\{\s*"id"\s*:\s*(-?\d{1,18})\b`)

func idFromPrefix(line []byte) int64 {
	match := idPrefix.FindSubmatch(line)
	if match == nil {
		return 0
	}
	id, _ := strconv.ParseInt(string(match[1]), 10, 64)
	return id
}

func (s *Server) rejectOversized(prefix []byte) {
	s.reply(idFromPrefix(prefix), nil, Errorf(CodeBadRequest, "request line exceeds %d bytes", s.cfg.MaxLineBytes))
}

type request struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

func (s *Server) dispatch(ctx context.Context, line []byte) {
	line = bytes.TrimSpace(line)
	if len(line) == 0 {
		return
	}
	var req request
	if err := json.Unmarshal(line, &req); err != nil {
		s.reply(idFromPrefix(line), nil, Errorf(CodeBadRequest, "invalid JSON request"))
		return
	}
	id, err := strconv.ParseInt(string(req.ID), 10, 64)
	if err != nil {
		s.reply(0, nil, Errorf(CodeBadRequest, "request id must be an integer"))
		return
	}
	if req.Method == "" {
		s.reply(id, nil, Errorf(CodeBadRequest, "request method is missing"))
		return
	}
	if len(req.Params) == 0 || string(req.Params) == "null" {
		req.Params = json.RawMessage("{}")
	}

	switch req.Method {
	case "hello":
		s.reply(id, s.hello(), nil)
		return
	case "ping":
		s.reply(id, map[string]any{"now": time.Now().UnixMilli()}, nil)
		return
	case "shutdown":
		s.reply(id, struct{}{}, nil)
		s.Shutdown()
		return
	}

	s.mu.RLock()
	m := s.methods[req.Method]
	s.mu.RUnlock()
	if m == nil {
		s.reply(id, nil, Errorf(CodeUnknownMethod, "unknown method %q", redact.String(req.Method)))
		return
	}
	s.start(ctx, id, req.Method, m, req.Params)
}

func (s *Server) hello() map[string]any {
	capabilities := s.cfg.Info.Capabilities
	if capabilities == nil {
		capabilities = []string{}
	}
	limits := map[string]any{"maxLineBytes": s.cfg.MaxLineBytes}
	for key, value := range s.cfg.Info.Limits {
		limits[key] = value
	}
	s.mu.RLock()
	methods := make([]string, 0, len(s.methods))
	for name := range s.methods {
		methods = append(methods, name)
	}
	s.mu.RUnlock()
	sort.Strings(methods)
	return map[string]any{
		"protocolVersion": ProtocolVersion,
		"bridge":          s.cfg.Info.Bridge,
		"bridgeVersion":   s.cfg.Info.Version,
		"capabilities":    capabilities,
		"limits":          limits,
		"methods":         methods,
	}
}

func (s *Server) orderKey(m *method, params json.RawMessage) (key string) {
	if m.orderKey == nil {
		return ""
	}
	defer func() {
		if r := recover(); r != nil {
			s.logPanic("ordering key", r)
			key = ""
		}
	}()
	return m.orderKey(params)
}

// start runs a handler. Called from the read loop only, so ordering tails are
// assigned in arrival order.
func (s *Server) start(ctx context.Context, id int64, name string, m *method, params json.RawMessage) {
	s.inflight.Add(1)
	key := s.orderKey(m, params)
	var previous, mine chan struct{}
	if key != "" {
		key = name + "\x00" + key
		mine = make(chan struct{})
		s.orderMu.Lock()
		previous = s.orderTails[key]
		s.orderTails[key] = mine
		s.orderMu.Unlock()
	}
	go func() {
		defer s.inflight.Done()
		if mine != nil {
			defer s.releaseOrder(key, mine)
		}
		if previous != nil {
			select {
			case <-previous:
			case <-ctx.Done():
				s.reply(id, nil, Errorf(CodeNotConnected, "bridge is shutting down"))
				return
			}
		}
		data, err := s.invoke(ctx, name, m, params)
		s.reply(id, data, err)
	}()
}

func (s *Server) releaseOrder(key string, mine chan struct{}) {
	close(mine)
	s.orderMu.Lock()
	if s.orderTails[key] == mine {
		delete(s.orderTails, key)
	}
	s.orderMu.Unlock()
}

type outcome struct {
	data any
	err  error
}

func (s *Server) invoke(parent context.Context, name string, m *method, params json.RawMessage) (any, error) {
	timeout := m.timeout
	if timeout <= 0 {
		timeout = s.cfg.DefaultTimeout
	}
	ctx, cancel := parent, context.CancelFunc(func() {})
	if timeout > 0 {
		ctx, cancel = context.WithTimeout(parent, timeout)
	}
	defer cancel()

	done := make(chan outcome, 1)
	go func() {
		defer func() {
			if r := recover(); r != nil {
				s.logPanic(name, r)
				done <- outcome{err: Errorf(CodeInternal, "internal error in %s", name)}
			}
		}()
		data, err := m.handler(ctx, params)
		done <- outcome{data: data, err: err}
	}()

	select {
	case result := <-done:
		return result.data, result.err
	case <-ctx.Done():
		// Prefer a result that arrived at the same moment.
		select {
		case result := <-done:
			return result.data, result.err
		default:
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) && parent.Err() == nil {
			return nil, Errorf(CodeTimeout, "%s timed out after %s", name, timeout)
		}
		return nil, Errorf(CodeNotConnected, "bridge is shutting down")
	}
}

func (s *Server) logPanic(where string, recovered any) {
	s.log.Log(redact.LevelError, "recovered panic", redact.Fields{
		"where": where,
		"panic": fmt.Sprint(recovered),
		"stack": string(debug.Stack()),
	})
}

type response struct {
	ID        int64  `json:"id"`
	OK        bool   `json:"ok"`
	Data      any    `json:"data,omitempty"`
	Error     string `json:"error,omitempty"`
	ErrorCode string `json:"errorCode,omitempty"`
}

func (s *Server) reply(id int64, data any, err error) {
	if err != nil {
		code, message := describe(err)
		_ = s.writeLine(response{ID: id, Error: message, ErrorCode: code})
		return
	}
	if data == nil {
		data = struct{}{}
	}
	if writeErr := s.writeLine(response{ID: id, OK: true, Data: data}); writeErr != nil && !errors.Is(writeErr, ErrClosed) {
		var encodeErr *json.UnsupportedTypeError
		var valueErr *json.UnsupportedValueError
		var marshalErr *json.MarshalerError
		if errors.As(writeErr, &encodeErr) || errors.As(writeErr, &valueErr) || errors.As(writeErr, &marshalErr) {
			_ = s.writeLine(response{ID: id, Error: "could not encode response", ErrorCode: CodeInternal})
		}
	}
}

// writeLine encodes v as one line and writes it under the stdout mutex.
func (s *Server) writeLine(v any) error {
	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(v); err != nil {
		return err
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	if s.out == nil || s.closed {
		return ErrClosed
	}
	_, err := s.out.Write(buf.Bytes())
	return err
}

// Decode unmarshals params into v; a failure is a BAD_REQUEST error.
func Decode(params json.RawMessage, v any) error {
	if len(params) == 0 {
		params = json.RawMessage("{}")
	}
	if err := json.Unmarshal(params, v); err != nil {
		return Errorf(CodeBadRequest, "invalid params: %s", err.Error())
	}
	return nil
}
