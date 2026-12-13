package redact

import (
	"bytes"
	"io"
	"sync"
)

const (
	// MaxLogLineBytes bounds one buffered log line. Raw lines stay intact until
	// redaction: emitting chunks of an oversized line could expose a credential
	// whose key was in an earlier chunk, so oversized lines are dropped.
	MaxLogLineBytes        = 64 * 1024
	oversizedLogDiagnostic = "{\"level\":\"warn\",\"message\":\"discarded oversized bridge log line\"}\n"
)

type writer struct {
	mu       sync.Mutex
	out      io.Writer
	pending  []byte
	dropping bool
}

// NewWriter wraps out so that every complete line written to it is redacted
// with Line. Use it for third-party loggers (zerolog, whatsmeow) that must
// write to stderr.
func NewWriter(out io.Writer) io.Writer {
	return &writer{out: out}
}

func (w *writer) Write(input []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	total := len(input)
	consumed := 0
	for len(input) > 0 {
		newline := bytes.IndexByte(input, '\n')
		if w.dropping {
			if newline < 0 {
				return total, nil
			}
			consumed += newline + 1
			input = input[newline+1:]
			w.dropping = false
			continue
		}

		fragmentLength := len(input)
		if newline >= 0 {
			fragmentLength = newline
		}
		if fragmentLength > MaxLogLineBytes-len(w.pending) {
			// Discard the whole raw line, earlier fragments included.
			w.pending = nil
			w.dropping = newline < 0
			consumed += fragmentLength
			input = input[fragmentLength:]
			if newline >= 0 {
				consumed++
				input = input[1:]
			}
			if err := w.writeOutput([]byte(oversizedLogDiagnostic)); err != nil {
				return consumed, err
			}
			continue
		}

		if newline < 0 {
			if w.pending == nil {
				w.pending = make([]byte, 0, MaxLogLineBytes)
			}
			w.pending = append(w.pending, input...)
			return total, nil
		}

		line := input[:newline]
		if len(w.pending) > 0 {
			w.pending = append(w.pending, line...)
			line = w.pending
		}
		redacted := Line(line)
		clear(w.pending)
		w.pending = w.pending[:0]
		consumed += newline + 1
		input = input[newline+1:]
		if err := w.writeOutput(redacted); err != nil {
			return consumed, err
		}
	}
	return total, nil
}

func (w *writer) writeOutput(output []byte) error {
	written, err := w.out.Write(output)
	if err == nil && written != len(output) {
		return io.ErrShortWrite
	}
	return err
}
