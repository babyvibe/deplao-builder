/**
 * guard.ts: the checks a request must pass before it reaches the MCP protocol layer (docs/mcp/design.md §5.2 and §7).
 *
 * Pure on purpose: no sockets and no SDK, so every branch is unit tested and a rejected request never loads the SDK.
 * Order matters: cheap checks first, and nothing that reveals more than needed to a caller that is not allowed in.
 *
 *   1  path     exactly /mcp                                   404
 *   2  method   POST only                                      405 + Allow: POST
 *   3  enabled  mcp_enabled is on                              404 (an off server looks like no server)
 *   4  machine  not an employee machine, local workspace       503
 *   5  Host     host AND port must be the ones we serve        403 (DNS rebinding)
 *   6  Origin   absent, or in the allow list (empty in v1)     403 (a browser always sends it)
 *   7  source   tunnel headers 404; non-loopback 403 unless LAN is on
 *   8  token    Bearer dpm_..., brute force guard              401 / 429
 *
 * 127.0.0.1 is not authentication (every program and web page on the machine can reach it), so the token is always required.
 */
import * as os from 'os';
import type { IncomingHttpHeaders } from 'http';
import { isLoopback, normalizeIp } from '../../api/http/ip';
import { MCP_PATH, MCP_TOKEN_RE } from '../../../shared/mcp/types';
import type { McpAuthenticator, McpRequestAuth } from '../contracts';

/** The part of BruteForceGuard (api/http/RateLimiter.ts) the guard needs. */
export interface BruteForceLike {
    isBlocked(ip: string, now?: number): boolean;
    recordFailure(ip: string, now?: number): void;
}

export interface GuardRequest {
    method?: string;
    url?: string;
    headers: IncomingHttpHeaders;
    remoteAddress?: string;
}

export interface GuardDeps {
    authenticator: McpAuthenticator;
    bruteForce: BruteForceLike;
    enabled(): boolean;
    isEmployeeMachine(): boolean;
    isLocalWorkspace(): boolean;
    /** The port the listener is bound to (not the setting: tests bind port 0). */
    port(): number;
    allowLan(): boolean;
    /** Origins allowed to call (browser pages). Empty in v1: agents running on the machine send no Origin. */
    allowedOrigins(): readonly string[];
    /** Host names that reach this machine from the LAN (its IPv4 addresses and host name). Only used when allowLan(). */
    lanHostnames(): readonly string[];
    /** Extra host names: the tunnel host of phase D. */
    extraHosts?(): readonly string[];
    now?(): number;
}

export interface GuardPass {
    ok: true;
    auth: McpRequestAuth;
    ip: string;
}

export interface GuardRejection {
    ok: false;
    status: number;
    /** English, for the person reading the agent's log. Never includes the token. */
    message: string;
    headers?: Record<string, string>;
}

export type GuardResult = GuardPass | GuardRejection;

const LOCAL_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]', 'host.docker.internal'];
const TUNNEL_HEADERS = ['cf-connecting-ip', 'x-forwarded-for', 'ngrok-trace-id'];
const BLOCK_RETRY_AFTER_S = 600;

function reject(status: number, message: string, headers?: Record<string, string>): GuardRejection {
    return { ok: false, status, message, ...(headers ? { headers } : {}) };
}

