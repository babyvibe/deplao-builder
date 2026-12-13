// Package files handles media paths for protocol v3 bridges: validating local
// files Node asks to send, writing private files atomically and downloading
// media to a target path with a size cap. Errors are *rpc.Error values with
// FILE_INVALID, FILE_TOO_LARGE, NOT_FOUND, NETWORK or TIMEOUT codes.
package files

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
)

func checkPath(path string) error {
	if path == "" {
		return rpc.Errorf(rpc.CodeFileInvalid, "file path is empty")
	}
	if strings.ContainsRune(path, 0) {
		return rpc.Errorf(rpc.CodeFileInvalid, "file path contains a NUL byte")
	}
	if !filepath.IsAbs(path) {
		return rpc.Errorf(rpc.CodeFileInvalid, "file path must be absolute")
	}
	return nil
}

// ValidateLocalFile checks a file Node asks the bridge to send: an absolute
// path to an existing, non-empty regular file no larger than maxBytes
// (maxBytes <= 0 means no limit).
func ValidateLocalFile(path string, maxBytes int64) (os.FileInfo, error) {
	if err := checkPath(path); err != nil {
		return nil, err
	}
	info, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, rpc.Errorf(rpc.CodeFileInvalid, "file does not exist")
		}
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "file cannot be read")
	}
	if !info.Mode().IsRegular() {
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "path is not a regular file")
	}
	if info.Size() == 0 {
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "file is empty")
	}
	if maxBytes > 0 && info.Size() > maxBytes {
		return nil, rpc.Errorf(rpc.CodeFileTooLarge, "file is %d bytes, limit is %d", info.Size(), maxBytes)
	}
	return info, nil
}

// WriteFileAtomic writes data to path through a private temp file in the same
// directory and a rename, so readers never see a partial file. The file is
// owner-only (0600; an owner-only DACL on Windows). Missing parent
// directories are created with 0700.
func WriteFileAtomic(path string, data []byte) error {
	_, err := WriteAtomic(path, func(w io.Writer) error {
		_, err := w.Write(data)
		return err
	})
	return err
}

// WriteAtomic is WriteFileAtomic for streamed content. It returns the number
// of bytes written. The temp file is removed when write fails.
func WriteAtomic(path string, write func(io.Writer) error) (int64, error) {
	if err := checkPath(path); err != nil {
		return 0, err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return 0, fmt.Errorf("create directory: %w", err)
	}
	tmp, err := createPrivateTemp(dir, "."+filepath.Base(path)+".tmp-")
	if err != nil {
		return 0, fmt.Errorf("create temp file: %w", err)
	}
	tmpPath := tmp.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	counter := &countingWriter{w: tmp}
	if err := write(counter); err != nil {
		return counter.n, err
	}
	if err := tmp.Sync(); err != nil {
		return counter.n, fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return counter.n, fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		committed = true
		return counter.n, fmt.Errorf("replace file: %w", err)
	}
	committed = true
	return counter.n, nil
}

