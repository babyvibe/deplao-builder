package send

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/files"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waMmsRetry"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// readSmallFile reads a small local file (thumbnails, group photos).
func readSmallFile(path string, maxBytes int64) ([]byte, error) {
	if _, err := files.ValidateLocalFile(path, maxBytes); err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "file cannot be read")
	}
	return data, nil
}

// uploadMediaType is the library media type (encryption keys) of a kind.
func uploadMediaType(kind string) (whatsmeow.MediaType, error) {
	switch kind {
	case wajson.KindImage, wajson.KindSticker:
		return whatsmeow.MediaImage, nil
	case wajson.KindVideo, wajson.KindGIF:
		return whatsmeow.MediaVideo, nil
	case wajson.KindAudio, wajson.KindVoice:
		return whatsmeow.MediaAudio, nil
	case wajson.KindDocument:
		return whatsmeow.MediaDocument, nil
	}
	return "", badRequest("unknown media kind %q", kind)
}

// detectMime picks the mimetype of a file to send: the given one, else the
// extension, else content sniffing, else a default for the kind.
func detectMime(path, kind, given string) string {
	if given != "" {
		return given
	}
	switch kind {
	case wajson.KindVoice:
		return "audio/ogg; codecs=opus"
	case wajson.KindSticker:
		return "image/webp"
	case wajson.KindGIF:
		return "video/mp4"
	}
	if t := mime.TypeByExtension(strings.ToLower(filepath.Ext(path))); t != "" {
		return strings.TrimSpace(strings.Split(t, ";")[0])
	}
	if f, err := os.Open(path); err == nil {
		head := make([]byte, 512)
		n, _ := io.ReadFull(f, head)
		_ = f.Close()
		if t := http.DetectContentType(head[:n]); t != "application/octet-stream" {
			return strings.TrimSpace(strings.Split(t, ";")[0])
		}
	}
	switch kind {
	case wajson.KindImage:
		return "image/jpeg"
	case wajson.KindVideo:
		return "video/mp4"
	case wajson.KindAudio:
		return "audio/mpeg"
	}
	return "application/octet-stream"
}

// upload streams a local file to the media servers (encrypted, or plain for
// channels).
func upload(ctx context.Context, cli *whatsmeow.Client, path, kind string, newsletter bool) (Uploaded, error) {
	mt, err := uploadMediaType(kind)
	if err != nil {
		return Uploaded{}, err
	}
	f, err := os.Open(path)
	if err != nil {
		return Uploaded{}, rpc.Errorf(rpc.CodeFileInvalid, "file cannot be read")
	}
	defer f.Close()
	var resp whatsmeow.UploadResponse
	if newsletter {
		resp, err = cli.UploadNewsletterReader(ctx, f, mt)
	} else {
		resp, err = cli.UploadReader(ctx, f, nil, mt)
	}
	if err != nil {
		return Uploaded{}, ctxErr(ctx, err)
	}
	return Uploaded{
		URL:           resp.URL,
		DirectPath:    resp.DirectPath,
		MediaKey:      resp.MediaKey,
		FileEncSHA256: resp.FileEncSHA256,
		FileSHA256:    resp.FileSHA256,
		FileLength:    resp.FileLength,
		Handle:        resp.Handle,
		Newsletter:    newsletter,
	}, nil
}

// sendFile validates, uploads and sends one media file.
func (s *Service) sendFile(ctx context.Context, c *CommonParams, path, thumbPath string, in MediaInput) (any, error) {
	if err := checkCommon(c); err != nil {
		return nil, err
	}
	if _, err := uploadMediaType(in.Kind); err != nil {
		return nil, err
	}
	if err := checkText(in.Caption, false); err != nil {
		return nil, err
	}
	if _, err := files.ValidateLocalFile(path, maxUploadBytes); err != nil {
		return nil, err
	}
	in.Mimetype = detectMime(path, in.Kind, in.Mimetype)
	if in.Kind == wajson.KindDocument && in.FileName == "" {
		in.FileName = filepath.Base(path)
	}
	if thumbPath != "" {
		thumb, err := readSmallFile(thumbPath, maxThumbBytes)
		if err != nil {
			return nil, err
		}
		in.Thumbnail = thumb
	}
	// Check the kind specific rules before the upload.
	if _, _, err := buildMedia(Uploaded{}, in, nil); err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	chat, ci, err := s.prepare(ctx, cli, c)
	if err != nil {
		return nil, err
	}
	newsletter := chat.Server == types.NewsletterServer
	if newsletter && in.ViewOnce {
		return nil, badRequest("channel posts cannot be view once")
	}
	up, err := upload(ctx, cli, path, in.Kind, newsletter)
	if err != nil {
		return nil, err
	}
	msg, att, err := buildMedia(up, in, ci)
	if err != nil {
		return nil, err
	}
	res, err := s.send(ctx, cli, chat, msg, c.ID, up.Handle)
	if err != nil {
		return nil, err
	}
	res.Attachment = &att
	return res, nil
}

