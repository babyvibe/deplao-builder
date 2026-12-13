package app

import (
	"context"
	"errors"
	"net"
	"net/url"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types/events"
)

// MapError turns a whatsmeow / network error into an *rpc.Error with the
// protocol error code. An *rpc.Error passes through unchanged. recv and send
// handlers return MapError(err) for every library error.
func MapError(err error) error {
	if err == nil {
		return nil
	}
	var rpcErr *rpc.Error
	if errors.As(err, &rpcErr) {
		return err
	}
	return &rpc.Error{Code: errorCode(err), Message: err.Error(), Err: err}
}

func errorCode(err error) string {
	var disconnected *whatsmeow.DisconnectedError
	var netErr net.Error
	var urlErr *url.Error
	switch {
	case errors.Is(err, context.DeadlineExceeded),
		errors.Is(err, whatsmeow.ErrIQTimedOut),
		errors.Is(err, whatsmeow.ErrMessageTimedOut):
		return rpc.CodeTimeout
	case errors.Is(err, context.Canceled):
		return rpc.CodeNotConnected
	case errors.Is(err, whatsmeow.ErrNotLoggedIn),
		errors.Is(err, whatsmeow.ErrClientIsNil):
		return rpc.CodeNotLoggedIn
	case errors.Is(err, store.ErrDeviceDeleted), errors.Is(err, ErrStoreKey):
		return rpc.CodeAuthExpired
	case errors.Is(err, whatsmeow.ErrNotConnected),
		errors.Is(err, whatsmeow.ErrIQDisconnected),
		errors.As(err, &disconnected):
		return rpc.CodeNotConnected
	case errors.Is(err, whatsmeow.ErrAppStateRateLimited),
		errors.Is(err, whatsmeow.ErrIQRateOverLimit),
		errors.Is(err, whatsmeow.ErrIQResourceLimit):
		return rpc.CodeRateLimited
	case errors.Is(err, whatsmeow.ErrIQLocked):
		return rpc.CodeTempBanned
	case errors.Is(err, whatsmeow.ErrIQNotFound),
		errors.Is(err, whatsmeow.ErrIQGone),
		errors.Is(err, whatsmeow.ErrProfilePictureNotSet),
		errors.Is(err, whatsmeow.ErrGroupNotFound),
		errors.Is(err, whatsmeow.ErrInviteLinkInvalid),
		errors.Is(err, whatsmeow.ErrInviteLinkRevoked),
		errors.Is(err, whatsmeow.ErrRecipientNotOnWhatsApp),
		errors.Is(err, whatsmeow.ErrBusinessMessageLinkNotFound),
		errors.Is(err, whatsmeow.ErrContactQRLinkNotFound),
		errors.Is(err, whatsmeow.ErrMediaDownloadFailedWith403),
		errors.Is(err, whatsmeow.ErrMediaDownloadFailedWith404),
		errors.Is(err, whatsmeow.ErrMediaDownloadFailedWith410),
		errors.Is(err, whatsmeow.ErrMediaNotAvailableOnPhone),
		errors.Is(err, whatsmeow.ErrNoURLPresent),
		errors.Is(err, whatsmeow.ErrOriginalMessageSecretNotFound):
		return rpc.CodeNotFound
	case errors.Is(err, whatsmeow.ErrIQBadRequest),
		errors.Is(err, whatsmeow.ErrIQNotAuthorized),
		errors.Is(err, whatsmeow.ErrIQForbidden),
		errors.Is(err, whatsmeow.ErrIQNotAllowed),
		errors.Is(err, whatsmeow.ErrIQNotAcceptable),
		errors.Is(err, whatsmeow.ErrPhoneNumberTooShort),
		errors.Is(err, whatsmeow.ErrPhoneNumberIsNotInternational),
		errors.Is(err, whatsmeow.ErrQRStoreContainsID),
		errors.Is(err, whatsmeow.ErrQRAlreadyConnected),
		errors.Is(err, whatsmeow.ErrProfilePictureUnauthorized),
		errors.Is(err, whatsmeow.ErrGroupInviteLinkUnauthorized),
		errors.Is(err, whatsmeow.ErrNotInGroup),
		errors.Is(err, whatsmeow.ErrNoPermissionInGroup),
		errors.Is(err, whatsmeow.ErrInvalidDisappearingTimer),
		errors.Is(err, whatsmeow.ErrBroadcastListUnsupported),
		errors.Is(err, whatsmeow.ErrUnknownServer),
		errors.Is(err, whatsmeow.ErrRecipientADJID),
		errors.Is(err, whatsmeow.ErrInvalidImageFormat),
		errors.Is(err, whatsmeow.ErrNoPushName),
		errors.Is(err, whatsmeow.ErrUnknownMediaType),
		errors.Is(err, whatsmeow.ErrNothingDownloadableFound):
		return rpc.CodeBadRequest
	case errors.Is(err, whatsmeow.ErrInvalidMediaHMAC),
		errors.Is(err, whatsmeow.ErrInvalidMediaEncSHA256),
		errors.Is(err, whatsmeow.ErrInvalidMediaSHA256),
		errors.Is(err, whatsmeow.ErrInvalidUnencryptedMediaSHA256),
		errors.Is(err, whatsmeow.ErrFileLengthMismatch),
		errors.Is(err, whatsmeow.ErrTooShortFile):
		return rpc.CodeFileInvalid
	case errors.Is(err, whatsmeow.ErrIQInternalServerError),
		errors.Is(err, whatsmeow.ErrIQServiceUnavailable),
		errors.Is(err, whatsmeow.ErrIQPartialServerError),
		errors.As(err, &netErr),
		errors.As(err, &urlErr):
		return rpc.CodeNetwork
	}
	return rpc.CodeInternal
}

