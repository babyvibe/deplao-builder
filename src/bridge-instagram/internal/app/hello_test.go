package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
)

func TestHelloPingShutdown(t *testing.T) {
	var a *App
	srv := rpc.NewServer(rpc.Config{Info: ServerInfo("1.2.3"), OnShutdown: func(context.Context) { a.Shutdown() }})
	a = New(Config{Emitter: srv, ForceRefreshInterval: -1})
	Register(srv, a)

	in := strings.NewReader(`{"id":1,"method":"hello"}` + "\n" +
		`{"id":2,"method":"ping"}` + "\n" +
		`{"id":3,"method":"getStatus"}` + "\n" +
		`{"id":4,"method":"connect"}` + "\n" +
		`{"id":5,"method":"shutdown"}` + "\n")
	var out bytes.Buffer
	if err := srv.Serve(context.Background(), in, &out); err != nil {
		t.Fatal(err)
	}
	replies := map[int64]map[string]any{}
	scanner := bufio.NewScanner(&out)
	for scanner.Scan() {
		var line map[string]any
		if err := json.Unmarshal(scanner.Bytes(), &line); err != nil {
			t.Fatalf("bad line %s", scanner.Text())
		}
		if id, ok := line["id"].(float64); ok {
			replies[int64(id)] = line
		}
	}
	hello := replies[1]["data"].(map[string]any)
	if hello["protocolVersion"].(float64) != 3 || hello["bridge"] != "instagram" || hello["bridgeVersion"] != "1.2.3" {
		t.Fatalf("hello %+v", hello)
	}
	limits := hello["limits"].(map[string]any)
	if limits["maxTextLength"].(float64) != 1000 || limits["maxFileSize"].(float64) != 25000000 || limits["maxLineBytes"] == nil {
		t.Fatalf("limits %+v", limits)
	}
	if _, ok := replies[2]["data"].(map[string]any)["now"]; !ok {
		t.Fatalf("ping %+v", replies[2])
	}
	if replies[3]["data"].(map[string]any)["status"] != "logged_out" {
		t.Fatalf("status %+v", replies[3])
	}
	if replies[4]["errorCode"] != rpc.CodeNotLoggedIn {
		t.Fatalf("connect without session %+v", replies[4])
	}
	if replies[5]["ok"] != true {
		t.Fatalf("shutdown %+v", replies[5])
	}
}
