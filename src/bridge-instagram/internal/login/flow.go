// Package login runs the Instagram password login (username + password,
// then 2FA, verification window or approval steps) and hands the finished
// session to internal/app.
//
// The state machine is ported from mautrix-meta pkg/igconnector
// login_native.go and login.go (AGPL-3.0, see LICENSE) without the Matrix
// bridge parts. Deplao differences: the Android (CAA) API is tried first and
// the web flow is the fallback; there is no cookie login (a web challenge is
// answered by Node's verification window).
package login

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/messagix/cookies"
	"go.mau.fi/mautrix-meta/pkg/messagix/httpclient"
	"go.mau.fi/mautrix-meta/pkg/messagix/loginerrors"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
)

// Client is the part of *instameow.Client the login uses (fakes in tests).
type Client interface {
	DoInstagramCAALoginSteps(ctx context.Context, userInput map[string]string) (*bridgev2.LoginStep, error)
	DoInstagramCAALoginStepsExactAccount(ctx context.Context, userInput map[string]string, expectedIdentifier, expectedUserID string) (*bridgev2.LoginStep, error)
	ClearInstagramCAALoginState()
	CancelInstagramCAALoginStep(ctx context.Context) error
	GetInstagramNativeSession() *types.InstagramNativeSession
	SetInstagramNativeSession(session *types.InstagramNativeSession)
	CreateInstagramWebSession(ctx context.Context, identifier, password string) (*instameow.InstagramWebTwoFactorChallenge, error)
	ContinueInstagramWebSessionAfterCookieConsent(ctx context.Context, identifier, password string) (*instameow.InstagramWebTwoFactorChallenge, error)
	CompleteInstagramWebSessionTwoFactor(ctx context.Context, verificationCode string) error
	DoInstagramWebAuthPlatformSteps(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error)
	HasInstagramWebCaptcha() bool
	SubmitInstagramWebCaptcha(ctx context.Context, token, userAgent string) (*bridgev2.LoginStep, error)
	DoInstagramWebAccountManagerSteps(ctx context.Context, userInput map[string]string) (*bridgev2.LoginStep, error)
	GetCookies() *cookies.Cookies
}

var _ Client = (*instameow.Client)(nil)

// Deps are the parts of the flow that touch the network.
type Deps struct {
	// NewClient builds a login client with the Android installation identity
	// (nil = new one); saveDevice records the identity it creates.
	NewClient func(device *types.InstagramLoginDevice, saveDevice func(types.InstagramLoginDevice)) (Client, error)
	// Complete loads the inbox with the session and returns the account
	// (igconnector loginWithCookies).
	Complete func(ctx context.Context, c *cookies.Cookies, native *types.InstagramNativeSession, requireNative bool) (*app.LoginOutcome, error)
	Log      *redact.Logger
}

// Flow is one login attempt (igconnector MetaNativeLogin).
type Flow struct {
	deps   Deps
	device *types.InstagramLoginDevice

	client                 Client
	nativeLogin            bool
	caaIdentifier          string
	caaPassword            string
	caaUserID              string
	webIdentifier          string
	webPassword            string
	webTwoFactor           *instameow.InstagramWebTwoFactorChallenge
	webSessionReady        bool
	pendingWebChallengeURL string
	webLoginRejections     int
	pendingNativeSession   *types.InstagramNativeSession

	// Deplao: credentials kept for the Android -> web fallback.
	fallbackIdentifier string
	fallbackPassword   string

	outcome *app.LoginOutcome
}

// NewFlow starts a flow; device is the saved Android identity (re-login).
func NewFlow(deps Deps, device *types.InstagramLoginDevice) *Flow {
	if deps.Log == nil {
		deps.Log = redact.NewLogger(nil, "instagram-login")
	}
	return &Flow{deps: deps, device: device}
}

// Outcome is the finished login after a complete step.
func (f *Flow) Outcome() *app.LoginOutcome { return f.outcome }

