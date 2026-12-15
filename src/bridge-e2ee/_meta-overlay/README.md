# meta/ overlay

Upstream mautrix/meta files that the pinned `meta/` submodule does not have yet. `scripts/build-bridge-e2ee.js`
compiles them in place of the same path in `meta/` with `go -overlay` (tests, vet and build), so `meta/` stays an
untouched checkout of the pinned revision.

The list, the reason for each file and the meta revision they were written for are in `metaOverlays` of the vendor
manifest (`docs/fbchat-v*-vendor-manifest.json`). Moving the meta pin stops the build until each file is dropped
(upstream has it) or refreshed. The leading `_` keeps this folder out of `go ./...`.
