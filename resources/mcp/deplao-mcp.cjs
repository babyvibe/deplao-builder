#!/usr/bin/env node
/**
 * deplao-mcp.cjs: stdio <-> Streamable HTTP bridge for the MCP server inside Deplao (docs/mcp/design.md section 4).
 *
 * For AI apps that can only start a local program (Claude Desktop config or .mcpb package, older agents). The app talks
 * newline-delimited JSON-RPC to this program over stdin / stdout. Every message is POSTed to Deplao's local MCP endpoint
 * (http://127.0.0.1:9920/mcp by default) and the reply, plain JSON or an SSE stream, is written back one JSON message per line.
 *
 * Plain Node (18 or newer), CommonJS, no dependencies, one file. It is copied next to the app (extraResources, outside
 * app.asar) so any Node can run it, and it also runs on Deplao's own executable with ELECTRON_RUN_AS_NODE=1
 * (src/services/mcp/clients/stdioBridge.ts builds that command).
 *
 * Environment:
 *   DEPLAO_MCP_TOKEN          Token of an MCP connection (Deplao > Tools > AI Agent Connections (MCP)). Required, never printed.
 *   DEPLAO_MCP_URL            Address of the endpoint. Default: the one Deplao wrote to endpoint.json.
 *   DEPLAO_MCP_ENDPOINT_FILE  Path of endpoint.json. Default: <Deplao user data folder>/mcp/endpoint.json.
 *   DEPLAO_MCP_DEBUG=1        One stderr line per message (method, status, time). Never message content, never the token.
 *
 * What the Deplao server expects (two protocol eras on one endpoint, no sessions):
 *   2026-07-28 era   Every request carries the protocol version in params._meta. The HTTP transport needs the same facts as
 *                    headers: MCP-Protocol-Version and Mcp-Method on every message, Mcp-Name on tools/call, prompts/get and
 *                    resources/read, Mcp-Param-* for tool inputs that declare x-mcp-header. A mismatch is HTTP 400 (-32020).
 *                    Replies are JSON, or SSE when the tool streams progress.
 *   2025 era         initialize handshake. Accept must list application/json and text/event-stream (else 406); replies are SSE.
 *                    After initialize every request carries MCP-Protocol-Version with the version negotiated there.
 *   Both             A notification gets 202 and no body. GET and DELETE are not served, so this bridge never opens a stream.
 *
 * Rules of this program:
 *   - stdout carries JSON-RPC lines only. Everything else goes to stderr, and the token is never written anywhere.
 *   - Every request gets exactly one answer. When Deplao cannot be reached or refuses, the answer is a JSON-RPC error whose
 *     message says in plain English what the person has to do. Nothing here ever crashes the process.
 *   - notifications/cancelled aborts the matching HTTP request (Deplao then cancels the tool) and is not forwarded.
 *   - When stdin closes the bridge finishes the requests in flight (at most DRAIN_MS) and exits with code 0.
 */
'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

const BRIDGE_NAME = 'deplao-mcp';
const BRIDGE_VERSION = '1.0.0';
/** Electron user data folder name: app.setName('Deplao') in electron/bootstrap.ts, so app.getPath('userData') ends with it. */
const APP_FOLDER = 'Deplao';
/** JSON-RPC server error range, the code Deplao's own HTTP guards use: "could not do it", not a protocol violation. */
const ERROR_CODE = -32000;

const PROTOCOL_VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const CLIENT_INFO_KEY = 'io.modelcontextprotocol/clientInfo';
/** Requests whose body names the thing asked for, and the params field that holds it (mirrors the SDK, SEP-2243). */
const NAME_HEADER_FIELD = {
    'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri',
    'tasks/get': 'taskId', 'tasks/update': 'taskId', 'tasks/cancel': 'taskId',
    'events/poll': 'name', 'events/stream': 'name', 'events/subscribe': 'name', 'events/unsubscribe': 'name',
};

const MAX_LINE_BYTES = 64 * 1024 * 1024;
const MAX_REPLY_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const CONNECT_TIMEOUT_MS = 10000;
/** After stdin closes: how long requests still in flight may take before the bridge gives up and exits anyway. */
const DRAIN_MS = 30000;
/** HTTP statuses the guards of Deplao answer with: the bridge explains these itself instead of passing the body on. */
const EXPLAINED_STATUS = new Set([401, 403, 404, 405, 413, 429, 503]);

// ── State ───────────────────────────────────────────────────────────────────────────────────────────────────────