// Start runs the credentials through the Android API first.
func (f *Flow) Start(ctx context.Context, identifier, password string) (*bridgev2.LoginStep, error) {
	f.nativeLogin = true
	if _, err := f.start(ctx, ""); err != nil {
		return nil, err
	}
	return f.SubmitUserInput(ctx, map[string]string{
		loginFieldIdentifier: identifier,
		loginFieldPassword:   password,
	})
}

func (f *Flow) start(ctx context.Context, instructions string) (*bridgev2.LoginStep, error) {
	f.clearCAAFallback()
	f.client = nil
	f.webIdentifier, f.webPassword = "", ""
	f.webTwoFactor = nil
	f.webSessionReady = false
	f.pendingWebChallengeURL = ""
	f.pendingNativeSession = nil
	client, err := f.deps.NewClient(f.device, func(device types.InstagramLoginDevice) {
		f.device = &device
	})
	if err != nil {
		return nil, err
	}
	f.client = client
	return instagramCredentialsStep(instructions), nil
}

// Cancel drops the flow and forgets the credentials.
func (f *Flow) Cancel() {
	f.clearCAAFallback()
	f.client = nil
	f.webIdentifier, f.webPassword = "", ""
	f.fallbackIdentifier, f.fallbackPassword = "", ""
	f.webTwoFactor = nil
	f.webSessionReady = false
	f.pendingWebChallengeURL = ""
	f.pendingNativeSession = nil
}

func (f *Flow) clearCAAFallback() {
	if f.caaIdentifier != "" && f.client != nil {
		f.client.ClearInstagramCAALoginState()
	}
	f.caaIdentifier, f.caaPassword, f.caaUserID = "", "", ""
}

// SubmitUserInput answers a user_input step; an empty input waits on a
// display_and_wait step.
func (f *Flow) SubmitUserInput(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	if f.client == nil {
		return instagramCredentialsStep("This Instagram login session expired. Start the login again."), nil
	}
	if f.caaIdentifier != "" {
		return f.continueCAAFallback(ctx, input)
	}
	if f.nativeLogin && f.client.GetInstagramNativeSession() != nil {
		return f.complete(ctx)
	}
	if f.webSessionReady {
		return f.continueWebAccountManager(ctx, input)
	}
	if f.webTwoFactor != nil && f.webTwoFactor.AuthPlatform {
		return f.continueWebAuthPlatform(ctx, input)
	}
	if f.webTwoFactor != nil {
		verificationCode := strings.TrimSpace(input[loginFieldWebTwoFactorCode])
		if verificationCode == "" {
			return instagramWebTwoFactorStep(f.webTwoFactor, "Enter the verification code to continue."), nil
		}
		err := f.client.CompleteInstagramWebSessionTwoFactor(ctx, verificationCode)
		if err != nil {
			switch {
			case httpclient.IsClientHTTPError(err) || errors.Is(err, instameow.ErrInstagramWebCheckpointRequestFailed):
				f.deps.Log.Warnf("instagram web two-factor request failed on this device")
				return instagramWebTwoFactorStep(f.webTwoFactor, "The request did not complete on this device. Enter a fresh verification code and try again."), nil
			case errors.Is(err, instameow.ErrInstagramWebCheckpointUnsupported):
				return nil, errInstagramWebCheckpointUnsupported
			case errors.Is(err, instameow.ErrInstagramWebTwoFactorCodeResent):
				return instagramWebTwoFactorStep(f.webTwoFactor, "Instagram rejected that code. A fresh SMS code was requested. Enter it when it arrives."), nil
			case errors.Is(err, instameow.ErrInstagramWebTwoFactorCodeRejected):
				return instagramWebTwoFactorStep(f.webTwoFactor, "Instagram did not accept that code. Check that it is the latest code from Instagram, then try again."), nil
			case errors.Is(err, httpclient.ErrRateLimited):
				return nil, loginerrors.WithMessage(loginerrors.RateLimited, "Instagram is temporarily limiting verification attempts. Wait a while before starting a new login.")
			case errors.Is(err, httpclient.ErrAccountSuspended):
				return nil, loginerrors.AccountSuspended
			}
			return nil, fmt.Errorf("failed to complete Instagram web two-factor login: %w", err)
		}
		f.webTwoFactor = nil
		f.webSessionReady = true
		return f.continueWebAccountManager(ctx, input)
	}

	identifier := strings.TrimSpace(input[loginFieldIdentifier])
	password := input[loginFieldPassword]
	if identifier == "" || password == "" {
		return instagramCredentialsStep("Enter both your Instagram email or username and password."), nil
	}
	f.clearCAAFallback()
	f.fallbackIdentifier, f.fallbackPassword = identifier, password
	if f.nativeLogin {
		f.caaIdentifier = identifier
		return f.continueCAAFallback(ctx, map[string]string{
			loginFieldIdentifier: identifier,
			loginFieldPassword:   password,
		})
	}
	return f.submitWebCredentials(ctx, identifier, password, true)
}

