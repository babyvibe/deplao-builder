package recv

// Media: downloadMedia, refreshMediaUrl, fetchReel (igconnector
// directmedia.go refreshBlobMedia / refreshXMAMedia, igconv xma.go
// fetchXMAStory / fetchXMAMedia). Files are written atomically and
// owner-only by bridge-core/files.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"

	"github.com/babyvibe/deplao-builder/bridge-core/files"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/responses"
	"go.mau.fi/mautrix-meta/pkg/messagix/useragent"
	"go.mau.fi/util/exhttp"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

const (
	// maxDownloadBytes: the contract's FILE_TOO_LARGE limit for chat media.
	maxDownloadBytes = 25_000_000
	// maxReelBytes: shared reels / posts are often longer videos.
	maxReelBytes = 200_000_000
	// maxRefreshPages bounds the history walk that finds a message again.
	maxRefreshPages = 15
	igReferer       = "https://www.instagram.com/"
)

var (
	httpMu      sync.Mutex
	httpProxy   string
	httpCurrent *http.Client
)

// mediaHTTPClient is the CDN client, through the account proxy.
func mediaHTTPClient(proxy string) *http.Client {
	httpMu.Lock()
	defer httpMu.Unlock()
	if httpCurrent != nil && httpProxy == proxy {
		return httpCurrent
	}
	settings, err := app.HTTPSettings(proxy)
	if err != nil {
		settings = exhttp.SensibleClientSettings
	}
	if httpCurrent != nil {
		httpCurrent.CloseIdleConnections()
	}
	httpCurrent = settings.WithGlobalTimeout(mediaTimeout).Compile()
	httpProxy = proxy
	return httpCurrent
}

func downloadHeaders(kind string, referer bool) map[string]string {
	h := map[string]string{
		"Accept":             "*/*",
		"Sec-Fetch-Mode":     "no-cors",
		"Sec-Fetch-Site":     "cross-site",
		"User-Agent":         useragent.UserAgent,
		"sec-ch-ua":          useragent.SecCHUserAgent,
		"sec-ch-ua-platform": useragent.SecCHPlatform,
	}
	switch kind {
	case igjson.KindImage, igjson.KindSticker:
		h["Accept"] = "image/avif,image/webp,*/*"
		h["Sec-Fetch-Dest"] = "image"
	case igjson.KindVideo, igjson.KindGIF:
		h["Sec-Fetch-Dest"] = "video"
	case igjson.KindAudio, igjson.KindVoice:
		h["Sec-Fetch-Dest"] = "audio"
	default:
		h["Sec-Fetch-Dest"] = "empty"
	}
	// Reels and posts played from instagram.com need its Referer; chat CDN
	// links must not get one (it disables redirects, mediadl).
	if referer {
		h["Referer"] = igReferer
		h["Sec-Fetch-Site"] = "same-site"
	}
	return h
}

// expiredError: the CDN link no longer works (signature expired or media
// removed); a refresh may help.
func expiredError(err error) bool {
	var re *rpc.Error
	if !errors.As(err, &re) {
		return false
	}
	if re.Code == rpc.CodeNotFound {
		return true
	}
	return re.Code == rpc.CodeNetwork && (strings.Contains(re.Message, "HTTP 403") || strings.Contains(re.Message, "HTTP 401") || strings.Contains(re.Message, "HTTP 410"))
}

func (r *Receiver) fetchTo(ctx context.Context, att igjson.Attachment, path string, maxBytes int64) (files.Download, error) {
	referer := att.Ref.Source == SourceReel
	var lastErr error
	for _, link := range []string{att.URL, att.FallbackURL} {
		if link == "" {
			continue
		}
		d, err := files.DownloadToPath(ctx, r.http(), link, path, maxBytes, downloadHeaders(att.Kind, referer))
		if err == nil {
			return d, nil
		}
		lastErr = err
		if !expiredError(err) {
			return files.Download{}, err
		}
	}
	if lastErr == nil {
		return files.Download{}, rpc.Errorf(rpc.CodeNotFound, "media has no download link")
	}
	return files.Download{}, lastErr
}