const state = {
    token: '',
    debug: false,
    /** Version negotiated by a 2025-era initialize, sent as MCP-Protocol-Version on the requests after it. */
    negotiatedVersion: '',
    /** The AI app behind stdin, learned from clientInfo: shown in Deplao as "who called", sent in User-Agent. */
    agent: null,
};

/** Tool name -> inputs that travel as Mcp-Param-* headers (learned from tools/list of the 2026-07-28 era). */
const toolParams = new Map();

/** Requests and notifications being served; requests are also indexed by id so notifications/cancelled can find them. */
const active = new Set();
const requestsById = new Map();
let initPending = null;
let stdinEnded = false;
let shuttingDown = false;
let drainTimer = null;

// ── Small helpers ───────────────────────────────────────────────────────────────────────────────────────────────

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Replaces the token if it ever shows up in text that is about to be shown to a person. */
function redact(value) {
    const text = String(value);
    return state.token.length >= 8 ? text.split(state.token).join('[token]') : text;
}

function log(message) {
    try { process.stderr.write('[' + BRIDGE_NAME + '] ' + redact(message) + '\n'); } catch (err) { /* stderr is gone */ }
}

function debug(message) {
    if (state.debug) log(message);
}

/** Printable ASCII only, cut to `max`: safe inside an HTTP header and in a log line. */
function printable(value, max) {
    return String(value).replace(/[^\x20-\x7e]/g, '?').trim().slice(0, max);
}

/** A key that keeps the number 1 and the string "1" apart, null when the value cannot be a JSON-RPC id. */
function idKey(id) {
    if (typeof id === 'number') return 'n' + id;
    if (typeof id === 'string') return 's' + id;
    return null;
}

// ── Endpoint and token ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where Deplao writes endpoint.json: <userData>/mcp/endpoint.json, userData = Electron's default for the app name "Deplao".
 *   Windows  %APPDATA%\Deplao
 *   macOS    ~/Library/Application Support/Deplao
 *   Linux    $XDG_CONFIG_HOME/Deplao, else ~/.config/Deplao
 */
function defaultEndpointFile(platform, env, home) {
    const kind = platform || process.platform;
    const vars = env || process.env;
    const homeDir = home || os.homedir();
    if (kind === 'win32') {
        return path.win32.join(vars.APPDATA || path.win32.join(homeDir, 'AppData', 'Roaming'), APP_FOLDER, 'mcp', 'endpoint.json');
    }
    if (kind === 'darwin') {
        return path.posix.join(homeDir, 'Library', 'Application Support', APP_FOLDER, 'mcp', 'endpoint.json');
    }
    const xdg = vars.XDG_CONFIG_HOME;
    const base = xdg && path.posix.isAbsolute(xdg) ? xdg : path.posix.join(homeDir, '.config');
    return path.posix.join(base, APP_FOLDER, 'mcp', 'endpoint.json');
}

/** An http(s) address as a URL. A bare "http://host:port" gets the /mcp path. null when it is not an address. */
function parseEndpointUrl(value) {
    let url;
    try { url = new URL(String(value).trim()); } catch (err) { return null; }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null;
    if (url.pathname === '' || url.pathname === '/') url.pathname = '/mcp';
    url.hash = '';
    return url;
}

function isLoopbackHost(hostname) {
    const host = String(hostname).toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** The address for messages: no user name or password, no query. */
function displayUrl(url) {
    return url.protocol + '//' + url.host + url.pathname;
}

/**
 * Where to send the next request, read again for every request so a Deplao that restarted on another port is followed.
 * DEPLAO_MCP_URL wins. endpoint.json (written by Deplao while MCP is on, no token inside) must point at this machine: a
 * tampered file must not be able to send the token to another host.
 */
/**
 * A setting from the environment, trimmed. A host that fills env values from a template (the .mcpb package of Claude
 * Desktop) may pass an optional field left empty as the bare placeholder, "${user_config.url}": that counts as not set.
 */
function envValue(value) {
    const text = String(value || '').trim();
    return /^\$\{[^}]*\}$/.test(text) ? '' : text;
}