// sendMedia {chat, path, kind, caption?, fileName?, mimetype?, viewOnce?,
// width?, height?, durationSec?, thumbnailPath?, ...common}
func (s *Service) handleSendMedia(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		CommonParams
		Path          string `json:"path"`
		Kind          string `json:"kind"`
		Caption       string `json:"caption,omitempty"`
		FileName      string `json:"fileName,omitempty"`
		Mimetype      string `json:"mimetype,omitempty"`
		ViewOnce      bool   `json:"viewOnce,omitempty"`
		Width         uint32 `json:"width,omitempty"`
		Height        uint32 `json:"height,omitempty"`
		DurationSec   uint32 `json:"durationSec,omitempty"`
		ThumbnailPath string `json:"thumbnailPath,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	switch p.Kind {
	case wajson.KindImage, wajson.KindVideo, wajson.KindGIF, wajson.KindDocument, wajson.KindAudio:
	default:
		return nil, badRequest("kind must be image, video, gif, document or audio")
	}
	return s.sendFile(ctx, &p.CommonParams, p.Path, p.ThumbnailPath, MediaInput{
		Kind: p.Kind, Mimetype: p.Mimetype, Caption: p.Caption, FileName: p.FileName,
		ViewOnce: p.ViewOnce, Width: p.Width, Height: p.Height, DurationSec: p.DurationSec,
	})
}

// sendVoice {chat, path, durationSec, waveform?, viewOnce?, ...common}
func (s *Service) handleSendVoice(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		CommonParams
		Path        string `json:"path"`
		DurationSec uint32 `json:"durationSec"`
		Seconds     uint32 `json:"seconds,omitempty"` // alias
		Waveform    []byte `json:"waveform,omitempty"`
		ViewOnce    bool   `json:"viewOnce,omitempty"`
		Mimetype    string `json:"mimetype,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if p.DurationSec == 0 {
		p.DurationSec = p.Seconds
	}
	if len(p.Waveform) > 64 {
		return nil, badRequest("waveform has more than 64 samples")
	}
	return s.sendFile(ctx, &p.CommonParams, p.Path, "", MediaInput{
		Kind: wajson.KindVoice, Mimetype: p.Mimetype, DurationSec: p.DurationSec,
		Waveform: p.Waveform, ViewOnce: p.ViewOnce,
	})
}