func (f *Flow) submitWebCredentials(ctx context.Context, identifier, password string, allowCAAFallback bool) (*bridgev2.LoginStep, error) {
	if allowCAAFallback {
		f.client.SetInstagramNativeSession(nil)
	}
	f.webIdentifier, f.webPassword = identifier, password
	challenge, err := f.client.CreateInstagramWebSession(ctx, identifier, password)
	if errors.Is(err, instameow.ErrInstagramWebCookieConsentRequired) {
		challenge, err = f.client.ContinueInstagramWebSessionAfterCookieConsent(ctx, identifier, password)
	}
	if err != nil {
		switch {
		case httpclient.IsClientHTTPError(err) || errors.Is(err, instameow.ErrInstagramWebCheckpointRequestFailed):
			f.deps.Log.Warnf("instagram web login request failed on this device")
			return f.start(ctx, "The request did not complete on this device. Please try again.")
		case errors.Is(err, instameow.ErrInstagramWebCheckpointUnsupported):
			return nil, errInstagramWebCheckpointUnsupported
		case errors.Is(err, instameow.ErrInstagramPasskeyRequired):
			return nil, errInstagramPasskeyRequired
		case errors.Is(err, instameow.ErrInstagramWebCheckpointCAPTCHA):
			return nil, errInstagramWebCheckpointCAPTCHA
		case errors.Is(err, instameow.ErrInstagramWebLoginRejected):
			f.clearCAAFallback()
			if step, err := f.tryNativeLogin(ctx); step != nil || err != nil {
				return step, err
			}
			f.webLoginRejections++
			if f.webLoginRejections > 1 {
				f.deps.Log.Infof("instagram rejected web login again, handing login to the verification window")
				return f.instagramWebLoginStep(), nil
			}
			return instagramCredentialsStep("Instagram couldn't sign you in. Check your account in Instagram before trying again."), nil
		case errors.Is(err, instameow.ErrInstagramWebCredentialsRejected):
			f.clearCAAFallback()
			return instagramCredentialsStep(msgCredentialsRejected), nil
		case errors.Is(err, instameow.ErrInstagramWebRegistrationOffered):
			f.clearCAAFallback()
			return instagramCredentialsStep(msgRegistrationOffered), nil
		case errors.Is(err, httpclient.ErrRateLimited):
			return nil, loginerrors.WithMessage(loginerrors.RateLimited, "Instagram is temporarily limiting login attempts from this network. Wait a while or try a different network before starting a new login.")
		case errors.Is(err, httpclient.ErrAccountSuspended):
			return nil, loginerrors.AccountSuspended
		case errors.Is(err, instameow.ErrInstagramWebAccountPendingDeletion):
			return nil, errAccountPendingDeletion
		case errors.Is(err, httpclient.ErrChallengeRequired) || errors.Is(err, httpclient.ErrCheckpointRequired):
			if !allowCAAFallback {
				return nil, errUnexpectedCheckpoint
			}
			f.caaIdentifier = identifier
			f.caaPassword = password
			if f.client == nil {
				return nil, bridgev2.ErrLoginStepCancelled
			}
			f.caaUserID = f.client.GetCookies().Get(cookies.IGCookieDSUserID)
			return f.continueCAAFallback(ctx, map[string]string{
				loginFieldIdentifier: identifier,
				loginFieldPassword:   password,
			})
		case isMissingInstagramWebTwoFactorCSRF(err):
			return f.start(ctx, "Instagram did not return the security state needed to continue. Please try again.")
		}
		return nil, fmt.Errorf("failed to create Instagram web session: %w", err)
	}
	if challenge != nil {
		f.webTwoFactor = challenge
		if challenge.ChallengeURL != "" {
			return f.instagramWebChallengeStep(challenge.ChallengeURL)
		}
		if challenge.AuthPlatform {
			return f.continueWebAuthPlatform(ctx, nil)
		}
		return instagramWebTwoFactorStep(challenge, ""), nil
	}
	f.webSessionReady = true
	return f.continueWebAccountManager(ctx, map[string]string{})
}

