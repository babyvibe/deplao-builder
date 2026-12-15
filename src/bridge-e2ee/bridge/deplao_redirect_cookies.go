package bridge

// DEPLAO_ADAPTER: Facebook answers page loads on www.facebook.com with a
// redirect to web.facebook.com in some regions. net/http drops a Cookie header
// set by hand once a redirect leaves the first host (web.facebook.com is not a
// subdomain of www.facebook.com), so the inbox page loads logged out, ends on
// /login.php and messagix reports the session as expired. Browsers send
// .facebook.com cookies to every facebook.com host; do the same on https
// redirects.

import (
	"errors"
	"net/http"
	"strings"
	"sync"
)

var errStoppedAfterRedirects = errors.New("stopped after 10 redirects")

// isFacebookCookieHost reports whether a host gets the account cookie.
func isFacebookCookieHost(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	return host == "facebook.com" || strings.HasSuffix(host, ".facebook.com")
}

// cookieHeaderNames lists the cookie names in a Cookie header value.
func cookieHeaderNames(header string) map[string]bool {
	names := make(map[string]bool)
	for _, part := range strings.Split(header, ";") {
		name, _, _ := strings.Cut(strings.TrimSpace(part), "=")
		if name = strings.TrimSpace(name); name != "" {
			names[name] = true
		}
	}
	return names
}

// keepFacebookCookieOnRedirect puts the first request's cookie back on a
// redirected https request to a facebook.com host, plus the cookies that the
// facebook.com redirects set (datr). It never replaces the account's values.
func keepFacebookCookieOnRedirect(req *http.Request, via []*http.Request) {
	if req == nil || req.URL == nil || len(via) == 0 || via[0] == nil {
		return
	}
	if !strings.EqualFold(req.URL.Scheme, "https") || !isFacebookCookieHost(req.URL.Hostname()) {
		return
	}
	if req.Header.Get("Cookie") != "" {
		return
	}
	cookie := strings.TrimSpace(via[0].Header.Get("Cookie"))
	if cookie == "" {
		return
	}
	names := cookieHeaderNames(cookie)
	var added []string
	// Newest redirect first, so a later value of the same name wins.
	for hop := req; hop != nil && hop.Response != nil; hop = hop.Response.Request {
		from := hop.Response.Request
		if from == nil || from.URL == nil || !isFacebookCookieHost(from.URL.Hostname()) {
			continue
		}
		for _, set := range hop.Response.Cookies() {
			if set.Name == "" || names[set.Name] || set.Value == "" || set.Value == "deleted" || set.MaxAge < 0 {
				continue
			}
			names[set.Name] = true
			added = append(added, set.Name+"="+set.Value)
		}
	}
	if len(added) > 0 {
		cookie = strings.TrimRight(cookie, "; ") + "; " + strings.Join(added, "; ")
	}
	if req.Header == nil {
		req.Header = make(http.Header)
	}
	req.Header.Set("Cookie", cookie)
}

// redirectCookieGuard wraps CheckRedirect of messagix's page client once.
// messagix builds a new http.Client when its proxy changes, so install runs
// again before each page load and wraps only a client it has not seen.
type redirectCookieGuard struct {
	mu      sync.Mutex
	wrapped *http.Client
}

func (g *redirectCookieGuard) install(hc *http.Client) {
	if hc == nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.wrapped == hc {
		return
	}
	next := hc.CheckRedirect
	hc.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if next != nil {
			if err := next(req, via); err != nil {
				return err
			}
		} else if len(via) >= 10 {
			return errStoppedAfterRedirects
		}
		keepFacebookCookieOnRedirect(req, via)
		return nil
	}
	g.wrapped = hc
}

// keepRedirectCookies makes messagix's page client keep the account cookie on
// facebook.com redirects (www.facebook.com -> web.facebook.com).
func (c *Client) keepRedirectCookies() {
	if c == nil || c.Messagix == nil {
		return
	}
	if hc := c.Messagix.GetHTTP(); hc != nil {
		c.redirectCookies.install(hc.GetHTTPClient())
	}
}
