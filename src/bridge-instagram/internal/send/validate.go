package send

import (
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/babyvibe/deplao-builder/bridge-core/files"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/util/ptr"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
)

// Media kinds accepted by sendMedia.
const (
	KindImage   = "image"
	KindVideo   = "video"
	KindGIF     = "gif"
	KindAudio   = "audio"
	KindSticker = "sticker"
	KindVoice   = "voice"
)

// Mime lists, kept equal to app.Limits (hello).
var (
	imageMimes   = []string{"image/jpeg", "image/png", "image/gif", "image/webp"}
	videoMimes   = []string{"video/mp4", "video/quicktime", "video/webm", "video/ogg"}
	audioMimes   = []string{"audio/mpeg", "audio/mp4", "audio/wav"}
	voiceMimes   = []string{"audio/mp4"}
	stickerMimes = []string{"image/png", "image/webp"}
)

// extMimes covers the extensions Go's mime table misses on some systems.
var extMimes = map[string]string{
	".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
	".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg",
	".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/mp4", ".wav": "audio/wav",
}

func badRequest(format string, args ...any) error {
	return rpc.Errorf(rpc.CodeBadRequest, format, args...)
}

// isDigits reports a non-empty string of ASCII digits (Instagram ids).
func isDigits(s string) bool {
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

// checkID validates a numeric id parameter.
func checkID(field, value string) error {
	if value == "" {
		return badRequest("%s is required", field)
	}
	if !isDigits(value) {
		return badRequest("%s must be a numeric id", field)
	}
	return nil
}

// parseID parses a numeric id that must fit int64 (thread keys, user FB ids).
func parseID(field, value string) (int64, error) {
	if err := checkID(field, value); err != nil {
		return 0, err
	}
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n <= 0 {
		return 0, badRequest("%s is out of range", field)
	}
	return n, nil
}

func checkMessageID(value string) error {
	if strings.TrimSpace(value) == "" {
		return badRequest("messageId is required")
	}
	return nil
}

// checkText enforces the Instagram text limit (characters, not bytes).
func checkText(text string) error {
	if strings.TrimSpace(text) == "" {
		return badRequest("text is empty")
	}
	if !utf8.ValidString(text) {
		return badRequest("text is not valid UTF-8")
	}
	if n := utf8.RuneCountInString(text); n > app.MaxTextLength {
		return badRequest("text is %d characters, Instagram allows at most %d", n, app.MaxTextLength)
	}
	return nil
}

// resolveOTID returns the caller's offline threading id or a new one, so
// Node can match the echo of the message.
func resolveOTID(given string, gen func() int64) (string, error) {
	if given == "" {
		return strconv.FormatInt(gen(), 10), nil
	}
	n, err := strconv.ParseInt(given, 10, 64)
	if err != nil || n <= 0 {
		return "", badRequest("otid must be a positive number")
	}
	return given, nil
}

// MentionParam is one mention of sendText (offset / length in UTF-16 units,
// as Instagram counts them). Type "thread" is @everyone.
type MentionParam struct {
	UserID string `json:"userId"`
	Offset int    `json:"offset"`
	Length int    `json:"length"`
	Type   string `json:"type,omitempty"`
}

// utf16Len counts UTF-16 code units.
func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

func buildMentions(text string, in []MentionParam) ([]slidetypes.InputMention, []string, []slidetypes.InputCommand, error) {
	if len(in) == 0 {
		return []slidetypes.InputMention{}, []string{}, []slidetypes.InputCommand{}, nil
	}
	total := utf16Len(text)
	mentions := make([]slidetypes.InputMention, 0, len(in))
	ids := make([]string, 0, len(in))
	commands := make([]slidetypes.InputCommand, 0)
	for i, m := range in {
		id, err := parseID("mentions["+strconv.Itoa(i)+"].userId", m.UserID)
		if err != nil {
			return nil, nil, nil, err
		}
		if m.Offset < 0 || m.Length <= 0 || m.Offset+m.Length > total {
			return nil, nil, nil, badRequest("mentions[%d] is outside the text", i)
		}
		switch m.Type {
		case "", "person":
			mentions = append(mentions, slidetypes.InputMention{Offset: m.Offset, Length: m.Length, FBID: id})
			ids = append(ids, m.UserID)
		case "thread":
			commands = append(commands, slidetypes.InputCommand{Offset: m.Offset, Length: m.Length, Type: "EVERYONE", UserOrThreadFBID: id})
		default:
			return nil, nil, nil, badRequest("mentions[%d].type must be person or thread", i)
		}
	}
	return mentions, ids, commands, nil
}

// textTarget is where a text message goes: the IG chat id when known,
// else the recipient of a DM whose chat does not exist yet.
type textTarget struct {
	chatID    string
	recipient string
}

// buildTextRequest builds the IGDirectTextSendMutation variables.
func buildTextRequest(target textTarget, text, otid, replyTo string, mentions []MentionParam) (*slidetypes.SendTextRequest, error) {
	if err := checkText(text); err != nil {
		return nil, err
	}
	realMentions, mentionedIDs, commands, err := buildMentions(text, mentions)
	if err != nil {
		return nil, err
	}
	req := &slidetypes.SendTextRequest{
		OfflineThreadingID: otid,
		Text:               slidetypes.SensitiveString{Value: text},
		Mentions:           realMentions,
		MentionedUserIDs:   mentionedIDs,
		Commands:           commands,
		SendAttribution:    ptr.Ptr("igd_web_chat_tab:in_thread"),
	}
	if replyTo != "" {
		req.ReplyToMessageID = ptr.Ptr(replyTo)
	}
	switch {
	case target.chatID != "":
		req.IGThreadIGID = ptr.Ptr(target.chatID)
	case target.recipient != "":
		req.RecipientIGIDs = []string{target.recipient}
	default:
		return nil, badRequest("no Instagram chat for this thread")
	}
	return req, nil
}

// mediaFile is a validated local file to upload.
type mediaFile struct {
	Path string
	Name string
	Mime string
	Kind string
	Size int64
}

// detectMime picks the mime type: the caller's value, the extension, then
// the file content.
func detectMime(path, given string) string {
	if given != "" {
		if base, _, err := mime.ParseMediaType(given); err == nil {
			return strings.ToLower(base)
		}
		return strings.ToLower(given)
	}
	ext := strings.ToLower(filepath.Ext(path))
	if m, ok := extMimes[ext]; ok {
		return m
	}
	if m := mime.TypeByExtension(ext); m != "" {
		if base, _, err := mime.ParseMediaType(m); err == nil {
			return base
		}
	}
	f, err := os.Open(path)
	if err != nil {
		return "application/octet-stream"
	}
	defer f.Close()
	head := make([]byte, 512)
	n, _ := f.Read(head)
	base, _, _ := mime.ParseMediaType(http.DetectContentType(head[:n]))
	return base
}

func kindForMime(m string) string {
	switch {
	case m == "image/gif":
		return KindGIF
	case strings.HasPrefix(m, "image/"):
		return KindImage
	case strings.HasPrefix(m, "video/"):
		return KindVideo
	case strings.HasPrefix(m, "audio/"):
		return KindAudio
	}
	return ""
}

func allowedMimes(kind string) []string {
	switch kind {
	case KindImage:
		return imageMimes
	case KindGIF:
		return []string{"image/gif"}
	case KindVideo:
		return videoMimes
	case KindAudio:
		return audioMimes
	case KindSticker:
		return stickerMimes
	case KindVoice:
		return voiceMimes
	}
	return nil
}

func contains(list []string, v string) bool {
	for _, item := range list {
		if item == v {
			return true
		}
	}
	return false
}

// checkMediaFile validates a file to send: absolute path, regular file, not
// empty, at most 25 MB, mime type allowed for the kind.
func checkMediaFile(path, givenMime, kind string) (*mediaFile, error) {
	info, err := files.ValidateLocalFile(path, app.MaxFileSize)
	if err != nil {
		return nil, err
	}
	m := detectMime(path, givenMime)
	if kind == "" {
		kind = kindForMime(m)
		if kind == "" {
			return nil, rpc.Errorf(rpc.CodeFileInvalid, "Instagram cannot send files of type %s", m)
		}
	}
	allowed := allowedMimes(kind)
	if allowed == nil {
		return nil, badRequest("kind must be image, video, gif, audio or sticker")
	}
	if !contains(allowed, m) {
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "%s is not allowed for %s (allowed: %s)", m, kind, strings.Join(allowed, ", "))
	}
	return &mediaFile{Path: path, Name: filepath.Base(path), Mime: m, Kind: kind, Size: info.Size()}, nil
}