// CancelStep is "Try another way" on a step with can_cancel (loginBack).
func (f *Flow) CancelStep(ctx context.Context) (*bridgev2.LoginStep, error) {
	if f.caaIdentifier != "" {
		if err := f.client.CancelInstagramCAALoginStep(ctx); err != nil {
			return nil, err
		}
		return f.continueCAAFallback(ctx, nil)
	}
	if f.client != nil && f.client.HasInstagramWebCaptcha() {
		f.Cancel()
		return nil, bridgev2.ErrLoginStepCancelled
	}
	if f.client == nil || f.webTwoFactor == nil || !f.webTwoFactor.AuthPlatform {
		return nil, bridgev2.ErrLoginStepCancelled
	}
	return f.continueWebAuthPlatform(ctx, map[string]string{"back": "true"})
}

func (f *Flow) continueWebAuthPlatform(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	if f.client == nil {
		return nil, bridgev2.ErrLoginStepCancelled
	}
	step, err := f.client.DoInstagramWebAuthPlatformSteps(ctx, input)
	return f.handleWebAuthPlatformResult(ctx, step, err)
}

func (f *Flow) instagramWebChallengeStep(challengeURL string) (*bridgev2.LoginStep, error) {
	if parsed, err := url.Parse(challengeURL); err == nil {
		switch strings.Trim(parsed.Path, "/") {
		case "accounts/update_risky_contactpoint":
			return nil, errInstagramRiskyContactPoint
		case "auth_platform/no_challenge":
			return nil, errInstagramNoChallenge
		}
	}
	return f.instagramWebviewStep(challengeURL), nil
}

// instagramWebviewStep hands a verification the bridge cannot drive itself
// to Node's verification window, which returns the instagram.com cookies
// once the page lands on a logged-in URL.
func (f *Flow) instagramWebviewStep(challengeURL string) *bridgev2.LoginStep {
	f.pendingWebChallengeURL = challengeURL
	return &bridgev2.LoginStep{
		Type:         bridgev2.LoginStepTypeCookies,
		StepID:       LoginStepIDWebChallenge,
		Instructions: "Instagram needs you to finish a verification step. Complete it in the window (you may need to sign in again), then your login will continue here.",
		CookiesParams: &bridgev2.LoginCookiesParams{
			URL: challengeURL,
			Fields: append(
				cookieListToFields(cookies.IGRequiredCookies, "instagram.com", true),
				cookieListToFields(cookies.IGOptionalCookies, "instagram.com", false)...,
			),
			WaitForURLPattern: instagramWebLoggedInURLPattern,
		},
	}
}

func (f *Flow) instagramWebLoginStep() *bridgev2.LoginStep {
	step := f.instagramWebviewStep(instagramWebLoginURL)
	step.Instructions = "Instagram couldn't sign you in here. Sign in on Instagram's page instead, then your login will continue here."
	return step
}