function resolveTarget(env) {
    const vars = env || process.env;
    const explicit = envValue(vars.DEPLAO_MCP_URL);
    if (explicit) {
        const url = parseEndpointUrl(explicit);
        if (!url) throw new BridgeError('bad_url', failureText('bad_url'));
        return { url, label: displayUrl(url) };
    }
    const file = String(vars.DEPLAO_MCP_ENDPOINT_FILE || '').trim() || defaultEndpointFile(process.platform, vars, os.homedir());
    let content;
    try {
        content = fs.readFileSync(file, 'utf8');
    } catch (err) {
        throw new BridgeError('not_running', failureText('not_running'));
    }
    let url = null;
    try {
        const data = JSON.parse(content.replace(/^\uFEFF/, ''));
        if (isObject(data)) {
            if (typeof data.url === 'string' && data.url) url = parseEndpointUrl(data.url);
            else if (Number.isInteger(data.port) && data.port > 0 && data.port < 65536) url = parseEndpointUrl('http://127.0.0.1:' + data.port + '/mcp');
        }
    } catch (err) { /* handled below */ }
    if (!url || !isLoopbackHost(url.hostname)) throw new BridgeError('bad_endpoint_file', failureText('bad_endpoint_file', { file }));
    return { url, label: displayUrl(url) };
}

function readToken(env) {
    // People paste the whole header value now and then.
    return envValue((env || process.env).DEPLAO_MCP_TOKEN).replace(/^Bearer\s+/i, '');
}

// ── What the person is told ─────────────────────────────────────────────────────────────────────────────────────

class BridgeError extends Error {
    constructor(reason, message, status) {
        super(message);
        this.name = 'BridgeError';
        this.reason = reason;
        this.status = status;
    }
}

const TURN_ON = 'Open Deplao and turn on Tools > AI Agent Connections (MCP), then try again.';

function failureText(reason, d) {
    const info = d || {};
    const said = info.serverMessage ? ' ' + info.serverMessage : '';
    const at = info.url ? ' (address ' + info.url + ')' : '';
    switch (reason) {
        case 'no_token':
            return 'DEPLAO_MCP_TOKEN is empty. In Deplao open Tools > AI Agent Connections (MCP), create a connection for this app and give its token to this app as DEPLAO_MCP_TOKEN.';
        case 'bad_token_chars':
            return 'DEPLAO_MCP_TOKEN contains characters that cannot be sent. Copy the token again from Tools > AI Agent Connections (MCP) in Deplao, without spaces or line breaks.';
        case 'bad_url':
            return 'DEPLAO_MCP_URL is not a valid address. Use the address shown in Tools > AI Agent Connections (MCP) in Deplao, like http://127.0.0.1:9920/mcp.';
        case 'bad_endpoint_file':
            return 'Cannot read Deplao\'s endpoint file' + (info.file ? ' (' + info.file + ')' : '') + ' or it does not point to this computer. Turn AI agent connections (MCP) off and on again in Tools > AI Agent Connections (MCP) in Deplao.';
        case 'not_running':
            return 'Deplao is not running or AI agent connections (MCP) are turned off. ' + TURN_ON + at;
        case 'off':
            return 'Deplao answered "not found" at ' + info.url + '. AI agent connections (MCP) are turned off in Deplao, or the address is wrong. ' + TURN_ON;
        case 'unauthorized':
            return 'Deplao refused the token.' + said + (/AI Agent Connections \(MCP\)/.test(said) ? '' : ' Copy the token of this connection again from Tools > AI Agent Connections (MCP) in Deplao, or create a new connection, and update DEPLAO_MCP_TOKEN.');
        case 'forbidden':
            return 'Deplao refused the request.' + said + ' Use the address shown in Tools > AI Agent Connections (MCP) in Deplao' + at + '.';
        case 'blocked':
            return 'Deplao blocked this computer for a few minutes after too many wrong tokens. Check DEPLAO_MCP_TOKEN, then try again later.';
        case 'unavailable':
            return 'Deplao cannot serve AI agent connections right now.' + said;
        case 'too_large':
            return 'The request is too large for Deplao (the limit is 30 MB).';
        case 'timeout':
            return 'Deplao did not answer at ' + info.url + ' within ' + (CONNECT_TIMEOUT_MS / 1000) + ' seconds. Check that Deplao is running and that the address is right.';
        case 'unreachable':
            return 'Cannot find Deplao at ' + info.url + '. Check DEPLAO_MCP_URL, or remove it so the address is read from Deplao.';
        case 'connection_lost':
            return 'The connection to Deplao was lost' + (info.code ? ' (' + info.code + ')' : '') + '. If Deplao was closed or restarted, open it and try again.';
        case 'no_answer':
            return 'Deplao closed the connection without answering. If Deplao was closed or restarted, open it and try again.';
        case 'bad_reply':
            return 'Deplao sent a reply this bridge cannot read' + (info.status ? ' (HTTP ' + info.status + ')' : '') + '. Make sure the address points to Deplao and that Deplao and the bridge are the same version.';
        case 'http_error':
            return 'Deplao answered HTTP ' + info.status + '.' + said;
        default:
            return 'The bridge hit an unexpected problem.' + said;
    }
}

