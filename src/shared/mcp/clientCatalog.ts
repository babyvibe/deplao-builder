/**
 * AI agent catalog for the Tools -> AI agents (MCP) page.
 *
 * Pure data and pure builders (no Electron, Node or DOM imports): step 1 of the connect dialog lists these agents and
 * step 3 shows what `buildGuide()` returns (command, JSON or fields to paste, always with the connection's token).
 * Formats: docs/mcp/research.md section 3, each one checked against the vendor's own documentation. The catalog keeps
 * the names people still search for: Cursor (now Grok Build) and Windsurf (now Devin Desktop).
 */
import { tr } from '../i18n';

export const MCP_SERVER_NAME = 'deplao';
/** Shown instead of the token when the token is not known (re-install of an existing connection). */
export const MCP_TOKEN_PLACEHOLDER = '<token>';
/** Environment variable the stdio bridge reads the token from. */
export const MCP_TOKEN_ENV = 'DEPLAO_MCP_TOKEN';
/** The question every guide ends with, to try the new connection. */
function sampleQuestion(): string {
    return tr('Hôm nay khách nào chưa được trả lời?');
}

export type McpOs = 'windows' | 'mac' | 'linux';
export type McpAgentKind = 'cli' | 'json' | 'deeplink' | 'mcpb' | 'remote' | 'other';
/** Small labels on the agent tiles. 'one_tap' is for agents the app installs in one press: it opens their install link, or saves and opens their package (Claude Desktop). */
export type McpAgentBadge = 'one_tap' | 'paste_command' | 'paste_config' | 'needs_internet' | 'coming_soon';

export interface McpStdioBridge {
    command: string;
    args: string[];
    env: Record<string, string>;
}

export interface McpInstallContext {
    /** http://127.0.0.1:<port>/mcp */
    url: string;
    /** null when the token is not known (re-install): the guide shows a placeholder. */
    token: string | null;
    serverName: string;
    /** From McpStatus.stdioBridge, null until the bridge is packaged. */
    stdioBridge: McpStdioBridge | null;
    os: McpOs;
}

export interface McpInstallCode {
    /** Short caption above the block ("Lệnh", "Tệp cấu hình"). */
    label?: string;
    language: 'bash' | 'powershell' | 'json' | 'toml' | 'text';
    code: string;
}

export interface McpInstallField {
    label: string;
    value: string;
}

export interface McpInstallStep {
    text: string;
    code?: McpInstallCode;
    /** Label + value pairs, each with its own copy button (n8n, "Khác"). */
    fields?: McpInstallField[];
    /** Muted line under the step. */
    hint?: string;
}

export interface McpInstallGuide {
    /** "Cài vào Cursor" */
    title: string;
    steps: McpInstallStep[];
    /** Short remarks under the steps. */
    notes: string[];
    sampleQuestion: string;
    /** Set when this agent cannot be installed yet: the UI shows the message and offers the fallback agent. */
    unavailable?: { message: string; fallbackAgentId: string };
}

/** URL schemes of the install links. src/services/mcp/clients/deeplinks.ts has the allow list the main process checks. */
export type McpDeeplinkScheme = 'cursor' | 'vscode' | 'vscode-insiders' | 'lmstudio';

/** One install link: the whole URL (the token is inside it: never print or log it) and the scheme it opens. */
export interface McpDeeplink {
    scheme: McpDeeplinkScheme;
    url: string;
    /** Short caption for an agent with several links ("VS Code", "VS Code Insiders"). */
    label: string;
}