// sendSticker {chat, path (webp), animated?, ...common}
func (s *Service) handleSendSticker(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		CommonParams
		Path     string `json:"path"`
		Animated bool   `json:"animated,omitempty"`
		Width    uint32 `json:"width,omitempty"`
		Height   uint32 `json:"height,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if !strings.EqualFold(filepath.Ext(p.Path), ".webp") {
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "stickers must be .webp files")
	}
	return s.sendFile(ctx, &p.CommonParams, p.Path, "", MediaInput{
		Kind: wajson.KindSticker, Animated: p.Animated, Width: p.Width, Height: p.Height,
	})
}

// downloadMediaType maps MediaRef.mediaType to the library media type. Plain
// channel media ("newsletter") uses the mimetype to pick the download type.
func downloadMediaType(ref wajson.MediaRef) (whatsmeow.MediaType, error) {
	switch ref.MediaType {
	case "image", "sticker":
		return whatsmeow.MediaImage, nil
	case "video":
		return whatsmeow.MediaVideo, nil
	case "audio":
		return whatsmeow.MediaAudio, nil
	case "document":
		return whatsmeow.MediaDocument, nil
	case "history":
		return whatsmeow.MediaHistory, nil
	case "appstate":
		return whatsmeow.MediaAppState, nil
	case "link-thumbnail":
		return whatsmeow.MediaLinkThumbnail, nil
	case "sticker-pack":
		return whatsmeow.MediaStickerPack, nil
	case "newsletter":
		switch {
		case strings.HasPrefix(ref.Mimetype, "image/"):
			return whatsmeow.MediaImage, nil
		case strings.HasPrefix(ref.Mimetype, "video/"):
			return whatsmeow.MediaVideo, nil
		case strings.HasPrefix(ref.Mimetype, "audio/"):
			return whatsmeow.MediaAudio, nil
		}
		return whatsmeow.MediaDocument, nil
	}
	return "", badRequest("unknown mediaType %q", ref.MediaType)
}

// checkTarget validates a download target path.
func checkTarget(path string) error {
	if path == "" || strings.ContainsRune(path, 0) || !filepath.IsAbs(path) {
		return rpc.Errorf(rpc.CodeFileInvalid, "target path must be absolute")
	}
	return nil
}

// sniffMime reads the first bytes of a file for its mimetype.
func sniffMime(r io.ReadSeeker) string {
	head := make([]byte, 512)
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return "application/octet-stream"
	}
	n, _ := io.ReadFull(r, head)
	return strings.TrimSpace(strings.Split(http.DetectContentType(head[:n]), ";")[0])
}

// downloadMedia {mediaRef, path} -> {path, size, mime}
//
// The library downloads and decrypts straight into the private temp file of
// files.WriteAtomicFile (it needs random access to check the MAC); the rename
// publishes it, so the target only ever appears complete and owner-only and
// the media is written once.
func (s *Service) handleDownloadMedia(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		MediaRef wajson.MediaRef `json:"mediaRef"`
		Path     string          `json:"path"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkTarget(p.Path); err != nil {
		return nil, err
	}
	mt, err := downloadMediaType(p.MediaRef)
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(p.MediaRef.DirectPath, "/") {
		return nil, badRequest("mediaRef.directPath is missing")
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	ref := p.MediaRef
	mimeType := ref.Mimetype
	size, err := files.WriteAtomicFile(p.Path, func(f *os.File) error {
		if err := cli.DownloadMediaWithPathToFile(ctx, ref.DirectPath, ref.FileEncSHA256, ref.FileSHA256, ref.MediaKey, mt, "", false, f); err != nil {
			return err
		}
		if mimeType == "" {
			mimeType = sniffMime(f)
		}
		return nil
	})
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return files.Download{Path: p.Path, Size: size, MIME: mimeType}, nil
}

// downloadAvatar {jid, path, preview?, existingId?}
func (s *Service) handleDownloadAvatar(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID        string `json:"jid"`
		Path       string `json:"path"`
		Preview    bool   `json:"preview,omitempty"`
		ExistingID string `json:"existingId,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkTarget(p.Path); err != nil {
		return nil, err
	}
	jid, ok := wajson.ParseJID(p.JID)
	if !ok {
		return nil, badRequest("invalid jid %q", p.JID)
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	info, err := cli.GetProfilePictureInfo(ctx, jid, &whatsmeow.GetProfilePictureParams{
		Preview:    p.Preview,
		ExistingID: p.ExistingID,
	})
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	if info == nil {
		if p.ExistingID != "" {
			return map[string]any{"unchanged": true, "pictureId": p.ExistingID}, nil
		}
		return nil, rpc.Errorf(rpc.CodeNotFound, "no profile picture")
	}
	if info.URL == "" {
		return nil, rpc.Errorf(rpc.CodeNotFound, "no profile picture url")
	}
	// The media HTTP client of the library follows the account proxy.
	//nolint:staticcheck // DangerousInternals is the only proxied downloader for plain URLs.
	internals := cli.DangerousInternals()
	size, err := files.WriteAtomic(p.Path, func(w io.Writer) error {
		_, _, err := internals.DownloadMediaToFile(ctx, info.URL, w)
		return err
	})
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return map[string]any{"path": p.Path, "size": size, "mime": "image/jpeg", "pictureId": info.ID}, nil
}

// StickerPackJSON is the fetchStickerPack result.
type StickerPackJSON struct {
	ID        string        `json:"id"`
	Name      string        `json:"name"`
	Publisher string        `json:"publisher,omitempty"`
	Stickers  []StickerJSON `json:"stickers"`
}

// StickerJSON is one sticker of a pack.
type StickerJSON struct {
	FileName string          `json:"fileName,omitempty"`
	Emojis   []string        `json:"emojis,omitempty"`
	MediaRef wajson.MediaRef `json:"mediaRef"`
}

// fetchStickerPack {packId}
func (s *Service) handleFetchStickerPack(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		PackID string `json:"packId"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if strings.TrimSpace(p.PackID) == "" {
		return nil, badRequest("packId is empty")
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	pack, err := cli.FetchStickerPack(ctx, p.PackID)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	out := StickerPackJSON{ID: pack.StickerPackID, Name: pack.Name, Publisher: pack.Publisher, Stickers: []StickerJSON{}}
	for _, st := range pack.Stickers {
		if st == nil {
			continue
		}
		size := uint64(0)
		if st.FileSize > 0 {
			size = uint64(st.FileSize)
		}
		mimeType := st.MimeType
		if mimeType == "" {
			mimeType = "image/webp"
		}
		out.Stickers = append(out.Stickers, StickerJSON{
			FileName: st.AccessibilityText,
			Emojis:   st.Emojis,
			MediaRef: wajson.MediaRef{
				MediaType:     "sticker",
				DirectPath:    st.DirectPath,
				URL:           st.URL,
				MediaKey:      st.MediaKey,
				FileSHA256:    st.FileHash,
				FileEncSHA256: st.EncFileHash,
				FileLength:    size,
				Mimetype:      mimeType,
			},
		})
	}
	return map[string]any{"pack": out}, nil
}

// retryTTL bounds how long a media retry request waits for its answer.
const retryTTL = 15 * time.Minute

type retryEntry struct {
	target  wajson.MessageRef
	key     []byte
	expires time.Time
}

// retryStore keeps the media keys of pending media retry requests (the
// answer is encrypted with them).
type retryStore struct {
	mu      sync.Mutex
	pending map[string]retryEntry
}

func newRetryStore() *retryStore { return &retryStore{pending: map[string]retryEntry{}} }

func (r *retryStore) put(id string, e retryEntry) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	for k, v := range r.pending {
		if now.After(v.expires) {
			delete(r.pending, k)
		}
	}
	r.pending[id] = e
}

func (r *retryStore) take(id string) (retryEntry, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	e, ok := r.pending[id]
	if ok {
		delete(r.pending, id)
		if time.Now().After(e.expires) {
			return e, false
		}
	}
	return e, ok
}

// requestMediaRetry {target: MessageRef, mediaRef: MediaRef}
func (s *Service) handleRequestMediaRetry(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Target   wajson.MessageRef `json:"target"`
		MediaRef wajson.MediaRef   `json:"mediaRef"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if len(p.MediaRef.MediaKey) == 0 {
		return nil, badRequest("mediaRef.mediaKey is required (plain channel media cannot be retried)")
	}
	if _, _, err := refJIDs(p.Target); err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	info, err := messageInfo(cli, p.Target)
	if err != nil {
		return nil, err
	}
	s.retries.put(p.Target.ID, retryEntry{target: p.Target, key: p.MediaRef.MediaKey, expires: time.Now().Add(retryTTL)})
	if err := cli.SendMediaRetryReceipt(ctx, info, p.MediaRef.MediaKey); err != nil {
		s.retries.take(p.Target.ID)
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}

// MediaRetryEvent is the mediaRetry event data.
type MediaRetryEvent struct {
	Target     wajson.MessageRef `json:"target"`
	OK         bool              `json:"ok"`
	DirectPath string            `json:"directPath,omitempty"`
	ErrorCode  string            `json:"errorCode,omitempty"`
}

// handleEvent receives every library event (only media retries matter here).
func (s *Service) handleEvent(evt any) {
	retry, ok := evt.(*events.MediaRetry)
	if !ok {
		return
	}
	entry, ok := s.retries.take(string(retry.MessageID))
	if !ok {
		return
	}
	s.a.Emit("mediaRetry", mediaRetryResult(retry, entry))
}

// mediaRetryResult decrypts the phone's answer.
func mediaRetryResult(evt *events.MediaRetry, entry retryEntry) MediaRetryEvent {
	out := MediaRetryEvent{Target: entry.target}
	notif, err := whatsmeow.DecryptMediaRetryNotification(evt, entry.key)
	switch {
	case err != nil && errors.Is(err, whatsmeow.ErrMediaNotAvailableOnPhone):
		out.ErrorCode = rpc.CodeNotFound
	case err != nil:
		out.ErrorCode = rpc.CodeInternal
	case notif.GetResult() == waMmsRetry.MediaRetryNotification_SUCCESS && notif.GetDirectPath() != "":
		out.OK = true
		out.DirectPath = notif.GetDirectPath()
	case notif.GetResult() == waMmsRetry.MediaRetryNotification_NOT_FOUND:
		out.ErrorCode = rpc.CodeNotFound
	case notif.GetResult() == waMmsRetry.MediaRetryNotification_DECRYPTION_ERROR:
		out.ErrorCode = rpc.CodeFileInvalid
	default:
		out.ErrorCode = rpc.CodeInternal
	}
	return out
}