/** Short, single-line text of a refusal as Deplao wrote it (its guards answer with a JSON-RPC style body). */
function serverMessageOf(text) {
    if (!text) return '';
    let found = '';
    try {
        const body = JSON.parse(text);
        if (isObject(body) && isObject(body.error) && typeof body.error.message === 'string') found = body.error.message;
        else if (isObject(body) && typeof body.message === 'string') found = body.message;
    } catch (err) {
        found = /^\s*</.test(text) ? '' : text;
    }
    return found.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
}

function failureForStatus(status, bodyText, label) {
    const serverMessage = serverMessageOf(bodyText);
    const kinds = { 401: 'unauthorized', 403: 'forbidden', 404: 'off', 413: 'too_large', 429: 'blocked', 503: 'unavailable' };
    const reason = kinds[status] || 'http_error';
    return new BridgeError(reason, failureText(reason, { serverMessage, url: label, status }), status);
}

/** A Node socket / HTTP error as something a person can act on. */
function failureForError(err, label) {
    if (err instanceof BridgeError) return err;
    const code = err && err.code;
    if (code === 'ECONNREFUSED') return new BridgeError('not_running', failureText('not_running', { url: label }));
    if (code === 'CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return new BridgeError('timeout', failureText('timeout', { url: label }));
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
        return new BridgeError('unreachable', failureText('unreachable', { url: label }));
    }
    if (code === 'ERR_INVALID_CHAR' || code === 'ERR_INVALID_HTTP_TOKEN') return new BridgeError('bad_token_chars', failureText('bad_token_chars'));
    if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED' || code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'UND_ERR_SOCKET') {
        return new BridgeError('connection_lost', failureText('connection_lost', { code }));
    }
    return new BridgeError('connection_lost', failureText('connection_lost', { code: code || (err && err.name) || '' }));
}

function rpcError(id, failure) {
    const data = { source: 'deplao-mcp-bridge', reason: failure.reason };
    if (failure.status) data.status = failure.status;
    return { jsonrpc: '2.0', id, error: { code: ERROR_CODE, message: failure.message, data } };
}

// ── Header values ───────────────────────────────────────────────────────────────────────────────────────────────

/** A value that is not plain printable ASCII (or looks like the sentinel itself) travels as =?base64?...?= (SEP-2243). */
function encodeParamValue(value) {
    const text = String(value);
    let plain = text.length > 0 && text === text.trim() && !(text.startsWith('=?base64?') && text.endsWith('?='));
    if (plain) {
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            if (c !== 9 && (c < 32 || c > 126)) { plain = false; break; }
        }
    }
    return plain ? text : '=?base64?' + Buffer.from(text, 'utf8').toString('base64') + '?=';
}

function primitiveToString(value) {
    if (typeof value === 'string') return value;
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) return String(value);
    return undefined;
}

/** Inputs of a tool schema that must be mirrored in Mcp-Param-<Name> headers: x-mcp-header on a chain of "properties". */
function scanParamDeclarations(schema) {
    const found = [];
    const walk = function (node, keys) {
        if (!isObject(node)) return;
        const name = node['x-mcp-header'];
        if (keys.length > 0 && typeof name === 'string' && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) && ['string', 'integer', 'boolean'].indexOf(node.type) >= 0) {
            found.push({ keys, name });
        }
        if (isObject(node.properties)) {
            for (const key of Object.keys(node.properties)) walk(node.properties[key], keys.concat(key));
        }
    };
    walk(schema, []);
    return found;
}

function learnTools(result) {
    if (!isObject(result) || !Array.isArray(result.tools)) return;
    for (const tool of result.tools) {
        if (!isObject(tool) || typeof tool.name !== 'string') continue;
        const declared = scanParamDeclarations(tool.inputSchema);
        if (declared.length > 0) toolParams.set(tool.name, declared);
        else toolParams.delete(tool.name);
    }
}

function paramHeaders(toolName, args) {
    const out = {};
    for (const decl of toolParams.get(toolName) || []) {
        let node = args;
        for (const key of decl.keys) node = isObject(node) ? node[key] : undefined;
        if (node === undefined || node === null) continue;
        const text = primitiveToString(node);
        if (text !== undefined) out['Mcp-Param-' + decl.name] = encodeParamValue(text);
    }
    return out;
}

