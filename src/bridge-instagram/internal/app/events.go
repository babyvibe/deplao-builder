package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/dgw"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

type instameowMailbox = slidetypes.Mailbox

// handlerFor binds the event handler to one client generation, so events of
// a replaced client are dropped.
func (a *App) handlerFor(gen uint64) instameow.EventHandler {
	return func(ctx context.Context, evt slidetypes.ClientEvent) error {
		a.mu.Lock()
		current := a.clientGen == gen
		a.mu.Unlock()
		if !current {
			return nil
		}
		return a.HandleEvent(ctx, evt)
	}
}

// HandleEvent handles session events and forwards the rest to the event
// hook (igconnector handleIGEvent). Exported for tests.
func (a *App) HandleEvent(ctx context.Context, rawEvt slidetypes.ClientEvent) error {
	switch evt := rawEvt.(type) {
	case *slidetypes.Connected:
		a.mu.Lock()
		a.rechecks = 0
		a.mu.Unlock()
		a.setStatus(igjson.StatusConnected)
		a.Emit(igjson.EventConnected, igjson.ConnectedEvent{
			SubscribedSeqID: evt.SubscribedSeqID,
			LatestSeqID:     evt.LatestSeqID,
			CatchingUp:      evt.LatestSeqID > evt.SubscribedSeqID,
		})
		return nil

	case *slidetypes.Disconnected:
		if !a.connectionActive() {
			return nil
		}
		if dgw.IsUnauthorized(evt.Error) || errors.Is(evt.Error, instameow.ErrUserIDMissing) {
			reason := "unauthorized"
			if errors.Is(evt.Error, instameow.ErrUserIDMissing) {
				reason = "user_id_missing"
			}
			a.authError(reason, "Instagram refused the realtime connection")
			return fmt.Errorf("connection unauthorized; stop reconnects")
		}
		if evt.FailureCount > 5 && errors.Is(evt.Error, instameow.ErrMainStreamClosed) {
			a.Emit(igjson.EventDisconnected, igjson.DisconnectedEvent{Error: errorText(evt.Error), FailureCount: evt.FailureCount, WillRetry: false})
			a.stopConnectionAsync()
			a.setStatus(igjson.StatusDisconnected)
			return fmt.Errorf("main stream closed too many times; stop reconnects")
		}
		a.setStatus(igjson.StatusReconnecting)
		a.Emit(igjson.EventDisconnected, igjson.DisconnectedEvent{Error: errorText(evt.Error), FailureCount: evt.FailureCount, WillRetry: true})
		return nil

	case *slidetypes.AuthError:
		if !a.handlePermanentError(evt.Error) {
			a.log.Warnf("unrecognized auth error event: %v", evt.Error)
		}
		return nil

	case *slidetypes.SeqIDUpdate:
		a.mu.Lock()
		if a.st != nil {
			a.st.SeqID = evt.SeqID
			a.st.SeqIDTS = timeToMs(evt.Timestamp)
		}
		a.mu.Unlock()
		a.Emit(igjson.EventSeqID, igjson.SeqIDEvent{SeqID: evt.SeqID, Timestamp: timeToMs(evt.Timestamp)})
		return nil

	case *slidetypes.ReconnectionStateUpdate:
		a.mu.Lock()
		if a.st != nil && len(evt.State) > 0 {
			a.st.Client = append([]byte(nil), evt.State...)
		}
		a.mu.Unlock()
		a.emitState("reconnection_state")
		a.Emit(igjson.EventReconnectionState, igjson.ReconnectionStateEvent{SavedAt: time.Now().UnixMilli()})
		return nil

	case *slidetypes.ResnapshotRequired:
		a.cancelPeriodicReconnect()
		a.Emit(igjson.EventResnapshotRequired, igjson.ResnapshotRequiredEvent{})
		go a.FullReconnect(true, false)
		return nil
	}

	a.mu.Lock()
	hook := a.eventHook
	a.mu.Unlock()
	if hook == nil {
		return nil
	}
	return hook(ctx, rawEvt)
}

func (a *App) connectionActive() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.connCtx != nil && a.connCtx.Err() == nil
}

func timeToMs(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}
