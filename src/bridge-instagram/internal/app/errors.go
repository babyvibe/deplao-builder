package app

import (
	"context"
	"errors"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/messagix/dgw"
	"go.mau.fi/mautrix-meta/pkg/messagix/httpclient"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"
)

// Sentinel errors of the app layer.
var (
	ErrNotLoggedIn  = rpc.Errorf(rpc.CodeNotLoggedIn, "not logged in to Instagram")
	ErrNotConnected = rpc.Errorf(rpc.CodeNotConnected, "not connected to Instagram")
)

// IsAccountError reports the errors that need the user to check the account
// in the Instagram app (igconnector isInstagramAccountError).
func IsAccountError(err error) bool {
	return errors.Is(err, httpclient.ErrChallengeRequired) ||
		errors.Is(err, httpclient.ErrCheckpointRequired) ||
		errors.Is(err, httpclient.ErrConsentRequired) ||
		errors.Is(err, httpclient.ErrAccountSuspended)
}

// IsTimeout reports a request that got no answer (igconnector isInstagramTimeout).
func IsTimeout(err error) bool {
	return errors.Is(err, dgw.ErrAckTimeout) ||
		errors.Is(err, dgw.ErrReceiveTimeout) ||
		errors.Is(err, dgw.ErrClosedBeforeTimeout) ||
		errors.Is(err, context.DeadlineExceeded)
}

// MapError turns an instameow / httpclient / dgw error into a protocol v3
// error with a code (spec 2.2). An *rpc.Error passes through unchanged.
// Handlers of every package use it for Instagram failures.
func MapError(err error) error {
	if err == nil {
		return nil
	}
	var rpcErr *rpc.Error
	if errors.As(err, &rpcErr) {
		return err
	}
	var lsErr *types.ErrorResponse
	var gqlErr *types.GraphQLError
	switch {
	case errors.Is(err, instameow.ErrClientIsNil), errors.Is(err, dgw.ErrSocketNotOpen):
		return &rpc.Error{Code: rpc.CodeNotConnected, Message: "not connected to Instagram", Err: err}
	case IsTimeout(err):
		return &rpc.Error{Code: rpc.CodeTimeout, Message: "no response from Instagram", Err: err}
	case errors.Is(err, context.Canceled):
		return &rpc.Error{Code: rpc.CodeNotConnected, Message: "request cancelled", Err: err}
	case errors.Is(err, httpclient.ErrRateLimited):
		return &rpc.Error{Code: rpc.CodeRateLimited, Message: "rate limited by Instagram", Err: err}
	case errors.Is(err, httpclient.ErrTokenInvalidated):
		return &rpc.Error{Code: rpc.CodeAuthExpired, Message: "logged out of Instagram", Err: err}
	case errors.Is(err, httpclient.ErrAccountSuspended):
		return &rpc.Error{Code: rpc.CodeTempBanned, Message: "Instagram reports that this account is suspended", Err: err}
	case IsAccountError(err):
		return &rpc.Error{Code: rpc.CodeCheckpoint, Message: "Instagram requires you to check your account on the website or app", Err: err}
	case errors.Is(err, types.ErrContentUnavailable):
		return &rpc.Error{Code: rpc.CodeCheckpoint, Message: "rejected by Instagram; check the Instagram app for a notice on the account", Err: err}
	case errors.Is(err, instameow.ErrThreadNotFound):
		return &rpc.Error{Code: rpc.CodeNotFound, Message: "chat not found on Instagram", Err: err}
	case errors.Is(err, httpclient.ErrRequestFailed),
		errors.Is(err, httpclient.ErrResponseReadFailed),
		errors.Is(err, httpclient.ErrMaxRetriesReached),
		errors.Is(err, dgw.ErrDial),
		httpclient.IsClientHTTPError(err):
		return &rpc.Error{Code: rpc.CodeNetwork, Message: "failed to reach Instagram", Err: err}
	case errors.As(err, &lsErr), errors.As(err, &gqlErr), errors.Is(err, httpclient.ErrUnexpectedError):
		return &rpc.Error{Code: rpc.CodeNetwork, Message: "Instagram returned an error: " + err.Error(), Err: err}
	default:
		return &rpc.Error{Code: rpc.CodeInternal, Message: err.Error(), Err: err}
	}
}