func notFoundExpired(err error) error {
	if expiredError(err) {
		return rpc.Errorf(rpc.CodeNotFound, "media expired or was removed on Instagram")
	}
	return err
}

func (r *Receiver) rpcDownloadMedia(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Ref  igjson.AttachmentRef `json:"ref"`
		Path string               `json:"path"`
		// URL: the link Node already has; tried first while it is valid.
		URL  string `json:"url"`
		Kind string `json:"kind"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	if p.Path == "" {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "path is required")
	}
	maxBytes := int64(maxDownloadBytes)
	if p.Ref.Source == SourceReel {
		maxBytes = maxReelBytes
	}
	if p.URL != "" {
		exp := urlExpiry(p.URL)
		if exp == 0 || exp > r.now().UnixMilli()+60_000 {
			att := igjson.Attachment{Kind: p.Kind, Ref: p.Ref, URL: p.URL}
			d, err := r.fetchTo(ctx, att, p.Path, maxBytes)
			if err == nil {
				return d, nil
			}
			if !expiredError(err) {
				return nil, err
			}
		}
	}
	att, err := r.refresh(ctx, p.Ref)
	if err != nil {
		return nil, err
	}
	d, err := r.fetchTo(ctx, *att, p.Path, maxBytes)
	if err != nil {
		return nil, notFoundExpired(err)
	}
	return d, nil
}

func (r *Receiver) rpcRefreshMediaURL(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Ref igjson.AttachmentRef `json:"ref"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	att, err := r.refresh(ctx, p.Ref)
	if err != nil {
		return nil, err
	}
	return map[string]any{"attachment": att}, nil
}

// refresh returns the attachment with a fresh signed URL.
func (r *Receiver) refresh(ctx context.Context, ref igjson.AttachmentRef) (*igjson.Attachment, error) {
	cli, err := r.apiClient()
	if err != nil {
		return nil, err
	}
	if ref.Source == SourceReel {
		media, err := r.resolveMedia(ctx, cli, shareTarget{MediaID: ref.MediaID, Shortcode: ref.Shortcode, ReelIDs: ref.ReelIDs}, ref)
		if err != nil {
			return nil, err
		}
		i := ref.Index
		if i < 0 || i >= len(media) {
			i = 0
		}
		return &media[i], nil
	}
	if ref.ThreadID == "" || ref.MessageID == "" {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "ref needs threadId and messageId")
	}
	msg, err := r.findMessage(ctx, cli, ref)
	if err != nil {
		return nil, err
	}
	return pickAttachment(msg, ref)
}

// findMessage re-fetches the thread history until the message is found
// (igconnector refreshBlobMedia), stopping once older than ref.Timestamp.
func (r *Receiver) findMessage(ctx context.Context, cli api, ref igjson.AttachmentRef) (*igjson.Message, error) {
	chat, err := r.chatID(ctx, cli, ref.ThreadID)
	if err != nil {
		return nil, err
	}
	cursor := ""
	for page := 0; page < maxRefreshPages; page++ {
		var batch *slidetypes.SlideMessages
		if page == 0 {
			resp, err := cli.GetThread(ctx, slidetypes.MakeGetThreadInfoRequest(chat))
			if err != nil {
				return nil, app.MapError(err)
			}
			if resp == nil || resp.ThreadInfo.AsIGDirectThread == nil {
				return nil, rpc.Errorf(rpc.CodeNotFound, "chat not found on Instagram")
			}
			batch = resp.ThreadInfo.AsIGDirectThread.SlideMessages
		} else {
			c := cursor
			resp, err := cli.PaginateMessages(ctx, &slidetypes.PaginateMessagesRequest{
				AfterCursor: &c, ThreadID: chat, FirstN: defaultMessagePage, InitialMessagePageCount: defaultMessagePage,
			})
			if err != nil {
				return nil, app.MapError(err)
			}
			if resp == nil || resp.ThreadInfo.AsIGDirectThread == nil {
				break
			}
			batch = resp.ThreadInfo.AsIGDirectThread.Messages
		}
		if batch == nil {
			break
		}
		older := false
		for _, edge := range batch.Edges {
			if edge.Node == nil {
				continue
			}
			if messageID(edge.Node) == ref.MessageID {
				return r.conv(ref.ThreadID).message(edge.Node), nil
			}
			if ref.Timestamp > 0 && msOf(edge.Node.TimestampMS) > 0 && msOf(edge.Node.TimestampMS) < ref.Timestamp {
				older = true
			}
		}
		cursor = batch.PageInfo.EndCursor
		if older || !batch.PageInfo.HasNextPage || cursor == "" {
			break
		}
	}
	return nil, rpc.Errorf(rpc.CodeNotFound, "message no longer on Instagram")
}

