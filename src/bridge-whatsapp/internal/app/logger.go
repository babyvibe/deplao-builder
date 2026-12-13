package app

import (
	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	waLog "go.mau.fi/whatsmeow/util/log"
)

// waLogger routes whatsmeow logs to the redacting stderr logger. whatsmeow
// debug logs are very chatty (and contain stanzas): they only show with
// DEPLAO_BRIDGE_DEBUG=1, and still go through redaction.
type waLogger struct {
	log    *redact.Logger
	module string
}

// NewWALogger wraps a redact.Logger for whatsmeow.
func NewWALogger(log *redact.Logger, module string) waLog.Logger {
	return &waLogger{log: log, module: module}
}

func (l *waLogger) prefix(msg string) string { return "[" + l.module + "] " + msg }

func (l *waLogger) Debugf(msg string, args ...any) { l.log.Debugf(l.prefix(msg), args...) }
func (l *waLogger) Infof(msg string, args ...any)  { l.log.Infof(l.prefix(msg), args...) }
func (l *waLogger) Warnf(msg string, args ...any)  { l.log.Warnf(l.prefix(msg), args...) }
func (l *waLogger) Errorf(msg string, args ...any) { l.log.Errorf(l.prefix(msg), args...) }

func (l *waLogger) Sub(module string) waLog.Logger {
	return &waLogger{log: l.log, module: l.module + "/" + module}
}
