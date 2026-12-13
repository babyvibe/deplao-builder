// Command deplao-instagram-bridge is Deplao's Instagram DM bridge (protocol
// v3, one process per account, login and chat in one binary). It runs
// instameow from the vendored mautrix-meta. Contract:
// docs/bridges/instagram-rpc.md.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"github.com/rs/zerolog"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/login"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/recv"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/send"
)

// bridgeVersion is set by the build script: -X main.bridgeVersion=x.y.z
var bridgeVersion = "0.1.0"

func main() {
	log := redact.NewLogger(os.Stderr, "instagram-bridge")
	// instameow logs go through the redacting writer. Warn by default:
	// debug and trace output include raw login requests.
	zlevel := zerolog.WarnLevel
	if os.Getenv("DEPLAO_BRIDGE_DEBUG") == "1" {
		log.SetLevel(redact.LevelDebug)
		zlevel = zerolog.InfoLevel
	}
	zlog := zerolog.New(redact.NewWriter(os.Stderr)).Level(zlevel).With().
		Timestamp().Str("component", "instameow").Logger()

	var a *app.App
	srv := rpc.NewServer(rpc.Config{
		Info:   app.ServerInfo(bridgeVersion),
		Logger: log,
		OnShutdown: func(ctx context.Context) {
			log.Infof("shutting down")
			if a != nil {
				a.Shutdown()
			}
		},
	})
	a = app.New(app.Config{Emitter: srv, Log: log, ZLog: zlog})

	app.Register(srv, a)
	login.Register(srv, a)
	recv.Register(srv, a)
	send.Register(srv, a)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Infof("deplao-instagram-bridge %s ready", bridgeVersion)
	if err := srv.Serve(ctx, os.Stdin, os.Stdout); err != nil {
		log.Errorf("serve failed: %v", err)
		os.Exit(1)
	}
	os.Exit(0)
}
