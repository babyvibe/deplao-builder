package login

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/messagix/cookies"
	"go.mau.fi/mautrix-meta/pkg/messagix/httpclient"
	"go.mau.fi/mautrix-meta/pkg/messagix/loginerrors"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// fakeClient scripts the instameow login calls.
type fakeClient struct {
	caa         func(input map[string]string) (*bridgev2.LoginStep, error)
	caaExact    func(input map[string]string) (*bridgev2.LoginStep, error)
	web         func() (*instameow.InstagramWebTwoFactorChallenge, error)
	twoFactor   func(code string) error
	authPlat    func(input map[string]string) (*bridgev2.LoginStep, error)
	accountMgr  func(input map[string]string) (*bridgev2.LoginStep, error)
	captcha     bool
	native      *types.InstagramNativeSession
	cookies     *cookies.Cookies
	caaCleared  int
	caaCanceled int
}

func loggedInCookies() *cookies.Cookies {
	c := &cookies.Cookies{Platform: types.Instagram}
	c.UpdateValues(map[cookies.MetaCookieName]string{
		cookies.IGCookieSessionID: "sess", cookies.IGCookieCSRFToken: "csrf", cookies.IGCookieDSUserID: "1001",
	})
	return c
}

func (f *fakeClient) DoInstagramCAALoginSteps(_ context.Context, in map[string]string) (*bridgev2.LoginStep, error) {
	return f.caa(in)
}
func (f *fakeClient) DoInstagramCAALoginStepsExactAccount(_ context.Context, in map[string]string, _, _ string) (*bridgev2.LoginStep, error) {
	return f.caaExact(in)
}
func (f *fakeClient) ClearInstagramCAALoginState()                              { f.caaCleared++ }
func (f *fakeClient) CancelInstagramCAALoginStep(context.Context) error         { f.caaCanceled++; return nil }
func (f *fakeClient) GetInstagramNativeSession() *types.InstagramNativeSession  { return f.native }
func (f *fakeClient) SetInstagramNativeSession(s *types.InstagramNativeSession) { f.native = s }
func (f *fakeClient) CreateInstagramWebSession(context.Context, string, string) (*instameow.InstagramWebTwoFactorChallenge, error) {
	return f.web()
}
func (f *fakeClient) ContinueInstagramWebSessionAfterCookieConsent(context.Context, string, string) (*instameow.InstagramWebTwoFactorChallenge, error) {
	return f.web()
}
func (f *fakeClient) CompleteInstagramWebSessionTwoFactor(_ context.Context, code string) error {
	return f.twoFactor(code)
}
func (f *fakeClient) DoInstagramWebAuthPlatformSteps(_ context.Context, in map[string]string) (*bridgev2.LoginStep, error) {
	return f.authPlat(in)
}
func (f *fakeClient) HasInstagramWebCaptcha() bool { return f.captcha }
func (f *fakeClient) SubmitInstagramWebCaptcha(context.Context, string, string) (*bridgev2.LoginStep, error) {
	return nil, nil
}
func (f *fakeClient) DoInstagramWebAccountManagerSteps(_ context.Context, in map[string]string) (*bridgev2.LoginStep, error) {
	if f.accountMgr == nil {
		return nil, nil
	}
	return f.accountMgr(in)
}
func (f *fakeClient) GetCookies() *cookies.Cookies { return f.cookies }

type recorder struct {
	mu     sync.Mutex
	events []string
}

func (r *recorder) Emit(eventType string, data any) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, eventType)
	return nil
}

type harness struct {
	t         *testing.T
	app       *app.App
	mgr       *Manager
	clients   []*fakeClient
	newClient func() *fakeClient
	completed []*cookies.Cookies
}