// SubmitCookies answers a cookies step: the verification window's cookies,
// or {captcha_token, captcha_user_agent} for the captcha page.
func (f *Flow) SubmitCookies(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	if f.caaIdentifier != "" {
		return f.continueCAAFallback(ctx, input)
	}
	if f.pendingWebChallengeURL != "" {
		step, err := f.submitInstagramCookies(ctx, input)
		if err == nil {
			f.pendingWebChallengeURL = ""
			f.pendingNativeSession = nil
		}
		return step, err
	}
	if f.client == nil || !f.client.HasInstagramWebCaptcha() {
		return nil, errInstagramWebCheckpointUnsupported
	}
	step, err := f.client.SubmitInstagramWebCaptcha(ctx, input["captcha_token"], input["captcha_user_agent"])
	return f.handleWebAuthPlatformResult(ctx, step, err)
}

func (f *Flow) handleWebAuthPlatformResult(ctx context.Context, step *bridgev2.LoginStep, err error) (*bridgev2.LoginStep, error) {
	if challengeURL, ok := instameow.InstagramWebChallengeURL(err); ok {
		f.webTwoFactor = nil
		return f.instagramWebChallengeStep(challengeURL)
	}
	switch {
	case errors.Is(err, instameow.ErrInstagramWebLoginRejected):
		f.clearCAAFallback()
		f.webTwoFactor = nil
		if step, err := f.tryNativeLogin(ctx); step != nil || err != nil {
			return step, err
		}
		f.webLoginRejections++
		if f.webLoginRejections > 1 {
			return f.instagramWebLoginStep(), nil
		}
		return instagramCredentialsStep("Instagram couldn't sign you in. Check your account in Instagram before trying again."), nil
	case errors.Is(err, instameow.ErrInstagramPasskeyRequired):
		return nil, errInstagramPasskeyRequired
	case errors.Is(err, instameow.ErrInstagramWebCheckpointCAPTCHA):
		return nil, errInstagramWebCheckpointCAPTCHA
	case errors.Is(err, httpclient.ErrRateLimited):
		return nil, loginerrors.WithMessage(loginerrors.RateLimited, "Instagram is temporarily limiting verification attempts. Wait a while before starting a new login.")
	case errors.Is(err, httpclient.ErrAccountSuspended):
		return nil, loginerrors.AccountSuspended
	case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, bridgev2.ErrLoginStepCancelled):
		return nil, err
	case errors.Is(err, instameow.ErrInstagramAuthPlatformApprovalExpired):
		return nil, loginerrors.AFADStopped
	case errors.Is(err, instameow.ErrInstagramWebCheckpointRequestFailed):
		return nil, errWebCheckpointFailed
	case err != nil:
		return nil, errInstagramWebCheckpointUnsupported
	case step != nil:
		return step, nil
	}
	f.webTwoFactor, f.webSessionReady = nil, true
	return f.continueWebAccountManager(ctx, nil)
}

// tryNativeLogin retries a rejected web login on the Android API once.
func (f *Flow) tryNativeLogin(ctx context.Context) (*bridgev2.LoginStep, error) {
	identifier, password := f.webIdentifier, f.webPassword
	webClient := f.client
	if f.webLoginRejections > 0 || webClient == nil || identifier == "" || password == "" {
		return nil, nil
	}
	f.nativeLogin = true
	_, err := f.start(ctx, "")
	var step *bridgev2.LoginStep
	if err == nil {
		step, err = f.client.DoInstagramCAALoginSteps(ctx, map[string]string{
			loginFieldIdentifier: identifier,
			loginFieldPassword:   password,
		})
	}
	if err == nil && (step == nil || (step.StepID != loginStepIDCAAPassword && step.StepID != loginStepIDCAADialog)) {
		f.caaIdentifier = identifier
		if step != nil {
			return step, nil
		}
		return f.continueCAAFallback(ctx, nil)
	}
	f.nativeLogin = false
	f.client = webClient
	f.webIdentifier, f.webPassword = identifier, password
	if errors.Is(err, bridgev2.ErrLoginStepCancelled) {
		return nil, bridgev2.ErrLoginStepCancelled
	} else if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	f.deps.Log.Infof("instagram rejected native login too, continuing with web login")
	return nil, nil
}

