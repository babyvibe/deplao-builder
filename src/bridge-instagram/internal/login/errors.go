package login

import (
	"context"
	"errors"
	"net/http"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/messagix/loginerrors"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
)

// Login errors of igconnector login_native.go (same codes).
var (
	errInstagramCAAUnsupportedStep       = bridgev2.RespError{ErrCode: "FI.MAU.META_UNSUPPORTED_CAA_STEP", Err: "Instagram returned a sign-in step this bridge cannot safely complete", StatusCode: http.StatusBadRequest}
	errCAAFlowFailed                     = bridgev2.RespError{ErrCode: "FI.MAU.META_CAA_FAILED", Err: "Instagram couldn't complete this sign-in step. Try again.", StatusCode: http.StatusBadRequest}
	errCAAClientHTTPFailed               = bridgev2.RespError{ErrCode: "FI.MAU.META_CAA_CLIENT_HTTP_FAILED", Err: "Instagram couldn't complete this sign-in step. Try again.", StatusCode: http.StatusBadRequest}
	errCAARequestFailed                  = bridgev2.RespError{ErrCode: "FI.MAU.META_CAA_REQUEST_FAILED", Err: "Couldn't reach Instagram. Try again.", StatusCode: http.StatusBadRequest}
	errMissingAuth                       = bridgev2.RespError{ErrCode: "FI.MAU.IG_MISSING_AUTH", Err: "Native auth token missing after login. Please try again.", StatusCode: http.StatusBadRequest}
	errUnexpectedCheckpoint              = bridgev2.RespError{ErrCode: "FI.MAU.IG_CAA_FALLBACK_DISABLED", Err: "Instagram returned an unexpected verification step.", StatusCode: http.StatusBadRequest}
	errInstagramWebCheckpointUnsupported = bridgev2.RespError{ErrCode: "FI.MAU.META_UNSUPPORTED_WEB_CHECKPOINT", Err: "Instagram returned a verification step this bridge cannot safely complete. Finish it in Instagram, then start a new login.", StatusCode: http.StatusBadRequest}
	errInstagramRiskyContactPoint        = bridgev2.RespError{ErrCode: "FI.MAU.META_RISKY_CONTACT_POINT", Err: "Instagram wants you to add a new email address to your account. Do that in the Instagram app or on instagram.com, then start a new login.", StatusCode: http.StatusBadRequest}
	errInstagramPasskeyRequired          = loginerrors.WithMessage(loginerrors.MandatoryPasskey, "Instagram requires a passkey for this sign-in, which isn't supported. Add another two-factor method in Instagram.")
	errInstagramNoChallenge              = bridgev2.RespError{ErrCode: "FI.MAU.META_NO_CHALLENGE", Err: "Instagram wants this sign-in approved on a device you've used before and isn't offering a code right now. Wait a few hours, then try once more.", StatusCode: http.StatusBadRequest}
	errInstagramWebCheckpointCAPTCHA     = bridgev2.RespError{ErrCode: "FI.MAU.META_WEB_CHECKPOINT_CAPTCHA", Err: "Instagram requires an interactive CAPTCHA check that this login cannot display.", StatusCode: http.StatusBadRequest}
	errAccountPendingDeletion            = bridgev2.RespError{ErrCode: "FI.MAU.META_ACCOUNT_PENDING_DELETION", Err: "Instagram reports that this account is scheduled for deletion. Open Instagram to review the deletion request before starting a new login.", StatusCode: http.StatusForbidden}
	errWebCheckpointFailed               = bridgev2.RespError{ErrCode: "FI.MAU.META_WEB_CHECKPOINT_FAILED", Err: "The Instagram verification request did not complete. Start a new login when your connection is stable.", StatusCode: http.StatusInternalServerError}
	errOwnIDMissing                      = bridgev2.RespError{ErrCode: "FI.MAU.IG_OWN_ID_MISSING", Err: "Instagram did not return the account id after login. Please try again.", StatusCode: http.StatusInternalServerError}
)