// WriteAtomicFile is WriteAtomic for writers that need random access (for
// example a decrypter that seeks back to verify a MAC). fill receives the
// private temp file in the target directory; it must not close it. After fill
// the file is synced, closed and renamed to path. It returns the final size.
// The temp file is removed on any error.
func WriteAtomicFile(path string, fill func(f *os.File) error) (int64, error) {
	if err := checkPath(path); err != nil {
		return 0, err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return 0, fmt.Errorf("create directory: %w", err)
	}
	tmp, err := createPrivateTemp(dir, "."+filepath.Base(path)+".tmp-")
	if err != nil {
		return 0, fmt.Errorf("create temp file: %w", err)
	}
	tmpPath := tmp.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	if err := fill(tmp); err != nil {
		return 0, err
	}
	info, err := tmp.Stat()
	if err != nil {
		return 0, fmt.Errorf("stat temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		return 0, fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return 0, fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		committed = true
		return 0, fmt.Errorf("replace file: %w", err)
	}
	committed = true
	return info.Size(), nil
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

// Download describes a finished download (the protocol's {"path","size","mime"}).
type Download struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	MIME string `json:"mime"`
}

var errTooLarge = errors.New("download exceeds the size limit")

// DownloadToPath fetches rawURL (http or https) into path atomically. It
// stops with FILE_TOO_LARGE once more than maxBytes arrive (maxBytes <= 0
// means no limit). headers are added to the request. The MIME type comes from
// Content-Type, else from content sniffing.
func DownloadToPath(ctx context.Context, client *http.Client, rawURL, path string, maxBytes int64, headers map[string]string) (Download, error) {
	if err := checkPath(path); err != nil {
		return Download{}, err
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return Download{}, rpc.Errorf(rpc.CodeBadRequest, "download URL must be http or https")
	}
	if client == nil {
		client = http.DefaultClient
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return Download{}, rpc.Errorf(rpc.CodeBadRequest, "invalid download request")
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := client.Do(req)
	if err != nil {
		return Download{}, networkError(ctx, err)
	}
	defer resp.Body.Close()

	switch {
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
		return Download{}, rpc.Errorf(rpc.CodeNotFound, "media is no longer available (HTTP %d)", resp.StatusCode)
	case resp.StatusCode == http.StatusTooManyRequests:
		return Download{}, rpc.Errorf(rpc.CodeRateLimited, "download rate limited (HTTP 429)")
	case resp.StatusCode < 200 || resp.StatusCode > 299:
		return Download{}, rpc.Errorf(rpc.CodeNetwork, "download failed (HTTP %d)", resp.StatusCode)
	}
	if maxBytes > 0 && resp.ContentLength > maxBytes {
		return Download{}, rpc.Errorf(rpc.CodeFileTooLarge, "media is %d bytes, limit is %d", resp.ContentLength, maxBytes)
	}

	var sniff []byte
	size, err := WriteAtomic(path, func(w io.Writer) error {
		reader := io.Reader(resp.Body)
		if maxBytes > 0 {
			reader = io.LimitReader(resp.Body, maxBytes+1)
		}
		head := make([]byte, 512)
		n, readErr := io.ReadFull(reader, head)
		sniff = head[:n]
		if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
			return readErr
		}
		written, err := io.Copy(w, io.MultiReader(bytes.NewReader(sniff), reader))
		if err != nil {
			return err
		}
		if maxBytes > 0 && written > maxBytes {
			return errTooLarge
		}
		return nil
	})
	if err != nil {
		if errors.Is(err, errTooLarge) {
			return Download{}, rpc.Errorf(rpc.CodeFileTooLarge, "media exceeds the limit of %d bytes", maxBytes)
		}
		var rpcErr *rpc.Error
		if errors.As(err, &rpcErr) {
			return Download{}, err
		}
		if ctx.Err() != nil || isNetError(err) {
			return Download{}, networkError(ctx, err)
		}
		return Download{}, rpc.Errorf(rpc.CodeFileInvalid, "cannot write download target: %v", err)
	}

	mimeType := ""
	if contentType := resp.Header.Get("Content-Type"); contentType != "" {
		if parsedType, _, parseErr := mime.ParseMediaType(contentType); parseErr == nil {
			mimeType = parsedType
		}
	}
	if mimeType == "" || mimeType == "application/octet-stream" {
		mimeType = strings.SplitN(http.DetectContentType(sniff), ";", 2)[0]
	}
	return Download{Path: path, Size: size, MIME: mimeType}, nil
}

func isNetError(err error) bool {
	var urlErr *url.Error
	return errors.As(err, &urlErr) || errors.Is(err, io.ErrUnexpectedEOF)
}

func networkError(ctx context.Context, err error) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		return rpc.Errorf(rpc.CodeTimeout, "download timed out")
	}
	if ctx.Err() != nil {
		return rpc.Errorf(rpc.CodeNotConnected, "download cancelled")
	}
	return rpc.Errorf(rpc.CodeNetwork, "download failed: %v", err)
}
