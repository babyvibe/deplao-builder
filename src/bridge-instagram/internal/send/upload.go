package send

// The upload path is ported from mautrix-meta pkg/msgconv/mediadl/upload.go
// (ReuploadFileToMeta, reuploadVideoToMetaFallback; AGPL-3.0, see LICENSE),
// reading a local file instead of Matrix media.

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/messagix/httpclient"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"
	"go.mau.fi/mautrix-meta/pkg/messagix/useragent"
	"go.mau.fi/util/random"
)

// uploadSpec is one file to upload before SendMedia.
type uploadSpec struct {
	File     *mediaFile
	Voice    bool
	Waveform []float64
}

// uploader uploads a file and returns its attachment fbid.
type uploader func(ctx context.Context, cli api, threadKey int64, spec uploadSpec) (int64, error)

// uploadToMeta is the production uploader (Mercury upload, Android video
// fallback for accounts that cannot upload videos through the web API).
func uploadToMeta(ctx context.Context, cli api, threadKey int64, spec uploadSpec) (int64, error) {
	client, ok := cli.(*instameow.Client)
	if !ok || client == nil {
		return 0, rpc.Errorf(rpc.CodeNotConnected, "not connected to Instagram")
	}
	data, err := os.ReadFile(spec.File.Path)
	if err != nil {
		return 0, rpc.Errorf(rpc.CodeFileInvalid, "file cannot be read")
	}
	media := &httpclient.MercuryUploadMedia{
		Filename:    spec.File.Name,
		MimeType:    spec.File.Mime,
		MediaData:   data,
		IsVoiceClip: spec.Voice,
	}
	if spec.Voice && len(spec.Waveform) > 0 {
		media.WaveformData = &httpclient.WaveformData{Amplitudes: spec.Waveform, SamplingFrequency: 9}
	}
	resp, err := client.GetHTTP().SendMercuryUploadRequest(ctx, threadKey, media)
	if errors.Is(err, types.ErrPleaseReloadPage) {
		// Same recovery as igconv.ToInstagram: reload the page configs once.
		if didReload, reloadErr := client.ReloadIndex(ctx); reloadErr == nil && didReload {
			resp, err = client.GetHTTP().SendMercuryUploadRequest(ctx, threadKey, media)
		}
	}
	if err != nil {
		return 0, fmt.Errorf("failed to upload media: %w", err)
	}
	var attachmentID int64
	if resp != nil && resp.Payload.RealMetadata != nil {
		attachmentID = resp.Payload.RealMetadata.GetFbId()
	}
	if attachmentID == 0 && spec.File.Kind == KindVideo {
		attachmentID, err = uploadVideoFallback(ctx, client.GetHTTP(), data, spec.File.Mime)
		if err != nil {
			return 0, fmt.Errorf("failed to upload video (fallback): %w", err)
		}
	}
	if attachmentID == 0 {
		return 0, errors.New("Instagram did not return an attachment id for the upload")
	}
	return attachmentID, nil
}

// uploadVideoFallback uploads through the Instagram Android rupload endpoint.
func uploadVideoFallback(ctx context.Context, client *httpclient.HTTPClient, data []byte, mimeType string) (int64, error) {
	uploadID := fmt.Sprintf("%s-%d-%d-%d-%d",
		hex.EncodeToString(random.Bytes(16)), 0, len(data), time.Now().Unix()*1000, time.Now().UnixMilli())
	h := http.Header{}
	h.Add("accept-language", "en-US")
	h.Add("authorization", client.GetRUploadToken())
	h.Add("ig-intended-user-id", client.GetCookies().Get("ds_user_id"))
	h.Add("ig-u-ds-user-id", client.GetCookies().Get("ds_user_id"))
	h.Add("ig-u-rur", client.GetCookies().Get("rur"))
	h.Add("offset", "0")
	h.Add("segment-start-offset", "0")
	h.Add("segment-type", "3")
	h.Add("user-agent", useragent.IGAndroidUserAgent)
	h.Add("video_type", "FILE_ATTACHMENT")
	h.Add("x-entity-length", fmt.Sprintf("%d", len(data)))
	h.Add("x-entity-name", uploadID)
	h.Add("x-entity-type", mimeType)
	h.Add("x-fb-client-ip", "True")
	h.Add("x-fb-friendly-name", "undefined:media-upload")
	h.Add("x-fb-http-engine", "Tigon/MNS/TCP")
	h.Add("x-fb-rmd", "state=URL_ELIGIBLE")
	h.Add("x-fb-server-cluster", "True")
	h.Add("x-zero-balance", "INIT")
	h.Add("x-zero-eh", "")
	resp, body, err := client.MakeRequest(ctx, "https://rupload.facebook.com/messenger_video/"+uploadID,
		http.MethodPost, h, data, "application/octet-stream")
	if err != nil {
		return 0, err
	}
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("bad status: %d", resp.StatusCode)
	}
	var out httpclient.RUploadResponse
	if err := json.Unmarshal(body, &out); err != nil {
		return 0, err
	}
	return out.MediaID, nil
}