func newHarness(t *testing.T, newClient func() *fakeClient) *harness {
	h := &harness{t: t, newClient: newClient}
	h.app = app.New(app.Config{Emitter: &recorder{}})
	h.mgr = NewManager(h.app, func() Deps {
		return Deps{
			NewClient: func(*types.InstagramLoginDevice, func(types.InstagramLoginDevice)) (Client, error) {
				c := h.newClient()
				h.clients = append(h.clients, c)
				return c, nil
			},
			Complete: func(_ context.Context, c *cookies.Cookies, native *types.InstagramNativeSession, requireNative bool) (*app.LoginOutcome, error) {
				if requireNative && native == nil {
					return nil, errMissingAuth
				}
				h.completed = append(h.completed, c)
				return &app.LoginOutcome{
					IGID: c.Get(cookies.IGCookieDSUserID), FBID: "17841400000000001", Username: "shop.demo",
					FullName: "Shop Demo", AvatarURL: "https://cdn.example/a.jpg", Cookies: c, NativeSession: native,
				}, nil
			},
		}
	})
	return h
}

func codeOf(t *testing.T, err error) (string, string) {
	t.Helper()
	var rpcErr *rpc.Error
	if !errors.As(err, &rpcErr) {
		t.Fatalf("expected *rpc.Error, got %T %v", err, err)
	}
	reason, _, _ := strings.Cut(rpcErr.Message, ":")
	return rpcErr.Code, reason
}

func nativeOK(f *fakeClient) func(map[string]string) (*bridgev2.LoginStep, error) {
	return func(map[string]string) (*bridgev2.LoginStep, error) {
		f.native = &types.InstagramNativeSession{Authorization: "Bearer x", UserID: "1001"}
		return nil, nil
	}
}

func TestAndroidLoginCompletes(t *testing.T) {
	h := newHarness(t, func() *fakeClient {
		f := &fakeClient{cookies: loggedInCookies()}
		f.caa = nativeOK(f)
		return f
	})
	res, err := h.mgr.Start("shop.demo", "secret")
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if res.Step.Type != igjson.StepTypeComplete || res.Account == nil || res.Account.IGID != "1001" {
		t.Fatalf("unexpected result %+v", res)
	}
	if len(res.State) == 0 || strings.Contains(string(res.State), "secret") {
		t.Fatalf("state missing or holds the password: %s", res.State)
	}
	if h.mgr.Active() {
		t.Fatal("flow should be closed after completion")
	}
	if st := h.app.Status(); !st.LoggedIn || st.IGID != "1001" || st.Status != igjson.StatusDisconnected {
		t.Fatalf("app not adopted: %+v", st)
	}
}

func TestAndroidStepThenSubmit(t *testing.T) {
	calls := 0
	h := newHarness(t, func() *fakeClient {
		f := &fakeClient{cookies: loggedInCookies()}
		f.caa = func(in map[string]string) (*bridgev2.LoginStep, error) {
			calls++
			if calls == 1 {
				return &bridgev2.LoginStep{
					Type: bridgev2.LoginStepTypeUserInput, StepID: "fi.mau.meta.instagram.caa.two_factor",
					UserInputParams: &bridgev2.LoginUserInputParams{CanCancel: true, Fields: []bridgev2.LoginInputDataField{{
						Type: bridgev2.LoginInputFieldType2FACode, ID: "code", Name: "Code",
					}}},
				}, nil
			}
			if in["code"] != "123456" {
				t.Errorf("code not forwarded: %v", in)
			}
			return nativeOK(f)(in)
		}
		return f
	})
	res, err := h.mgr.Start("shop.demo", "secret")
	if err != nil {
		t.Fatal(err)
	}
	step := res.Step
	if step.Type != igjson.StepTypeUserInput || step.UserInput == nil || !step.UserInput.CanCancel || step.UserInput.Fields[0].Type != "2fa_code" {
		t.Fatalf("unexpected step %+v", step)
	}
	if _, err := h.mgr.Submit("wrong.step", map[string]string{"code": "1"}); err == nil {
		t.Fatal("stale step accepted")
	} else if code, reason := codeOf(t, err); code != rpc.CodeBadRequest || reason != "stale_step" {
		t.Fatalf("stale step mapped to %s %s", code, reason)
	}
	res, err = h.mgr.Submit(step.StepID, map[string]string{"code": "123456"})
	if err != nil || res.Step.Type != igjson.StepTypeComplete {
		t.Fatalf("submit: %v %+v", err, res)
	}
}

