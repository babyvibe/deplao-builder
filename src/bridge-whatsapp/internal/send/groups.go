package send

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// maxGroupName is WhatsApp's group subject limit (longer names get 406).
const maxGroupName = 100

func checkGroupName(name string) error {
	n := utf8.RuneCountInString(strings.TrimSpace(name))
	if n == 0 || n > maxGroupName {
		return badRequest("group name must have 1 to %d characters", maxGroupName)
	}
	return nil
}

// getJoinedGroups {} -> {groups}
func (s *Service) handleGetJoinedGroups(ctx context.Context, params json.RawMessage) (any, error) {
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	list, err := cli.GetJoinedGroups(ctx)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	out := make([]wajson.Group, 0, len(list))
	for _, g := range list {
		if g != nil {
			out = append(out, groupJSON(g))
		}
	}
	return map[string]any{"groups": out}, nil
}

// createGroup {name, participants, parent?, isParent?} -> {group}
func (s *Service) handleCreateGroup(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Name         string   `json:"name"`
		Participants []string `json:"participants"`
		Parent       string   `json:"parent,omitempty"`
		IsParent     bool     `json:"isParent,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkGroupName(p.Name); err != nil {
		return nil, err
	}
	members, err := parseUsers(p.Participants)
	if err != nil {
		return nil, err
	}
	req := whatsmeow.ReqCreateGroup{Name: strings.TrimSpace(p.Name), Participants: members}
	req.IsParent = p.IsParent
	if p.Parent != "" {
		parent, err := parseGroup(p.Parent)
		if err != nil {
			return nil, err
		}
		req.LinkedParentJID = parent
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	info, err := cli.CreateGroup(ctx, req)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"group": groupJSON(info)}, nil
}

// getGroupInfo {jid} -> {group}
func (s *Service) handleGetGroupInfo(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID string `json:"jid"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseGroup(p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	info, err := cli.GetGroupInfo(ctx, jid)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"group": groupJSON(info)}, nil
}

// UpdateGroupParams are the updateGroup params; only given fields change.
type UpdateGroupParams struct {
	JID           string  `json:"jid"`
	Name          *string `json:"name,omitempty"`
	Topic         *string `json:"topic,omitempty"`
	PhotoPath     string  `json:"photoPath,omitempty"`
	RemovePhoto   bool    `json:"removePhoto,omitempty"`
	Announce      *bool   `json:"announce,omitempty"`
	Locked        *bool   `json:"locked,omitempty"`
	JoinApproval  *bool   `json:"joinApproval,omitempty"`
	MemberAddMode string  `json:"memberAddMode,omitempty"`
	EphemeralSec  *uint32 `json:"ephemeralSec,omitempty"`
}

func (p *UpdateGroupParams) check() error {
	if p.Name != nil {
		if err := checkGroupName(*p.Name); err != nil {
			return err
		}
	}
	if p.Topic != nil {
		if err := checkText(*p.Topic, false); err != nil {
			return err
		}
	}
	if p.PhotoPath != "" && p.RemovePhoto {
		return badRequest("photoPath and removePhoto exclude each other")
	}
	switch p.MemberAddMode {
	case "", string(types.GroupMemberAddModeAdmin), string(types.GroupMemberAddModeAllMember):
	default:
		return badRequest("memberAddMode must be admin_add or all_member_add")
	}
	if p.EphemeralSec != nil && !containsUint(disappearingTimers, *p.EphemeralSec) {
		return badRequest("ephemeralSec must be one of %v", disappearingTimers)
	}
	return nil
}

