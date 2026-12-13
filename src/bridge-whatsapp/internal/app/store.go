package app

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"github.com/ncruces/go-sqlite3"
	"github.com/ncruces/go-sqlite3/driver"
	_ "github.com/ncruces/go-sqlite3/vfs/adiantum"
	"go.mau.fi/whatsmeow/store/sqlstore"
	waLog "go.mau.fi/whatsmeow/util/log"
)

// StoreFileName is the session database inside the data dir. Node deletes
// the whole data dir when the account is removed.
const StoreFileName = "whatsapp.db"

// StoreKeyBytes is the size of the store key Node sends (hex encoded).
const StoreKeyBytes = 32

// ErrStoreKey means the key does not decrypt the existing store (Node lost
// or changed the key). The session cannot be recovered: re-login.
var ErrStoreKey = errors.New("store key does not open the session store")

// Store is the open, encrypted whatsmeow session store.
type Store struct {
	DB        *sql.DB
	Container *sqlstore.Container
	Path      string
}

// ParseStoreKey decodes the 64 hex digit key from the open RPC.
func ParseStoreKey(value string) ([]byte, error) {
	key, err := hex.DecodeString(strings.TrimSpace(value))
	if err != nil || len(key) != StoreKeyBytes {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "storeKey must be %d hex digits", StoreKeyBytes*2)
	}
	return key, nil
}

// OpenStore opens (creating when missing) the encrypted SQLite store in
// dataDir and upgrades the whatsmeow schema. The database file, its WAL and
// temp files are encrypted with Adiantum (ncruces/go-sqlite3 "adiantum"
// VFS); the key only travels in the per-connection PRAGMA, never in the DSN.
func OpenStore(ctx context.Context, dataDir string, key []byte, log waLog.Logger) (*Store, error) {
	if !filepath.IsAbs(dataDir) || strings.ContainsRune(dataDir, 0) {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "dataDir must be an absolute path")
	}
	if len(key) != StoreKeyBytes {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "store key must be %d bytes", StoreKeyBytes)
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "cannot create dataDir: %v", err)
	}
	path := filepath.Join(dataDir, StoreFileName)
	hexKey := hex.EncodeToString(key)

	db, err := driver.Open(storeDSN(path), func(conn *sqlite3.Conn) error {
		// The key must be the first statement on every new connection.
		if err := conn.Exec("PRAGMA hexkey='" + hexKey + "'"); err != nil {
			return err
		}
		return conn.Exec(`PRAGMA busy_timeout=10000;
PRAGMA foreign_keys=ON;
PRAGMA temp_store=MEMORY;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;`)
	})
	if err != nil {
		return nil, storeOpenError(err)
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)

	// Reading the schema fails with SQLITE_NOTADB when the key is wrong.
	var count int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master").Scan(&count); err != nil {
		_ = db.Close()
		return nil, storeOpenError(err)
	}

	container := sqlstore.NewWithDB(db, "sqlite3", log)
	if err := container.Upgrade(ctx); err != nil {
		_ = db.Close()
		return nil, storeOpenError(err)
	}
	return &Store{DB: db, Container: container, Path: path}, nil
}

// Close closes the database.
func (s *Store) Close() error {
	if s == nil || s.DB == nil {
		return nil
	}
	return s.DB.Close()
}

// storeDSN builds a file: URI selecting the adiantum VFS. Characters with a
// meaning in URIs are escaped; Windows drive paths stay "C:/...".
func storeDSN(path string) string {
	escaped := strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23").Replace(filepath.ToSlash(path))
	return "file:" + escaped + "?vfs=adiantum&_txlock=immediate"
}

func storeOpenError(err error) error {
	if isNotADB(err) {
		return &rpc.Error{Code: rpc.CodeAuthExpired, Message: ErrStoreKey.Error(), Err: ErrStoreKey}
	}
	return &rpc.Error{Code: rpc.CodeInternal, Message: fmt.Sprintf("open session store: %v", err), Err: err}
}

func isNotADB(err error) bool {
	var sqlErr *sqlite3.Error
	if errors.As(err, &sqlErr) && sqlErr.Code() == sqlite3.NOTADB {
		return true
	}
	return errors.Is(err, sqlite3.NOTADB) || strings.Contains(err.Error(), "file is not a database")
}