function firstHeader(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/** Path without the query string; an absolute-form target ("http://host/mcp") does not match, on purpose. */
export function pathOf(url: string | undefined): string {
    const target = url || '';
    const query = target.indexOf('?');
    return query >= 0 ? target.slice(0, query) : target;
}

/**
 * "host", "host:port", "[::1]" or "[::1]:port", lower-cased. Anything else (user@host, a path, spaces, a trailing dot) is not
 * a Host header a client would send: null. A missing port means 80, as for http.
 */
export function parseHostHeader(value: string | undefined): { hostname: string; port: number } | null {
    if (typeof value !== 'string') return null;
    const host = value.trim().toLowerCase();
    if (!host || host.length > 255) return null;

    let hostname: string;
    let portText: string | undefined;
    if (host.startsWith('[')) {
        const end = host.indexOf(']');
        if (end < 0) return null;
        hostname = host.slice(0, end + 1);
        const rest = host.slice(end + 1);
        if (rest) {
            if (!rest.startsWith(':')) return null;
            portText = rest.slice(1);
        }
        if (!/^\[[0-9a-f:.]+\]$/.test(hostname)) return null;
    } else {
        const colon = host.lastIndexOf(':');
        if (colon >= 0) {
            hostname = host.slice(0, colon);
            portText = host.slice(colon + 1);
        } else {
            hostname = host;
        }
        if (!/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(hostname)) return null;
    }

    let port = 80;
    if (portText !== undefined) {
        if (!/^\d{1,5}$/.test(portText)) return null;
        port = Number(portText);
    }
    return { hostname, port };
}

/** The token of an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(header: string | string[] | undefined): string | null {
    const value = firstHeader(header);
    if (typeof value !== 'string') return null;
    const match = /^Bearer[ \t]+(\S+)$/i.exec(value.trim());
    return match ? match[1] : null;
}

/** A request that came through a tunnel or reverse proxy carries at least one of these. */
export function hasTunnelHeader(headers: IncomingHttpHeaders): boolean {
    return TUNNEL_HEADERS.some(name => headers[name] !== undefined);
}

function allowedHostnames(deps: GuardDeps): Set<string> {
    const out = new Set<string>(LOCAL_HOSTNAMES);
    if (deps.allowLan()) for (const name of deps.lanHostnames()) out.add(String(name).toLowerCase());
    if (deps.extraHosts) for (const name of deps.extraHosts()) out.add(String(name).toLowerCase());
    return out;
}

export function guardRequest(req: GuardRequest, deps: GuardDeps): GuardResult {
    if (pathOf(req.url) !== MCP_PATH) return reject(404, 'Not found.');
    if (req.method !== 'POST') return reject(405, 'Method not allowed. Use POST.', { Allow: 'POST' });
    if (!deps.enabled()) return reject(404, 'Not found.');
    if (deps.isEmployeeMachine()) return reject(503, 'The MCP server is not available on an employee machine.');
    if (!deps.isLocalWorkspace()) return reject(503, 'The MCP server is not available while a remote workspace is open.');

    // DNS rebinding: a web page can make the browser call 127.0.0.1:<port> under an attacker's host name.
    const host = parseHostHeader(firstHeader(req.headers.host));
    if (!host || host.port !== deps.port() || !allowedHostnames(deps).has(host.hostname)) {
        return reject(403, 'Host header not allowed.');
    }

    // Programs on the machine send no Origin. A browser always does, and its page is not an agent.
    const originHeader = firstHeader(req.headers.origin);
    if (originHeader !== undefined && originHeader.trim() !== '') {
        const origin = originHeader.trim().toLowerCase();
        if (!deps.allowedOrigins().some(allowed => allowed.toLowerCase() === origin)) return reject(403, 'Origin not allowed.');
    }

    // Phase A serves the machine itself (and the LAN when switched on). A tunnel is phase D: until then it is "not found".
    if (hasTunnelHeader(req.headers)) return reject(404, 'Not found.');
    const ip = normalizeIp(req.remoteAddress);
    if (!isLoopback(ip) && !deps.allowLan()) return reject(403, 'Connections from other machines are switched off.');

    const token = bearerToken(req.headers.authorization);
    const challenge = { 'WWW-Authenticate': 'Bearer' };
    if (!token) return reject(401, 'Missing bearer token. Send "Authorization: Bearer <token>" with the token of an MCP connection.', challenge);
    if (token.startsWith('dpk_')) {
        // Not a failed guess: someone pasted the wrong kind of key. Say what to do instead of counting it against them.
        return reject(401, 'This is a Public API key (dpk_). MCP needs its own token: create an MCP connection in Deplao (Tools > AI Agent Connections (MCP)) and use that token (dpm_).', challenge);
    }

    // Like the Public API: a valid token always passes, even from a blocked address. Only wrong tokens are counted.
    const auth = MCP_TOKEN_RE.test(token) ? deps.authenticator.verify(token) : null;
    if (auth) return { ok: true, auth, ip };

    const now = deps.now ? deps.now() : Date.now();
    deps.bruteForce.recordFailure(ip, now);
    if (deps.bruteForce.isBlocked(ip, now)) {
        return reject(429, 'Too many wrong tokens from this address. Try again in a few minutes.', { 'Retry-After': String(BLOCK_RETRY_AFTER_S) });
    }
    return reject(401, 'Invalid, revoked or expired token.', challenge);
}

/** IPv4 addresses and host name of this machine, for the Host check when LAN access is on. */
export function machineLanHostnames(): string[] {
    const out: string[] = [];
    try {
        for (const list of Object.values(os.networkInterfaces())) {
            for (const entry of list || []) {
                if (entry.family === 'IPv4' && !entry.internal) out.push(entry.address);
            }
        }
        const name = os.hostname().trim().toLowerCase();
        if (name) out.push(name);
    } catch { /* an interface query can fail on odd systems: loopback hosts still work */ }
    return out;
}