// updateGroup {jid, name?, topic?, photoPath?, removePhoto?, announce?,
// locked?, joinApproval?, memberAddMode?, ephemeralSec?} -> {pictureId?}
func (s *Service) handleUpdateGroup(ctx context.Context, params json.RawMessage) (any, error) {
	var p UpdateGroupParams
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseGroup(p.JID)
	if err != nil {
		return nil, err
	}
	if err := p.check(); err != nil {
		return nil, err
	}
	var photo []byte
	if p.PhotoPath != "" {
		if photo, err = readSmallFile(p.PhotoPath, maxGroupPhoto); err != nil {
			return nil, err
		}
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	if p.Name != nil {
		if err := cli.SetGroupName(ctx, jid, strings.TrimSpace(*p.Name)); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	if p.Topic != nil {
		if err := cli.SetGroupDescription(ctx, jid, *p.Topic); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	if photo != nil || p.RemovePhoto {
		id, err := cli.SetGroupPhoto(ctx, jid, photo)
		if err != nil {
			return nil, ctxErr(ctx, err)
		}
		if id != "" {
			out["pictureId"] = id
		}
	}
	if p.Announce != nil {
		if err := cli.SetGroupAnnounce(ctx, jid, *p.Announce); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	if p.Locked != nil {
		if err := cli.SetGroupLocked(ctx, jid, *p.Locked); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	if p.JoinApproval != nil {
		if err := cli.SetGroupJoinApprovalMode(ctx, jid, *p.JoinApproval); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	if p.MemberAddMode != "" {
		if err := cli.SetGroupMemberAddMode(ctx, jid, types.GroupMemberAddMode(p.MemberAddMode)); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	if p.EphemeralSec != nil {
		if err := cli.SetDisappearingTimer(ctx, jid, time.Duration(*p.EphemeralSec)*time.Second, time.Now()); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	return out, nil
}

// updateGroupMembers {jid, action, participants} -> {participants}
func (s *Service) handleUpdateGroupMembers(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID          string   `json:"jid"`
		Action       string   `json:"action"`
		Participants []string `json:"participants"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseGroup(p.JID)
	if err != nil {
		return nil, err
	}
	var action whatsmeow.ParticipantChange
	switch p.Action {
	case "add":
		action = whatsmeow.ParticipantChangeAdd
	case "remove":
		action = whatsmeow.ParticipantChangeRemove
	case "promote":
		action = whatsmeow.ParticipantChangePromote
	case "demote":
		action = whatsmeow.ParticipantChangeDemote
	default:
		return nil, badRequest("action must be add, remove, promote or demote")
	}
	if len(p.Participants) == 0 {
		return nil, badRequest("participants is empty")
	}
	members, err := parseUsers(p.Participants)
	if err != nil {
		return nil, err
	}
	var cli *whatsmeow.Client
	if action == whatsmeow.ParticipantChangeAdd {
		cli, err = s.sendClient()
	} else {
		cli, err = s.connected()
	}
	if err != nil {
		return nil, err
	}
	res, err := cli.UpdateGroupParticipants(ctx, jid, members, action)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"participants": participantsJSON(res)}, nil
}

// groupInviteLink {jid, reset?} -> {link}
func (s *Service) handleGroupInviteLink(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID   string `json:"jid"`
		Reset bool   `json:"reset,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseGroup(p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	link, err := cli.GetGroupInviteLink(ctx, jid, p.Reset)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]string{"link": link}, nil
}

// inviteCode extracts the code of a chat.whatsapp.com link (or a bare code).
func inviteCode(link, code string) (string, error) {
	value := strings.TrimSpace(code)
	if value == "" {
		value = strings.TrimSpace(link)
		if strings.Contains(value, "/") {
			raw := value
			if !strings.Contains(raw, "://") {
				raw = "https://" + raw
			}
			u, err := url.Parse(raw)
			if err != nil || !strings.EqualFold(strings.TrimPrefix(u.Hostname(), "www."), "chat.whatsapp.com") {
				return "", badRequest("not a chat.whatsapp.com invite link")
			}
			value = strings.Trim(u.Path, "/")
			if strings.HasPrefix(value, "invite/") {
				value = strings.TrimPrefix(value, "invite/")
			}
		}
	}
	if value == "" || strings.ContainsAny(value, "/?#& ") || len(value) > 64 {
		return "", badRequest("invalid invite code")
	}
	return value, nil
}

// joinGroup {link | code, preview?} -> {jid} or {group}
func (s *Service) handleJoinGroup(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Link    string `json:"link,omitempty"`
		Code    string `json:"code,omitempty"`
		Preview bool   `json:"preview,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	code, err := inviteCode(p.Link, p.Code)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if p.Preview {
		info, err := cli.GetGroupInfoFromLink(ctx, code)
		if err != nil {
			return nil, ctxErr(ctx, err)
		}
		return map[string]any{"group": groupJSON(info)}, nil
	}
	jid, err := cli.JoinGroupWithLink(ctx, code)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]string{"jid": wajson.JID(jid)}, nil
}

// leaveGroup {jid}
func (s *Service) handleLeaveGroup(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID string `json:"jid"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseGroup(p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if err := cli.LeaveGroup(ctx, jid); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}

// GroupRequestJSON is one pending join request.
type GroupRequestJSON struct {
	JID         string `json:"jid"`
	LID         string `json:"lid,omitempty"`
	Phone       string `json:"phone,omitempty"`
	RequestedAt int64  `json:"requestedAt"`
}

// groupRequests {jid, action?: list | approve | reject, participants?}
func (s *Service) handleGroupRequests(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID          string   `json:"jid"`
		Action       string   `json:"action,omitempty"`
		Participants []string `json:"participants,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseGroup(p.JID)
	if err != nil {
		return nil, err
	}
	var action whatsmeow.ParticipantRequestChange
	switch p.Action {
	case "", "list":
	case "approve":
		action = whatsmeow.ParticipantChangeApprove
	case "reject":
		action = whatsmeow.ParticipantChangeReject
	default:
		return nil, badRequest("action must be list, approve or reject")
	}
	var members []types.JID
	if action != "" {
		if len(p.Participants) == 0 {
			return nil, badRequest("participants is empty")
		}
		if members, err = parseUsers(p.Participants); err != nil {
			return nil, err
		}
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if action == "" {
		reqs, err := cli.GetGroupRequestParticipants(ctx, jid)
		if err != nil {
			return nil, ctxErr(ctx, err)
		}
		out := make([]GroupRequestJSON, 0, len(reqs))
		for _, r := range reqs {
			person := wajson.NewPerson(r.JID, types.EmptyJID)
			out = append(out, GroupRequestJSON{JID: person.JID, LID: person.LID, Phone: person.Phone, RequestedAt: unixMs(r.RequestedAt)})
		}
		return map[string]any{"requests": out}, nil
	}
	res, err := cli.UpdateGroupRequestParticipants(ctx, jid, members, action)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"participants": participantsJSON(res)}, nil
}

// SubGroupJSON is one group of a community.
type SubGroupJSON struct {
	JID               string `json:"jid"`
	Name              string `json:"name"`
	IsDefaultSubGroup bool   `json:"isDefaultSubGroup,omitempty"`
}

// getCommunityGroups {jid} -> {groups}
func (s *Service) handleGetCommunityGroups(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID string `json:"jid"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseGroup(p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	subs, err := cli.GetSubGroups(ctx, jid)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	out := make([]SubGroupJSON, 0, len(subs))
	for _, g := range subs {
		if g != nil {
			out = append(out, SubGroupJSON{JID: wajson.JID(g.JID), Name: g.Name, IsDefaultSubGroup: g.IsDefaultSubGroup})
		}
	}
	return map[string]any{"groups": out}, nil
}

// newsletterList {} -> {newsletters}
func (s *Service) handleNewsletterList(ctx context.Context, params json.RawMessage) (any, error) {
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	list, err := cli.GetSubscribedNewsletters(ctx)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	out := make([]NewsletterJSON, 0, len(list))
	for _, n := range list {
		if n != nil {
			out = append(out, newsletterJSON(n))
		}
	}
	return map[string]any{"newsletters": out}, nil
}

// newsletterInfo {jid} or {inviteCode} -> {newsletter}
func (s *Service) handleNewsletterInfo(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID        string `json:"jid,omitempty"`
		InviteCode string `json:"inviteCode,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	var jid types.JID
	if p.InviteCode == "" {
		var err error
		if jid, err = parseNewsletter(p.JID); err != nil {
			return nil, err
		}
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	var meta *types.NewsletterMetadata
	if p.InviteCode != "" {
		code := strings.TrimSpace(p.InviteCode)
		if i := strings.LastIndex(code, "/channel/"); i >= 0 {
			code = code[i+len("/channel/"):]
		}
		meta, err = cli.GetNewsletterInfoWithInvite(ctx, code)
	} else {
		meta, err = cli.GetNewsletterInfo(ctx, jid)
	}
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	if meta == nil {
		return nil, badRequest("channel not found")
	}
	return map[string]any{"newsletter": newsletterJSON(meta)}, nil
}

// newsletterFollow {jid, follow? (default true), mute?}
func (s *Service) handleNewsletterFollow(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID    string `json:"jid"`
		Follow *bool  `json:"follow,omitempty"`
		Mute   *bool  `json:"mute,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseNewsletter(p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	follow := p.Follow == nil || *p.Follow
	if p.Follow != nil || p.Mute == nil {
		if follow {
			err = cli.FollowNewsletter(ctx, jid)
		} else {
			err = cli.UnfollowNewsletter(ctx, jid)
		}
		if err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	if p.Mute != nil && follow {
		if err := cli.NewsletterToggleMute(ctx, jid, *p.Mute); err != nil {
			return nil, ctxErr(ctx, err)
		}
	}
	return empty, nil
}

// newsletterMessages {jid, count? (<= 100), before? (serverId)} -> {messages}
func (s *Service) handleNewsletterMessages(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID    string `json:"jid"`
		Count  int    `json:"count,omitempty"`
		Before int    `json:"before,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseNewsletter(p.JID)
	if err != nil {
		return nil, err
	}
	if p.Count <= 0 {
		p.Count = 50
	}
	if p.Count > 100 || p.Before < 0 {
		return nil, badRequest("count must be 1 to 100")
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	list, err := cli.GetNewsletterMessages(ctx, jid, &whatsmeow.GetNewsletterMessagesParams{
		Count:  p.Count,
		Before: types.MessageServerID(p.Before),
	})
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	out := make([]wajson.Message, 0, len(list))
	for _, nm := range list {
		if nm != nil {
			out = append(out, newsletterMessageJSON(jid, nm))
		}
	}
	return map[string]any{"messages": out}, nil
}

// newsletterMarkViewed {jid, serverIds}
func (s *Service) handleNewsletterMarkViewed(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID       string `json:"jid"`
		ServerIDs []int  `json:"serverIds"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseNewsletter(p.JID)
	if err != nil {
		return nil, err
	}
	if len(p.ServerIDs) == 0 || len(p.ServerIDs) > 100 {
		return nil, badRequest("serverIds must have 1 to 100 entries")
	}
	ids := make([]types.MessageServerID, 0, len(p.ServerIDs))
	for _, id := range p.ServerIDs {
		ids = append(ids, types.MessageServerID(id))
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if err := cli.NewsletterMarkViewed(ctx, jid, ids); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}
