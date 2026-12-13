# Instagram bridge golden fixtures

Built by `internal/recv` tests from fake instameow structures (no real
account). Contract: `docs/bridges/instagram-rpc.md`.

- `events/*.json`: one file per message / event type:
  `{name, description, input, result?, events: [{type, data}]}`.
  `input` is the instameow wire shape (`kind` `delta` = a `slidetypes.Delta`
  JSON, `typing`, `mailbox` = file name, `rpc` = method + params). `events`
  is exactly what the bridge emits (the `data` of each protocol event), in
  order; `result` is the RPC reply. The Node ingest tests load `events` (and
  `result`) as golden input.
- `threads.json`: threads the fake client knows (`known` are already mapped,
  `remote` only reachable by a fetch). `mailbox.json`: the inbox on connect.

Ids in the fixtures: own FB id `100000000000001`, DM thread key
`100000000000002` (chat id `113546890001`), group `800000000000777`, a new
request thread `100000000000009`. Clock fixed at `1797000000000`.

Rules the fixtures show:

- `threadId` is always the thread key (group id, or the other user's FB id
  for a DM), the id the send methods take. `igChatId` / `igThreadId` are
  Instagram's short and long ids.
- A message in an unseen chat is preceded by `threadResync` (fetched thread).
- `source` is `catchup` for messages older than 60 s on arrival, else `live`.
- `reactionDelete` may carry only `reactionId` (match the stored reaction).
- `adminChange` has `full: true` (complete admin list) and is followed by a
  `threadResync`.
- Media refs carry `timestamp`; `source` `reel` marks media resolved by
  `fetchReel` (downloads with the instagram.com Referer, 200 MB cap; chat
  media cap 25 MB).
- History pages are returned and also emitted as `backfillBatch` +
  `backfillProgress`: import from one of them.

Regenerate after a deliberate change (check the diff):
`go test ./internal/recv -run TestGolden -update`.