/** The headers that tell Deplao which protocol era a message belongs to (see the header of this file). */
function protocolHeaders(msg, isRequest) {
    const params = isObject(msg.params) ? msg.params : null;
    const meta = params && isObject(params._meta) ? params._meta : null;
    const claimed = meta && typeof meta[PROTOCOL_VERSION_KEY] === 'string' ? meta[PROTOCOL_VERSION_KEY] : '';
    const out = {};
    if (claimed) {
        out['MCP-Protocol-Version'] = claimed;
        out['Mcp-Method'] = String(msg.method);
        if (isRequest) {
            const field = Object.prototype.hasOwnProperty.call(NAME_HEADER_FIELD, msg.method) ? NAME_HEADER_FIELD[msg.method] : '';
            if (field && typeof params[field] === 'string') out['Mcp-Name'] = encodeParamValue(params[field]);
            if (msg.method === 'tools/call' && typeof params.name === 'string') Object.assign(out, paramHeaders(params.name, params.arguments));
        }
    } else if (state.negotiatedVersion && msg.method !== 'initialize') {
        out['MCP-Protocol-Version'] = state.negotiatedVersion;
    }
    return out;
}

function noteAgent(msg) {
    const params = isObject(msg.params) ? msg.params : null;
    if (!params) return;
    let info = null;
    if (msg.method === 'initialize' && isObject(params.clientInfo)) info = params.clientInfo;
    else if (isObject(params._meta) && isObject(params._meta[CLIENT_INFO_KEY])) info = params._meta[CLIENT_INFO_KEY];
    if (info && typeof info.name === 'string' && info.name.trim()) {
        state.agent = { name: printable(info.name, 60), version: typeof info.version === 'string' ? printable(info.version, 30) : '' };
    }
}

/** After initialize only the User-Agent can say which app is calling, so it names the app (Deplao shows it in the connection card). */
function userAgent() {
    const own = BRIDGE_NAME + '-bridge/' + BRIDGE_VERSION;
    if (!state.agent) return own;
    return state.agent.name + (state.agent.version ? '/' + state.agent.version : '') + ' (via ' + own + ')';
}

function requestHeaders(job, length) {
    const headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'Authorization': 'Bearer ' + state.token,
        'User-Agent': userAgent(),
        'Content-Length': String(length),
    };
    return Object.assign(headers, protocolHeaders(job.msg, job.kind === 'request'));
}

// ── SSE ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Incremental parser of a text/event-stream body. `onData(text)` runs for every event that carries data, in order. Comments
 * (keep-alive lines), empty events (the priming event of a resumable stream), id and retry are ignored. Lines may end in
 * LF, CR or CRLF and chunks may cut anywhere, a multi-byte character excepted (the caller decodes UTF-8 first).
 */
function createSseParser(onData) {
    let parts = [];
    let skipLf = false;
    let started = false;
    let eventName = '';
    let dataLines = [];
    const dispatch = function () {
        const data = dataLines.join('\n');
        const name = eventName;
        eventName = '';
        dataLines = [];
        if (data !== '' && (name === '' || name === 'message')) onData(data);
    };
    const line = function (text) {
        if (text === '') { dispatch(); return; }
        if (text.charCodeAt(0) === 58) return;
        const colon = text.indexOf(':');
        const field = colon < 0 ? text : text.slice(0, colon);
        let value = colon < 0 ? '' : text.slice(colon + 1);
        if (value.charCodeAt(0) === 32) value = value.slice(1);
        if (field === 'data') dataLines.push(value);
        else if (field === 'event') eventName = value;
    };
    const breaks = /\r\n|\n|\r/g;
    return {
        feed(chunk) {
            let text = chunk;
            if (!started) { started = true; if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); }
            if (skipLf) { skipLf = false; if (text.charCodeAt(0) === 10) text = text.slice(1); }
            let start = 0;
            let match;
            breaks.lastIndex = 0;
            while ((match = breaks.exec(text)) !== null) {
                const piece = text.slice(start, match.index);
                const full = parts.length > 0 ? parts.join('') + piece : piece;
                parts = [];
                line(full);
                start = match.index + match[0].length;
                if (match[0] === '\r' && start === text.length) skipLf = true;
            }
            if (start < text.length) parts.push(text.slice(start));
        },
        /** The stream ended: an event cut off before its blank line is still handed over (the caller drops it if it is not JSON). */
        end() {
            if (parts.length > 0) { line(parts.join('')); parts = []; }
            dispatch();
        },
    };
}

// ── HTTP ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One POST. `onEvent(text)` runs, while the reply arrives, for every SSE event that carries data. A JSON or error body is
 * handed back whole in the result. Rejects with the socket error, or with code ABORTED when job.abort() ran.
 */