// connectFailureReason names a ConnectFailureReason / LoggedOut reason.
func connectFailureReason(reason events.ConnectFailureReason) string {
	switch reason {
	case events.ConnectFailureGeneric:
		return "generic"
	case events.ConnectFailureLoggedOut:
		return "logged-out"
	case events.ConnectFailureTempBanned:
		return "temp-banned"
	case events.ConnectFailureMainDeviceGone:
		return "main-device-gone" // LOCKED in WhatsApp Web
	case events.ConnectFailureClientOutdated:
		return "client-outdated"
	case events.ConnectFailureUnknownLogout:
		return "banned" // UnknownLogout, BANNED in WhatsApp Web
	case events.ConnectFailureBadUserAgent:
		return "bad-user-agent"
	case events.ConnectFailureCATExpired:
		return "cat-expired"
	case events.ConnectFailureCATInvalid:
		return "cat-invalid"
	case events.ConnectFailureNotFound:
		return "not-found"
	case events.ConnectFailureClientUnknown:
		return "client-unknown"
	case events.ConnectFailureInternalServerError:
		return "internal-server-error"
	case events.ConnectFailureExperimental:
		return "experimental"
	case events.ConnectFailureServiceUnavailable:
		return "service-unavailable"
	}
	return "unknown"
}

// connectFailureCode maps a connect failure to the protocol error code.
func connectFailureCode(reason events.ConnectFailureReason) string {
	switch {
	case reason.IsLoggedOut():
		return rpc.CodeAuthExpired
	case reason == events.ConnectFailureTempBanned:
		return rpc.CodeTempBanned
	case reason == events.ConnectFailureClientOutdated, reason == events.ConnectFailureBadUserAgent:
		return rpc.CodeUnsupported
	case reason >= 500, reason == events.ConnectFailureCATExpired, reason == events.ConnectFailureCATInvalid:
		return rpc.CodeNetwork
	}
	return rpc.CodeInternal
}

// tempBanReason names a TempBanReason.
func tempBanReason(code events.TempBanReason) string {
	switch code {
	case events.TempBanSentToTooManyPeople:
		return "sent-to-too-many-people"
	case events.TempBanBlockedByUsers:
		return "blocked-by-users"
	case events.TempBanCreatedTooManyGroups:
		return "created-too-many-groups"
	case events.TempBanSentTooManySameMessage:
		return "sent-too-many-same-message"
	case events.TempBanBroadcastList:
		return "broadcast-list"
	}
	return "unknown"
}
