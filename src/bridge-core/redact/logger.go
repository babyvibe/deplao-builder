package redact

import (
	"encoding/json"
	"fmt"
	"io"
	"sync"
	"time"
)

// Level orders log severities.
type Level int

const (
	LevelDebug Level = iota
	LevelInfo
	LevelWarn
	LevelError
)

func (l Level) String() string {
	switch l {
	case LevelDebug:
		return "debug"
	case LevelInfo:
		return "info"
	case LevelWarn:
		return "warn"
	default:
		return "error"
	}
}

// Fields are structured log values; they are redacted with Object.
type Fields map[string]any

// Logger writes one JSON object per line ({"level","time","component",
// "message",...fields}) and always redacts message and fields. It is safe for
// concurrent use. A nil *Logger discards everything.
type Logger struct {
	mu        sync.Mutex
	out       io.Writer
	component string
	min       Level
}

// NewLogger returns a logger writing to out (normally os.Stderr).
func NewLogger(out io.Writer, component string) *Logger {
	return &Logger{out: out, component: component, min: LevelInfo}
}

// SetLevel changes the minimum level written (default info).
func (l *Logger) SetLevel(level Level) {
	if l == nil {
		return
	}
	l.mu.Lock()
	l.min = level
	l.mu.Unlock()
}

// Log writes one entry.
func (l *Logger) Log(level Level, message string, fields Fields) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if level < l.min || l.out == nil {
		return
	}
	entry := make(map[string]any, len(fields)+4)
	for key, value := range fields {
		entry[key] = value
	}
	entry = Object(entry).(map[string]any)
	entry["level"] = level.String()
	entry["time"] = time.Now().UTC().Format(time.RFC3339Nano)
	if l.component != "" {
		entry["component"] = l.component
	}
	entry["message"] = String(message)
	encoded, err := json.Marshal(entry)
	if err != nil {
		encoded = []byte(`{"level":"error","message":"log encoding failed"}`)
	}
	_, _ = l.out.Write(append(encoded, '\n'))
}

func (l *Logger) Debugf(format string, args ...any) {
	l.Log(LevelDebug, fmt.Sprintf(format, args...), nil)
}
func (l *Logger) Infof(format string, args ...any) {
	l.Log(LevelInfo, fmt.Sprintf(format, args...), nil)
}
func (l *Logger) Warnf(format string, args ...any) {
	l.Log(LevelWarn, fmt.Sprintf(format, args...), nil)
}
func (l *Logger) Errorf(format string, args ...any) {
	l.Log(LevelError, fmt.Sprintf(format, args...), nil)
}
