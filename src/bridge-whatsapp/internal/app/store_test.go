package app

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
)

func testKey(fill byte) []byte { return bytes.Repeat([]byte{fill}, StoreKeyBytes) }

func TestStoreEncryptionRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	const marker = "deplao-plaintext-marker-6d1f"

	st, err := OpenStore(ctx, dir, testKey(7), nil)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	// whatsmeow schema is there.
	var n int
	if err := st.DB.QueryRow("SELECT count(*) FROM sqlite_master WHERE name = 'whatsmeow_device'").Scan(&n); err != nil || n != 1 {
		t.Fatalf("whatsmeow_device table missing: n=%d err=%v", n, err)
	}
	if _, err := st.DB.Exec("CREATE TABLE probe (v TEXT)"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec("INSERT INTO probe (v) VALUES (?)", marker); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Nothing readable on disk.
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(raw, []byte(marker)) || bytes.HasPrefix(raw, []byte("SQLite format 3")) {
			t.Fatalf("%s is not encrypted", entry.Name())
		}
	}

	// Same key reads it back.
	st, err = OpenStore(ctx, dir, testKey(7), nil)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	var got string
	if err := st.DB.QueryRow("SELECT v FROM probe").Scan(&got); err != nil || got != marker {
		t.Fatalf("read back %q, %v", got, err)
	}
	_ = st.Close()

	// Another key is refused with AUTH_EXPIRED.
	_, err = OpenStore(ctx, dir, testKey(9), nil)
	if rpc.CodeOf(err) != rpc.CodeAuthExpired {
		t.Fatalf("wrong key: want AUTH_EXPIRED, got %v", err)
	}
}

func TestOpenStoreValidation(t *testing.T) {
	ctx := context.Background()
	if _, err := OpenStore(ctx, "relative/dir", testKey(1), nil); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("relative dir: %v", err)
	}
	if _, err := OpenStore(ctx, t.TempDir(), []byte{1, 2}, nil); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("short key: %v", err)
	}
	for _, bad := range []string{"", "abcd", "zz" + string(bytes.Repeat([]byte("0"), 62))} {
		if _, err := ParseStoreKey(bad); rpc.CodeOf(err) != rpc.CodeBadRequest {
			t.Fatalf("key %q: %v", bad, err)
		}
	}
	if key, err := ParseStoreKey(string(bytes.Repeat([]byte("ab"), 32))); err != nil || len(key) != 32 {
		t.Fatalf("valid key: %v", err)
	}
}

func TestStoreDSNEscapes(t *testing.T) {
	got := storeDSN(filepath.FromSlash("/tmp/a?b#c%d/whatsapp.db"))
	want := "file:/tmp/a%3fb%23c%25d/whatsapp.db?vfs=adiantum&_txlock=immediate"
	if got != want {
		t.Fatalf("dsn = %q, want %q", got, want)
	}
}
