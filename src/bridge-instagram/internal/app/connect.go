package app

import (
	"context"
	"errors"
	"math/rand/v2"
	"strconv"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/messagix/httpclient"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// Connect starts the connection loop in the background and returns the
// status. Progress arrives as connected / disconnected / authError /
// checkpoint events.
func (a *App) Connect() (igjson.Status, error) {
	a.mu.Lock()
	if a.st == nil {
		a.mu.Unlock()
		return igjson.Status{}, ErrNotLoggedIn
	}
	if a.connCtx != nil && a.connCtx.Err() == nil {
		a.mu.Unlock()
		return a.Status(), nil
	}
	ctx, cancel := context.WithCancel(a.bg)
	a.connCtx, a.connCancel = ctx, cancel
	a.mu.Unlock()
	a.setStatus(igjson.StatusConnecting)
	go a.connectWithRetry(ctx)
	return a.Status(), nil
}

// Disconnect stops the connection; the session stays loaded.
func (a *App) Disconnect() {
	a.stopConnection()
	a.mu.Lock()
	loggedIn := a.st != nil
	a.mu.Unlock()
	if loggedIn {
		a.setStatus(igjson.StatusDisconnected)
	}
}

// Reconnect: full = drop the client and reconnect from the saved state
// (after sleep or a network change); otherwise only the socket reconnects.
func (a *App) Reconnect(full bool) error {
	a.mu.Lock()
	loggedIn := a.st != nil
	cli := a.client
	active := a.connCtx != nil && a.connCtx.Err() == nil
	a.mu.Unlock()
	if !loggedIn {
		return ErrNotLoggedIn
	}
	if full || !active || cli == nil {
		go a.FullReconnect(false, false)
		return nil
	}
	cli.ForceReconnect()
	return nil
}

// stopConnection cancels the loop, the periodic refresh and the socket.
func (a *App) stopConnection() {
	a.mu.Lock()
	cancel := a.connCancel
	periodic := a.periodicCancel
	cli := a.client
	a.connCtx, a.connCancel, a.periodicCancel = nil, nil, nil
	a.mu.Unlock()
	if periodic != nil {
		periodic()
	}
	if cancel != nil {
		cancel()
	}
	if cli != nil {
		cli.Disconnect()
	}
}

// FullReconnect drops the client and connects again (igconnector
// FullReconnect). seqIDOnly forgets the seq id (resnapshot);
// reconnectionStateOnly forgets the cached client state.
func (a *App) FullReconnect(seqIDOnly, reconnectionStateOnly bool) {
	a.stopConnection()
	a.mu.Lock()
	if a.st == nil {
		a.mu.Unlock()
		return
	}
	switch {
	case seqIDOnly:
		a.st.SeqID, a.st.SeqIDTS = 0, 0
	case reconnectionStateOnly:
		a.st.Client = nil
	default:
		a.st.Client = nil
		a.st.SeqID, a.st.SeqIDTS = 0, 0
	}
	a.client = nil
	a.indexLoaded = false
	a.mu.Unlock()
	if seqIDOnly {
		a.emitState("seq_reset")
	}
	if _, err := a.Connect(); err != nil {
		a.log.Warnf("reconnect failed: %v", err)
	}
}

// ensureClient builds the instameow client from the session if needed.
func (a *App) ensureClient() (*instameow.Client, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st == nil {
		return nil, ErrNotLoggedIn
	}
	if a.client != nil {
		return a.client, nil
	}
	settings, err := HTTPSettings(a.proxy)
	if err != nil {
		return nil, err
	}
	a.clientGen++
	gen := a.clientGen
	cli := instameow.NewClient(instameow.ClientParams{
		Cookies:       a.cookies,
		Log:           a.zlog,
		Settings:      settings,
		SeqID:         a.st.SeqID,
		SeqIDTS:       msToTime(a.st.SeqIDTS),
		NativeSession: a.st.NativeSession,
		SaveNativeSession: func(ctx context.Context, session *types.InstagramNativeSession) error {
			a.onNativeSession(gen, session)
			return nil
		},
	})
	cli.SetEventHandler(a.handlerFor(gen))
	if a.proxy != "" {
		if err := cli.GetHTTP().SetProxy(a.proxy); err != nil {
			return nil, rpc.Errorf(rpc.CodeBadRequest, "invalid proxy URL")
		}
	}
	a.client = cli
	a.indexLoaded = false
	return cli, nil
}

func (a *App) onNativeSession(gen uint64, session *types.InstagramNativeSession) {
	a.mu.Lock()
	if a.st == nil || gen != a.clientGen {
		a.mu.Unlock()
		return
	}
	a.st.NativeSession = session
	a.mu.Unlock()
	a.emitState("native_session")
}

// connectWithRetry is igconnector connectWithRetry as a loop: cached state
// first, else LoadIndex (or ReloadIndex when a seq id is known), then the
// realtime socket. Transient failures back off 2^n s, up to 10 tries.
func (a *App) connectWithRetry(ctx context.Context) {
	for attempt := 0; ; attempt++ {
		if ctx.Err() != nil {
			return
		}
		if attempt > 0 {
			delay := min(time.Duration(1<<min(attempt, 16))*time.Second, maxConnectBackoff)
			select {
			case <-time.After(delay):
			case <-ctx.Done():
				return
			}
		}
		retry, err := a.connectOnce(ctx, attempt)
		if err == nil || ctx.Err() != nil {
			return
		}
		if !retry || attempt+1 >= MaxConnectRetries {
			a.Emit(igjson.EventDisconnected, igjson.DisconnectedEvent{Error: errorText(err), FailureCount: attempt + 1, WillRetry: false})
			a.endConnection(ctx, igjson.StatusDisconnected)
			return
		}
		a.Emit(igjson.EventDisconnected, igjson.DisconnectedEvent{Error: errorText(err), FailureCount: attempt + 1, WillRetry: true})
		a.setStatus(igjson.StatusReconnecting)
	}
}

// endConnection drops the loop context if it is still ctx.
func (a *App) endConnection(ctx context.Context, status string) {
	a.mu.Lock()
	if a.connCtx == ctx {
		a.connCancel()
		a.connCtx, a.connCancel = nil, nil
	}
	a.mu.Unlock()
	a.setStatus(status)
}

// connectOnce returns (retry, err). A nil error means the socket loop runs.
func (a *App) connectOnce(ctx context.Context, attempt int) (bool, error) {
	cli, err := a.ensureClient()
	if err != nil {
		return false, err
	}
	a.mu.Lock()
	pending := a.pending
	a.pending = nil
	cached := a.st.Client
	a.mu.Unlock()

	if pending != nil && attempt == 0 {
		a.runMailbox(ctx, pending.viewer, pending.mailbox)
		a.startSocket(ctx, cli)
		return false, nil
	}
	if attempt == 0 && len(cached) > 0 {
		if err := cli.LoadState(cached); err != nil {
			a.log.Debugf("cached client state not used: %v", err)
		} else if cli.HasSeqID() {
			a.markIndexLoaded(cli)
			a.startSocket(ctx, cli)
			return false, nil
		}
	}

	var viewer *types.PolarisViewer
	var mailbox *instameowMailbox
	if cli.HasSeqID() {
		_, err = cli.ReloadIndex(ctx)
	} else {
		viewer, mailbox, err = cli.LoadIndex(ctx)
	}
	if err != nil {
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		a.log.Warnf("failed to load Instagram index: %v", err)
		if a.handlePermanentError(err) {
			return false, nil
		}
		var lsErr *types.ErrorResponse
		if errors.As(err, &lsErr) {
			if errors.Is(err, types.ErrPleaseReloadPage) {
				a.mu.Lock()
				if a.st != nil {
					a.st.Client = nil
				}
				a.mu.Unlock()
			}
			if lsErr.ErrorCode == 1357053 {
				a.authError("bad_credentials", "Instagram rejected the saved session")
				return false, nil
			}
		}
		return true, err
	}
	a.markIndexLoaded(cli)
	if viewer != nil || mailbox != nil {
		a.runMailbox(ctx, viewer, mailbox)
	}
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	a.startSocket(ctx, cli)
	return false, nil
}

func (a *App) markIndexLoaded(cli *instameow.Client) {
	a.mu.Lock()
	if a.client == cli {
		a.indexLoaded = true
		if a.st != nil && a.st.FBID == "" {
			if fbid := cli.GetOwnFBID(); fbid != 0 {
				a.st.FBID = strconv.FormatInt(fbid, 10)
			}
		}
	}
	a.mu.Unlock()
}

func (a *App) startSocket(ctx context.Context, cli *instameow.Client) {
	a.schedulePeriodicReconnect()
	go cli.Connect(ctx)
}

// runMailbox updates the profile from the viewer and hands the inbox to the
// mailbox hook before the socket starts.
func (a *App) runMailbox(ctx context.Context, viewer *types.PolarisViewer, mailbox *instameowMailbox) {
	if viewer != nil {
		a.updateProfile(viewer)
	}
	a.mu.Lock()
	hook := a.mailboxHook
	a.mu.Unlock()
	if hook != nil && mailbox != nil {
		hook(ctx, viewer, mailbox)
	}
}

func (a *App) updateProfile(viewer *types.PolarisViewer) {
	a.mu.Lock()
	if a.st == nil {
		a.mu.Unlock()
		return
	}
	avatar := viewer.GetAvatarURLHD()
	if avatar == "" {
		avatar = viewer.GetAvatarURL()
	}
	changed := false
	set := func(field *string, value string) {
		if value != "" && *field != value {
			*field = value
			changed = true
		}
	}
	set(&a.st.Username, viewer.GetUsername())
	set(&a.st.FullName, viewer.GetName())
	set(&a.st.AvatarURL, avatar)
	if a.st.IGID == "" {
		set(&a.st.IGID, viewer.ID)
	}
	a.mu.Unlock()
	if changed {
		a.emitState("profile")
	}
}

func (a *App) schedulePeriodicReconnect() {
	if a.refresh <= 0 {
		return
	}
	interval := a.refresh - rand.N(a.refresh/10)
	a.scheduleReconnect(interval, "periodic")
}

// scheduleAccountStateRecheck reconnects after 5 min, doubling per attempt,
// to see whether a checkpoint was resolved (igconnector).
func (a *App) scheduleAccountStateRecheck() time.Duration {
	a.mu.Lock()
	attempt := a.rechecks
	a.rechecks++
	a.mu.Unlock()
	delay := accountStateRecheckBaseDelay << min(attempt, 8)
	if a.refresh > 0 && delay > a.refresh {
		delay = a.refresh
	}
	a.scheduleReconnect(delay, "account_recheck")
	return delay
}

func (a *App) scheduleReconnect(delay time.Duration, reason string) {
	ctx, cancel := context.WithCancel(a.bg)
	a.mu.Lock()
	old := a.periodicCancel
	a.periodicCancel = cancel
	a.mu.Unlock()
	if old != nil {
		old()
	}
	a.log.Infof("%s reconnect in %s", reason, delay)
	go func() {
		defer cancel()
		select {
		case <-time.After(delay):
			a.log.Infof("doing %s reconnect", reason)
			a.FullReconnect(false, true)
		case <-ctx.Done():
		}
	}()
}

func (a *App) cancelPeriodicReconnect() {
	a.mu.Lock()
	cancel := a.periodicCancel
	a.periodicCancel = nil
	a.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// handlePermanentError maps account errors to authError / checkpoint and
// stops the connection (igconnector errorToBridgeState). It reports whether
// err was one of them.
func (a *App) handlePermanentError(err error) bool {
	switch {
	case errors.Is(err, httpclient.ErrTokenInvalidated):
		reason := "token_invalidated"
		if errors.Is(err, httpclient.ErrTokenInvalidatedRedirect) {
			reason = "redirected_to_login"
		} else if errors.Is(err, httpclient.ErrUserIDIsZero) {
			reason = "user_id_zero"
		}
		a.authError(reason, "Instagram logged this session out")
		return true
	case errors.Is(err, httpclient.ErrAccountSuspended):
		a.checkpoint("account_suspended", rpc.CodeTempBanned, "Instagram reports that this account is suspended", httpclient.GetErrorRedirectURL(err))
		return true
	case errors.Is(err, httpclient.ErrChallengeRequired):
		a.checkpoint("challenge_required", rpc.CodeCheckpoint, "Instagram requires a challenge; open the Instagram app", httpclient.GetErrorRedirectURL(err))
		return true
	case errors.Is(err, httpclient.ErrCheckpointRequired):
		a.checkpoint("checkpoint_required", rpc.CodeCheckpoint, "Instagram requires a checkpoint; open the Instagram app", httpclient.GetErrorRedirectURL(err))
		return true
	case errors.Is(err, httpclient.ErrConsentRequired):
		a.checkpoint("consent_required", rpc.CodeCheckpoint, "Instagram requires consent; open the Instagram app", httpclient.GetErrorRedirectURL(err))
		return true
	case errors.Is(err, types.ErrContentUnavailable):
		a.checkpoint("account_restricted", rpc.CodeCheckpoint, "Instagram restricted this account; open the Instagram app", "https://www.instagram.com/")
		return true
	}
	return false
}

// authError: the session is gone. Reconnects stop until a new login.
func (a *App) authError(reason, message string) {
	a.stopConnectionAsync()
	a.setStatus(igjson.StatusAuthError)
	a.Emit(igjson.EventAuthError, igjson.AuthErrorEvent{Reason: reason, Code: rpc.CodeAuthExpired, Message: message})
}

// checkpoint: the account needs the user's attention; re-check later.
func (a *App) checkpoint(reason, code, message, openURL string) {
	if a.currentStatus() == igjson.StatusCheckpoint {
		// Already reported; the pending re-check stays scheduled.
		return
	}
	a.stopConnectionAsync()
	a.setStatus(igjson.StatusCheckpoint)
	delay := a.scheduleAccountStateRecheck()
	a.Emit(igjson.EventCheckpoint, igjson.CheckpointEvent{
		Reason: reason, Code: code, Message: message, URL: openURL, RecheckInMs: delay.Milliseconds(),
	})
}

// stopConnectionAsync stops the socket without waiting on it: it can be
// called from the socket's own event handler.
func (a *App) stopConnectionAsync() {
	a.mu.Lock()
	cancel := a.connCancel
	periodic := a.periodicCancel
	cli := a.client
	a.connCtx, a.connCancel, a.periodicCancel = nil, nil, nil
	a.mu.Unlock()
	if periodic != nil {
		periodic()
	}
	if cancel != nil {
		cancel()
	}
	if cli != nil {
		go cli.Disconnect()
	}
}

func errorText(err error) string {
	if err == nil {
		return ""
	}
	var rpcErr *rpc.Error
	if errors.As(err, &rpcErr) {
		return rpcErr.Error()
	}
	return MapError(err).Error()
}
