package recv

// XMA cards (shared post, reel, story, profile, link). Logic from igconv
// xma.go (wrapXMA, wrapLinkPreview, fetchXMA target detection).

import (
	"cmp"
	"math/big"
	"net/url"
	"path"
	"regexp"
	"strings"

	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

func (c converter) xmaContent(out *igjson.Message, msg *slidetypes.Message, content *slidetypes.MessageContentXMA, ref func(int, string) igjson.AttachmentRef) {
	xma := content.XMA
	// Text with a link preview: the user typed the text (igconv: XMATextBody
	// set and no fetchable target).
	if content.XMATextBody != "" && (xma == nil || xma.TargetID == "") {
		out.Kind = igjson.KindText
		out.Text = content.XMATextBody
		if xma != nil {
			out.Share = buildShare(xma, ref(0, SourceShare))
			if out.Share.Type == "unknown" {
				out.Share.Type = "link"
			}
		}
		return
	}
	if xma == nil {
		out.Kind = igjson.KindUnknown
		out.UnsupportedType = msg.Content.TypeName
		return
	}
	out.Kind = igjson.KindShare
	out.Text = content.XMATextBody
	out.Share = buildShare(xma, ref(0, SourceShare))
}

var mediaShortcodeRegex = regexp.MustCompile(`/(?:reels?|p|tv)/([a-zA-Z0-9_-]+)/?`)

// shareTarget is what a share URL points at.
type shareTarget struct {
	Type      string // post | reel | story | profile | link | unknown
	URL       string // unwrapped
	MediaID   string
	Shortcode string
	ReelIDs   []string
	// CarouselID: carousel_share_child_media_id (one item of a carousel).
	CarouselID string
}

var reservedProfilePaths = map[string]bool{
	"p": true, "reel": true, "reels": true, "tv": true, "stories": true, "explore": true,
	"direct": true, "accounts": true, "about": true, "legal": true, "s": true,
}

func isNumeric(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// classifyTarget reads a share target the way igconv fetchXMA does: a story
// is /stories/<user>/<media id>?reel_id=…, a post / reel has a numeric target
// id and a /p/ or /reel/ shortcode.
func classifyTarget(rawURL, targetID string) shareTarget {
	t := shareTarget{Type: "unknown", URL: unwrapLink(rawURL)}
	if isNumeric(targetID) {
		t.MediaID = targetID
	}
	u, err := url.Parse(t.URL)
	if err != nil || t.URL == "" {
		if t.MediaID != "" {
			t.Type = "post"
		}
		return t
	}
	host := strings.ToLower(strings.TrimPrefix(u.Host, "www."))
	isIG := host == "instagram.com" || host == "m.instagram.com" || (host == "" && strings.HasPrefix(u.Path, "/"))
	if !isIG {
		if u.Host != "" {
			t.Type = "link"
		}
		return t
	}
	segments := strings.FieldsFunc(u.Path, func(r rune) bool { return r == '/' })
	t.CarouselID = u.Query().Get("carousel_share_child_media_id")
	switch {
	case strings.HasPrefix(u.Path, "/stories/") && isNumeric(path.Base(u.Path)):
		t.Type = "story"
		t.MediaID = path.Base(u.Path)
		if reel := u.Query().Get("reel_id"); reel != "" {
			t.ReelIDs = []string{reel}
		}
	case len(segments) > 0 && (segments[0] == "reel" || segments[0] == "reels" || segments[0] == "tv"):
		t.Type = "reel"
	case len(segments) > 0 && segments[0] == "p":
		t.Type = "post"
	case len(segments) == 1 && !reservedProfilePaths[segments[0]]:
		t.Type = "profile"
	case t.MediaID != "":
		t.Type = "post"
	default:
		t.Type = "link"
	}
	if m := mediaShortcodeRegex.FindStringSubmatch(u.Path); len(m) > 1 {
		t.Shortcode = m[1]
	}
	if t.MediaID == "" && t.Shortcode != "" {
		t.MediaID = shortcodeToMediaID(t.Shortcode)
	}
	return t
}

const shortcodeAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

// shortcodeToMediaID decodes a post / reel shortcode (base64 of the media
// id). Longer private shortcodes carry the id in their first 11 characters.
func shortcodeToMediaID(code string) string {
	if len(code) > 11 {
		code = code[:11]
	}
	n := new(big.Int)
	base := big.NewInt(64)
	for _, r := range code {
		idx := strings.IndexRune(shortcodeAlphabet, r)
		if idx < 0 {
			return ""
		}
		n.Mul(n, base)
		n.Add(n, big.NewInt(int64(idx)))
	}
	if n.Sign() == 0 {
		return ""
	}
	return n.String()
}

func xmaString(v any) string {
	s, _ := v.(string)
	return s
}

func buildShare(xma *slidetypes.XMAContent, ref igjson.AttachmentRef) *igjson.Share {
	target := classifyTarget(xma.TargetURL, xma.TargetID)
	share := &igjson.Share{
		Type:           target.Type,
		Title:          cmp.Or(xma.TitleText, xma.XMATitle),
		Subtitle:       xma.SubtitleText,
		Caption:        xma.CaptionBodyText,
		HeaderTitle:    cmp.Or(xma.HeaderTitleText, xmaString(xma.XMAHeaderTitle)),
		HeaderSubtitle: xma.HeaderSubtitleText,
		Eyebrow:        xma.EyebrowText,
		TargetURL:      target.URL,
		TargetID:       xma.TargetID,
	}
	if xma.HeaderIcon != nil {
		share.HeaderIconURL = xma.HeaderIcon.URL
	}
	if img := cmp.Or(xma.PreviewImage, xma.XMAPreviewImage); img != nil && img.URL != "" {
		if img.PreviewImageDecorationType == "REEL" && (share.Type == "post" || share.Type == "unknown") {
			share.Type = "reel"
		}
		ref.MediaID = target.MediaID
		ref.Shortcode = target.Shortcode
		ref.ReelIDs = target.ReelIDs
		share.Preview = &igjson.Attachment{
			Kind: igjson.KindImage, Ref: ref, URL: img.URL, FallbackURL: img.FallbackURL,
			Mime: guessImageMime(img.URL, "image/jpeg"), Width: img.Width, Height: img.Height,
			URLExpiresAt: urlExpiry(img.URL),
		}
	}
	for _, cta := range xma.CTAButtons {
		if cta == nil || cta.Title == "" {
			continue
		}
		share.Buttons = append(share.Buttons, igjson.ShareButton{Title: cta.Title, URL: unwrapLink(cta.ActionURL), Type: cta.CTAType})
	}
	// Deleted or private items come as a card with a title only
	// ("This story is unavailable") and no target.
	if xma.TargetURL == "" && share.Preview == nil && len(share.Buttons) == 0 {
		share.Unavailable = true
	}
	return share
}