// fallbackToWeb (Deplao): the Android API returned a step the bridge cannot
// complete safely, so the same credentials go through the web flow. The
// Android API was already tried, so a web rejection goes to the window.
func (f *Flow) fallbackToWeb(ctx context.Context) (*bridgev2.LoginStep, error) {
	identifier, password := f.fallbackIdentifier, f.fallbackPassword
	if identifier == "" || password == "" {
		return nil, errInstagramCAAUnsupportedStep
	}
	f.deps.Log.Infof("instagram Android login needs a step it cannot do, switching to web login")
	f.nativeLogin = false
	if f.webLoginRejections < 1 {
		f.webLoginRejections = 1
	}
	if _, err := f.start(ctx, ""); err != nil {
		return nil, err
	}
	return f.submitWebCredentials(ctx, identifier, password, true)
}

func (f *Flow) continueCAAFallback(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	if password := input[loginFieldPassword]; password != "" && !f.nativeLogin {
		f.caaPassword = password
	}
	var step *bridgev2.LoginStep
	var err error
	if f.nativeLogin {
		step, err = f.client.DoInstagramCAALoginSteps(ctx, input)
	} else {
		step, err = f.client.DoInstagramCAALoginStepsExactAccount(ctx, input, f.caaIdentifier, f.caaUserID)
	}
	if errors.Is(err, bridgev2.ErrLoginStepCancelled) {
		return nil, err
	} else if err != nil {
		f.clearCAAFallback()
		var responseError bridgev2.RespError
		switch {
		case errors.Is(err, httpclient.ErrRateLimited):
			return nil, loginerrors.RateLimited
		case errors.Is(err, httpclient.ErrAccountSuspended):
			return nil, loginerrors.AccountSuspended
		case httpclient.IsClientHTTPError(err):
			f.deps.Log.Warnf("instagram CAA login request failed on this device")
			if !f.webSessionReady {
				return f.start(ctx, "The request did not complete on this device. Please try again.")
			}
			return nil, errCAAClientHTTPFailed
		case errors.Is(err, instameow.ErrInstagramCAAUnsafeAccountStep):
			if f.nativeLogin {
				return f.fallbackToWeb(ctx)
			}
			return nil, errInstagramCAAUnsupportedStep
		case errors.Is(err, instameow.ErrInstagramAccountManagerTwoFactorRequired):
			return f.start(ctx, "That profile uses two-factor authentication. Log in with its own username and password to continue.")
		case errors.As(err, &responseError):
			return nil, err
		case errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded):
			return nil, err
		case errors.Is(err, httpclient.ErrRequestFailed):
			return nil, errCAARequestFailed
		}
		f.deps.Log.Warnf("unexpected error during Instagram CAA login: %v", err)
		if f.nativeLogin {
			return f.fallbackToWeb(ctx)
		}
		return nil, errCAAFlowFailed
	} else if step != nil {
		return step, nil
	}
	if f.nativeLogin {
		nativeSession := f.client.GetInstagramNativeSession()
		f.clearCAAFallback()
		if nativeSession == nil || nativeSession.Authorization == "" || nativeSession.UserID == "" {
			return nil, errMissingAuth
		}
		f.client.SetInstagramNativeSession(nativeSession)
		return f.complete(ctx)
	}
	identifier, password := f.caaIdentifier, f.caaPassword
	f.clearCAAFallback()
	return f.submitWebCredentials(ctx, identifier, password, false)
}