func TestAndroidUnsafeFallsBackToWebTwoFactor(t *testing.T) {
	h := newHarness(t, nil)
	h.newClient = func() *fakeClient {
		f := &fakeClient{cookies: loggedInCookies()}
		f.caa = func(map[string]string) (*bridgev2.LoginStep, error) {
			return nil, instameow.ErrInstagramCAAUnsafeAccountStep
		}
		f.web = func() (*instameow.InstagramWebTwoFactorChallenge, error) {
			return &instameow.InstagramWebTwoFactorChallenge{SMS: true}, nil
		}
		f.twoFactor = func(code string) error {
			if code == "000000" {
				return instameow.ErrInstagramWebTwoFactorCodeRejected
			}
			if code == "111111" {
				return instameow.ErrInstagramWebTwoFactorCodeResent
			}
			return nil
		}
		return f
	}
	res, err := h.mgr.Start("shop.demo", "secret")
	if err != nil {
		t.Fatal(err)
	}
	if res.Step.StepID != LoginStepIDWebTwoFactor || res.Step.Reason != "code_sms" {
		t.Fatalf("expected SMS 2FA step, got %+v", res.Step)
	}
	if len(h.clients) != 2 {
		t.Fatalf("web fallback should use a fresh client, got %d clients", len(h.clients))
	}
	res, err = h.mgr.Submit(LoginStepIDWebTwoFactor, map[string]string{"verification_code": "000000"})
	if err != nil || res.Step.Reason != "code_rejected" {
		t.Fatalf("rejected code: %v %+v", err, res)
	}
	res, err = h.mgr.Submit(LoginStepIDWebTwoFactor, map[string]string{"verification_code": "111111"})
	if err != nil || res.Step.Reason != "code_resent" {
		t.Fatalf("resent code: %v %+v", err, res)
	}
	res, err = h.mgr.Submit(LoginStepIDWebTwoFactor, map[string]string{"verification_code": "424242"})
	if err != nil || res.Step.Type != igjson.StepTypeComplete {
		t.Fatalf("2FA completion: %v %+v", err, res)
	}
}

func TestWebChallengeWindowStep(t *testing.T) {
	h := newHarness(t, func() *fakeClient {
		f := &fakeClient{cookies: loggedInCookies()}
		f.caa = func(map[string]string) (*bridgev2.LoginStep, error) { return nil, errors.New("boom") }
		f.web = func() (*instameow.InstagramWebTwoFactorChallenge, error) {
			return &instameow.InstagramWebTwoFactorChallenge{ChallengeURL: "https://www.instagram.com/challenge/action/AbC/"}, nil
		}
		return f
	})
	res, err := h.mgr.Start("shop.demo", "secret")
	if err != nil {
		t.Fatal(err)
	}
	step := res.Step
	if step.Type != igjson.StepTypeCookies || step.Cookies == nil || step.Cookies.Kind != igjson.CookiesKindWebChallenge {
		t.Fatalf("expected web challenge cookies step, got %+v", step)
	}
	if step.Cookies.WaitForURLPattern == "" || len(step.Cookies.Fields) != 8 || !step.Cookies.Fields[0].Required {
		t.Fatalf("cookie fields wrong: %+v", step.Cookies)
	}
	if _, err := h.mgr.Submit(step.StepID, map[string]string{"sessionid": "s"}); err == nil {
		t.Fatal("missing cookies accepted")
	} else if code, reason := codeOf(t, err); code != rpc.CodeBadRequest || reason != "missing_cookies" {
		t.Fatalf("missing cookies mapped to %s %s", code, reason)
	}
	// The failed submit ends the flow.
	if _, err := h.mgr.Submit(step.StepID, nil); err == nil {
		t.Fatal("flow should be closed")
	} else if _, reason := codeOf(t, err); reason != "no_login" {
		t.Fatalf("expected no_login, got %s", reason)
	}

	res, err = h.mgr.Start("shop.demo", "secret")
	if err != nil {
		t.Fatal(err)
	}
	res, err = h.mgr.Submit(res.Step.StepID, map[string]string{"sessionid": "s2", "csrftoken": "c2", "ds_user_id": "2002", "mid": "m"})
	if err != nil || res.Account == nil || res.Account.IGID != "2002" {
		t.Fatalf("cookie completion: %v %+v", err, res)
	}
}