function exchange(job, target, headers, body, onEvent) {
    return new Promise(function (resolve, reject) {
        const url = target.url;
        const secure = url.protocol === 'https:';
        const hostname = url.hostname.replace(/^\[|\]$/g, '');
        let settled = false;
        let req;
        const finish = function (fn, value) {
            if (settled) return;
            settled = true;
            job.abort = null;
            fn(value);
        };
        try {
            req = (secure ? https : http).request({
                protocol: url.protocol,
                hostname,
                port: url.port || (secure ? 443 : 80),
                path: url.pathname + url.search,
                method: 'POST',
                headers,
                // A new connection per request: nothing is reused after Deplao closes an idle socket, so a POST is never
                // replayed by mistake, and nothing keeps this process alive after stdin closes.
                agent: false,
                // "localhost" may resolve to ::1 first, Deplao listens on 127.0.0.1.
                ...(hostname.toLowerCase() === 'localhost' ? { family: 4 } : {}),
            });
        } catch (err) {
            reject(err);
            return;
        }
        job.abort = function () {
            const err = new Error('aborted');
            err.code = 'ABORTED';
            finish(reject, err);
            req.destroy();
        };
        req.on('socket', function (socket) {
            if (!socket.connecting) return;
            // The timeout covers connecting only: a tool may legitimately take long to answer.
            socket.setTimeout(CONNECT_TIMEOUT_MS);
            socket.once('connect', function () { socket.setTimeout(0); });
            socket.once('timeout', function () {
                const err = new Error('connect timeout');
                err.code = 'CONNECT_TIMEOUT';
                req.destroy(err);
            });
        });
        req.on('error', function (err) { finish(reject, err); });
        req.on('response', function (res) {
            const status = res.statusCode || 0;
            const type = String(res.headers['content-type'] || '').toLowerCase();
            const ok = status >= 200 && status < 300;
            res.on('error', function (err) { finish(reject, err); });
            res.on('close', function () {
                if (!res.complete) {
                    const err = new Error('connection closed before the reply was complete');
                    err.code = 'ECONNRESET';
                    finish(reject, err);
                }
            });
            if (ok && type.indexOf('text/event-stream') === 0) {
                res.setEncoding('utf8');
                const parser = createSseParser(onEvent);
                res.on('data', function (chunk) {
                    try { parser.feed(chunk); } catch (err) { log('cannot read an event: ' + err.message); }
                });
                res.on('end', function () {
                    try { parser.end(); } catch (err) { log('cannot read the last event: ' + err.message); }
                    finish(resolve, { status, kind: 'sse', text: '' });
                });
                return;
            }
            const limit = ok ? MAX_REPLY_BYTES : MAX_ERROR_BODY_BYTES;
            const chunks = [];
            let size = 0;
            res.on('data', function (chunk) {
                size += chunk.length;
                if (size <= limit) { chunks.push(chunk); return; }
                if (ok) {
                    finish(reject, new BridgeError('bad_reply', failureText('bad_reply', { status })));
                    req.destroy();
                }
            });
            res.on('end', function () {
                finish(resolve, { status, kind: 'body', text: Buffer.concat(chunks).toString('utf8') });
            });
        });
        req.end(body);
    });
}

// ── Jobs: one message in, one HTTP exchange, the answer out ────────────────────────────────────────────────────

function writeMessage(message) {
    if (shuttingDown) return;
    let line;
    try { line = JSON.stringify(message); } catch (err) { log('cannot serialize a message: ' + err.message); return; }
    try { process.stdout.write(line + '\n'); } catch (err) { log('cannot write to stdout: ' + err.message); }
}

function newJob(kind, msg, raw) {
    const job = {
        kind, msg, raw,
        id: msg.id,
        key: kind === 'request' ? idKey(msg.id) : null,
        method: typeof msg.method === 'string' ? msg.method : '',
        answered: false,
        cancelled: false,
        abort: null,
    };
    return job;
}

function cancelJob(job) {
    job.cancelled = true;
    if (job.abort) job.abort();
}

/** One JSON-RPC message from Deplao for this job. The final response of a request is remembered so none is invented later. */
function deliver(job, input) {
    if (job.cancelled || !isObject(input)) return;
    let message = input;
    const isResponse = typeof message.method !== 'string' && ('result' in message || 'error' in message);
    if (isResponse && job.kind === 'request') {
        // Errors of Deplao's HTTP guards and of the SDK have id null: the app is waiting for the id it sent.
        if ((message.id === null || message.id === undefined) && message.error !== undefined) message = Object.assign({}, message, { id: job.id });
        if (message.id === job.id && !job.answered) {
            job.answered = true;
            learn(job, message);
        } else if (message.id === job.id) {
            return;
        }
    }
    writeMessage(message);
}