// waveform turns the caller's amplitudes into Instagram's 0..1 range. Values
// above 1 are taken as 0..255 (the Deplao recorder scale).
func waveform(in []float64) []float64 {
	if len(in) == 0 {
		return nil
	}
	maxV := 0.0
	for _, v := range in {
		if v > maxV {
			maxV = v
		}
	}
	scale := 1.0
	if maxV > 1 {
		scale = 255
	}
	out := make([]float64, len(in))
	for i, v := range in {
		out[i] = max(min(v/scale, 1), 0)
	}
	return out
}

// muteSeconds converts mutedUntil (0 unmute, -1 forever, else unix ms) to
// the mute_seconds of MuteThreadRequest.
func muteSeconds(mutedUntil int64, now time.Time) (int, error) {
	switch {
	case mutedUntil == 0:
		return 0, nil
	case mutedUntil == -1:
		return -1, nil
	case mutedUntil < 0:
		return 0, badRequest("mutedUntil must be 0, -1 or a time in unix ms")
	}
	ms := mutedUntil - now.UnixMilli()
	if ms <= 0 {
		return 0, badRequest("mutedUntil is in the past")
	}
	return int((ms + 999) / 1000), nil
}

// checkUserIDs validates a member list: numeric, no duplicates, between
// minN and maxN entries.
func checkUserIDs(ids []string, minN, maxN int) error {
	if len(ids) < minN {
		if minN == 1 {
			return badRequest("userIds is empty")
		}
		return badRequest("a group needs at least %d other people", minN)
	}
	if len(ids) > maxN {
		return badRequest("at most %d people are allowed, got %d", maxN, len(ids))
	}
	seen := make(map[string]bool, len(ids))
	for i, id := range ids {
		if err := checkID("userIds["+strconv.Itoa(i)+"]", id); err != nil {
			return err
		}
		if seen[id] {
			return badRequest("userIds contains %s twice", id)
		}
		seen[id] = true
	}
	return nil
}
