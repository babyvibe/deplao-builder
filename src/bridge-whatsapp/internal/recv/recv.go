// Package recv handles incoming data (W1b): it turns whatsmeow events into
// protocol events (message, receipt, historyBatch, chatState, contact...)
// and serves the read / sync RPCs (getChats, getContacts, loadMoreHistory...).
// Contract: docs/bridges/whatsapp-rpc.md.
//
// main calls Register once at startup. Register installs the event hook
// (a.AddEventHook) and the RPC handlers; session events (connected,
// loggedOut...) are already handled by package app and reach the hook too:
// they convert to nothing here.
//
// Media is never downloaded here: attachments carry a mediaRef that
// downloadMedia (package send) takes back.
package recv

import (
	"context"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/app"
)

// receiver wires a Converter to the live client of an App.
type receiver struct {
	a    *app.App
	conv *Converter
}

func newReceiver(a *app.App) *receiver {
	r := &receiver{a: a}
	r.conv = &Converter{
		Own:             r.own,
		Alt:             r.alt,
		DecryptPollVote: r.decryptPollVote,
		DecryptReaction: r.decryptReaction,
		ParseWeb:        r.parseWeb,
		Logf:            a.Log().Debugf,
	}
	return r
}

// Register installs the receive event hook and RPCs.
func Register(srv *rpc.Server, a *app.App) {
	r := newReceiver(a)
	a.AddEventHook(func(evt any) { r.handle(evt) })
	r.register(srv)
}

// HandleEvent converts one event with a throwaway receiver (kept for
// callers that only have an App; Register uses a long-lived one).
func HandleEvent(a *app.App, evt any) {
	newReceiver(a).handle(evt)
}

func (r *receiver) handle(evt any) {
	for _, o := range r.conv.Convert(evt) {
		r.a.Emit(o.Type, o.Data)
	}
}

func (r *receiver) own() (types.JID, types.JID) {
	cli := r.a.Client()
	if cli == nil || cli.Store == nil {
		return types.EmptyJID, types.EmptyJID
	}
	return cli.Store.GetJID(), cli.Store.GetLID()
}

// alt looks the other identity of a user up in the LID store.
func (r *receiver) alt(j types.JID) types.JID {
	cli := r.a.Client()
	if cli == nil || cli.Store == nil || cli.Store.LIDs == nil || j.IsEmpty() {
		return types.EmptyJID
	}
	ctx, cancel := context.WithTimeout(r.a.Context(), 2*time.Second)
	defer cancel()
	var out types.JID
	var err error
	switch j.Server {
	case types.HiddenUserServer:
		out, err = cli.Store.LIDs.GetPNForLID(ctx, j.ToNonAD())
	case types.DefaultUserServer, types.LegacyUserServer:
		pn := j.ToNonAD()
		pn.Server = types.DefaultUserServer
		out, err = cli.Store.LIDs.GetLIDForPN(ctx, pn)
	default:
		return types.EmptyJID
	}
	if err != nil {
		return types.EmptyJID
	}
	return out
}

func (r *receiver) decryptPollVote(evt *events.Message) (*waE2E.PollVoteMessage, error) {
	cli := r.a.Client()
	if cli == nil {
		return nil, whatsmeow.ErrClientIsNil
	}
	ctx, cancel := context.WithTimeout(r.a.Context(), 10*time.Second)
	defer cancel()
	return cli.DecryptPollVote(ctx, evt)
}

func (r *receiver) decryptReaction(evt *events.Message) (*waE2E.ReactionMessage, error) {
	cli := r.a.Client()
	if cli == nil {
		return nil, whatsmeow.ErrClientIsNil
	}
	ctx, cancel := context.WithTimeout(r.a.Context(), 10*time.Second)
	defer cancel()
	return cli.DecryptReaction(ctx, evt)
}

func (r *receiver) parseWeb(chat types.JID, msg *waWeb.WebMessageInfo) (*events.Message, error) {
	cli := r.a.Client()
	if cli == nil {
		return nil, whatsmeow.ErrClientIsNil
	}
	return cli.ParseWebMessage(chat, msg)
}

// flushPending emits lidMapping events learned outside the event hook (RPCs).
func (r *receiver) flushPending() {
	for _, o := range r.conv.takePending() {
		r.a.Emit(o.Type, o.Data)
	}
}