function learn(job, message) {
    if (!isObject(message.result)) return;
    if (job.method === 'initialize' && typeof message.result.protocolVersion === 'string') state.negotiatedVersion = message.result.protocolVersion;
    if (job.method === 'tools/list') learnTools(message.result);
}

function deliverText(job, text, strict) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        if (strict) throw new BridgeError('bad_reply', failureText('bad_reply'));
        log('ignored an event that is not JSON');
        return;
    }
    if (Array.isArray(parsed)) parsed.forEach(function (item) { deliver(job, item); });
    else deliver(job, parsed);
}

function parseRpcError(text) {
    try {
        const body = JSON.parse(text);
        if (isObject(body) && body.jsonrpc === '2.0' && isObject(body.error) && typeof body.error.code === 'number') return body;
    } catch (err) { /* not JSON */ }
    return null;
}

async function send(job) {
    if (!state.token) throw new BridgeError('no_token', failureText('no_token'));
    const target = resolveTarget(process.env);
    noteAgent(job.msg);
    const body = Buffer.from(job.raw, 'utf8');
    const headers = requestHeaders(job, body.length);
    const started = Date.now();
    debug('-> ' + (job.method || 'response') + (job.key ? ' #' + job.id : ''));

    let reply;
    try {
        reply = await exchange(job, target, headers, body, function (data) { deliverText(job, data, false); });
    } catch (err) {
        if (job.cancelled) return;
        throw failureForError(err, target.label);
    }
    debug('<- ' + (job.method || 'response') + ' HTTP ' + reply.status + ' in ' + (Date.now() - started) + ' ms');
    if (job.cancelled) return;

    if (reply.status >= 200 && reply.status < 300) {
        if (reply.kind === 'body' && reply.text.trim() !== '') deliverText(job, reply.text, true);
    } else {
        const rpc = EXPLAINED_STATUS.has(reply.status) ? null : parseRpcError(reply.text);
        if (rpc && job.kind === 'request') deliver(job, rpc);
        else throw failureForStatus(reply.status, reply.text, target.label);
    }
    if (job.kind === 'request' && !job.answered && !job.cancelled) {
        // 202 / 204 is what a notification gets: Deplao took the request for one, so the reply is not one this bridge understands.
        const reason = reply.status === 202 || reply.status === 204 ? 'bad_reply' : 'no_answer';
        throw new BridgeError(reason, failureText(reason, { status: reply.status }));
    }
}

function failJob(job, err) {
    if (job.cancelled || job.answered) return;
    const failure = err instanceof BridgeError ? err : failureForError(err, '');
    if (job.kind === 'request') {
        writeMessage(rpcError(job.id, failure));
        debug('answered ' + job.method + ' with an error: ' + failure.reason);
    } else {
        log((job.method || 'message') + ' was not delivered (' + failure.reason + ')');
    }
}

function startJob(job) {
    active.add(job);
    if (job.key) requestsById.set(job.key, job);
    const isInit = job.kind === 'request' && job.method === 'initialize';
    // A 2025-era session learns its protocol version from initialize: whatever follows waits for the answer (clients do not
    // send before it anyway; this keeps the headers right when they do).
    const waitFor = isInit ? null : initPending;
    const run = (async function () {
        if (waitFor) await waitFor;
        if (job.cancelled) return;
        await send(job);
    })().catch(function (err) {
        try { failJob(job, err); } catch (inner) { log('unexpected problem: ' + (inner && inner.message)); }
    }).then(function () {
        active.delete(job);
        if (job.key && requestsById.get(job.key) === job) requestsById.delete(job.key);
        if (initPending === run) initPending = null;
        afterJob();
    });
    if (isInit) initPending = run;
}

function onMessage(msg, raw) {
    if (!isObject(msg)) { log('ignored a message that is not a JSON object'); return; }
    const hasMethod = typeof msg.method === 'string';
    const hasId = msg.id !== undefined && msg.id !== null;
    if (hasMethod && hasId) {
        if (idKey(msg.id) === null) { log('ignored a request whose id is neither a string nor a number'); return; }
        startJob(newJob('request', msg, raw));
    } else if (hasMethod) {
        if (msg.method === 'notifications/cancelled') {
            const params = isObject(msg.params) ? msg.params : {};
            const target = requestsById.get(idKey(params.requestId));
            if (target) {
                debug('cancelled ' + target.method + ' #' + target.id);
                cancelJob(target);
            }
            return;
        }
        startJob(newJob('notification', msg, raw));
    } else if (hasId && ('result' in msg || 'error' in msg)) {
        // An answer of the app to something Deplao asked: the stateless server asks nothing, but pass it on.
        startJob(newJob('response', msg, raw));
    } else if (hasId && idKey(msg.id) !== null) {
        writeMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } });
    } else {
        log('ignored a message that is not a JSON-RPC request, notification or response');
    }
}

