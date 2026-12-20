/**
 * McpPlatform.ts: the MCP server of Deplao (docs/mcp/design.md §3, §4, §5.2).
 *
 * A dedicated listener on 127.0.0.1:<mcp_port> (0.0.0.0 with mcp_allow_lan), independent of the Public API server and of
 * the api_enabled switch. One endpoint, POST /mcp, served by the official SDK for both protocol eras (protocol/McpProtocol.ts)
 * behind the guards of http/guard.ts. Tools reach Deplao data only through the in-process API (tools/).
 *
 * Costs nothing while MCP is off: getMcpPlatform() creates the object lazily, start() opens no port when the switch is off,
 * and the SDK is only required when the first /mcp request passes the guards.
 *
 * start() never picks another port: agents have the address written into their config, so a busy port is an error to show
 * (status().error PORT_IN_USE), not something to work around. While running it keeps <userData>/mcp/endpoint.json
 * ({ url, port, pid, version }, never a token) so tools on the same machine can find the server.
 *
 * Nothing thrown inside a request escapes handle(): an unexpected error becomes a 500 JSON-RPC error and a log line.
 */
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import type { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import { BruteForceGuard } from '../api/http/RateLimiter';
import { tr } from '../../shared/i18n';
import Logger from '../../utils/Logger';
import {
    MCP_DEFAULT_PORT, MCP_PATH, MCP_SETTING_DEFAULTS,
    type McpLastClient, type McpServerErrorCode, type McpSettingKey, type McpStatus,
} from '../../shared/mcp/types';
import type { McpAuditSink, McpAuthenticator, McpPromptProvider, McpRequestAuth, McpToolProvider } from './contracts';
import { guardRequest, machineLanHostnames, type BruteForceLike, type GuardDeps } from './http/guard';
import { BodyTooLargeError, ClientGoneError, readBody, sendJsonError, toWebRequest, writeWebResponse } from './http/nodeAdapter';
import { AgentNameBook } from './protocol/agentNames';
import { peekClient } from './protocol/clientInfo';
import { McpProtocol } from './protocol/McpProtocol';

/** Largest POST body: images travel as base64 inside tool arguments (docs/mcp/design.md §4). */
export const MCP_MAX_BODY_BYTES = 30 * 1024 * 1024;

type Value<T> = T | (() => T);

function read<T>(value: Value<T>): T {
    return typeof value === 'function' ? (value as () => T)() : value;
}

export interface McpPlatformDeps {
    authenticator: McpAuthenticator;
    audit: McpAuditSink;
    tools: McpToolProvider;
    /** Phase B. */
    prompts?: McpPromptProvider;
    settings: {
        port: Value<number>;
        allowLan: Value<boolean>;
        enabled: () => boolean;
    };
    appVersion: Value<string>;
    /** Folder of the app's data (Electron userData). Read when the listener opens, never before. */
    userDataDir: Value<string>;
    isEmployeeMachine: () => boolean;
    /** False while a remote (employee) workspace is open: there is no local data to serve. */
    isLocalWorkspace: () => boolean;
    /** First call ever on a connection, or the agent changed: the UI shows "connected" (mcp:connectionSeen). */
    onConnectionSeen?: (connectionId: string, lastClient: McpLastClient) => void;
    /** The status changed (listener opened / closed / failed). */
    onStatus?: (status: McpStatus) => void;

    // Hooks for tests and later phases; the production wiring leaves them out.
    bruteForce?: BruteForceLike;
    allowedOrigins?: () => readonly string[];
    lanHostnames?: () => readonly string[];
    extraHosts?: () => readonly string[];
    maxBodyBytes?: number;
    /** Tests: bind an ephemeral port (0) instead of the mcp_port setting. */
    ephemeralPort?: boolean;
    now?: () => number;
    counts?: () => { connections: number; activeConnections: number; pendingApprovals: number };
    settingsSnapshot?: () => Record<McpSettingKey, string>;
    /** How an agent that can only start a program runs the stdio bridge for `url` (clients/stdioBridge.ts). null = no bridge file. */
    stdioBridge?: (url: string) => McpStatus['stdioBridge'];
}

export class McpPlatform {
    private server: http.Server | null = null;
    private boundPort = 0;
    private starting: Promise<McpStatus> | null = null;
    private error: McpStatus['error'] = null;
    private endpointFile: string | null = null;
    private readonly protocol: McpProtocol;
    private readonly bruteForce: BruteForceLike;
    private readonly maxBodyBytes: number;
    private readonly now: () => number;
    private readonly guardDeps: GuardDeps;
    private readonly agentNames = new AgentNameBook();
    private hooks: Pick<McpPlatformDeps, 'onConnectionSeen' | 'onStatus'>;

    constructor(private readonly deps: McpPlatformDeps) {
        this.now = deps.now || (() => Date.now());
        this.maxBodyBytes = deps.maxBodyBytes && deps.maxBodyBytes > 0 ? deps.maxBodyBytes : MCP_MAX_BODY_BYTES;
        this.bruteForce = deps.bruteForce || new BruteForceGuard();
        this.hooks = { onConnectionSeen: deps.onConnectionSeen, onStatus: deps.onStatus };
        this.protocol = new McpProtocol({
            tools: deps.tools,
            prompts: deps.prompts,
            audit: deps.audit,
            appVersion: () => String(read(deps.appVersion) || 'dev'),
            maxBodyBytes: this.maxBodyBytes,
            now: this.now,
        });
        this.guardDeps = {
            authenticator: deps.authenticator,
            bruteForce: this.bruteForce,
            enabled: deps.settings.enabled,
            isEmployeeMachine: deps.isEmployeeMachine,
            isLocalWorkspace: deps.isLocalWorkspace,
            port: () => (this.boundPort || this.configuredPort()),
            allowLan: () => this.allowLan(),
            allowedOrigins: deps.allowedOrigins || (() => []),
            lanHostnames: deps.lanHostnames || machineLanHostnames,
            extraHosts: deps.extraHosts,
            now: this.now,
        };
    }

    /** The IPC layer attaches its renderer events here, so this file never imports Electron windows. */
    setHooks(hooks: Pick<McpPlatformDeps, 'onConnectionSeen' | 'onStatus'>): void {
        this.hooks = { ...this.hooks, ...hooks };
    }

    // ── Status ──────────────────────────────────────────────────────────────

    private configuredPort(): number {
        if (this.deps.ephemeralPort) return 0;
        const n = Math.trunc(Number(read(this.deps.settings.port)));
        // 0 would mean "any free port": never for a real setting, agents have the address written in their config.
        return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : MCP_DEFAULT_PORT;
    }

    private allowLan(): boolean {
        return read(this.deps.settings.allowLan) === true;
    }

    status(): McpStatus {
        const running = this.server !== null && this.server.listening;
        const port = running ? this.boundPort : this.configuredPort();
        const url = `http://127.0.0.1:${port}${MCP_PATH}`;
        let counts = { connections: 0, activeConnections: 0, pendingApprovals: 0 };
        try { if (this.deps.counts) counts = this.deps.counts(); } catch { /* a count is never worth failing the status */ }
        return {
            enabled: this.deps.settings.enabled(),
            running,
            port,
            url,
            allowLan: this.allowLan(),
            error: this.error,
            connections: counts.connections,
            activeConnections: counts.activeConnections,
            pendingApprovals: counts.pendingApprovals,
            settings: this.deps.settingsSnapshot ? this.deps.settingsSnapshot() : { ...MCP_SETTING_DEFAULTS },
            stdioBridge: this.stdioBridgeFor(url),
        };
    }

    private bridgeCache: { url: string; value: McpStatus['stdioBridge'] } | null = null;

    /** The bridge command only changes with the port; the file lookup is done once per address. */
    private stdioBridgeFor(url: string): McpStatus['stdioBridge'] {
        if (!this.deps.stdioBridge) return null;
        if (this.bridgeCache && this.bridgeCache.url === url) return this.bridgeCache.value;
        let value: McpStatus['stdioBridge'] = null;
        try {
            value = this.deps.stdioBridge(url);
        } catch (err) {
            Logger.debug(`[MCP] stdio bridge lookup failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        this.bridgeCache = { url, value };
        return value;
    }

    private emitStatus(): McpStatus {
        const status = this.status();
        try { if (this.hooks.onStatus) this.hooks.onStatus(status); } catch (err) { Logger.debug('[MCP] onStatus hook failed', err); }
        return status;
    }

    // ── Listener ────────────────────────────────────────────────────────────

    /**
     * Opens the listener. Does nothing (no port, no error) while mcp_enabled is off. A failure is reported in
     * status().error and never thrown; it never tries another port.
     */
    start(): Promise<McpStatus> {
        if (this.server) return Promise.resolve(this.status());
        if (!this.starting) {
            this.starting = this.open().finally(() => { this.starting = null; });
        }
        return this.starting;
    }

    private fail(code: McpServerErrorCode, message: string): McpStatus {
        this.error = { code, message };
        return this.emitStatus();
    }

    private async open(): Promise<McpStatus> {
        this.error = null;
        if (!this.deps.settings.enabled()) return this.emitStatus();
        if (this.deps.isEmployeeMachine()) {
            return this.fail('EMPLOYEE_MACHINE', tr('Kết nối AI Agent (MCP) chưa dùng được trên máy nhân viên'));
        }
        if (!this.deps.isLocalWorkspace()) {
            return this.fail('REMOTE_WORKSPACE', tr('Kết nối AI Agent (MCP) chỉ dùng được khi đang mở workspace trên máy này'));
        }

        const port = this.configuredPort();
        const host = this.allowLan() ? '0.0.0.0' : '127.0.0.1';
        const server = http.createServer((req, res) => { void this.handle(req, res); });
        // A 30 MB upload gets two minutes; slow-loris style clients do not hold a socket forever.
        server.requestTimeout = 120_000;
        server.headersTimeout = 30_000;
        server.on('connection', socket => socket.setNoDelay(true));

        try {
            await new Promise<void>((resolve, reject) => {
                const onError = (err: Error): void => { server.off('listening', onListening); reject(err); };
                const onListening = (): void => { server.off('error', onError); resolve(); };
                server.once('error', onError);
                server.once('listening', onListening);
                server.listen(port, host);
            });
        } catch (err: any) {
            try { server.close(); } catch { /* never listened */ }
            if (err && err.code === 'EADDRINUSE') {
                return this.fail('PORT_IN_USE', tr('Cổng {{port}} đang bị chương trình khác dùng. Đổi cổng trong Nâng cao hoặc đóng chương trình đó.', { port }));
            }
            Logger.warn(`[MCP] cannot listen on ${host}:${port}: ${err && err.message}`);
            return this.fail('LISTEN_FAILED', tr('Không mở được cổng {{port}} ({{reason}})', { port, reason: String((err && (err.code || err.message)) || '?') }));
        }

        // After listen() succeeded: errors on the open listener are logged, never thrown.
        server.on('error', err => Logger.warn(`[MCP] listener error: ${err.message}`));
        this.server = server;
        this.boundPort = (server.address() as AddressInfo).port;
        this.writeEndpointFile();
        Logger.info(`[MCP] listening on ${host}:${this.boundPort}`);
        return this.emitStatus();
    }

    /** Closes the listener and drops every open connection. Safe to call when it is not running. */
    async stop(): Promise<McpStatus> {
        if (this.starting) await this.starting.catch(() => undefined);
        const server = this.server;
        this.server = null;
        this.error = null;
        if (server) {
            await this.protocol.close();
            await new Promise<void>(resolve => {
                server.close(() => resolve());
                // Keep-alive sockets and open event streams would otherwise hold close() back.
                server.closeAllConnections();
            });
        }
        this.boundPort = 0;
        this.removeEndpointFile();
        return this.emitStatus();
    }

    /** After a port or LAN setting changed. */
    async restart(): Promise<McpStatus> {
        await this.stop();
        return this.start();
    }

    // ── endpoint.json ───────────────────────────────────────────────────────

    private writeEndpointFile(): void {
        try {
            const dir = path.join(String(read(this.deps.userDataDir)), 'mcp');
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, 'endpoint.json');
            const tmp = `${file}.${process.pid}.tmp`;
            const body = {
                url: `http://127.0.0.1:${this.boundPort}${MCP_PATH}`,
                port: this.boundPort,
                pid: process.pid,
                version: String(read(this.deps.appVersion) || 'dev'),
            };
            fs.writeFileSync(tmp, JSON.stringify(body, null, 2), 'utf8');
            fs.renameSync(tmp, file);
            this.endpointFile = file;
        } catch (err) {
            Logger.warn(`[MCP] cannot write endpoint.json: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private removeEndpointFile(): void {
        const file = this.endpointFile;
        this.endpointFile = null;
        if (!file) return;
        try {
            // Only our own file: another running Deplao may have written its own after a crash of ours.
            const current = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (current && current.pid === process.pid) fs.unlinkSync(file);
        } catch { /* already gone */ }
    }

    // ── Request ─────────────────────────────────────────────────────────────

    /** Serves one request. Never throws. */
    async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        try {
            await this.serve(req, res);
        } catch (err) {
            if (err instanceof ClientGoneError) return;
            Logger.error(`[MCP] request failed: ${err instanceof Error ? err.message : String(err)}`);
            try {
                if (!res.headersSent) sendJsonError(res, 500, 'Internal error.', { Connection: 'close' }, -32603);
                else if (!res.writableEnded) res.end();
            } catch { /* the socket is gone */ }
        }
    }

    private async serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        const verdict = guardRequest(
            { method: req.method, url: req.url, headers: req.headers, remoteAddress: req.socket.remoteAddress },
            this.guardDeps,
        );
        if (verdict.ok === false) {
            // Not reading the body: close the connection so an unauthenticated caller cannot make us swallow a huge upload.
            sendJsonError(res, verdict.status, verdict.message, { ...verdict.headers, Connection: 'close' });
            return;
        }

        const controller = new AbortController();
        res.once('close', () => { if (!res.writableFinished) controller.abort(); });

        let body: Buffer;
        try {
            body = await readBody(req, this.maxBodyBytes);
        } catch (err) {
            if (err instanceof BodyTooLargeError) {
                sendJsonError(res, 413, 'Request body is too large.', { Connection: 'close' }, -32600);
                return;
            }
            throw err;
        }

        let parsed: unknown;
        let parsedOk = false;
        if (body.length > 0) {
            try { parsed = JSON.parse(body.toString('utf8')); parsedOk = true; } catch { /* the SDK answers with its own parse error */ }
        }
        const client = peekClient(parsedOk ? parsed : undefined, req.headers['user-agent']);
        const agentName = this.agentNames.resolve(verdict.auth.connection.id, client, verdict.auth.connection.lastClient);
        this.touch(verdict.auth, verdict.ip, client);

        // The Host header passed the guard, so it is safe to build the URL from it.
        const request = toWebRequest(req, body, `http://${req.headers.host}${MCP_PATH}`, controller.signal, ['authorization']);
        const response = await this.protocol.handle(
            request,
            { auth: verdict.auth, requestId: randomUUID(), ip: verdict.ip, client, agentName, signal: controller.signal },
            parsedOk ? parsed : undefined,
        );
        await writeWebResponse(res, response, () => controller.abort());
    }

    private touch(auth: McpRequestAuth, ip: string, client: Partial<McpLastClient>): void {
        try {
            const notable = this.deps.authenticator.touch(auth.connection.id, { ip, client });
            if (notable && this.hooks.onConnectionSeen) {
                this.hooks.onConnectionSeen(auth.connection.id, { ...client, at: this.now() });
            }
        } catch (err) {
            // Usage statistics never block a call.
            Logger.debug('[MCP] touch failed', err);
        }
    }
}

// ── Singleton and production wiring ────────────────────────────────────────

let instance: McpPlatform | null = null;

/** The one McpPlatform of the app, built on first use (never at startup while MCP is off). */
export function getMcpPlatform(): McpPlatform {
    if (!instance) instance = new McpPlatform(productionDeps());
    return instance;
}

/** Tests: forget the singleton (does not stop a listener: call stop() first). */
export function resetMcpPlatformForTests(): void {
    instance = null;
}

/**
 * Real collaborators, all loaded on demand so importing this file costs nothing and runs under plain Node in tests.
 * Settings, auth and audit are the modules next to this one; the tool list comes from ./tools, the prompts from ./prompts.
 */
function productionDeps(): McpPlatformDeps {
    const settings = () => require('./settings') as typeof import('./settings');
    const connections = () => (require('./auth/McpConnectionService').default as typeof import('./auth/McpConnectionService').default).getInstance();
    const auditLog = () => (require('./audit/McpAuditLog').default as typeof import('./audit/McpAuditLog').default).getInstance();
    const runtime = () => require('../api/runtime') as typeof import('../api/runtime');
    // Requests waiting for the person in Deplao (phase B). A count is never worth failing the status: 0 when it cannot be read.
    const pendingApprovals = (): number => {
        try {
            return (require('./approval/SendApprovalService') as typeof import('./approval/SendApprovalService')).getSendApprovalService().pendingCount();
        } catch {
            return 0;
        }
    };

    let provider: McpToolProvider | null = null;
    const tools = (): McpToolProvider => provider || (provider = (require('./tools') as typeof import('./tools')).createToolProvider());
    let promptProvider: McpPromptProvider | null = null;
    const prompts = (): McpPromptProvider => promptProvider || (promptProvider = (require('./prompts') as typeof import('./prompts')).createPromptProvider());

    return {
        authenticator: {
            verify: token => connections().verify(token),
            touch: (id, info) => connections().touch(id, info),
        },
        audit: { record: entry => auditLog().record(entry) },
        tools: {
            list: auth => tools().list(auth),
            call: (name, args, ctx) => tools().call(name, args, ctx),
        },
        prompts: {
            list: auth => prompts().list(auth),
            get: (name, args, ctx) => prompts().get(name, args, ctx),
        },
        settings: {
            enabled: () => settings().getMcpSettingBool('mcp_enabled'),
            port: () => settings().getMcpSettingInt('mcp_port'),
            allowLan: () => settings().getMcpSettingBool('mcp_allow_lan'),
        },
        appVersion: () => runtime().appVersion(),
        // app.getPath('userData') is only valid after the app name is set (bootstrap): start() runs long after that.
        userDataDir: () => require('electron').app.getPath('userData') as string,
        isEmployeeMachine: () => runtime().appMode() === 'employee',
        isLocalWorkspace: () => runtime().isWorkspaceAvailable(),
        counts: () => ({ ...connections().counts(), pendingApprovals: pendingApprovals() }),
        settingsSnapshot: () => settings().getAllMcpSettings(),
        stdioBridge: url => (require('./clients/stdioBridge') as typeof import('./clients/stdioBridge')).stdioBridgeInfo(url),
    };
}
