package send

import (
	"context"
	"encoding/json"
	"strings"

	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// blocklistJIDs lists the blocked users (phone JID when known, else LID).
func blocklistJIDs(bl *types.Blocklist) []string {
	out := []string{}
	if bl == nil {
		return out
	}
	for _, item := range bl.Items {
		j := item.PN
		if j.IsEmpty() {
			j = item.LID
		}
		if !j.IsEmpty() {
			out = append(out, wajson.JID(j))
		}
	}
	return out
}

// getBlocklist {} -> {jids}
func (s *Service) handleGetBlocklist(ctx context.Context, params json.RawMessage) (any, error) {
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	bl, err := cli.GetBlocklist(ctx, "")
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"jids": blocklistJIDs(bl)}, nil
}

// blockUser {jid, block} -> {jids}
func (s *Service) handleBlockUser(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID   string `json:"jid"`
		Block bool   `json:"block"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseUser(p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	action := events.BlocklistChangeActionUnblock
	if p.Block {
		action = events.BlocklistChangeActionBlock
	}
	bl, err := cli.UpdateBlocklist(ctx, jid, action, "")
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"jids": blocklistJIDs(bl)}, nil
}

// getPrivacy {refresh?} -> {settings}
func (s *Service) handleGetPrivacy(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Refresh bool `json:"refresh,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	ps, err := cli.TryFetchPrivacySettings(ctx, p.Refresh)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"settings": privacyJSON(*ps)}, nil
}

type privacyRule struct {
	name    types.PrivacySettingType
	allowed []types.PrivacySetting
}

var everyoneContacts = []types.PrivacySetting{
	types.PrivacySettingAll, types.PrivacySettingContacts, types.PrivacySettingContactBlacklist, types.PrivacySettingNone,
}

// privacyRules maps the contract setting names to WhatsApp categories and
// their valid values.
var privacyRules = map[string]privacyRule{
	"groupAdd":     {types.PrivacySettingTypeGroupAdd, everyoneContacts},
	"lastSeen":     {types.PrivacySettingTypeLastSeen, everyoneContacts},
	"status":       {types.PrivacySettingTypeStatus, everyoneContacts},
	"profile":      {types.PrivacySettingTypeProfile, everyoneContacts},
	"readReceipts": {types.PrivacySettingTypeReadReceipts, []types.PrivacySetting{types.PrivacySettingAll, types.PrivacySettingNone}},
	"online":       {types.PrivacySettingTypeOnline, []types.PrivacySetting{types.PrivacySettingAll, types.PrivacySettingMatchLastSeen}},
	"callAdd":      {types.PrivacySettingTypeCallAdd, []types.PrivacySetting{types.PrivacySettingAll, types.PrivacySettingKnown}},
	"messages":     {types.PrivacySettingTypeMessages, []types.PrivacySetting{types.PrivacySettingAll, types.PrivacySettingContacts}},
	"defense":      {types.PrivacySettingTypeDefense, []types.PrivacySetting{types.PrivacySettingOnStandard, types.PrivacySettingOff}},
	"stickers":     {types.PrivacySettingTypeStickers, []types.PrivacySetting{types.PrivacySettingContacts, types.PrivacySettingContactAllowlist, types.PrivacySettingNone}},
}

// checkPrivacy validates a setPrivacy request.
func checkPrivacy(setting, value string) (privacyRule, types.PrivacySetting, error) {
	rule, ok := privacyRules[setting]
	if !ok {
		return rule, "", badRequest("unknown privacy setting %q", setting)
	}
	v := types.PrivacySetting(strings.TrimSpace(value))
	for _, a := range rule.allowed {
		if a == v {
			return rule, v, nil
		}
	}
	return rule, "", badRequest("invalid value %q for %s", value, setting)
}

// setPrivacy {setting, value} -> {settings}
func (s *Service) handleSetPrivacy(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Setting string `json:"setting"`
		Value   string `json:"value"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	rule, value, err := checkPrivacy(p.Setting, p.Value)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	ps, err := cli.SetPrivacySetting(ctx, rule.name, value)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	// The library cache does not track these three categories.
	switch rule.name {
	case types.PrivacySettingTypeMessages:
		ps.Messages = value
	case types.PrivacySettingTypeDefense:
		ps.Defense = value
	case types.PrivacySettingTypeStickers:
		ps.Stickers = value
	}
	return map[string]any{"settings": privacyJSON(ps)}, nil
}

// rejectCall {from, callId}
func (s *Service) handleRejectCall(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		From   string `json:"from"`
		CallID string `json:"callId"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	from, err := parseUser(p.From)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(p.CallID) == "" {
		return nil, badRequest("callId is empty")
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if err := cli.RejectCall(ctx, from, p.CallID); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}
