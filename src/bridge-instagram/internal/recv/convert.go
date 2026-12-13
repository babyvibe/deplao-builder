package recv

// Message conversion: slidetypes.Message -> igjson.Message. Ported from
// mautrix-meta pkg/msgconv/igconv (from-instagram.go, xma.go; AGPL-3.0, see
// LICENSE) without the Matrix parts: media stays on Instagram's CDN and Node
// downloads it with downloadMedia.

import (
	"cmp"
	"net/url"
	"strconv"
	"strings"

	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/table"
	"go.mau.fi/util/jsontime"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// Attachment ref sources. "reel" is added by fetchReel: media resolved from a
// shared post / reel / story (refresh with FetchMedia / FetchReel).
const (
	SourceMessage = "message"
	SourceShare   = "share"
	SourceRaven   = "raven"
	SourceReply   = "reply"
	SourceReel    = "reel"
)

// converter holds what a conversion needs besides the message.
type converter struct {
	// self is the own FB id (sender id of own messages); "" = unknown.
	self string
	// threadID is the thread key (Deplao threadId) the caller resolved;
	// "" falls back to the message's own chat id (thread_fbid).
	threadID string
}

func msOf(t jsontime.UnixMilliString) int64 {
	if t.Time.IsZero() || t.Time.Unix() <= 0 {
		return 0
	}
	return t.UnixMilli()
}

func fbidString(id int64) string {
	if id == 0 {
		return ""
	}
	return strconv.FormatInt(id, 10)
}

// MessageID is the id used in deltas, reactions and sends ("mid.$…").
func messageID(msg *slidetypes.Message) string {
	return cmp.Or(msg.ID, msg.MessageID)
}

// message converts one message. nil in, nil out.
func (c converter) message(msg *slidetypes.Message) *igjson.Message {
	return c.convert(msg, true)
}

func (c converter) convert(msg *slidetypes.Message, withReply bool) *igjson.Message {
	if msg == nil {
		return nil
	}
	out := &igjson.Message{
		ID:            messageID(msg),
		ThreadID:      cmp.Or(c.threadID, msg.ThreadFBID),
		SenderID:      fbidString(msg.SenderFBID),
		Timestamp:     msOf(msg.TimestampMS),
		OTID:          msg.OfflineThreadingID,
		IsForwarded:   msg.IGDIsForwarded,
		IsPinned:      msg.IsPinned,
		IsAI:          msg.IsAIGenerated,
		ExpiresAt:     msOf(msg.ExpirationTimestampMS),
		ViewExpiresAt: msOf(msg.ViewExpirationTimestampMS),
	}
	out.IsSelf = c.self != "" && out.SenderID == c.self
	if msg.Sender != nil {
		out.Sender = senderParticipant(msg.Sender, out.SenderID)
		out.SenderIGID = out.Sender.IGID
		out.SenderName = cmp.Or(out.Sender.FullName, out.Sender.Username)
		out.Sender.IsSelf = out.IsSelf
	}
	if n := len(msg.SlideEditHistory); n > 0 {
		out.EditCount = n
		out.EditedAt = msOf(msg.SlideEditHistory[n-1].TimestampMS)
	}
	out.Mentions = convertMentions(msg.Mentions)
	for _, r := range msg.Reactions {
		if r == nil || r.Reaction == "" {
			continue
		}
		out.Reactions = append(out.Reactions, igjson.Reaction{
			SenderID:   fbidString(r.SenderFBID),
			Emoji:      r.Reaction,
			Timestamp:  msOf(r.ReactionTimestampMS),
			ReactionID: r.LogMessageID,
		})
	}
	if msg.RepliedToMessageID != "" {
		out.ReplyTo = &igjson.ReplyRef{MessageID: msg.RepliedToMessageID}
		if withReply && msg.RepliedToMessage != nil {
			replied := c.convert(msg.RepliedToMessage, false)
			out.ReplyTo.SenderID = replied.SenderID
			out.ReplyTo.Text = replied.Text
			out.ReplyTo.Kind = replied.Kind
		}
	}
	c.content(out, msg)
	return out
}

func senderParticipant(s *slidetypes.MessageSender, fbid string) *igjson.Participant {
	u := s.UserDict
	if fbid == "" {
		fbid = fbidString(u.InteropMessagingUserFBID)
	}
	return &igjson.Participant{
		ID:         fbid,
		IGID:       cmp.Or(s.IGID, u.ID, u.PK),
		Username:   u.Username,
		FullName:   cmp.Or(u.FullName, s.Name),
		AvatarURL:  u.ProfilePicURL,
		IsVerified: u.IsVerified,
	}
}

func convertMentions(list slidetypes.MentionList) []igjson.Mention {
	var out []igjson.Mention
	for _, m := range list {
		if m == nil || m.Length <= 0 {
			continue
		}
		typ := "person"
		switch m.ProfileRangeType {
		case slidetypes.ProfileRangeTypeProfile, "":
		case slidetypes.ProfileRangeTypeThread, slidetypes.ProfileRangeTypeThreadActive:
			typ = "thread"
		case slidetypes.ProfileRangeTypeSilent:
			typ = "silent"
		default:
			typ = strings.ToLower(string(m.ProfileRangeType))
		}
		out = append(out, igjson.Mention{UserID: fbidString(m.UserFBID), Offset: m.Offset, Length: m.Length, Type: typ})
	}
	return out
}

// content fills Kind, Text, Attachments, Share, Raven, Admin.
func (c converter) content(out *igjson.Message, msg *slidetypes.Message) {
	ref := func(index int, source string) igjson.AttachmentRef {
		return igjson.AttachmentRef{ThreadID: out.ThreadID, MessageID: out.ID, Index: index, Source: source, Timestamp: out.Timestamp}
	}
	switch content := msg.Content.Content.(type) {
	case *slidetypes.MessageContentText:
		out.Kind = igjson.KindText
		out.Text = cmp.Or(content.TextBody, msg.TextBody)
	case *slidetypes.MessageContentAdminText:
		out.Kind = igjson.KindAdmin
		out.Admin = adminText(content, msg.IGDSnippet)
		out.Text = out.Admin.Text
	case *slidetypes.MessageContentImage:
		out.Attachments = mediaList(content.Attachments, igjson.KindImage, ref)
		out.Kind = albumOr(igjson.KindImage, out.Attachments)
	case *slidetypes.MessageContentVideo:
		out.Attachments = mediaList(content.Videos, igjson.KindVideo, ref)
		out.Kind = albumOr(igjson.KindVideo, out.Attachments)
	case *slidetypes.MessageContentMultiMedia:
		out.Attachments = mediaList(content.Attachments, "", ref)
		out.Kind = igjson.KindAlbum
		if len(out.Attachments) == 1 {
			out.Kind = out.Attachments[0].Kind
		}
	case *slidetypes.MessageContentAudio:
		out.Kind = igjson.KindAudio
		for i, att := range content.AudioAttachments {
			if att == nil {
				continue
			}
			a := audioAttachment(att, ref(i, SourceMessage))
			if a.Kind == igjson.KindVoice {
				out.Kind = igjson.KindVoice
			}
			out.Attachments = append(out.Attachments, a)
		}
	case *slidetypes.MessageContentAnimatedMedia:
		out.Kind = igjson.KindGIF
		for i, att := range content.AnimatedMedia {
			if att == nil {
				continue
			}
			a := animatedAttachment(att, ref(i, SourceMessage))
			if a.Kind == igjson.KindSticker {
				out.Kind = igjson.KindSticker
				out.Text = cmp.Or(out.Text, att.AltText)
			}
			out.Attachments = append(out.Attachments, a)
		}
	case *slidetypes.MessageContentRavenImage:
		out.Kind = igjson.KindRavenImage
		out.Raven = ravenOf(content.ViewMode, content.Attachment, igjson.KindImage, ref(0, SourceRaven))
	case *slidetypes.MessageContentRavenVideo:
		out.Kind = igjson.KindRavenVideo
		out.Raven = ravenOf(content.ViewMode, content.Attachment, igjson.KindVideo, ref(0, SourceRaven))
	case *slidetypes.MessageContentSticker:
		out.Kind = igjson.KindSticker
		out.Text = content.AltText
		if content.PreviewURL != "" {
			out.Attachments = []igjson.Attachment{{
				Kind: igjson.KindSticker, Ref: ref(0, SourceMessage), URL: content.PreviewURL,
				Mime: guessImageMime(content.PreviewURL, "image/webp"), Width: content.PreviewWidth,
				Height: content.PreviewHeight, AltText: content.AltText, URLExpiresAt: urlExpiry(content.PreviewURL),
			}}
		}
	case *slidetypes.MessageContentMusicSticker:
		out.Kind = igjson.KindMusicSticker
		track := content.AudioTrack
		out.Text = strings.TrimSpace(strings.Trim(track.Title+" - "+track.DisplayArtist, " -"))
		if track.Web30SPreviewDownloadURL != "" {
			r := ref(0, SourceMessage)
			r.AttachmentID = content.MediaContentFBID
			out.Attachments = []igjson.Attachment{{
				Kind: igjson.KindAudio, Ref: r, URL: track.Web30SPreviewDownloadURL, Mime: "audio/mp4",
				PreviewURL: content.PreviewURL, AltText: out.Text, URLExpiresAt: urlExpiry(track.Web30SPreviewDownloadURL),
			}}
		}
		if link := unwrapLink(content.AttributionLink); link != "" {
			out.Share = &igjson.Share{Type: "link", Title: track.Title, Subtitle: track.DisplayArtist, TargetURL: link}
		}
	case *slidetypes.MessageContentXMA:
		c.xmaContent(out, msg, content, ref)
	case *slidetypes.MessageContentAIRichResponse:
		out.Kind = igjson.KindAI
		out.IsAI = true
		out.Text = content.UnifiedResponse
	case *slidetypes.MessageContentAISearchResponse:
		out.Kind = igjson.KindAI
		out.IsAI = true
		out.Text = content.MessageTextBody
		for _, src := range content.SearchSources {
			if src.SourceURL != "" {
				out.Text += "\n" + cmp.Or(src.SourceTitle, src.SourceURL) + ": " + unwrapLink(src.SourceURL)
			}
		}
	default:
		out.Kind = igjson.KindUnknown
		out.UnsupportedType = cmp.Or(msg.Content.TypeName, msg.ContentType, "unknown")
		out.Text = msg.TextBody
	}
	if out.Kind == "" {
		out.Kind = igjson.KindUnknown
	}
	// A media message whose attachments all lack a URL cannot be shown.
	if (out.Kind == igjson.KindImage || out.Kind == igjson.KindVideo || out.Kind == igjson.KindAlbum) && len(out.Attachments) == 0 {
		out.Kind = igjson.KindUnknown
		out.UnsupportedType = msg.Content.TypeName
	}
}

func albumOr(kind string, atts []igjson.Attachment) string {
	if len(atts) > 1 {
		return igjson.KindAlbum
	}
	return kind
}

func adminText(content *slidetypes.MessageContentAdminText, snippet string) *igjson.AdminText {
	out := &igjson.AdminText{IsReactionLog: content.IsReactionActionLog}
	var buf strings.Builder
	for _, f := range content.TextFragments {
		buf.WriteString(f.Plaintext)
		if f.LinkFragment != nil && strings.HasPrefix(f.LinkFragment.URI, "http") {
			out.Links = append(out.Links, unwrapLink(f.LinkFragment.URI))
		}
	}
	out.Text = buf.String()
	if out.Text == "" {
		out.Text = snippet
	}
	return out
}

func isVideoAttachment(att *slidetypes.Attachment) bool {
	switch table.AttachmentType(att.AttachmentType) {
	case table.AttachmentTypeVideo, table.AttachmentTypeEphemeralVideo:
		return true
	case table.AttachmentTypeImage, table.AttachmentTypeEphemeralImage:
		return false
	}
	return att.DashManifest != "" || strings.Contains(strings.ToLower(att.Typename), "video")
}

// mediaList converts image / video attachments. kind "" picks per item.
func mediaList(list []*slidetypes.Attachment, kind string, ref func(int, string) igjson.AttachmentRef) []igjson.Attachment {
	var out []igjson.Attachment
	for i, att := range list {
		if att == nil {
			continue
		}
		k := kind
		if k == "" {
			k = igjson.KindImage
			if isVideoAttachment(att) {
				k = igjson.KindVideo
			}
		}
		if a, ok := mediaAttachment(att, k, ref(i, SourceMessage)); ok {
			out = append(out, a)
		}
	}
	return out
}

func mediaAttachment(att *slidetypes.Attachment, kind string, ref igjson.AttachmentRef) (igjson.Attachment, bool) {
	link := cmp.Or(att.AttachmentCDNURL, att.PreviewCDNURL)
	ref.AttachmentID = att.AttachmentFBID
	out := igjson.Attachment{
		Kind: kind, Ref: ref, URL: link, FallbackURL: att.AttachmentCDNFallbackURL,
		Width: att.PreviewWidth, Height: att.PreviewHeight, URLExpiresAt: urlExpiry(link),
	}
	if att.PreviewCDNURL != "" && att.PreviewCDNURL != link {
		out.PreviewURL = att.PreviewCDNURL
	}
	if kind == igjson.KindVideo {
		out.Mime = "video/mp4"
	} else {
		out.Mime = guessImageMime(link, "image/jpeg")
	}
	return out, link != ""
}

func audioAttachment(att *slidetypes.AudioAttachment, ref igjson.AttachmentRef) igjson.Attachment {
	ref.AttachmentID = att.AttachmentFBID
	out := igjson.Attachment{
		Kind: igjson.KindAudio, Ref: ref, URL: att.AttachmentCDNURL, Mime: "audio/mp4",
		DurationMs: att.PlayableDurationMS, URLExpiresAt: urlExpiry(att.AttachmentCDNURL),
		Waveform: waveform(att.WaveformData),
	}
	// Instagram audio messages are recorded voice notes; the waveform marks them.
	if len(out.Waveform) > 0 {
		out.Kind = igjson.KindVoice
	}
	return out
}

// waveform turns the raw samples (numbers or numeric strings) into 0..1.
func waveform(raw []any) []float64 {
	if len(raw) == 0 {
		return nil
	}
	out := make([]float64, 0, len(raw))
	peak := 0.0
	for _, v := range raw {
		var f float64
		switch n := v.(type) {
		case float64:
			f = n
		case int:
			f = float64(n)
		case int64:
			f = float64(n)
		case string:
			f, _ = strconv.ParseFloat(n, 64)
		}
		if f < 0 {
			f = -f
		}
		peak = max(peak, f)
		out = append(out, f)
	}
	if peak > 1 {
		for i := range out {
			out[i] /= peak
		}
	}
	for i := range out {
		out[i] = float64(int(out[i]*1000+0.5)) / 1000
	}
	return out
}

func animatedAttachment(att *slidetypes.AnimatedAttachment, ref igjson.AttachmentRef) igjson.Attachment {
	out := igjson.Attachment{Ref: ref, Width: att.PreviewWidth, Height: att.PreviewHeight, AltText: att.AltText}
	switch {
	case att.AttachmentWebpURL != "" && (att.IsSticker || att.AttachmentMP4URL == ""):
		out.Kind, out.URL, out.Mime = igjson.KindSticker, att.AttachmentWebpURL, "image/webp"
	case att.AttachmentMP4URL != "":
		out.Kind, out.URL, out.Mime = igjson.KindGIF, att.AttachmentMP4URL, "video/mp4"
	default:
		out.Kind, out.URL, out.Mime = igjson.KindGIF, att.PreviewCDNURL, guessImageMime(att.PreviewCDNURL, "image/gif")
	}
	if att.PreviewCDNURL != "" && att.PreviewCDNURL != out.URL {
		out.PreviewURL = att.PreviewCDNURL
	}
	out.URLExpiresAt = urlExpiry(out.URL)
	return out
}

func ravenOf(mode slidetypes.RavenViewMode, att *slidetypes.Attachment, kind string, ref igjson.AttachmentRef) *igjson.Raven {
	out := &igjson.Raven{ViewMode: "keep_in_chat"}
	switch mode {
	case slidetypes.RavenViewModeViewOnce:
		out.ViewMode = "view_once"
	case slidetypes.RavenViewModeViewTwice:
		out.ViewMode = "view_twice"
	}
	if att != nil {
		if a, ok := mediaAttachment(att, kind, ref); ok {
			out.Attachment = &a
		}
	}
	// No media = already viewed (or expired) on Instagram.
	// Node compares viewExpiresAt with the clock for the time limit.
	out.Expired = out.Attachment == nil && mode != slidetypes.RavenViewModeKeepInChat
	return out
}

// urlExpiry reads the CDN signature expiry (oe=, hex unix seconds) as ms.
func urlExpiry(raw string) int64 {
	if raw == "" {
		return 0
	}
	u, err := url.Parse(raw)
	if err != nil {
		return 0
	}
	sec, _ := strconv.ParseInt(u.Query().Get("oe"), 16, 64)
	if sec <= 0 {
		return 0
	}
	return sec * 1000
}

func guessImageMime(raw, fallback string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return fallback
	}
	p := strings.ToLower(u.Path)
	switch {
	case strings.HasSuffix(p, ".png"):
		return "image/png"
	case strings.HasSuffix(p, ".webp"):
		return "image/webp"
	case strings.HasSuffix(p, ".gif"):
		return "image/gif"
	case strings.HasSuffix(p, ".jpg"), strings.HasSuffix(p, ".jpeg"):
		return "image/jpeg"
	case strings.HasSuffix(p, ".mp4"):
		return "video/mp4"
	}
	return fallback
}

// unwrapLink resolves Meta's link shims (l.facebook.com, l.instagram.com).
func unwrapLink(raw string) string {
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	switch strings.ToLower(u.Host) {
	case "l.facebook.com", "lm.facebook.com", "l.instagram.com":
		if real := u.Query().Get("u"); real != "" {
			if parsed, err := url.Parse(real); err == nil && parsed.Host != "" {
				return parsed.String()
			}
		}
	}
	return raw
}
