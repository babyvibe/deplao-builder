# Deplao Go bridges

Deplao talks to Messenger, WhatsApp and Instagram through small Go programs
("bridges") that Electron's main process starts as child processes and drives
with JSON lines on stdin / stdout. This folder holds the Messenger bridges;
the shared core and the newer bridges live next to it under `src/`.

| Binary | Folder | Channel | Protocol | Built on |
| --- | --- | --- | --- | --- |
| `fbchat-bridge-e2ee` | `src/bridge-e2ee` | Messenger chat (incl. E2EE) | v2 | fbchat-v2 adapter + mautrix-meta (`meta/` submodule) + whatsmeow |
| `fbchat-login-bridge` | `src/bridge-e2ee/login` | Messenger login form (password, 2FA, checkpoint) | v2 | mautrix-meta (vendored `login/meta`, Bloks patch) |
| `deplao-whatsapp-bridge` | `src/bridge-whatsapp` (phase W) | WhatsApp | v3 | whatsmeow + `src/bridge-core` |
| `deplao-instagram-bridge` | `src/bridge-instagram` (phase I) | Instagram DM | v3 | mautrix-meta instameow / igconnector + `src/bridge-core` |
| (library) | `src/bridge-core` | shared by every v3 bridge | v3 | Go standard library only |
| `echo-bridge` | `src/bridge-core/cmd/echo-bridge` | none (reference / tests) | v3 | `src/bridge-core` |

Electron finds a binary with `findBridgeBinary()` in
`src/services/facebook/FacebookUtils.ts`: an environment override
(`FBCHAT_E2EE_BIN`, `FBCHAT_LOGIN_BIN`, ...), then the packaged
`resources/` folder, then the bridge `build/` folder in development.

## Protocols

**v2 (Messenger, unchanged).** One JSON object per line. Request
`{"id":1,"method":"connect","params":{...}}`, response
`{"id":1,"ok":true,"data":{...}}` or `{"id":1,"ok":false,"error":"...","errorCode":"..."}`,
event `{"event":{"type":"e2eeMessage","data":{...},"timestamp":<ms>}}`. The
E2EE bridge starts with a `hello` handshake that checks protocol version and
capabilities; Node allows only the versions in `ALLOWED_BRIDGE_VERSIONS`.
Methods are listed in `deplao_rpc.go` / `main.go` (chat bridge) and
`login/main.go` (login wizard).

**v3 (WhatsApp, Instagram).** Same line shapes, plus fixed rules implemented
once in `src/bridge-core/rpc`: built-in `hello` / `ping` / `shutdown`, stdin
EOF = shutdown, concurrent requests with per-key ordering, per-method
timeouts, panic recovery, a 64 MiB line limit, a fixed list of error codes,
media passed by absolute file path (never base64) and redacted stderr logs.
Full contract: `docs/bridges/protocol-v3.md` and the package doc in
`src/bridge-core/doc.go`.

## Building

You need the Go version named in `src/bridge-e2ee/go.mod` (with
`GOTOOLCHAIN=auto`, an older local Go downloads it). All bridges are built by
one script:

```bash
npm run build:bridge-e2ee                     # every bridge: go mod download, go test, go vet, go build
node scripts/build-bridge-e2ee.js --fast      # dev (predev hook): reuse binaries newer than their Go sources
node scripts/build-bridge-e2ee.js --skip-tests
node scripts/build-bridge-e2ee.js --only deplao-whatsapp-bridge
node scripts/build-bridge-e2ee.js --only bridge-core            # go vet + go test of the shared core only
```

- Output: Messenger binaries in `src/bridge-e2ee/build/`, v3 bridges in
  `src/bridge-<name>/build/<binary>[.exe]` (ignored by git).
- A bridge folder that does not exist yet is skipped with a log line.
- `GOOS` / `GOARCH` select the target (tests and vet always run for the host).
  v3 bridges always build with `CGO_ENABLED=0`.