func pickAttachment(msg *igjson.Message, ref igjson.AttachmentRef) (*igjson.Attachment, error) {
	switch ref.Source {
	case SourceShare:
		if msg.Share != nil && msg.Share.Preview != nil {
			return msg.Share.Preview, nil
		}
		return nil, rpc.Errorf(rpc.CodeNotFound, "shared item has no preview anymore")
	case SourceRaven:
		if msg.Raven != nil && msg.Raven.Attachment != nil {
			return msg.Raven.Attachment, nil
		}
		return nil, rpc.Errorf(rpc.CodeNotFound, "view-once media expired")
	}
	if ref.AttachmentID != "" {
		for i := range msg.Attachments {
			if msg.Attachments[i].Ref.AttachmentID == ref.AttachmentID {
				return &msg.Attachments[i], nil
			}
		}
	}
	for i := range msg.Attachments {
		if msg.Attachments[i].Ref.Index == ref.Index {
			return &msg.Attachments[i], nil
		}
	}
	if msg.Raven != nil && msg.Raven.Attachment != nil {
		return msg.Raven.Attachment, nil
	}
	return nil, rpc.Errorf(rpc.CodeNotFound, "attachment no longer on Instagram")
}

// fetchReelParams: a share URL, a ref (from a share preview or an earlier
// fetchReel) or the ids. path downloads media[index] too.
type fetchReelParams struct {
	URL       string                `json:"url"`
	Ref       *igjson.AttachmentRef `json:"ref"`
	MediaID   string                `json:"mediaId"`
	Shortcode string                `json:"shortcode"`
	ReelIDs   []string              `json:"reelIds"`
	Path      string                `json:"path"`
	Index     int                   `json:"index"`
}

func (r *Receiver) rpcFetchReel(ctx context.Context, params json.RawMessage) (any, error) {
	var p fetchReelParams
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	target := shareTarget{MediaID: p.MediaID, Shortcode: p.Shortcode, ReelIDs: p.ReelIDs}
	base := igjson.AttachmentRef{}
	if p.URL != "" {
		t := classifyTarget(p.URL, p.MediaID)
		target.MediaID, target.Shortcode, target.CarouselID = t.MediaID, t.Shortcode, t.CarouselID
		if len(t.ReelIDs) > 0 {
			target.ReelIDs = t.ReelIDs
		}
	}
	if p.Ref != nil {
		base = *p.Ref
		if target.MediaID == "" {
			target.MediaID = p.Ref.MediaID
		}
		if target.Shortcode == "" {
			target.Shortcode = p.Ref.Shortcode
		}
		if len(target.ReelIDs) == 0 {
			target.ReelIDs = p.Ref.ReelIDs
		}
	}
	if target.MediaID == "" && target.Shortcode != "" {
		target.MediaID = shortcodeToMediaID(target.Shortcode)
	}
	if target.MediaID == "" {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "url, mediaId, shortcode or ref is required")
	}
	cli, err := r.apiClient()
	if err != nil {
		return nil, err
	}
	media, err := r.resolveMedia(ctx, cli, target, base)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"media": media}
	if p.Path != "" {
		i := p.Index
		if i < 0 || i >= len(media) {
			i = 0
		}
		d, err := r.fetchTo(ctx, media[i], p.Path, maxReelBytes)
		if err != nil {
			return nil, notFoundExpired(err)
		}
		out["path"], out["size"], out["mime"] = d.Path, d.Size, d.MIME
	}
	return out, nil
}