func (f *Flow) continueWebAccountManager(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	step, err := f.client.DoInstagramWebAccountManagerSteps(ctx, input)
	if challengeURL, ok := instameow.InstagramWebRedirectChallengeURL(err); ok {
		return f.instagramWebChallengeStep(challengeURL)
	}
	switch {
	case errors.Is(err, httpclient.ErrChallengeRequired) || errors.Is(err, httpclient.ErrCheckpointRequired):
		return nil, errInstagramWebCheckpointUnsupported
	case errors.Is(err, httpclient.ErrConsentRequired):
		return nil, loginerrors.Consent
	case errors.Is(err, httpclient.ErrRateLimited):
		return nil, loginerrors.RateLimited
	case errors.Is(err, httpclient.ErrAccountSuspended):
		return nil, loginerrors.AccountSuspended
	case errors.Is(err, instameow.ErrInstagramAccountManagerTwoFactorRequired):
		return f.start(ctx, "That profile uses two-factor authentication. Log in with its own username and password to continue.")
	case errors.Is(err, instameow.ErrInstagramAccountManagerSwitchFailed):
		return f.start(ctx, "Instagram didn't let Deplao switch to that profile. Log in with its own username and password to continue.")
	case err != nil:
		return nil, fmt.Errorf("failed to select Instagram web Account Manager profile: %w", err)
	case step != nil:
		return step, nil
	}
	return f.complete(ctx)
}

// complete loads the inbox with the new session (igconnector complete).
func (f *Flow) complete(ctx context.Context) (*bridgev2.LoginStep, error) {
	loginClient := f.client
	if loginClient == nil {
		return nil, bridgev2.ErrLoginStepCancelled
	}
	loginCookies := loginClient.GetCookies()
	if loginCookies == nil {
		return nil, loginerrors.MissingCookies
	}
	if missing := loginCookies.GetMissingCookieNames(); len(missing) > 0 {
		return nil, loginerrors.MissingCookies.AppendMessage(": %v", missing)
	}
	f.clearCAAFallback()
	var nativeSession *types.InstagramNativeSession
	if f.nativeLogin {
		nativeSession = loginClient.GetInstagramNativeSession()
	}
	outcome, err := f.deps.Complete(ctx, loginCookies, nativeSession, f.nativeLogin)
	if challengeURL, ok := instameow.InstagramWebRedirectChallengeURL(err); ok {
		f.pendingNativeSession = nativeSession
		return f.instagramWebChallengeStep(challengeURL)
	}
	if err != nil && ctx.Err() == nil && httpclient.IsClientHTTPError(err) {
		return instagramInboxRetryStep(), nil
	}
	if err != nil {
		return nil, err
	}
	return f.finish(outcome), nil
}

func (f *Flow) submitInstagramCookies(ctx context.Context, input map[string]string) (*bridgev2.LoginStep, error) {
	c := &cookies.Cookies{Platform: types.Instagram}
	values := make(map[cookies.MetaCookieName]string, len(input))
	for key, val := range input {
		values[cookies.MetaCookieName(key)] = val
	}
	c.UpdateValues(values)
	if missing := c.GetMissingCookieNames(); len(missing) > 0 {
		return nil, loginerrors.MissingCookies.AppendMessage(": %v", missing)
	}
	outcome, err := f.deps.Complete(ctx, c, f.pendingNativeSession, false)
	if err != nil {
		return nil, err
	}
	return f.finish(outcome), nil
}

func (f *Flow) finish(outcome *app.LoginOutcome) *bridgev2.LoginStep {
	if outcome.LoginDevice == nil && f.device != nil {
		device := *f.device
		outcome.LoginDevice = &device
	}
	f.outcome = outcome
	f.fallbackIdentifier, f.fallbackPassword = "", ""
	f.webIdentifier, f.webPassword = "", ""
	name := outcome.Username
	if name == "" {
		name = outcome.IGID
	}
	return &bridgev2.LoginStep{
		Type:         bridgev2.LoginStepTypeComplete,
		StepID:       LoginStepIDComplete,
		Instructions: "Logged in as " + name,
	}
}

func isMissingInstagramWebTwoFactorCSRF(err error) bool {
	return err != nil && strings.Contains(err.Error(), "instagram web two-factor challenge is missing a CSRF token")
}