func TestWebRejectedTwiceOpensLoginWindow(t *testing.T) {
	h := newHarness(t, func() *fakeClient {
		f := &fakeClient{cookies: loggedInCookies()}
		f.caa = func(map[string]string) (*bridgev2.LoginStep, error) {
			return nil, instameow.ErrInstagramCAAUnsafeAccountStep
		}
		f.web = func() (*instameow.InstagramWebTwoFactorChallenge, error) {
			return nil, instameow.ErrInstagramWebLoginRejected
		}
		return f
	})
	res, err := h.mgr.Start("shop.demo", "secret")
	if err != nil {
		t.Fatal(err)
	}
	if res.Step.Cookies == nil || res.Step.Cookies.Kind != igjson.CookiesKindWebLogin || res.Step.Reason != "web_login" {
		t.Fatalf("expected web login window, got %+v", res.Step)
	}
}

func TestLoginErrorMapping(t *testing.T) {
	cases := []struct {
		name   string
		caaErr error
		webErr error
		chURL  string
		code   string
		reason string
	}{
		{name: "rate limited", caaErr: httpclient.ErrRateLimited, code: rpc.CodeRateLimited, reason: "rate_limited"},
		{name: "suspended", caaErr: httpclient.ErrAccountSuspended, code: rpc.CodeTempBanned, reason: "account_suspended"},
		{name: "request failed", caaErr: httpclient.ErrRequestFailed, code: rpc.CodeNetwork, reason: "request_failed"},
		{name: "passkey", caaErr: instameow.ErrInstagramCAAUnsafeAccountStep, webErr: instameow.ErrInstagramPasskeyRequired, code: rpc.CodeCheckpoint, reason: "passkey_required"},
		{name: "captcha", caaErr: instameow.ErrInstagramCAAUnsafeAccountStep, webErr: instameow.ErrInstagramWebCheckpointCAPTCHA, code: rpc.CodeCheckpoint, reason: "captcha_unsupported"},
		{name: "pending deletion", caaErr: instameow.ErrInstagramCAAUnsafeAccountStep, webErr: instameow.ErrInstagramWebAccountPendingDeletion, code: rpc.CodeCheckpoint, reason: "account_pending_deletion"},
		{name: "risky contact", caaErr: instameow.ErrInstagramCAAUnsafeAccountStep, chURL: "https://www.instagram.com/accounts/update_risky_contactpoint/", code: rpc.CodeCheckpoint, reason: "risky_contact_point"},
		{name: "no challenge", caaErr: instameow.ErrInstagramCAAUnsafeAccountStep, chURL: "https://www.instagram.com/auth_platform/no_challenge/", code: rpc.CodeCheckpoint, reason: "no_challenge"},
		{name: "web suspended", caaErr: instameow.ErrInstagramCAAUnsafeAccountStep, webErr: httpclient.ErrAccountSuspended, code: rpc.CodeTempBanned, reason: "account_suspended"},
		{name: "web unsupported checkpoint", caaErr: instameow.ErrInstagramCAAUnsafeAccountStep, webErr: instameow.ErrInstagramWebCheckpointUnsupported, code: rpc.CodeCheckpoint, reason: "checkpoint_unsupported"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newHarness(t, func() *fakeClient {
				f := &fakeClient{cookies: loggedInCookies()}
				f.caa = func(map[string]string) (*bridgev2.LoginStep, error) { return nil, tc.caaErr }
				f.web = func() (*instameow.InstagramWebTwoFactorChallenge, error) {
					if tc.chURL != "" {
						return &instameow.InstagramWebTwoFactorChallenge{ChallengeURL: tc.chURL}, nil
					}
					return nil, tc.webErr
				}
				return f
			})
			_, err := h.mgr.Start("shop.demo", "secret")
			if err == nil {
				t.Fatal("expected an error")
			}
			code, reason := codeOf(t, err)
			if code != tc.code || reason != tc.reason {
				t.Fatalf("got %s %s, want %s %s", code, reason, tc.code, tc.reason)
			}
			if h.mgr.Active() {
				t.Fatal("a failed step must close the flow")
			}
		})
	}
}

