// Package bridgecore is the shared core of Deplao's protocol v3 chat bridges
// (WhatsApp, Instagram). It uses the Go standard library only. Bridges import
// it through a local replace directive and never fetch it:
//
//	require github.com/babyvibe/deplao-builder/bridge-core v0.0.0
//	replace github.com/babyvibe/deplao-builder/bridge-core => ../bridge-core
//
// Sub-packages:
//
//   - rpc: the JSON-lines stdio server (requests, responses, events, the
//     built-in hello / ping / shutdown methods, ordering keys, timeouts,
//     panic recovery).
//   - redact: log redaction and a stderr logger that always redacts.
//   - files: local file validation, atomic private writes, bounded downloads.
//
// cmd/echo-bridge is the reference bridge: new bridges copy its main.go layout
// and the Node fake process used in tests mirrors its behaviour.
//
// # Protocol v3
//
// One JSON object per line, UTF-8, on stdin (requests) and stdout (responses,
// events). stderr carries logs only, always redacted.
//
//	request   {"id":1,"method":"sendText","params":{...}}
//	success   {"id":1,"ok":true,"data":{...}}
//	failure   {"id":1,"ok":false,"error":"<redacted text>","errorCode":"NOT_CONNECTED"}
//	event     {"event":{"type":"message","data":{...},"timestamp":1765500000000}}
//
// Built-in methods:
//
//	hello     -> {"protocolVersion":3,"bridge":"whatsapp","bridgeVersion":"x.y.z",
//	              "capabilities":[...],"limits":{"maxLineBytes":67108864,...},"methods":[...]}
//	ping      -> {"now":<unix ms>}
//	shutdown  -> {}; no new requests are read, in-flight requests get up to
//	             half the grace period (default 4 s) to finish, then OnShutdown
//	             disconnects, the rest are cancelled (NOT_CONNECTED) and Serve
//	             returns; main exits 0 within 5 s.
//
// End of stdin is treated as shutdown. Node pings every 30 s and restarts the
// bridge after 3 missed pings.
//
// Error codes (rpc.Code*): BAD_REQUEST, UNKNOWN_METHOD, NOT_LOGGED_IN,
// NOT_CONNECTED, AUTH_EXPIRED, CHECKPOINT, TEMP_BANNED, RATE_LIMITED,
// NOT_FOUND, UNSUPPORTED, TIMEOUT, FILE_INVALID, FILE_TOO_LARGE, NETWORK,
// INTERNAL. A handler returns *rpc.Error for a specific code; any other error
// becomes INTERNAL, context.DeadlineExceeded becomes TIMEOUT. Error text is
// always passed through redact.String before it leaves the process.
//
// Framing rules:
//
//   - A line longer than 64 MiB is discarded and answered with BAD_REQUEST.
//     The id is recovered from the start of the line when it is there,
//     otherwise the reply carries id 0.
//   - Invalid JSON, a missing or non-integer id, or an empty method name gets
//     BAD_REQUEST (id 0 when the id cannot be read).
//   - Requests run concurrently. A method registered with rpc.Ordered(key)
//     runs requests that share a key one after another, in arrival order.
//     The ordering slot is released when the reply is written, so a request
//     that timed out does not block its key.
//   - rpc.Timeout(d) (or Config.DefaultTimeout) bounds a handler from the
//     moment it starts running (after waiting for its ordering key). On
//     expiry the reply is TIMEOUT and the late result is dropped; handlers
//     should still honour ctx.
//   - A panicking handler is answered with INTERNAL; the redacted stack goes
//     to stderr and the bridge keeps running.
//
// Media is never sent as base64. Sends take {"path":"<absolute local file>"}
// (check it with files.ValidateLocalFile); downloads take
// {"path":"<absolute target>"} and return {"path","size","mime"}
// (files.DownloadToPath writes it atomically).
package bridgecore