// loginErrorCodes maps a login RespError code to (protocol code, reason).
var loginErrorCodes = map[string][2]string{
	loginerrors.RateLimited.ErrCode:              {rpc.CodeRateLimited, "rate_limited"},
	loginerrors.AccountSuspended.ErrCode:         {rpc.CodeTempBanned, "account_suspended"},
	loginerrors.Challenge.ErrCode:                {rpc.CodeCheckpoint, "challenge_required"},
	loginerrors.Checkpoint.ErrCode:               {rpc.CodeCheckpoint, "checkpoint_required"},
	loginerrors.Consent.ErrCode:                  {rpc.CodeCheckpoint, "consent_required"},
	loginerrors.MandatoryPasskey.ErrCode:         {rpc.CodeCheckpoint, "passkey_required"},
	errInstagramWebCheckpointUnsupported.ErrCode: {rpc.CodeCheckpoint, "checkpoint_unsupported"},
	errInstagramRiskyContactPoint.ErrCode:        {rpc.CodeCheckpoint, "risky_contact_point"},
	errInstagramNoChallenge.ErrCode:              {rpc.CodeCheckpoint, "no_challenge"},
	errInstagramWebCheckpointCAPTCHA.ErrCode:     {rpc.CodeCheckpoint, "captcha_unsupported"},
	errAccountPendingDeletion.ErrCode:            {rpc.CodeCheckpoint, "account_pending_deletion"},
	errUnexpectedCheckpoint.ErrCode:              {rpc.CodeCheckpoint, "unexpected_checkpoint"},
	errInstagramCAAUnsupportedStep.ErrCode:       {rpc.CodeCheckpoint, "unsupported_step"},
	loginerrors.TokenInvalidated.ErrCode:         {rpc.CodeAuthExpired, "token_invalidated"},
	loginerrors.AFADStopped.ErrCode:              {rpc.CodeAuthExpired, "approval_expired"},
	loginerrors.SessionExpired.ErrCode:           {rpc.CodeAuthExpired, "session_expired"},
	loginerrors.MissingCookies.ErrCode:           {rpc.CodeBadRequest, "missing_cookies"},
	errCAARequestFailed.ErrCode:                  {rpc.CodeNetwork, "request_failed"},
	errCAAClientHTTPFailed.ErrCode:               {rpc.CodeNetwork, "request_failed"},
	errWebCheckpointFailed.ErrCode:               {rpc.CodeNetwork, "verification_failed"},
	loginerrors.InboxLoadFailed.ErrCode:          {rpc.CodeNetwork, "inbox_load_failed"},
	loginerrors.ClientHTTPFailed.ErrCode:         {rpc.CodeNetwork, "request_failed"},
	errCAAFlowFailed.ErrCode:                     {rpc.CodeInternal, "login_failed"},
	errMissingAuth.ErrCode:                       {rpc.CodeInternal, "missing_auth"},
	errOwnIDMissing.ErrCode:                      {rpc.CodeInternal, "own_id_missing"},
	loginerrors.Unknown.ErrCode:                  {rpc.CodeInternal, "login_failed"},
}

// Errors of the RPC layer.
var (
	errNoLogin       = &rpc.Error{Code: rpc.CodeBadRequest, Message: "no_login: no login is in progress; call loginStart"}
	errStaleStep     = &rpc.Error{Code: rpc.CodeBadRequest, Message: "stale_step: the step is no longer current"}
	errLoginCanceled = &rpc.Error{Code: rpc.CodeBadRequest, Message: "login_cancelled: the login was cancelled"}
	errStepTimeout   = &rpc.Error{Code: rpc.CodeTimeout, Message: "step_timeout: Instagram did not answer in time"}
)

// MapLoginError turns a login failure into a protocol error. The message is
// "<reason>: <English text>"; Node shows its own text for the reason.
func MapLoginError(err error) error {
	if err == nil {
		return nil
	}
	var rpcErr *rpc.Error
	if errors.As(err, &rpcErr) {
		return err
	}
	if errors.Is(err, bridgev2.ErrLoginStepCancelled) {
		return errLoginCanceled
	}
	var respErr bridgev2.RespError
	if errors.As(err, &respErr) {
		if mapped, ok := loginErrorCodes[respErr.ErrCode]; ok {
			return &rpc.Error{Code: mapped[0], Message: mapped[1] + ": " + respErr.Err, Err: err}
		}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return errStepTimeout
	}
	if errors.Is(err, context.Canceled) {
		return errLoginCanceled
	}
	mapped := app.MapError(err)
	if errors.As(mapped, &rpcErr) {
		return &rpc.Error{Code: rpcErr.Code, Message: loginReasonFor(rpcErr.Code) + ": " + rpcErr.Message, Err: err}
	}
	return mapped
}

func loginReasonFor(code string) string {
	switch code {
	case rpc.CodeRateLimited:
		return "rate_limited"
	case rpc.CodeTempBanned:
		return "account_suspended"
	case rpc.CodeCheckpoint:
		return "checkpoint_required"
	case rpc.CodeAuthExpired:
		return "token_invalidated"
	case rpc.CodeNetwork, rpc.CodeNotConnected:
		return "request_failed"
	case rpc.CodeTimeout:
		return "step_timeout"
	default:
		return "login_failed"
	}
}
