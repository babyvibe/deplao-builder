# WhatsApp bridge golden events

One JSON file per receive-side event / message type, produced by
`internal/recv` from fake whatsmeow events (`internal/recv/convert_test.go`).
Each file is an array of protocol events in emit order:

```json
[{ "type": "lidMapping", "data": { ... } }, { "type": "message", "data": { ... } }]
```

On the wire each one is `{"event":{"type","data","timestamp"}}`
(`docs/bridges/protocol-v3.md`); shapes in `docs/bridges/whatsapp-rpc.md`
and `internal/wajson`.

- `lidMapping` comes first whenever the converter learns a new LID <-> phone
  pair (only the first time per bridge process).
- Fake identities: own account `84901234567` / `111111111111111@lid`, peer
  `84912345678` / `222222222222222@lid`, group member `14155550123` /
  `333333333333333@lid`, group `120363012345678901@g.us`, channel
  `120363098765432109@newsletter`. Times are around 2025-12-12 (unix ms).
- Byte fields (mediaKey, waveform, thumbnail...) are base64.

Files: `message_*` (every message type: text with WhatsApp markup, mentions
and `@all`, quote reply, forwarded, link preview, image, video, gif, audio,
voice, document, sticker, location, live location, contact, contacts array,
poll, event, view once, ephemeral, system lines, unsupported, group invite,
placeholder, own DM, group, newsletter, status), `messageEdit`,
`messageRevoke`, `reaction`, `reaction_removed`, `pollVote`,
`undecryptable`, `receipt_*`, `typing*`, `presence`, `identityChange`,
`chatState_*`, `contact*`, `pushName`, `picture`, `about`, `blocklist`,
`privacy`, `groupInfo`, `joinedGroup`, `newsletter*`, `call_*`,
`historyBatch` (also shows lidMapping, reaction and historyProgress).

Regenerate after a deliberate shape change (heavy command, one at a time):

```
cd src/bridge-whatsapp
go test ./internal/recv -run TestGoldenEvents -update
```

Node ingest tests (W2b) load these files with jest.