func TestMapLoginErrorDirect(t *testing.T) {
	cases := []struct {
		in           error
		code, reason string
	}{
		{loginerrors.Checkpoint, rpc.CodeCheckpoint, "checkpoint_required"},
		{loginerrors.Challenge, rpc.CodeCheckpoint, "challenge_required"},
		{loginerrors.Consent, rpc.CodeCheckpoint, "consent_required"},
		{loginerrors.TokenInvalidated, rpc.CodeAuthExpired, "token_invalidated"},
		{loginerrors.AFADStopped, rpc.CodeAuthExpired, "approval_expired"},
		{loginerrors.InboxLoadFailed, rpc.CodeNetwork, "inbox_load_failed"},
		{bridgev2.ErrLoginStepCancelled, rpc.CodeBadRequest, "login_cancelled"},
		{context.DeadlineExceeded, rpc.CodeTimeout, "step_timeout"},
		{httpclient.ErrTokenInvalidated, rpc.CodeAuthExpired, "token_invalidated"},
		{httpclient.ErrCheckpointRequired, rpc.CodeCheckpoint, "checkpoint_required"},
		{errors.New("something unexpected"), rpc.CodeInternal, "login_failed"},
		{redirectedLoginError{loginerrors.Checkpoint, httpclient.ErrCheckpointRequired}, rpc.CodeCheckpoint, "checkpoint_required"},
	}
	for _, tc := range cases {
		code, reason := codeOf(t, MapLoginError(tc.in))
		if code != tc.code || reason != tc.reason {
			t.Errorf("%v: got %s %s, want %s %s", tc.in, code, reason, tc.code, tc.reason)
		}
	}
}

func TestCancelEndsFlow(t *testing.T) {
	h := newHarness(t, func() *fakeClient {
		f := &fakeClient{cookies: loggedInCookies()}
		f.caa = func(map[string]string) (*bridgev2.LoginStep, error) {
			return &bridgev2.LoginStep{Type: bridgev2.LoginStepTypeDisplayAndWait, StepID: "fi.mau.meta.instagram.caa.approve",
				DisplayAndWaitParams: &bridgev2.LoginDisplayAndWaitParams{Type: bridgev2.LoginDisplayTypeNothing, CanCancel: true}}, nil
		}
		return f
	})
	res, err := h.mgr.Start("shop.demo", "secret")
	if err != nil {
		t.Fatal(err)
	}
	if res.Step.DisplayAndWait == nil || !res.Step.DisplayAndWait.CanCancel {
		t.Fatalf("display_and_wait not converted: %+v", res.Step)
	}
	h.mgr.Cancel()
	if h.mgr.Active() || h.app.Status().LoginActive {
		t.Fatal("cancel left the flow active")
	}
	if h.clients[0].caaCleared == 0 {
		t.Fatal("cancel should clear the CAA state")
	}
	if _, err := h.mgr.Submit(res.Step.StepID, nil); err == nil {
		t.Fatal("submit after cancel accepted")
	}
}

func TestConvertCaptchaStep(t *testing.T) {
	step := ConvertStep(&bridgev2.LoginStep{
		Type: bridgev2.LoginStepTypeCookies, StepID: instameow.InstagramWebCaptchaStepID,
		CookiesParams: &bridgev2.LoginCookiesParams{URL: "https://www.instagram.com/challenge/", UserAgent: "UA", ExtractJS: "(() => 1)()"},
	})
	if step.Cookies.Kind != igjson.CookiesKindCaptcha || step.Cookies.UserAgent != "UA" || step.Cookies.ExtractJS == "" {
		t.Fatalf("captcha step not converted: %+v", step.Cookies)
	}
	raw, err := json.Marshal(step)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"type":"cookies"`, `"step_id"`, `"extract_js"`, `"user_agent"`} {
		if !strings.Contains(string(raw), key) {
			t.Errorf("JSON misses %s: %s", key, raw)
		}
	}
}

func TestStartValidatesCredentials(t *testing.T) {
	h := newHarness(t, func() *fakeClient { return &fakeClient{} })
	if _, err := h.mgr.Start(" ", "x"); err == nil {
		t.Fatal("empty username accepted")
	} else if code, reason := codeOf(t, err); code != rpc.CodeBadRequest || reason != "credentials_missing" {
		t.Fatalf("got %s %s", code, reason)
	}
}