function onLine(text) {
    if (shuttingDown) return;
    const line = text.replace(/\r$/, '').replace(/^\uFEFF/, '');
    if (line.trim() === '') return;
    let parsed;
    try {
        parsed = JSON.parse(line);
    } catch (err) {
        log('ignored a line that is not JSON');
        return;
    }
    if (Array.isArray(parsed)) parsed.forEach(function (item) { onMessage(item, JSON.stringify(item)); });
    else onMessage(parsed, line);
}

// ── Lifecycle ───────────────────────────────────────────────────────────────────────────────────────────────────

function shutdown(code) {
    if (shuttingDown) return;
    shuttingDown = true;
    if (drainTimer) clearTimeout(drainTimer);
    for (const job of Array.from(active)) cancelJob(job);
    const leave = function () { process.exit(code); };
    // Let what is already queued reach the pipe first; do not wait forever for an app that stopped reading.
    const guard = setTimeout(leave, 1000);
    if (guard.unref) guard.unref();
    try { process.stdout.write('', leave); } catch (err) { leave(); }
}

function afterJob() {
    if (stdinEnded && active.size === 0) shutdown(0);
}

function onStdinEnd() {
    if (stdinEnded) return;
    stdinEnded = true;
    if (active.size === 0) { shutdown(0); return; }
    drainTimer = setTimeout(function () { shutdown(0); }, DRAIN_MS);
    if (drainTimer.unref) drainTimer.unref();
}

/** Lines of stdin as UTF-8 text. Splits on the byte 0x0A (never part of a multi-byte character), so a message of any size works. */
function readStdin() {
    let pending = [];
    let pendingBytes = 0;
    let skipping = false;
    process.stdin.on('data', function (buf) {
        let start = 0;
        for (;;) {
            const nl = buf.indexOf(0x0a, start);
            if (nl === -1) break;
            const piece = buf.subarray(start, nl);
            start = nl + 1;
            if (skipping) { skipping = false; pending = []; pendingBytes = 0; continue; }
            const whole = pending.length > 0 ? Buffer.concat(pending.concat([piece])) : piece;
            pending = [];
            pendingBytes = 0;
            try { onLine(whole.toString('utf8')); } catch (err) { log('unexpected problem: ' + (err && err.message)); }
        }
        if (start < buf.length && !skipping) {
            const rest = buf.subarray(start);
            pending.push(rest);
            pendingBytes += rest.length;
            if (pendingBytes > MAX_LINE_BYTES) {
                log('dropped a message larger than ' + (MAX_LINE_BYTES / 1024 / 1024) + ' MB');
                pending = [];
                pendingBytes = 0;
                skipping = true;
            }
        }
    });
    process.stdin.on('end', function () {
        if (pending.length > 0 && !skipping) {
            const whole = Buffer.concat(pending);
            pending = [];
            try { onLine(whole.toString('utf8')); } catch (err) { log('unexpected problem: ' + (err && err.message)); }
        }
        onStdinEnd();
    });
    process.stdin.on('error', onStdinEnd);
}

function main() {
    state.token = readToken(process.env);
    state.debug = /^(1|true|yes|on)$/i.test(String(process.env.DEPLAO_MCP_DEBUG || ''));
    process.stdout.on('error', function (err) {
        if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED' || err.code === 'ECONNRESET')) shutdown(0);
        else log('stdout error: ' + (err && err.message));
    });
    process.stderr.on('error', function () { /* nowhere left to complain */ });
    process.on('uncaughtException', function (err) { log('unexpected error: ' + (err && err.stack ? err.stack : err)); });
    process.on('unhandledRejection', function (reason) { log('unexpected error: ' + (reason && reason.stack ? reason.stack : reason)); });
    ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(function (signal) { process.on(signal, function () { shutdown(0); }); });
    log('started, bridge ' + BRIDGE_VERSION + ', node ' + process.version + (state.token ? '' : ', no token set'));
    if (process.stdin.isTTY) log('waiting for MCP messages on stdin: an AI app starts this program, it is not meant to be typed into');
    readStdin();
}

module.exports = {
    BRIDGE_VERSION, defaultEndpointFile, resolveTarget, parseEndpointUrl, encodeParamValue, createSseParser,
    scanParamDeclarations, failureText,
};

if (require.main === module) main();
