package bridge

import (
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func redirectHop(t *testing.T, target string, first *http.Request, setCookies ...string) *http.Request {
	t.Helper()
	u, err := url.Parse(target)
	if err != nil {
		t.Fatal(err)
	}
	resp := &http.Response{StatusCode: http.StatusFound, Header: make(http.Header), Request: first}
	for _, sc := range setCookies {
		resp.Header.Add("Set-Cookie", sc)
	}
	return &http.Request{Method: http.MethodGet, URL: u, Header: make(http.Header), Response: resp}
}

func firstRequest(t *testing.T, cookie string) *http.Request {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, "https://www.facebook.com/messages", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("cookie", cookie)
	return req
}

func TestKeepFacebookCookieOnRedirectToWeb(t *testing.T) {
	first := firstRequest(t, "c_user=100001; xs=x; datr=old")
	req := redirectHop(t, "https://web.facebook.com/messages?_rdc=1&_rdr", first,
		"datr=new; path=/; domain=.facebook.com",
		"wd=1280x720; path=/; domain=.facebook.com",
		"fr=deleted; Max-Age=0; path=/; domain=.facebook.com",
	)
	keepFacebookCookieOnRedirect(req, []*http.Request{first})
	if got, want := req.Header.Get("Cookie"), "c_user=100001; xs=x; datr=old; wd=1280x720"; got != want {
		t.Fatalf("cookie = %q, want %q", got, want)
	}
}

func TestKeepFacebookCookieOnRedirectStaysOnFacebook(t *testing.T) {
	first := firstRequest(t, "c_user=1; xs=x")
	for _, target := range []string{
		"https://scontent.xx.fbcdn.net/v/t1.jpg",
		"http://web.facebook.com/messages",
		"https://evilfacebook.com/",
		"https://facebook.com.evil.example/",
	} {
		req := redirectHop(t, target, first)
		keepFacebookCookieOnRedirect(req, []*http.Request{first})
		if got := req.Header.Get("Cookie"); got != "" {
			t.Fatalf("%s got cookie %q", target, got)
		}
	}
	// A same-host redirect keeps the header net/http already copied.
	same := redirectHop(t, "https://www.facebook.com/messages/", first)
	same.Header.Set("Cookie", "c_user=1; xs=x")
	keepFacebookCookieOnRedirect(same, []*http.Request{first})
	if got := same.Header.Get("Cookie"); got != "c_user=1; xs=x" {
		t.Fatalf("same host cookie = %q", got)
	}
}

// fakeFacebook answers like Facebook today: www redirects to web, web without
// a cookie redirects to /login.php.
type fakeFacebook struct{ seenCookie string }

func (f *fakeFacebook) RoundTrip(req *http.Request) (*http.Response, error) {
	resp := &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("")), Request: req}
	switch {
	case req.URL.Host == "www.facebook.com":
		resp.StatusCode = http.StatusFound
		resp.Header.Set("Location", "https://web.facebook.com"+req.URL.Path+"?_rdc=1&_rdr")
		resp.Header.Add("Set-Cookie", "datr=fresh; path=/; domain=.facebook.com")
	case req.URL.Host == "web.facebook.com" && req.URL.Path == "/messages":
		f.seenCookie = req.Header.Get("Cookie")
		if f.seenCookie == "" {
			resp.StatusCode = http.StatusFound
			resp.Header.Set("Location", "https://web.facebook.com/login.php")
		}
	}
	return resp, nil
}

func loadInbox(t *testing.T, hc *http.Client) *http.Response {
	t.Helper()
	req := firstRequest(t, "c_user=100001; xs=x")
	resp, err := hc.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

func TestRedirectCookieGuardLoadsInboxOnWeb(t *testing.T) {
	// Without the guard net/http strips the cookie and the page ends on login.
	plain := &fakeFacebook{}
	resp := loadInbox(t, &http.Client{Transport: plain})
	if plain.seenCookie != "" || resp.Request.URL.Path != "/login.php" {
		t.Fatalf("premise changed: cookie %q, final %s", plain.seenCookie, resp.Request.URL)
	}

	fb := &fakeFacebook{}
	inner := 0
	hc := &http.Client{Transport: fb, CheckRedirect: func(*http.Request, []*http.Request) error { inner++; return nil }}
	var guard redirectCookieGuard
	guard.install(hc)
	guard.install(hc) // wraps once
	resp = loadInbox(t, hc)
	if got, want := fb.seenCookie, "c_user=100001; xs=x; datr=fresh"; got != want {
		t.Fatalf("web.facebook.com got cookie %q, want %q", got, want)
	}
	if resp.StatusCode != http.StatusOK || resp.Request.URL.Host != "web.facebook.com" {
		t.Fatalf("final %d %s", resp.StatusCode, resp.Request.URL)
	}
	if inner != 1 {
		t.Fatalf("messagix redirect check ran %d times, want 1", inner)
	}
}
