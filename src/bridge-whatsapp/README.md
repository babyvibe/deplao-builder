# deplao-whatsapp-bridge

WhatsApp (personal, multi-device) bridge of Deplao: one Go process per
account, protocol v3 (`docs/bridges/protocol-v3.md`) on top of
`src/bridge-core`, built on whatsmeow (pinned to the same version as
`src/bridge-e2ee`). RPC / event contract: `docs/bridges/whatsapp-rpc.md`.
Channel spec: `docs/whatsapp/whatsapp-channel-spec.md`.

## Layout

| Path | Owner | Content |
| --- | --- | --- |
| `cmd/deplao-whatsapp-bridge/main.go` | W1a | wiring only: logger, `rpc.Server`, `app.Register`, `recv.Register`, `send.Register` |
| `internal/app` | W1a | store, client, login, connection events, profile, proxy, status, `MapError` |
| `internal/wajson` | W1b (created by W1a) | JSON contract types and JID helpers |
| `internal/recv` | W1b | event hook (`HandleEvent`) + read / sync RPCs |
| `internal/send` | W1c | send / download / chat state / groups / newsletters / privacy RPCs |
| `VERSION` | | version stamped into `main.bridgeVersion` by `scripts/build-bridge-e2ee.js` |

Extension points of `*app.App` (recv / send never create clients):

- `a.AddEventHook(func(evt any))`: every whatsmeow event of the current client, after session handling.
- `a.AddClientHook(func(*whatsmeow.Client))`: configure each new client (clients are replaced after logout).
- `a.RequireLoggedIn()`, `a.RequireConnected()`, `a.CheckSendAllowed()` (TEMP_BANNED), `a.Emit(type, data)`,
  `a.Container()`, `a.Context()`, `a.Log()`, `app.MapError(err)`, ordering keys `app.ChatKey`,
  `app.Fixed(app.KeyAppState)`.

## Session store: choice

`github.com/ncruces/go-sqlite3` (SQLite compiled to WebAssembly, pure Go,
`CGO_ENABLED=0`) with its `adiantum` VFS, used through whatsmeow's
`sqlstore.NewWithDB(db, "sqlite3", log)`.

Why: it is the only pure-Go SQLite with encryption at rest, so the whole
whatsmeow store (Signal sessions, identity keys, app state keys, LID map,
message secrets) is encrypted on disk, including the WAL. It works with
sqlstore unchanged (`dbutil` accepts the "sqlite3" dialect; the schema
upgrade runs as with mattn/go-sqlite3). The fallback (modernc.org/sqlite +
private file permissions) was not needed.

Details:

- File: `<dataDir>/whatsapp.db` (+ `-wal` / `-shm` while open). `dataDir` is
  created 0700. Node deletes the whole dir when the account is removed.
- Key: 32 random bytes held by Node (safeStorage), sent as 64 hex digits in
  the `open` RPC. Never in argv, environment, DSN or logs. Each new SQLite
  connection runs `PRAGMA hexkey` first (no KDF cost), then `busy_timeout`,
  `foreign_keys`, `temp_store=MEMORY`, `journal_mode=WAL`.
- A wrong or lost key: `open` fails with `AUTH_EXPIRED` ("store key does not
  open the session store"); the session cannot be recovered, Node wipes the
  dir and asks for a new login.
- Adiantum is deterministic, length-preserving disk encryption (no MAC): it
  hides content, not which pages changed, and does not detect tampering.
  Enough for a local session store.

## Build and test

```
node scripts/build-bridge-e2ee.js --only deplao-whatsapp-bridge   # vet + test + build -> build/
CGO_ENABLED=0 go vet ./... && CGO_ENABLED=0 go test ./...          # from this folder
```

## Licence

whatsmeow is MPL-2.0 and used unmodified; see `NOTICE`. mautrix-whatsapp
(AGPL) is a behaviour reference only: never copy its code here.