export interface McpAgent {
    /** Stored as McpConnectionView.clientId. */
    id: string;
    name: string;
    /** BrandKey of the logo (src/ui/components/common/brand), null = letter tile. Kept a string so this file stays pure. */
    brand: string | null;
    kind: McpAgentKind;
    badges: McpAgentBadge[];
    /** Listed but not selectable (needs the remote access phase). */
    disabled?: boolean;
    buildGuide(ctx: McpInstallContext): McpInstallGuide;
    /** The main one-tap install link (the first of `deeplinks`). The dialog shows the steps as the way by hand. */
    deeplink?(ctx: McpInstallContext): string | null;
    /** Every install link of the agent, as data. Only the main process opens them (mcp:clients:openLink). */
    deeplinks?(ctx: McpInstallContext): McpDeeplink[];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

export function detectMcpOs(userAgent: string | null | undefined): McpOs {
    const ua = (userAgent || '').toLowerCase();
    if (ua.includes('windows') || ua.includes('win32') || ua.includes('win64')) return 'windows';
    if (ua.includes('mac') || ua.includes('darwin')) return 'mac';
    if (ua.includes('linux') || ua.includes('x11')) return 'linux';
    return 'windows';
}

/** The token the guide prints, or the placeholder when it is not known. */
function tokenOf(ctx: McpInstallContext): string {
    return ctx.token || MCP_TOKEN_PLACEHOLDER;
}

function bearer(ctx: McpInstallContext): string {
    return `Bearer ${tokenOf(ctx)}`;
}

/** "~/.cursor/mcp.json" on macOS / Linux, "%USERPROFILE%\.cursor\mcp.json" on Windows. `rel` uses forward slashes. */
function homePath(os: McpOs, rel: string): string {
    return os === 'windows' ? `%USERPROFILE%\\${rel.replace(/\//g, '\\')}` : `~/${rel}`;
}

/** Ctrl+Shift+P / Cmd+Shift+P */
function paletteKeys(os: McpOs): string {
    return os === 'mac' ? 'Cmd+Shift+P' : 'Ctrl+Shift+P';
}

function jsonCode(value: unknown, label?: string): McpInstallCode {
    return { label, language: 'json', code: JSON.stringify(value, null, 2) };
}

/** `{ url, headers }`: the server entry of Cursor, LM Studio, Windsurf, Zed and JetBrains (the others add keys to it; Antigravity uses `serverUrl`). */
function httpServerEntry(ctx: McpInstallContext): { url: string; headers: { Authorization: string } } {
    return { url: ctx.url, headers: { Authorization: bearer(ctx) } };
}

/** What an agent that only starts a program runs: the stdio bridge, with the token in its environment. */
function stdioServerEntry(bridge: McpStdioBridge, token: string): { command: string; args: string[]; env: Record<string, string> } {
    return { command: bridge.command, args: [...bridge.args], env: { ...bridge.env, [MCP_TOKEN_ENV]: token } };
}

/**
 * Key an agent's config file keeps its servers under: "mcpServers", except Zed ("context_servers").
 * Only the agents whose config is a JSON file are here (ChatGPT / Codex is TOML: CODEX_SERVERS_TABLE; n8n has a form). Claude
 * Code's guide is a command, but the file that command writes (~/.claude.json, user scope) is JSON, so Deplao can write it too.
 */
const CONFIG_ROOT_KEYS: Readonly<Record<string, string>> = {
    'claude-desktop': 'mcpServers',
    'claude-code': 'mcpServers',
    cursor: 'mcpServers',
    vscode: 'mcpServers',
    'gemini-cli': 'mcpServers',
    antigravity: 'mcpServers',
    windsurf: 'mcpServers',
    cline: 'mcpServers',
    zed: 'context_servers',
    'lm-studio': 'mcpServers',
    jetbrains: 'mcpServers',
};

export function mcpConfigRootKey(agentId: string): string | null {
    return Object.prototype.hasOwnProperty.call(CONFIG_ROOT_KEYS, agentId) ? CONFIG_ROOT_KEYS[agentId] : null;
}

/**
 * The object an agent's config file holds under `<root key>.<serverName>`, exactly what the "paste this" guide of the agent shows
 * and what Deplao writes itself (src/services/mcp/clients/autoConfigure.ts). null: the agent has no JSON entry, or it cannot be
 * built (Claude Desktop needs the stdio bridge of this build).
 */
export function mcpServerEntry(agentId: string, ctx: McpInstallContext): Record<string, unknown> | null {
    switch (agentId) {
        case 'cursor':
        case 'lm-studio':
        case 'windsurf':
        case 'zed':
        case 'jetbrains':
            return httpServerEntry(ctx);
        case 'gemini-cli':
            // `gemini mcp add` writes { url, type: "http", headers }; "httpUrl" is the old key.
            return { type: 'http', ...httpServerEntry(ctx) };
        case 'antigravity':
            // Antigravity uses `serverUrl` with no `type` key ("httpUrl" is not supported).
            return { serverUrl: ctx.url, headers: { Authorization: bearer(ctx) } };
        case 'claude-code':
            // What `claude mcp add --transport http --scope user ... --header ...` puts into ~/.claude.json.
            return { type: 'http', ...httpServerEntry(ctx) };
        case 'cline':
            // Without "type" Cline assumes the old SSE transport.
            return { type: 'streamableHttp', ...httpServerEntry(ctx) };
        case 'vscode':
            return { type: 'http', ...httpServerEntry(ctx), tools: ['*'] };
        case 'claude-desktop':
            return ctx.stdioBridge ? stdioServerEntry(ctx.stdioBridge, tokenOf(ctx)) : null;
        default:
            return null;
    }
}

/** The table of MCP servers in ChatGPT's (Codex) config.toml. */
export const CODEX_SERVERS_TABLE = 'mcp_servers';

/** A TOML basic string: quotes, backslashes and control characters escaped (JSON.stringify would leave U+007F as it is). */
function tomlString(value: string): string {
    const escaped = value.replace(/["\\\u0000-\u0008\u000a-\u001f\u007f]/g, c => {
        if (c === '"' || c === '\\') return `\\${c}`;
        return `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    });
    return `"${escaped}"`;
}

/** A TOML key: bare when it can be, else quoted. */
function tomlKey(key: string): string {
    return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

/**
 * The [mcp_servers.<name>] table of ChatGPT (Codex), line by line: the header, the address, and the token as a fixed
 * Authorization header (ChatGPT counts that as a bearer token and does not ask for a sign-in). No environment variable: the app
 * reads it the same however it was started. The guide prints these lines and Deplao writes the same ones
 * (src/services/mcp/clients/autoConfigure.ts).
 */
export function codexServerLines(ctx: McpInstallContext): string[] {
    return [
        `[${CODEX_SERVERS_TABLE}.${tomlKey(ctx.serverName)}]`,
        `url = ${tomlString(ctx.url)}`,
        `http_headers = { Authorization = ${tomlString(bearer(ctx))} }`,
    ];
}

/** `{ <root key>: { deplao: <entry> } }`: the block the guides print for an agent with a JSON config file. */
function configDocument(agentId: string, ctx: McpInstallContext): Record<string, unknown> {
    const root = mcpConfigRootKey(agentId);
    const entry = mcpServerEntry(agentId, ctx);
    if (!root || !entry) throw new Error(`Agent ${agentId} has no JSON config entry`);
    return { [root]: { [ctx.serverName]: entry } };
}

/** Address of the same server as seen from inside Docker (n8n in a container). */
export function dockerUrl(url: string): string {
    return url.replace(/^(https?:\/\/)(127\.0\.0\.1|localhost|\[::1\])/i, '$1host.docker.internal');
}

/**
 * Package family name of Claude Desktop from the Microsoft Store. Windows keeps that build's files in
 * %LOCALAPPDATA%\Packages\<this>\LocalCache\Roaming\Claude instead of %APPDATA%\Claude.
 */
export const CLAUDE_DESKTOP_STORE_PACKAGE = 'Claude_pzs8sxrjxfjjc';

/** Config file of Claude Desktop per OS. */
function claudeDesktopConfigPath(os: McpOs): string {
    if (os === 'windows') return '%APPDATA%\\Claude\\claude_desktop_config.json';
    if (os === 'mac') return '~/Library/Application Support/Claude/claude_desktop_config.json';
    return '~/.config/Claude/claude_desktop_config.json';
}

/** Config file of the Microsoft Store build of Claude Desktop. */
function claudeDesktopStoreConfigPath(): string {
    return `%LOCALAPPDATA%\\Packages\\${CLAUDE_DESKTOP_STORE_PACKAGE}\\LocalCache\\Roaming\\Claude\\claude_desktop_config.json`;
}

/** MCP config file of Windsurf (now Devin Desktop) per OS. */
function windsurfConfigPath(os: McpOs): string {
    return os === 'windows' ? '%APPDATA%\\devin\\mcp_config.json' : '~/.config/devin/mcp_config.json';
}

/** Standard base64 of a UTF-8 string, without Buffer or btoa (this file runs in main, renderer and tests). */
export function toBase64Utf8(text: string): string {
    const bytes: number[] = [];
    for (let i = 0; i < text.length; i++) {
        let cp = text.charCodeAt(i);
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
            const lo = text.charCodeAt(i + 1);
            if (lo >= 0xdc00 && lo <= 0xdfff) {
                cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
                i++;
            }
        }
        if (cp < 0x80) bytes.push(cp);
        else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
        else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
        else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
        out += abc[b0 >> 2] + abc[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
        out += b1 === undefined ? '=' : abc[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
        out += b2 === undefined ? '=' : abc[b2 & 63];
    }
    return out;
}

/** "Claude Desktop", then "Claude Desktop 2", "Claude Desktop 3"... when the name is already taken (case-insensitive). */
export function uniqueConnectionName(base: string, existing: readonly string[]): string {
    const taken = new Set(existing.map(n => n.trim().toLowerCase()));
    const clean = base.trim() || 'AI agent';
    if (!taken.has(clean.toLowerCase())) return clean;
    for (let n = 2; n < 1000; n++) {
        const candidate = `${clean} ${n}`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${clean} ${Date.now()}`;
}

function guide(agentName: string, steps: McpInstallStep[], notes: string[] = []): McpInstallGuide {
    return {
        title: tr('Cài vào {{name}}', { name: agentName }),
        steps,
        notes,
        sampleQuestion: sampleQuestion(),
    };
}

function remoteUnavailable(agentName: string): McpInstallGuide {
    return {
        title: tr('Cài vào {{name}}', { name: agentName }),
        steps: [],
        notes: [],
        sampleQuestion: sampleQuestion(),
        unavailable: {
            message: tr('{{name}} cần địa chỉ Internet để nối vào Deplao. Tính năng này sẽ có ở bản cập nhật sau.', { name: agentName }),
            fallbackAgentId: 'other',
        },
    };
}

// ─── Install links ───────────────────────────────────────────────────────────

/** Cursor and LM Studio: `<prefix>name=<name>&config=<base64 of the server entry>` (the entry only, no name around it). */
function base64ConfigLink(prefix: string, ctx: McpInstallContext): string {
    const config = toBase64Utf8(JSON.stringify(httpServerEntry(ctx)));
    return `${prefix}name=${encodeURIComponent(ctx.serverName)}&config=${encodeURIComponent(config)}`;
}

/** VS Code and VS Code Insiders: `<scheme>:mcp/install?<URL-encoded JSON of { name, type, url, headers }>`. */
function vscodeLink(scheme: 'vscode' | 'vscode-insiders', ctx: McpInstallContext): string {
    const entry = { name: ctx.serverName, type: 'http', ...httpServerEntry(ctx) };
    return `${scheme}:mcp/install?${encodeURIComponent(JSON.stringify(entry))}`;
}

/** The first link of a list as plain text, or null: the shape of `McpAgent.deeplink`. */
function firstLink(links: McpDeeplink[]): string | null {
    return links.length > 0 ? links[0].url : null;
}

function cursorLinks(ctx: McpInstallContext): McpDeeplink[] {
    return [{ scheme: 'cursor', label: 'Cursor', url: base64ConfigLink('cursor://anysphere.cursor-deeplink/mcp/install?', ctx) }];
}

function vscodeLinks(ctx: McpInstallContext): McpDeeplink[] {
    return [
        { scheme: 'vscode', label: 'VS Code', url: vscodeLink('vscode', ctx) },
        { scheme: 'vscode-insiders', label: 'VS Code Insiders', url: vscodeLink('vscode-insiders', ctx) },
    ];
}

function lmStudioLinks(ctx: McpInstallContext): McpDeeplink[] {
    return [{ scheme: 'lmstudio', label: 'LM Studio', url: base64ConfigLink('lmstudio://add_mcp?', ctx) }];
}

// ─── Agents ──────────────────────────────────────────────────────────────────

const claudeDesktop: McpAgent = {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    brand: 'claude',
    kind: 'mcpb',
    badges: ['one_tap'],
    buildGuide(ctx) {
        if (!ctx.stdioBridge) {
            // Claude Desktop only speaks stdio here: no bridge packaged yet means nothing to put in its config.
            return {
                title: tr('Cài vào {{name}}', { name: 'Claude Desktop' }),
                steps: [],
                notes: [],
                sampleQuestion: sampleQuestion(),
                unavailable: {
                    message: tr('Bộ cài tự động cho Claude Desktop sẽ có ở bản cập nhật sau. Trong lúc chờ, bạn chọn mục "Khác" để lấy thông tin kết nối.'),
                    fallbackAgentId: 'other',
                },
            };
        }
        // The docs describe stdio servers only for this config file. Settings > Connectors (remote servers) connects from
        // Anthropic's cloud, so it never reaches 127.0.0.1.
        return guide('Claude Desktop', [
            {
                text: tr('Mở tệp cấu hình của Claude Desktop (Settings, Developer, Edit Config):'),
                code: { language: 'text', code: claudeDesktopConfigPath(ctx.os) },
                hint: ctx.os === 'windows'
                    ? tr('Claude cài từ Microsoft Store thì tệp nằm ở {{path}}', { path: claudeDesktopStoreConfigPath() })
                    : undefined,
            },
            {
                text: tr('Thêm đoạn này vào tệp. Nếu đã có mục "mcpServers" thì chỉ thêm mục "deplao" vào trong:'),
                code: jsonCode(configDocument('claude-desktop', ctx), tr('Cấu hình')),
            },
            { text: tr('Thoát hẳn Claude Desktop rồi mở lại.') },
        ], [
            tr('Mục Connectors của Claude Desktop (thêm máy chủ từ xa) kết nối từ máy chủ của Anthropic, không phải từ máy bạn, nên không dùng được với địa chỉ 127.0.0.1 của Deplao.'),
        ]);
    },
};

const claudeCode: McpAgent = {
    id: 'claude-code',
    name: 'Claude Code',
    brand: 'claude',
    kind: 'cli',
    badges: ['paste_command'],
    buildGuide(ctx) {
        // `claude mcp add --transport http <name> <url> --header "..."`; scope user = every folder (default is local). The
        // command writes mcpServers.deplao into ~/.claude.json: when ~/.claude exists Deplao offers to write that entry itself
        // (mcpServerEntry), and this command stays the way by hand.
        return guide('Claude Code', [
            {
                text: tr('Mở cửa sổ dòng lệnh (Terminal) và chạy lệnh này:'),
                code: {
                    label: tr('Lệnh'),
                    language: 'bash',
                    code: `claude mcp add --transport http --scope user ${ctx.serverName} ${ctx.url} --header "Authorization: ${bearer(ctx)}"`,
                },
            },
            {
                text: tr('Mở lại Claude Code rồi gõ /mcp để xem deplao đã nối chưa.'),
                hint: tr('Hoặc chạy "claude mcp list" trong Terminal.'),
            },
        ]);
    },
};

const cursor: McpAgent = {
    id: 'cursor',
    name: 'Cursor',
    brand: 'cursor',
    kind: 'deeplink',
    badges: ['one_tap'],
    buildGuide(ctx) {
        // ~/.cursor/mcp.json, key "mcpServers"; a remote server is { url, headers }. Grok Build (the new name) reads the same file.
        return guide('Cursor', [
            {
                text: tr('Mở tệp {{path}} (chưa có thì tạo mới) và dán đoạn này:', { path: homePath(ctx.os, '.cursor/mcp.json') }),
                code: jsonCode(configDocument('cursor', ctx), tr('Cấu hình')),
            },
            { text: tr('Mở lại Cursor, vào phần MCP (Customize hoặc Settings) và bật "deplao".') },
        ], [
            tr('Cursor nay mang tên Grok Build. Cách nối vẫn như trên.'),
        ]);
    },
    deeplinks: cursorLinks,
    deeplink: (ctx) => firstLink(cursorLinks(ctx)),
};

const vscode: McpAgent = {
    id: 'vscode',
    name: 'VS Code Copilot',
    brand: 'vscode',
    kind: 'deeplink',
    badges: ['one_tap'],
    buildGuide(ctx) {
        // Native Copilot harness: ~/.copilot/mcp-config.json (or $COPILOT_HOME), key "mcpServers", entry with "type": "http".
        // The old editor-managed mcp.json ("servers", ${input:...} prompts) is deprecated and has no secret prompt here.
        return guide('VS Code Copilot', [
            {
                text: tr('Mở tệp {{path}} (chưa có thì tạo mới) và dán đoạn này:', { path: homePath(ctx.os, '.copilot/mcp-config.json') }),
                code: jsonCode(configDocument('vscode', ctx), tr('Cấu hình')),
                hint: tr('Tệp này chứa token, đừng chia sẻ nó. Máy có biến COPILOT_HOME thì tệp nằm trong thư mục đó.'),
            },
            {
                text: tr('Mở lại VS Code, bấm {{keys}}, gõ "Chat: Open Customizations" rồi chọn MCP Servers. Thấy deplao đang chạy là xong.', { keys: paletteKeys(ctx.os) }),
            },
        ], [
            tr('Tệp mcp-config.json dùng chung với GitHub Copilot CLI. VS Code không thấy deplao thì dùng nút một chạm ở đầu trang.'),
            tr('Muốn tách token ra khỏi tệp, thay token bằng {{ref}} và đặt biến môi trường cùng tên trước khi mở VS Code.', { ref: '${DEPLAO_VSCODE_TOKEN}' }),
        ]);
    },
    deeplinks: vscodeLinks,
    deeplink: (ctx) => firstLink(vscodeLinks(ctx)),
};

const geminiCli: McpAgent = {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    brand: 'gemini',
    kind: 'cli',
    badges: ['paste_command'],
    buildGuide(ctx) {
        // `gemini mcp add` writes { url, type: "http", headers } to settings.json; its default scope is project, so ask for user.
        return guide('Gemini CLI', [
            {
                text: tr('Mở cửa sổ dòng lệnh (Terminal) và chạy lệnh này:'),
                code: {
                    label: tr('Lệnh'),
                    language: 'bash',
                    code: `gemini mcp add --transport http --scope user ${ctx.serverName} ${ctx.url} --header "Authorization: ${bearer(ctx)}"`,
                },
            },
            {
                text: tr('Hoặc thêm vào tệp {{path}}:', { path: homePath(ctx.os, '.gemini/settings.json') }),
                code: jsonCode(configDocument('gemini-cli', ctx), tr('Cấu hình')),
                hint: tr('Tệp này thường đã có nội dung khác. Giữ nguyên và chỉ thêm mục "mcpServers" (hoặc mục "deplao" trong đó).'),
            },
            {
                text: tr('Mở Gemini CLI rồi gõ /mcp để xem deplao đã nối chưa.'),
                hint: tr('Hoặc chạy "gemini mcp list" trong Terminal.'),
            },
        ]);
    },
};

const antigravity: McpAgent = {
    id: 'antigravity',
    name: 'Antigravity',
    brand: 'antigravity',
    kind: 'json',
    badges: ['paste_config'],
    buildGuide(ctx) {
        // Shared by the Antigravity App, the IDE and the `agy` CLI: ~/.gemini/config/mcp_config.json.
        // Older builds read ~/.gemini/antigravity/mcp_config.json. Entry uses `serverUrl`, no `type` key.
        return guide('Antigravity', [
            {
                text: tr('Mở tệp {{path}} (chưa có thì tạo mới) và dán đoạn này:', { path: homePath(ctx.os, '.gemini/config/mcp_config.json') }),
                code: jsonCode(configDocument('antigravity', ctx), tr('Cấu hình')),
                hint: tr('Tệp đã có server khác thì chỉ thêm mục "deplao" vào trong "mcpServers". Trong Antigravity, mở MCP Servers rồi chọn View raw config để mở đúng tệp.'),
            },
            {
                text: tr('Hoặc chạy lệnh này nếu máy có Antigravity CLI (agy):'),
                code: {
                    label: tr('Lệnh'),
                    language: 'bash',
                    code: `agy mcp add --type http -H "Authorization: ${bearer(ctx)}" ${ctx.serverName} ${ctx.url}`,
                },
            },
            {
                text: tr('Trong Antigravity mở MCP Servers rồi bấm Restart ở deplao (hoặc mở lại app).'),
                hint: tr('Dùng agy thì gõ /mcp hoặc chạy "agy mcp list".'),
            },
        ], [
            tr('App, IDE và CLI (agy) của Antigravity dùng chung tệp này, thêm một lần là cả ba đều thấy.'),
            tr('Bản Antigravity cũ dùng tệp {{path}} với cùng cấu trúc.', { path: homePath(ctx.os, '.gemini/antigravity/mcp_config.json') }),
        ]);
    },
};

// The Codex app is now part of the ChatGPT desktop app (the id stays 'codex': saved connections use it). The CLI is still
// `codex`, and one ~/.codex/config.toml serves the app, the CLI and the IDE extension. When ~/.codex is on the computer,
// Deplao writes the table itself ("Ghi cấu hình vào ChatGPT…"); these steps are the way by hand.
const codex: McpAgent = {
    id: 'codex',
    name: 'ChatGPT',
    brand: 'openai',
    kind: 'cli',
    badges: ['paste_config'],
    buildGuide(ctx) {
        // One [mcp_servers.<name>] table with the token in it (codexServerLines): no environment variable to set, and
        // `codex mcp add` has no flag for a fixed header, so there is no one-line command either.
        return guide('ChatGPT', [
            {
                text: tr('Mở tệp {{path}} (chưa có thì tạo mới) và dán đoạn này:', { path: homePath(ctx.os, '.codex/config.toml') }),
                code: { label: tr('Cấu hình'), language: 'toml', code: codexServerLines(ctx).join('\n') },
                hint: tr('Tệp đã có nội dung thì giữ nguyên và dán vào cuối tệp. Đã có mục [mcp_servers.deplao] thì thay mục đó.'),
            },
            {
                text: tr('Mở lại app ChatGPT (hoặc cửa sổ dòng lệnh nếu dùng Codex CLI).'),
                hint: tr('Chạy "codex mcp list" để xem deplao đã có trong danh sách chưa.'),
            },
        ]);
    },
};

const windsurf: McpAgent = {
    id: 'windsurf',
    name: 'Windsurf',
    brand: 'windsurf',
    kind: 'json',
    badges: ['paste_config'],
    buildGuide(ctx) {
        // Devin Desktop (the new name of Windsurf): ~/.config/devin/mcp_config.json, key "mcpServers", remote = { url, headers }
        // ("serverUrl" is accepted as an alias). Builds from before the rename read ~/.codeium/windsurf/mcp_config.json.
        return guide('Windsurf', [
            {
                text: tr('Mở tệp {{path}} (chưa có thì tạo mới) và dán đoạn này:', { path: windsurfConfigPath(ctx.os) }),
                code: jsonCode(configDocument('windsurf', ctx), tr('Cấu hình')),
                hint: tr('Trong app, mục "Open MCP config file" của menu MCP luôn mở đúng tệp của bản bạn đang dùng.'),
            },
            { text: tr('Trong Windsurf mở bảng MCP rồi bấm làm mới để thấy deplao.') },
        ], [
            tr('Windsurf nay mang tên Devin Desktop. Bản cũ trước khi đổi tên dùng tệp {{path}} với cùng cấu trúc.', { path: homePath(ctx.os, '.codeium/windsurf/mcp_config.json') }),
        ]);
    },
};

const cline: McpAgent = {
    id: 'cline',
    name: 'Cline',
    brand: 'cline',
    kind: 'json',
    badges: ['paste_config'],
    buildGuide(ctx) {
        // cline_mcp_settings.json, key "mcpServers"; a remote server needs "type": "streamableHttp" (without it Cline assumes SSE).
        return guide('Cline', [
            {
                text: tr('Trong Cline bấm biểu tượng MCP Servers, chọn tab Configure rồi bấm Configure MCP Servers để mở tệp cline_mcp_settings.json.'),
                hint: tr('Với Cline bản mới, tệp này nằm ở {{path}}.', { path: homePath(ctx.os, '.cline/data/settings/cline_mcp_settings.json') }),
            },
            {
                text: tr('Dán đoạn này vào tệp (nếu đã có "mcpServers" thì chỉ thêm mục "deplao"):'),
                code: jsonCode(configDocument('cline', ctx), tr('Cấu hình')),
            },
        ]);
    },
};

const zed: McpAgent = {
    id: 'zed',
    name: 'Zed',
    brand: 'zed',
    kind: 'json',
    badges: ['paste_config'],
    buildGuide(ctx) {
        // settings.json (JSON with comments), key "context_servers"; a remote server is { url, headers } (no headers = OAuth).
        return guide('Zed', [
            { text: tr('Trong Zed bấm {{keys}}, gõ "zed: open settings file" rồi Enter.', { keys: paletteKeys(ctx.os) }) },
            {
                text: tr('Thêm đoạn này vào tệp settings.json (nếu đã có "context_servers" thì chỉ thêm mục "deplao"):'),
                code: jsonCode(configDocument('zed', ctx), tr('Cấu hình')),
                hint: tr('Tệp này thường đã có nội dung khác. Giữ nguyên và chỉ chép phần bên trong dấu ngoặc nhọn ngoài cùng.'),
            },
            { text: tr('Lưu tệp rồi vào Settings, AI, MCP Servers: chấm xanh cạnh deplao (Server is active) là đã nối.') },
        ]);
    },
};

const lmStudio: McpAgent = {
    id: 'lm-studio',
    name: 'LM Studio',
    brand: 'lm-studio',
    kind: 'deeplink',
    badges: ['one_tap'],
    buildGuide(ctx) {
        // mcp.json follows Cursor's notation: key "mcpServers", remote = { url, headers } (LM Studio 0.3.17 and later).
        return guide('LM Studio', [
            { text: tr('Trong LM Studio mở thanh bên phải, vào tab Program, bấm Install rồi chọn Edit mcp.json.') },
            {
                text: tr('Dán đoạn này vào tệp (nếu đã có "mcpServers" thì chỉ thêm mục "deplao"):'),
                code: jsonCode(configDocument('lm-studio', ctx), tr('Cấu hình')),
                hint: tr('Tệp này nằm ở {{path}}.', { path: homePath(ctx.os, '.lmstudio/mcp.json') }),
            },
        ]);
    },
    deeplinks: lmStudioLinks,
    deeplink: (ctx) => firstLink(lmStudioLinks(ctx)),
};

const n8n: McpAgent = {
    id: 'n8n',
    name: 'n8n',
    brand: 'n8n',
    kind: 'json',
    badges: ['paste_config'],
    buildGuide(ctx) {
        // MCP Client Tool node, version 1.2 and later: Endpoint + Server Transport + Authentication. The token goes into a
        // "Bearer Auth" credential (field "Bearer Token"). host.docker.internal is on the Host allow list of the MCP server.
        return guide('n8n', [
            { text: tr('Trong n8n thêm node "MCP Client Tool" và nối vào node AI Agent.') },
            {
                text: tr('Điền các ô của node theo bảng này:'),
                fields: [
                    { label: tr('Endpoint'), value: ctx.url },
                    { label: tr('Server Transport'), value: 'HTTP Streamable' },
                    { label: tr('Authentication'), value: 'Bearer Auth' },
                ],
                hint: tr('n8n chạy trong Docker: dùng địa chỉ {{url}} thay cho Endpoint ở trên.', { url: dockerUrl(ctx.url) }),
            },
            {
                text: tr('Ở ô Credential to connect with chọn Create new credential, dán token vào ô Bearer Token rồi lưu:'),
                fields: [{ label: tr('Bearer Token'), value: tokenOf(ctx) }],
            },
        ], [
            tr('n8n phải được cài trên cùng máy với Deplao.'),
            tr('Node không có ô Server Transport thì cập nhật n8n lên bản mới.'),
        ]);
    },
};

const jetbrains: McpAgent = {
    id: 'jetbrains',
    name: 'JetBrains',
    brand: 'jetbrains',
    kind: 'json',
    badges: ['paste_config'],
    buildGuide(ctx) {
        // AI Assistant: Settings | Tools | AI Assistant | Model Context Protocol (MCP) > Add > New MCP Server (Streamable HTTP).
        // The JSON is { mcpServers: { name: { url, headers } } } without "type". Junie CLI reads ~/.junie/mcp/mcp.json alike.
        return guide('JetBrains', [
            { text: tr('Trong IDE vào Settings, Tools, AI Assistant, Model Context Protocol (MCP), bấm Add.') },
            {
                text: tr('Ở hộp thoại New MCP Server chọn Streamable HTTP, rồi dán đoạn này vào ô JSON configuration:'),
                code: jsonCode(configDocument('jetbrains', ctx), tr('Cấu hình')),
            },
            { text: tr('Chọn Server level (dùng cho mọi dự án hoặc chỉ dự án này), bấm OK rồi Apply. Cột Status báo đã nối là xong.') },
        ], [
            tr('Dùng Claude Agent trong AI Assistant: bật "Pass custom MCP servers" ở Settings, Tools, AI Assistant, Agents.'),
            tr('Junie CLI đọc tệp {{path}} với cùng cấu trúc.', { path: homePath(ctx.os, '.junie/mcp/mcp.json') }),
        ]);
    },
};

const other: McpAgent = {
    id: 'other',
    name: tr('Khác'),
    brand: null,
    kind: 'other',
    badges: ['paste_config'],
    buildGuide(ctx) {
        const steps: McpInstallStep[] = [
            {
                text: tr('Nếu agent cho thêm máy chủ MCP bằng địa chỉ (Streamable HTTP), điền các ô này:'),
                fields: [
                    { label: tr('Địa chỉ máy chủ'), value: ctx.url },
                    { label: tr('Tên header'), value: 'Authorization' },
                    { label: tr('Giá trị header'), value: bearer(ctx) },
                ],
            },
        ];
        if (ctx.stdioBridge) {
            const bridgeLine = [ctx.stdioBridge.command, ...ctx.stdioBridge.args].map(quoteArg).join(' ');
            const envLines = Object.entries({ ...ctx.stdioBridge.env, [MCP_TOKEN_ENV]: tokenOf(ctx) }).map(([k, v]) => `${k}=${v}`);
            steps.push({
                text: tr('Nếu agent chỉ hỗ trợ stdio, cho nó chạy lệnh này kèm các biến môi trường bên dưới:'),
                code: { label: tr('Lệnh'), language: 'text', code: bridgeLine },
                fields: envLines.map(line => ({ label: tr('Biến môi trường'), value: line })),
            });
        }
        return guide(tr('AI agent khác'), steps);
    },
};

function quoteArg(value: string): string {
    return /[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

// ChatGPT and Claude on the web (and phones) connect from their own cloud: they need a public HTTPS address, which comes
// with the remote access phase.
const chatgpt: McpAgent = {
    id: 'chatgpt',
    name: tr('ChatGPT web và điện thoại'),
    brand: 'openai',
    kind: 'remote',
    badges: ['needs_internet', 'coming_soon'],
    disabled: true,
    buildGuide: () => remoteUnavailable(tr('ChatGPT web và điện thoại')),
};

const claudeWeb: McpAgent = {
    id: 'claude-web',
    name: tr('Claude web và điện thoại'),
    brand: 'claude',
    kind: 'remote',
    badges: ['needs_internet', 'coming_soon'],
    disabled: true,
    buildGuide: () => remoteUnavailable(tr('Claude web và điện thoại')),
};

/**
 * Catalog order = order of the tiles in step 1 (the dialog moves agents found on this machine first and keeps
 * "Khác" last among the usable ones; disabled agents go in their own group at the end).
 */
export const MCP_AGENTS: readonly McpAgent[] = [
    claudeDesktop, claudeCode, cursor, vscode, geminiCli, antigravity, codex, windsurf, cline, zed, lmStudio, n8n, jetbrains,
    other,
    chatgpt, claudeWeb,
];

export function getMcpAgent(id: string | null | undefined): McpAgent | undefined {
    return MCP_AGENTS.find(a => a.id === id);
}

/** Agent a connection was made with, or the generic "Khác" entry when the id is unknown (old or removed agent). */
export function getMcpAgentOrOther(id: string | null | undefined): McpAgent {
    return getMcpAgent(id) || other;
}
