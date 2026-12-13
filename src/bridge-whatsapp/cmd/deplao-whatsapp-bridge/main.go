// Command deplao-whatsapp-bridge is the WhatsApp bridge of Deplao (protocol
// v3, one process per account). Node starts it, reads hello, then calls
// open {dataDir, storeKey} before anything else. Secrets never come through
// argv or the environment. Contract: docs/bridges/whatsapp-rpc.md.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/recv"
	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/send"
)

// bridgeVersion is set by the build script: -X main.bridgeVersion=x.y.z
var bridgeVersion = "0.1.0"

func main() {
	log := redact.NewLogger(os.Stderr, "whatsapp-bridge")
	if os.Getenv("DEPLAO_BRIDGE_DEBUG") == "1" {
		log.SetLevel(redact.LevelDebug)
	}

	a := app.New(log)
	srv := rpc.NewServer(rpc.Config{
		Info:   app.Info(bridgeVersion),
		Logger: log,
		OnShutdown: func(ctx context.Context) {
			log.Infof("shutting down")
			a.Close(ctx)
		},
	})
	a.SetEmitter(srv)
	a.Register(srv)
	recv.Register(srv, a)
	send.Register(srv, a)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Infof("deplao-whatsapp-bridge %s ready", bridgeVersion)
	if err := srv.Serve(ctx, os.Stdin, os.Stdout); err != nil {
		log.Errorf("serve failed: %v", err)
		os.Exit(1)
	}
	os.Exit(0)
}