- `DEPLAO_BRIDGE_DARWIN_ARCHS=arm64,amd64` on macOS builds each architecture
  and merges them with `lipo` into one universal binary.
- `GOCACHE` defaults to `tmp/go-build-cache` in the project.
- The Messenger build reads `docs/fbchat-v2.3.5-vendor-manifest.json`, refuses
  to build unless `meta/` is checked out at the pinned commit, and checks that
  `login/go.mod` requires the mautrix-meta version recorded in
  `loginHelper`. It never runs `go mod tidy`.
- `package.json` `build.extraResources` copies each build folder into the
  app's `resources/` root. A missing folder only logs a packager warning.

### CI

`.github/workflows/build-windows.yml`, `build-macos.yml`, `build-ubuntu.yml`
and the matching jobs in `build-all.yml` all:

1. check out with `submodules: recursive` (pins `meta/` to the recorded commit);
2. install Go with `actions/setup-go` from `src/bridge-e2ee/go.mod`, caching
   modules on every bridge `go.sum`;
3. run `npm run build:bridge-e2ee` (tests on) before packaging. macOS sets
   `DEPLAO_BRIDGE_DARWIN_ARCHS=arm64,amd64` because the app is packaged for both
   architectures.

So every release ships bridges built from the committed sources. The `.exe`
files still committed in `src/bridge-e2ee/build/` are only a fallback for
local development without Go.

## Licences

- mautrix-meta and the code adapted from it or from fbchat-v2 /
  meta-messenger.js are AGPL-3.0. That code lives only inside the bridge
  binaries, which run as separate processes; the Electron app never links it.
- whatsmeow (used by the Messenger E2EE bridge and the WhatsApp bridge) is
  MPL-2.0.
- `src/bridge-core` is original Deplao code using only the Go standard library.
- Each bridge folder keeps the LICENSE file(s) of the code it carries
  (`meta/LICENSE`, `login/meta/LICENSE` here; `src/bridge-whatsapp` and
  `src/bridge-instagram` add theirs in phases W and I).

The `bridge/` directory contains code copied from
[meta-messenger.js](https://github.com/yumi-team/meta-messenger.js), © 2026
Yumi Team, AGPL-3.0, adapted by fbchat-v2 and by Deplao (`DEPLAO_ADAPTER`
markers).

## Updating pinned versions

**fbchat-v2 adapter / meta submodule.** Merge the new fbchat-v2 release file
by file (`git merge-file` against the previous vendor copy), keeping
`DEPLAO_ADAPTER` changes; move `meta/` to the new pinned commit; write a new
`docs/fbchat-v<version>-vendor-manifest.json` (upstream, commit,
`submodules["bridge-e2ee/meta"].commit`, `bridgeAdapterPatches`,
`loginHelper`) and point `MANIFEST_PATH` in `scripts/build-bridge-e2ee.js` at
it; add the new version to `ALLOWED_BRIDGE_VERSIONS` on the Node side. See
`docs/plan-fbchat-v2.3.1-upgrade.md` and `docs/plan-mautrix-meta-v26.11-upgrade.md`.

**Login helper.** Run `go get go.mau.fi/mautrix-meta@<commit>` and
`go mod tidy` inside `login/` only, copy any `replace` lines from
mautrix-meta's own `go.mod` (currently
`github.com/imroc/req/v3 => github.com/beeper/req/v3`), re-copy the vendored
`login/meta` tree, re-apply the Bloks patch (`string.EndsWith` / `Contains`,
numeric literals) and update `loginHelper` in the manifest; the build checks
that the two agree.

**Protocol v3 bridges.** Each has its own `go.mod` pinning whatsmeow or
mautrix-meta; bump with `go get <module>@<version>` + `go mod tidy` inside
that folder, run `node scripts/build-bridge-e2ee.js --only <name>` and
commit `go.mod` / `go.sum` together. `src/bridge-core` has no dependencies.

**Licence.** `LICENSE` (AGPL-3.0, same text as `src/bridge-instagram/LICENSE`) covers this bridge.
