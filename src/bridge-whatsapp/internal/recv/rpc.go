package recv

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

const (
	maxBatchJIDs       = 100
	historyRequestMax  = 50
	defaultRPCTimeout  = 30 * time.Second
	appStateRPCTimeout = 120 * time.Second
)

func (r *receiver) register(srv *rpc.Server) {
	t := rpc.Timeout(defaultRPCTimeout)
	srv.Register("getChats", r.handleGetChats, t)
	srv.Register("getContacts", r.handleGetContacts, t)
	srv.Register("getUserInfo", r.handleGetUserInfo, t)
	srv.Register("isOnWhatsApp", r.handleIsOnWhatsApp, t)
	srv.Register("loadMoreHistory", r.handleLoadMoreHistory, t)
	srv.Register("requestUnavailable", r.handleRequestUnavailable, t)
	srv.Register("fetchAppState", r.handleFetchAppState, rpc.Ordered(app.Fixed(app.KeyAppState)), rpc.Timeout(appStateRPCTimeout))
	srv.Register("getProfilePicture", r.handleGetProfilePicture, t)
	srv.Register("lidMappings", r.handleLIDMappings, t)
	srv.Register("markRead", r.handleMarkRead, t)
}

func badRequest(format string, args ...any) error {
	return rpc.Errorf(rpc.CodeBadRequest, format, args...)
}

func parseJIDParam(name, value string) (types.JID, error) {
	j, ok := wajson.ParseJID(value)
	if !ok {
		return types.EmptyJID, badRequest("%s: invalid JID", name)
	}
	return j, nil
}

