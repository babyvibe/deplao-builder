// Command echo-bridge is the reference protocol v3 bridge. It has no platform
// behind it: Node tests talk to it (or to the Node fake that mirrors it) to
// exercise framing, ordering, events, timeouts and panics. New bridges copy
// this layout: version variable, logger, server, handlers, Serve, exit 0.
//
// Methods (besides hello / ping / shutdown):
//
//	echo        params returned unchanged as data
//	orderedEcho {key, delayMs, value} -> {value}; same key = arrival order
//	emitEvents  {count, intervalMs}   -> events "tick" {index, count}, then {emitted}
//	sleep       {ms}                  -> {slept}; TIMEOUT after 30 s
//	fail        {code, message}       -> error with that code
//	panic       panics; replied with INTERNAL, the bridge keeps running
package main

import (
	"context"
	"encoding/json"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
)

// bridgeVersion is set by the build script: -X main.bridgeVersion=x.y.z
var bridgeVersion = "0.1.0"

func main() {
	log := redact.NewLogger(os.Stderr, "echo-bridge")
	if os.Getenv("DEPLAO_BRIDGE_DEBUG") == "1" {
		log.SetLevel(redact.LevelDebug)
	}

	srv := rpc.NewServer(rpc.Config{
		Info: rpc.Info{
			Bridge:       "echo",
			Version:      bridgeVersion,
			Capabilities: []string{"echo", "orderedEcho", "events", "sleep", "fail", "panic"},
			Limits:       map[string]any{"maxEventsPerCall": maxEvents},
		},
		Logger: log,
		OnShutdown: func(ctx context.Context) {
			log.Infof("shutting down")
		},
	})
	register(srv)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Infof("echo-bridge %s ready", bridgeVersion)
	if err := srv.Serve(ctx, os.Stdin, os.Stdout); err != nil {
		log.Errorf("serve failed: %v", err)
		os.Exit(1)
	}
	os.Exit(0)
}

const maxEvents = 10000

func register(srv *rpc.Server) {
	srv.Register("echo", func(ctx context.Context, params json.RawMessage) (any, error) {
		return params, nil
	})

	srv.Register("orderedEcho", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			DelayMs int             `json:"delayMs"`
			Value   json.RawMessage `json:"value"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		if err := sleep(ctx, p.DelayMs); err != nil {
			return nil, err
		}
		if len(p.Value) == 0 {
			p.Value = json.RawMessage("null")
		}
		return map[string]json.RawMessage{"value": p.Value}, nil
	}, rpc.Ordered(rpc.KeyField("key")))

	srv.Register("emitEvents", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			Count      int `json:"count"`
			IntervalMs int `json:"intervalMs"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		if p.Count < 0 || p.Count > maxEvents {
			return nil, rpc.Errorf(rpc.CodeBadRequest, "count must be between 0 and %d", maxEvents)
		}
		for i := 0; i < p.Count; i++ {
			if i > 0 {
				if err := sleep(ctx, p.IntervalMs); err != nil {
					return nil, err
				}
			}
			if err := srv.Emit("tick", map[string]int{"index": i, "count": p.Count}); err != nil {
				return nil, err
			}
		}
		return map[string]int{"emitted": p.Count}, nil
	})

	srv.Register("sleep", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			Ms int `json:"ms"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		if err := sleep(ctx, p.Ms); err != nil {
			return nil, err
		}
		return map[string]int{"slept": p.Ms}, nil
	}, rpc.Timeout(30*time.Second))

	srv.Register("fail", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		if p.Code == "" {
			p.Code = rpc.CodeInternal
		}
		return nil, &rpc.Error{Code: p.Code, Message: p.Message}
	})

	srv.Register("panic", func(ctx context.Context, params json.RawMessage) (any, error) {
		panic("echo-bridge: panic requested")
	})
}

func sleep(ctx context.Context, ms int) error {
	if ms <= 0 {
		return nil
	}
	timer := time.NewTimer(time.Duration(ms) * time.Millisecond)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
