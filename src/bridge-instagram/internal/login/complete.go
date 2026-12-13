package login

import (
	"context"
	"errors"
	"fmt"
	"strconv"

	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/messagix/cookies"
	"go.mau.fi/mautrix-meta/pkg/messagix/httpclient"
	"go.mau.fi/mautrix-meta/pkg/messagix/loginerrors"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
)

// RealDeps builds the network-backed dependencies for a.
func RealDeps(a *app.App) Deps {
	return Deps{
		Log: a.Log(),
		NewClient: func(device *types.InstagramLoginDevice, saveDevice func(types.InstagramLoginDevice)) (Client, error) {
			loginCookies := &cookies.Cookies{Platform: types.Instagram}
			loginCookies.UpdateValues(nil)
			return newInstameowClient(a, loginCookies, device, saveDevice)
		},
		Complete: func(ctx context.Context, c *cookies.Cookies, native *types.InstagramNativeSession, requireNative bool) (*app.LoginOutcome, error) {
			return completeLogin(ctx, a, c, native, requireNative)
		},
	}
}

func newInstameowClient(a *app.App, c *cookies.Cookies, device *types.InstagramLoginDevice, saveDevice func(types.InstagramLoginDevice)) (*instameow.Client, error) {
	proxy := a.Proxy()
	settings, err := app.HTTPSettings(proxy)
	if err != nil {
		return nil, err
	}
	params := instameow.ClientParams{
		Cookies:           c,
		Log:               a.ZLog(),
		Settings:          settings,
		MobileLoginDevice: device,
	}
	if saveDevice != nil {
		params.SaveMobileLoginDevice = func(_ context.Context, device types.InstagramLoginDevice) error {
			saveDevice(device)
			return nil
		}
	}
	client := instameow.NewClient(params)
	if proxy != "" {
		if err := client.GetHTTP().SetProxy(proxy); err != nil {
			return nil, errors.New("invalid proxy URL")
		}
	}
	return client, nil
}

// redirectedLoginError keeps the challenge redirect reachable for
// instameow.InstagramWebRedirectChallengeURL (igconnector).
type redirectedLoginError struct {
	bridgev2.RespError
	cause error
}

func (e redirectedLoginError) Unwrap() []error { return []error{e.RespError, e.cause} }

// completeLogin is igconnector loginWithCookies without the Matrix login:
// load the inbox with the new session and read the account.
func completeLogin(ctx context.Context, a *app.App, c *cookies.Cookies, native *types.InstagramNativeSession, requireNative bool) (*app.LoginOutcome, error) {
	if requireNative && (native == nil || native.Authorization == "" || native.UserID != c.Get(cookies.IGCookieDSUserID)) {
		return nil, errMissingAuth
	}
	client, err := newInstameowClient(a, c, nil, nil)
	if err != nil {
		return nil, err
	}
	if requireNative {
		client.SetInstagramNativeSession(native)
	}
	user, mailbox, err := client.LoadIndex(ctx)
	if err != nil {
		switch {
		case errors.Is(err, httpclient.ErrRateLimited):
			return nil, loginerrors.RateLimited
		case errors.Is(err, httpclient.ErrChallengeRequired):
			return nil, redirectedLoginError{loginerrors.Challenge, err}
		case errors.Is(err, httpclient.ErrCheckpointRequired):
			return nil, redirectedLoginError{loginerrors.Checkpoint, err}
		case errors.Is(err, httpclient.ErrConsentRequired):
			return nil, loginerrors.Consent
		case errors.Is(err, httpclient.ErrAccountSuspended):
			return nil, loginerrors.AccountSuspended
		case errors.Is(err, httpclient.ErrTokenInvalidated):
			return nil, loginerrors.TokenInvalidated
		case httpclient.IsClientHTTPError(err):
			return nil, err
		case errors.Is(err, httpclient.ErrUnexpectedError):
			return nil, fmt.Errorf("%w: %w", loginerrors.InboxLoadFailed, err)
		}
		return nil, fmt.Errorf("%w: %w", loginerrors.Unknown, err)
	}
	ownFBID := client.GetOwnFBID()
	if ownFBID == 0 || user == nil {
		return nil, errOwnIDMissing
	}
	if native != nil && (native.UserID != user.ID || native.UserID != c.Get(cookies.IGCookieDSUserID)) {
		native = nil
	}
	if requireNative && (native == nil || native.Authorization == "") {
		return nil, errMissingAuth
	}
	client.SetInstagramNativeSession(native)
	igid := user.ID
	if igid == "" {
		igid = c.Get(cookies.IGCookieDSUserID)
	}
	if igid == "" {
		return nil, errOwnIDMissing
	}
	avatar := user.GetAvatarURLHD()
	if avatar == "" {
		avatar = user.GetAvatarURL()
	}
	return &app.LoginOutcome{
		IGID:          igid,
		FBID:          strconv.FormatInt(ownFBID, 10),
		Username:      user.GetUsername(),
		FullName:      user.GetName(),
		AvatarURL:     avatar,
		Cookies:       c,
		NativeSession: native,
		Client:        client,
		Viewer:        user,
		Mailbox:       mailbox,
	}, nil
}