// resolveMedia loads a story (FetchReel) or a post / reel (FetchMedia).
func (r *Receiver) resolveMedia(ctx context.Context, cli api, t shareTarget, base igjson.AttachmentRef) ([]igjson.Attachment, error) {
	base.Source = SourceReel
	if len(t.ReelIDs) > 0 && t.MediaID != "" {
		resp, err := cli.FetchReel(ctx, t.ReelIDs, t.MediaID)
		if err != nil {
			return nil, app.MapError(err)
		}
		if resp == nil {
			return nil, rpc.Errorf(rpc.CodeNotFound, "story expired or was removed")
		}
		reels := make([]responses.ReelInfo, 0, len(resp.Reels)+len(resp.ReelsMedia))
		for _, id := range t.ReelIDs {
			if reel, ok := resp.Reels[id]; ok {
				reels = append(reels, reel)
			}
		}
		reels = append(reels, resp.ReelsMedia...)
		for _, reel := range reels {
			for _, item := range reel.Items {
				if item != nil && (item.Pk.String() == t.MediaID || strings.HasPrefix(item.ID, t.MediaID+"_")) {
					ref := base
					ref.MediaID, ref.ReelIDs, ref.Index = t.MediaID, t.ReelIDs, 0
					return []igjson.Attachment{itemAttachment(&item.Items, ref)}, nil
				}
			}
		}
		return nil, rpc.Errorf(rpc.CodeNotFound, "story expired or was removed")
	}
	resp, err := cli.FetchMedia(ctx, t.MediaID, t.Shortcode)
	if err != nil {
		return nil, app.MapError(err)
	}
	if resp == nil || len(resp.Items) == 0 || resp.Items[0] == nil {
		return nil, rpc.Errorf(rpc.CodeNotFound, "post or reel was removed or is private")
	}
	item := resp.Items[0]
	items := []*responses.Items{item}
	if len(item.CarouselMedia) > 0 {
		items = item.CarouselMedia
		if t.CarouselID != "" {
			for _, child := range item.CarouselMedia {
				if child != nil && strings.Contains(child.ID, t.CarouselID) {
					items = []*responses.Items{child}
					break
				}
			}
		}
	}
	var out []igjson.Attachment
	for _, it := range items {
		if it == nil {
			continue
		}
		ref := base
		ref.MediaID = t.MediaID
		ref.Shortcode = cmpStr(item.Code, t.Shortcode)
		ref.ReelIDs = nil
		ref.Index = len(out)
		a := itemAttachment(it, ref)
		if a.URL != "" {
			out = append(out, a)
		}
	}
	if len(out) == 0 {
		return nil, rpc.Errorf(rpc.CodeNotFound, "post or reel has no playable media")
	}
	return out, nil
}

func cmpStr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// itemAttachment picks the largest video, else the largest image
// (igconnector extractBestURL).
func itemAttachment(item *responses.Items, ref igjson.AttachmentRef) igjson.Attachment {
	out := igjson.Attachment{Ref: ref, Kind: igjson.KindImage}
	var w, h int
	for _, v := range item.VideoVersions {
		if v.Width*v.Height >= w*h && v.URL != "" {
			out.URL, w, h = v.URL, v.Width, v.Height
		}
	}
	var iw, ih int
	var image string
	for _, c := range item.ImageVersions2.Candidates {
		if c.Width*c.Height >= iw*ih && c.URL != "" {
			image, iw, ih = c.URL, c.Width, c.Height
		}
	}
	if out.URL != "" {
		out.Kind, out.Mime, out.PreviewURL = igjson.KindVideo, "video/mp4", image
		out.DurationMs = int(item.VideoDuration * 1000)
	} else {
		out.URL, w, h = image, iw, ih
		out.Mime = guessImageMime(image, "image/jpeg")
	}
	out.Width, out.Height = w, h
	out.URLExpiresAt = urlExpiry(out.URL)
	return out
}
