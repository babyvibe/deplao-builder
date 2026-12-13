package files

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
)

func TestValidateLocalFile(t *testing.T) {
	dir := t.TempDir()
	good := filepath.Join(dir, "a.jpg")
	if err := os.WriteFile(good, []byte("12345"), 0o600); err != nil {
		t.Fatal(err)
	}
	empty := filepath.Join(dir, "empty.bin")
	if err := os.WriteFile(empty, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		path string
		max  int64
		code string
	}{
		{"", 0, rpc.CodeFileInvalid},
		{"relative/a.jpg", 0, rpc.CodeFileInvalid},
		{good + "\x00x", 0, rpc.CodeFileInvalid},
		{dir, 0, rpc.CodeFileInvalid},
		{filepath.Join(dir, "missing"), 0, rpc.CodeFileInvalid},
		{empty, 0, rpc.CodeFileInvalid},
		{good, 4, rpc.CodeFileTooLarge},
		{good, 5, ""},
		{good, 0, ""},
	}
	for _, c := range cases {
		info, err := ValidateLocalFile(c.path, c.max)
		if c.code == "" {
			if err != nil || info.Size() != 5 {
				t.Errorf("ValidateLocalFile(%q,%d) = %v, %v", c.path, c.max, info, err)
			}
			continue
		}
		if rpc.CodeOf(err) != c.code {
			t.Errorf("ValidateLocalFile(%q,%d) code = %s (%v), want %s", c.path, c.max, rpc.CodeOf(err), err, c.code)
		}
	}
}

func listDir(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func TestWriteFileAtomic(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "sub", "state.json")
	if err := WriteFileAtomic(target, []byte("one")); err != nil {
		t.Fatal(err)
	}
	if err := WriteFileAtomic(target, []byte("two")); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(target)
	if err != nil || string(data) != "two" {
		t.Fatalf("content = %q, %v", data, err)
	}
	if names := listDir(t, filepath.Dir(target)); len(names) != 1 {
		t.Fatalf("temp files left behind: %v", names)
	}
	if runtime.GOOS != "windows" {
		info, _ := os.Stat(target)
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("mode = %v, want 0600", perm)
		}
	}
	if err := WriteFileAtomic("relative.json", nil); rpc.CodeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("relative path accepted: %v", err)
	}
}

func TestWriteAtomicFile(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "sub", "media.bin")
	if err := WriteFileAtomic(target, []byte("old")); err != nil {
		t.Fatal(err)
	}
	// Random access: write, seek back and patch, like a decrypter verifying a MAC.
	size, err := WriteAtomicFile(target, func(f *os.File) error {
		if _, err := f.Write([]byte("hello world")); err != nil {
			return err
		}
		if _, err := f.WriteAt([]byte("J"), 0); err != nil {
			return err
		}
		return f.Truncate(5)
	})
	if err != nil || size != 5 {
		t.Fatalf("size = %d, %v", size, err)
	}
	data, err := os.ReadFile(target)
	if err != nil || string(data) != "Jello" {
		t.Fatalf("content = %q, %v", data, err)
	}
	if runtime.GOOS != "windows" {
		info, _ := os.Stat(target)
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("mode = %v, want 0600", perm)
		}
	}
	// A failing fill keeps the old file and leaves no temp file.
	boom := os.ErrDeadlineExceeded
	if _, err := WriteAtomicFile(target, func(f *os.File) error {
		_, _ = f.Write([]byte("partial"))
		return boom
	}); err != boom {
		t.Fatalf("err = %v, want %v", err, boom)
	}
	data, _ = os.ReadFile(target)
	if string(data) != "Jello" {
		t.Fatalf("failed fill replaced the file: %q", data)
	}
	if names := listDir(t, filepath.Dir(target)); len(names) != 1 {
		t.Fatalf("temp files left behind: %v", names)
	}
	if _, err := WriteAtomicFile("relative.bin", func(*os.File) error { return nil }); rpc.CodeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("relative path accepted: %v", err)
	}
}

func TestDownloadToPath(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n" + strings.Repeat("x", 100))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/img":
			if r.Header.Get("Referer") != "https://example.com/" {
				http.Error(w, "no referer", http.StatusForbidden)
				return
			}
			_, _ = w.Write(png)
		case "/typed":
			w.Header().Set("Content-Type", "video/mp4; codecs=avc1")
			_, _ = w.Write([]byte("data"))
		case "/big":
			w.Header().Set("Content-Length", "1000")
			_, _ = w.Write(make([]byte, 1000))
		case "/stream":
			flusher := w.(http.Flusher)
			for i := 0; i < 10; i++ {
				_, _ = w.Write(make([]byte, 100))
				flusher.Flush()
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	dir := t.TempDir()
	ctx := context.Background()
	headers := map[string]string{"Referer": "https://example.com/"}

	got, err := DownloadToPath(ctx, server.Client(), server.URL+"/img", filepath.Join(dir, "a.png"), 0, headers)
	if err != nil || got.Size != int64(len(png)) || got.MIME != "image/png" {
		t.Fatalf("download = %+v, %v", got, err)
	}
	got, err = DownloadToPath(ctx, server.Client(), server.URL+"/typed", filepath.Join(dir, "b.mp4"), 0, nil)
	if err != nil || got.MIME != "video/mp4" {
		t.Fatalf("typed download = %+v, %v", got, err)
	}

	_, err = DownloadToPath(ctx, server.Client(), server.URL+"/big", filepath.Join(dir, "big"), 500, nil)
	if rpc.CodeOf(err) != rpc.CodeFileTooLarge {
		t.Fatalf("big: %v", err)
	}
	_, err = DownloadToPath(ctx, server.Client(), server.URL+"/stream", filepath.Join(dir, "stream"), 500, nil)
	if rpc.CodeOf(err) != rpc.CodeFileTooLarge {
		t.Fatalf("stream: %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(dir, "stream")); !os.IsNotExist(statErr) {
		t.Fatal("partial download left at the target path")
	}
	_, err = DownloadToPath(ctx, server.Client(), server.URL+"/gone", filepath.Join(dir, "gone"), 0, nil)
	if rpc.CodeOf(err) != rpc.CodeNotFound {
		t.Fatalf("404: %v", err)
	}
	_, err = DownloadToPath(ctx, server.Client(), "file:///etc/passwd", filepath.Join(dir, "x"), 0, nil)
	if rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("file scheme: %v", err)
	}
	if names := listDir(t, dir); len(names) != 2 {
		t.Fatalf("unexpected files: %v", names)
	}
}