func parseJIDList(name string, values []string) ([]types.JID, error) {
	if len(values) == 0 {
		return nil, badRequest("%s: empty", name)
	}
	if len(values) > maxBatchJIDs {
		return nil, badRequest("%s: at most %d entries", name, maxBatchJIDs)
	}
	out := make([]types.JID, 0, len(values))
	for _, v := range values {
		j, err := parseJIDParam(name, v)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, nil
}

func mutedUntilMs(t time.Time) int64 {
	switch {
	case t.IsZero():
		return 0
	case !t.Before(store.MutedForever.Add(-time.Hour)):
		return -1
	case t.Before(time.Now()):
		return 0
	}
	return t.UnixMilli()
}

// getChats: WhatsApp keeps no chat list on the server; the list is built
// from joined groups (when connected), the synced address book and the local
// chat settings (pin / archive / mute).
func (r *receiver) handleGetChats(ctx context.Context, _ json.RawMessage) (any, error) {
	cli, err := r.a.RequireLoggedIn()
	if err != nil {
		return nil, err
	}
	chats := []wajson.Chat{}
	seen := map[string]bool{}
	if cli.IsConnected() && cli.IsLoggedIn() {
		groups, err := cli.GetJoinedGroups(ctx)
		if err != nil {
			r.a.Log().Debugf("getChats: joined groups: %v", err)
		}
		for _, g := range groups {
			ch := wajson.Chat{
				JID: wajson.JID(g.JID), Type: wajson.ChatGroup, Name: g.Name, IsParent: g.IsParent,
				ParentJID: wajson.JID(g.LinkedParentJID),
			}
			if g.IsEphemeral {
				ch.EphemeralSec = g.DisappearingTimer
			}
			chats = append(chats, ch)
			seen[ch.JID] = true
		}
	}
	contacts, err := cli.Store.Contacts.GetAllContacts(ctx)
	if err != nil {
		return nil, app.MapError(err)
	}
	for jid, info := range contacts {
		ctype := wajson.ChatType(jid)
		if ctype != wajson.ChatUser && ctype != wajson.ChatLID {
			continue
		}
		p := r.conv.person(jid, types.EmptyJID)
		if seen[p.JID] {
			continue
		}
		name := info.FullName
		if name == "" {
			name = info.BusinessName
		}
		if name == "" {
			name = info.PushName
		}
		chats = append(chats, wajson.Chat{JID: p.JID, Type: ctype, LID: p.LID, Phone: p.Phone, Name: name})
		seen[p.JID] = true
	}
	r.flushPending()
	for i := range chats {
		jid, _ := wajson.ParseJID(chats[i].JID)
		settings, err := cli.Store.ChatSettings.GetChatSettings(ctx, jid)
		if err != nil || !settings.Found {
			continue
		}
		chats[i].Pinned = settings.Pinned
		chats[i].Archived = settings.Archived
		chats[i].MutedUntil = mutedUntilMs(settings.MutedUntil)
	}
	sort.SliceStable(chats, func(i, j int) bool { return chats[i].JID < chats[j].JID })
	return map[string]any{"chats": chats}, nil
}

func (r *receiver) handleGetContacts(ctx context.Context, _ json.RawMessage) (any, error) {
	cli, err := r.a.RequireLoggedIn()
	if err != nil {
		return nil, err
	}
	all, err := cli.Store.Contacts.GetAllContacts(ctx)
	if err != nil {
		return nil, app.MapError(err)
	}
	var pns []types.JID
	for jid := range all {
		if jid.Server == types.DefaultUserServer {
			pns = append(pns, jid)
		}
	}
	lidOf := map[types.JID]types.JID{}
	if len(pns) > 0 {
		if m, err := cli.Store.LIDs.GetManyLIDsForPNs(ctx, pns); err == nil {
			lidOf = m
		}
	}
	contacts := make([]wajson.Contact, 0, len(all))
	for jid, info := range all {
		if !isUserJID(jid) {
			continue
		}
		var alt types.JID
		if jid.Server == types.HiddenUserServer {
			alt, _ = cli.Store.LIDs.GetPNForLID(ctx, jid)
		} else {
			alt = lidOf[jid]
		}
		r.conv.noteMapping(jid, alt)
		p := wajson.NewPerson(jid, alt)
		contacts = append(contacts, wajson.Contact{
			JID: p.JID, LID: p.LID, Phone: p.Phone, FullName: info.FullName, FirstName: info.FirstName,
			PushName: info.PushName, BusinessName: info.BusinessName, IsBusiness: info.BusinessName != "",
		})
	}
	r.flushPending()
	sort.Slice(contacts, func(i, j int) bool { return contacts[i].JID < contacts[j].JID })
	return map[string]any{"contacts": contacts}, nil
}

func (r *receiver) handleGetUserInfo(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JIDs []string `json:"jids"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	jids, err := parseJIDList("jids", p.JIDs)
	if err != nil {
		return nil, err
	}
	cli, err := r.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	infos, err := cli.GetUserInfo(ctx, jids)
	if err != nil {
		return nil, app.MapError(err)
	}
	users := []wajson.UserInfo{}
	for _, j := range jids {
		info, ok := infos[j]
		if !ok {
			continue
		}
		person := r.conv.person(j, info.LID)
		u := wajson.UserInfo{
			JID: person.JID, LID: person.LID, Phone: person.Phone, Status: info.Status,
			PictureID: info.PictureID, Devices: len(info.Devices),
		}
		if info.VerifiedName != nil {
			u.IsBusiness = true
			u.VerifiedName = info.VerifiedName.Details.GetVerifiedName()
		}
		users = append(users, u)
	}
	r.flushPending()
	return map[string]any{"users": users}, nil
}

func (r *receiver) handleIsOnWhatsApp(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Phones []string `json:"phones"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	if len(p.Phones) == 0 || len(p.Phones) > maxBatchJIDs {
		return nil, badRequest("phones: 1-%d entries", maxBatchJIDs)
	}
	queries := make([]string, 0, len(p.Phones))
	byQuery := map[string]string{}
	for _, raw := range p.Phones {
		digits := strings.Map(func(r rune) rune {
			if r >= '0' && r <= '9' {
				return r
			}
			return -1
		}, raw)
		if len(digits) < 7 || len(digits) > 15 {
			return nil, badRequest("phones: %q is not an international number", raw)
		}
		q := "+" + digits
		queries = append(queries, q)
		byQuery[q] = raw
		byQuery[digits] = raw
	}
	cli, err := r.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	resp, err := cli.IsOnWhatsApp(ctx, queries)
	if err != nil {
		return nil, app.MapError(err)
	}
	results := []wajson.OnWhatsApp{}
	for _, item := range resp {
		person := r.conv.person(item.JID, item.PhoneNumber)
		res := wajson.OnWhatsApp{Query: item.Query, LID: person.LID, Phone: person.Phone, IsIn: item.IsIn}
		if orig, ok := byQuery[item.Query]; ok {
			res.Query = orig
		} else if orig, ok := byQuery["+"+strings.TrimPrefix(item.Query, "+")]; ok {
			res.Query = orig
		}
		if res.Phone != "" {
			res.JID = res.Phone + "@" + types.DefaultUserServer
		} else {
			res.JID = person.JID
		}
		if item.VerifiedName != nil {
			res.VerifiedName = item.VerifiedName.Details.GetVerifiedName()
		}
		results = append(results, res)
	}
	r.flushPending()
	return map[string]any{"results": results}, nil
}

// handleLoadMoreHistory asks the phone for older messages of one chat. The
// anchor is `oldest` (MessageRef) or `beforeMsgId` / `beforeTs` /
// `beforeFromMe`. Messages arrive as historyBatch (syncType ON_DEMAND) with
// requestId = the returned requestId when the phone reports it.
func (r *receiver) handleLoadMoreHistory(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat         string             `json:"chat"`
		Oldest       *wajson.MessageRef `json:"oldest"`
		BeforeMsgID  string             `json:"beforeMsgId"`
		BeforeTs     int64              `json:"beforeTs"`
		BeforeFromMe bool               `json:"beforeFromMe"`
		Count        int                `json:"count"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := parseJIDParam("chat", p.Chat)
	if err != nil {
		return nil, err
	}
	id, ts, fromMe := p.BeforeMsgID, p.BeforeTs, p.BeforeFromMe
	if p.Oldest != nil {
		id, ts, fromMe = p.Oldest.ID, p.Oldest.Timestamp, p.Oldest.FromMe
	}
	if id == "" || ts <= 0 {
		return nil, badRequest("oldest message id and timestamp are required")
	}
	count := p.Count
	if count <= 0 || count > historyRequestMax {
		count = historyRequestMax
	}
	cli, err := r.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	info := &types.MessageInfo{
		MessageSource: types.MessageSource{Chat: chat, IsFromMe: fromMe, IsGroup: chat.Server == types.GroupServer},
		ID:            id,
		Timestamp:     time.UnixMilli(ts),
	}
	resp, err := cli.SendPeerMessage(ctx, cli.BuildHistorySyncRequest(info, count))
	if err != nil {
		return nil, app.MapError(err)
	}
	return map[string]any{"requested": true, "requestId": resp.ID, "count": count}, nil
}

// handleRequestUnavailable asks the phone to resend a message this device
// could not decrypt (placeholder resend). The copy arrives as a normal
// message event with the same id.
func (r *receiver) handleRequestUnavailable(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat   string `json:"chat"`
		Sender string `json:"sender"`
		ID     string `json:"id"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := parseJIDParam("chat", p.Chat)
	if err != nil {
		return nil, err
	}
	if p.ID == "" {
		return nil, badRequest("id is required")
	}
	sender := types.EmptyJID
	if p.Sender != "" {
		if sender, err = parseJIDParam("sender", p.Sender); err != nil {
			return nil, err
		}
	} else if chat.Server == types.GroupServer {
		return nil, badRequest("sender is required in groups")
	}
	cli, err := r.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	resp, err := cli.SendPeerMessage(ctx, cli.BuildUnavailableMessageRequest(chat, sender, p.ID))
	if err != nil {
		return nil, app.MapError(err)
	}
	return map[string]any{"requested": true, "requestId": resp.ID}, nil
}

var allPatches = []appstate.WAPatchName{
	appstate.WAPatchCriticalBlock, appstate.WAPatchCriticalUnblockLow,
	appstate.WAPatchRegularHigh, appstate.WAPatchRegular, appstate.WAPatchRegularLow,
}

func (r *receiver) handleFetchAppState(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Name     string `json:"name"`
		FullSync bool   `json:"fullSync"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	names := allPatches
	if p.Name != "" && p.Name != "all" {
		names = nil
		for _, n := range allPatches {
			if string(n) == p.Name {
				names = []appstate.WAPatchName{n}
			}
		}
		if names == nil {
			return nil, badRequest("name: unknown app state %q", p.Name)
		}
	}
	cli, err := r.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	for _, n := range names {
		if err := cli.FetchAppState(ctx, n, p.FullSync, false); err != nil {
			return nil, app.MapError(err)
		}
	}
	return map[string]any{}, nil
}

func (r *receiver) handleGetProfilePicture(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID         string `json:"jid"`
		Preview     bool   `json:"preview"`
		ExistingID  string `json:"existingId"`
		IsCommunity bool   `json:"isCommunity"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseJIDParam("jid", p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := r.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	info, err := cli.GetProfilePictureInfo(ctx, jid, &whatsmeow.GetProfilePictureParams{
		Preview: p.Preview, ExistingID: p.ExistingID, IsCommunity: p.IsCommunity,
	})
	if err != nil {
		return nil, app.MapError(err)
	}
	if info == nil {
		if p.ExistingID != "" {
			return wajson.ProfilePicture{ID: p.ExistingID, Unchanged: true}, nil
		}
		return nil, rpc.Errorf(rpc.CodeNotFound, "no profile picture")
	}
	return wajson.ProfilePicture{ID: info.ID, URL: info.URL, DirectPath: info.DirectPath, Type: info.Type}, nil
}

func (r *receiver) handleLIDMappings(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		LIDs   []string `json:"lids"`
		Phones []string `json:"phones"`
		JIDs   []string `json:"jids"` // either kind
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	if len(p.LIDs)+len(p.Phones)+len(p.JIDs) > 1000 {
		return nil, badRequest("at most 1000 entries")
	}
	cli, err := r.a.RequireLoggedIn()
	if err != nil {
		return nil, err
	}
	mappings := []wajson.LIDMapping{}
	seen := map[string]bool{}
	add := func(lid, pn types.JID) {
		if lid.IsEmpty() || pn.IsEmpty() {
			return
		}
		m := wajson.LIDMapping{LID: wajson.JID(lid), PhoneJID: wajson.JID(pn), Phone: wajson.Phone(pn)}
		if !seen[m.LID] {
			seen[m.LID] = true
			mappings = append(mappings, m)
		}
	}
	var pns []types.JID
	for _, raw := range append(append(append([]string{}, p.LIDs...), p.Phones...), p.JIDs...) {
		j, ok := wajson.ParseJID(raw)
		if !ok {
			continue
		}
		switch j.Server {
		case types.HiddenUserServer:
			if pn, err := cli.Store.LIDs.GetPNForLID(ctx, j); err == nil {
				add(j, pn)
			}
		case types.DefaultUserServer:
			pns = append(pns, j)
		}
	}
	if len(pns) > 0 {
		found, err := cli.Store.LIDs.GetManyLIDsForPNs(ctx, pns)
		if err != nil {
			return nil, app.MapError(err)
		}
		for _, pn := range pns {
			add(found[pn], pn)
		}
	}
	return map[string]any{"mappings": mappings}, nil
}

func (r *receiver) handleMarkRead(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat      string   `json:"chat"`
		Sender    string   `json:"sender"`
		IDs       []string `json:"ids"`
		Timestamp int64    `json:"timestamp"`
		Played    bool     `json:"played"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := parseJIDParam("chat", p.Chat)
	if err != nil {
		return nil, err
	}
	if len(p.IDs) == 0 || len(p.IDs) > 1000 {
		return nil, badRequest("ids: 1-1000 entries")
	}
	sender := types.EmptyJID
	if p.Sender != "" {
		if sender, err = parseJIDParam("sender", p.Sender); err != nil {
			return nil, err
		}
	} else if chat.Server == types.GroupServer || chat == types.StatusBroadcastJID {
		return nil, badRequest("sender is required in groups and status")
	}
	ts := time.Now()
	if p.Timestamp > 0 {
		ts = time.UnixMilli(p.Timestamp)
	}
	cli, err := r.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	var extra []types.ReceiptType
	if p.Played {
		extra = append(extra, types.ReceiptTypePlayed)
	}
	if err := cli.MarkRead(ctx, p.IDs, ts, chat, sender, extra...); err != nil {
		return nil, app.MapError(err)
	}
	return map[string]any{}, nil
}
