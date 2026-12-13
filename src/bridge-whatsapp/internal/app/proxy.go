package app

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"golang.org/x/net/proxy"
)

// ParseProxyURL validates a proxy URL from Node: http, https, socks5 or
// socks5h with a host and port; credentials may be in the userinfo. "" means
// a direct connection. The URL is a secret: never log it.
func ParseProxyURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "proxy url is invalid")
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https", "socks5", "socks5h":
	default:
		return nil, rpc.Errorf(rpc.CodeBadRequest, "proxy scheme must be http, https or socks5")
	}
	if u.Hostname() == "" || u.Port() == "" {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "proxy url needs a host and a port")
	}
	u.Scheme = strings.ToLower(u.Scheme)
	return u, nil
}

// applyProxy sets the proxy for the pre-login and logged-in websocket and
// for media upload / download. "" disables proxies, including the
// environment ones, so Deplao's per-account setting is the only source.
func applyProxy(cli *whatsmeow.Client, raw string) error {
	u, err := ParseProxyURL(raw)
	if err != nil {
		return err
	}
	if u == nil {
		cli.SetProxy(nil)
		return nil
	}
	switch u.Scheme {
	case "http", "https":
		cli.SetProxy(http.ProxyURL(u))
	default:
		dialer, err := proxy.FromURL(u, &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second})
		if err != nil {
			return rpc.Errorf(rpc.CodeBadRequest, "proxy url is invalid")
		}
		if _, ok := dialer.(proxy.ContextDialer); !ok {
			return rpc.Errorf(rpc.CodeBadRequest, "proxy scheme is not supported")
		}
		cli.SetSOCKSProxy(dialer)
	}
	return nil
}

// setProxy {url} -> {reconnectNeeded}
func (a *App) handleSetProxy(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		URL string `json:"url"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	if _, err := ParseProxyURL(p.URL); err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.proxyURL = strings.TrimSpace(p.URL)
	cli := a.cli
	a.mu.Unlock()
	reconnect := false
	if cli != nil {
		if err := applyProxy(cli, p.URL); err != nil {
			return nil, err
		}
		reconnect = cli.IsConnected()
	}
	return map[string]bool{"reconnectNeeded": reconnect}, nil
}
