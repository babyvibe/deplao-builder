package rpc

import (
	"context"
	"errors"
	"fmt"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
)

// Error codes of protocol v3. Node maps them to user-facing states.
const (
	CodeBadRequest    = "BAD_REQUEST"
	CodeUnknownMethod = "UNKNOWN_METHOD"
	CodeNotLoggedIn   = "NOT_LOGGED_IN"
	CodeNotConnected  = "NOT_CONNECTED"
	CodeAuthExpired   = "AUTH_EXPIRED"
	CodeCheckpoint    = "CHECKPOINT"
	CodeTempBanned    = "TEMP_BANNED"
	CodeRateLimited   = "RATE_LIMITED"
	CodeNotFound      = "NOT_FOUND"
	CodeUnsupported   = "UNSUPPORTED"
	CodeTimeout       = "TIMEOUT"
	CodeFileInvalid   = "FILE_INVALID"
	CodeFileTooLarge  = "FILE_TOO_LARGE"
	CodeNetwork       = "NETWORK"
	CodeInternal      = "INTERNAL"
)

// Error is a failure with a protocol error code. Message is redacted before
// it is written to stdout.
type Error struct {
	Code    string
	Message string
	Err     error
}

func (e *Error) Error() string {
	if e.Message == "" {
		return e.Code
	}
	return e.Code + ": " + e.Message
}

func (e *Error) Unwrap() error { return e.Err }

// Errorf builds an *Error. %w wraps a cause that errors.Is / errors.As see.
func Errorf(code, format string, args ...any) *Error {
	formatted := fmt.Errorf(format, args...)
	return &Error{Code: code, Message: formatted.Error(), Err: errors.Unwrap(formatted)}
}

// CodeOf returns the protocol error code for err (INTERNAL when unknown).
func CodeOf(err error) string {
	code, _ := describe(err)
	return code
}

// describe maps any error to (code, redacted message).
func describe(err error) (string, string) {
	code, message := CodeInternal, ""
	var rpcErr *Error
	switch {
	case errors.As(err, &rpcErr):
		code, message = rpcErr.Code, rpcErr.Message
		if code == "" {
			code = CodeInternal
		}
	case errors.Is(err, context.DeadlineExceeded):
		code, message = CodeTimeout, "request timed out"
	case errors.Is(err, context.Canceled):
		code, message = CodeNotConnected, "request cancelled"
	default:
		message = err.Error()
	}
	message = redact.String(message)
	if message == "" {
		message = code
	}
	return code, message
}
