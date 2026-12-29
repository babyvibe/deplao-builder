/**
 * mcpbBundle.ts: the Claude Desktop package (docs/mcp/plan.md C5). A .mcpb is a ZIP with a manifest.json; Claude Desktop opens
 * it, shows an install screen, asks for the fields of `user_config` (the token goes to the operating system key store because it
 * is `sensitive`) and runs the stdio bridge (resources/mcp/deplao-mcp.cjs) with its own Node. No Node install is needed.
 *
 * Built at the moment the person asks (no build step, no file in the repo), so the version is always the one of the running app.
 * The package never holds a token: the person pastes it into Claude Desktop, which hands it to the bridge as DEPLAO_MCP_TOKEN.
 *
 * Manifest format: https://github.com/modelcontextprotocol/mcpb (MANIFEST.md), manifest_version "0.3" (the default of the
 * official CLI; 0.4 only adds the Python "uv" server type). The official schema is strict: a key it does not know is an error.
 */
import * as fs from 'fs';
import * as path from 'path';
import { stdioBridgeScriptPath } from './stdioBridge';
import { buildZip, type ZipEntry } from './zipWriter';

export const MCPB_MANIFEST_VERSION = '0.3';
export const MCPB_FILE_STEM = 'Deplao';
export const MCPB_FILE_EXT = '.mcpb';

const SERVER_ENTRY = 'server/deplao-mcp.cjs';
const ICON_ENTRY = 'icon.png';
const HOMEPAGE = 'https://deplaoapp.com';
/** Environment variables the bridge reads (resources/mcp/deplao-mcp.cjs). */
const TOKEN_ENV = 'DEPLAO_MCP_TOKEN';
const URL_ENV = 'DEPLAO_MCP_URL';

export interface McpbManifest {
    manifest_version: typeof MCPB_MANIFEST_VERSION;
    name: string;
    display_name: string;
    version: string;
    description: string;
    author: { name: string; url: string };
    homepage: string;
    license: string;
    icon?: string;
    server: {
        type: 'node';
        entry_point: string;
        mcp_config: { command: string; args: string[]; env: Record<string, string> };
    };
    tools_generated: boolean;
    compatibility: { platforms: Array<'darwin' | 'win32' | 'linux'>; runtimes: { node: string } };
    user_config: Record<string, {
        type: 'string';
        title: string;
        description: string;
        required: boolean;
        sensitive?: boolean;
        default?: string;
    }>;
}

export type McpbErrorCode = 'BRIDGE_MISSING';

/** Something the package cannot be built without. The message is English and holds no path. */
export class McpbError extends Error {
    constructor(readonly code: McpbErrorCode, message: string) {
        super(message);
        this.name = 'McpbError';
    }
}

/** The parts of the package that come from disk. */
export interface McpbAssets {
    /** Bytes of deplao-mcp.cjs. */
    script: Buffer;
    /** PNG of the app icon, or null for a package without one. */
    icon?: Buffer | null;
}

// ─── Manifest ────────────────────────────────────────────────────────────────

/** The app version as a semver string (the manifest wants one): "26.12.4" stays, "dev" or "26.12" are made valid. */
export function mcpbVersion(appVersion: string): string {
    const text = String(appVersion ?? '').trim().replace(/^v/i, '');
    if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(text)) return text;
    const lead = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(text);
    return lead ? `${lead[1]}.${lead[2] ?? '0'}.${lead[3] ?? '0'}` : '0.0.0';
}

export function buildMcpbManifest(appVersion: string, options: { icon: boolean }): McpbManifest {
    const manifest: McpbManifest = {
        manifest_version: MCPB_MANIFEST_VERSION,
        name: 'deplao',
        display_name: 'Deplao',
        version: mcpbVersion(appVersion),
        description: 'Connects Claude to Deplao, the desktop app for Zalo, Messenger, Facebook Page, Telegram, WhatsApp and Instagram chats. '
            + 'Deplao must be open on this computer; what Claude may do is set in Deplao.',
        author: { name: 'Deplao', url: HOMEPAGE },
        homepage: HOMEPAGE,
        license: 'PolyForm-Shield-1.0.0',
        ...(options.icon ? { icon: ICON_ENTRY } : {}),
        server: {
            type: 'node',
            entry_point: SERVER_ENTRY,
            mcp_config: {
                command: 'node',
                args: ['${__dirname}/' + SERVER_ENTRY],
                env: {
                    [TOKEN_ENV]: '${user_config.token}',
                    [URL_ENV]: '${user_config.url}',
                },
            },
        },
        // The tools come from Deplao at run time, they are not listed here.
        tools_generated: true,
        compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18.0.0' } },
        user_config: {
            token: {
                type: 'string',
                title: 'Deplao MCP token',
                description: 'Token of the connection you created for Claude Desktop in Deplao (Tools > AI Agent Connections (MCP)). '
                    + 'Deplao shows it only once, when you create the connection.',
                required: true,
                sensitive: true,
            },
            url: {
                type: 'string',
                title: 'Deplao address (optional)',
                // The empty default matters: without a default a field left empty is not replaced and the bridge would get the
                // text "${user_config.url}" as its address.
                description: 'Leave empty: the bridge finds Deplao on this machine. Fill it in only if Deplao runs on another computer, '
                    + 'for example http://192.168.1.20:9920/mcp.',
                required: false,
                default: '',
            },
        },
    };
    return manifest;
}

// ─── Files that come from disk ───────────────────────────────────────────────

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPng(data: Buffer): boolean {
    return data.length > PNG_SIGNATURE.length && data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

/** The 128 px icon is about 23 KB, the original 1024 px one about 1.8 MB: the small one goes first. */
const ICON_FILES = ['icon_128.png', 'icon.png'];

function ancestors(start: string, levels: number): string[] {
    const out: string[] = [];
    let dir = start;
    for (let i = 0; i < levels; i++) {
        out.push(dir);
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
    }
    return out;
}

/**
 * Folders that may hold resources/icons/. Packaged: asarUnpack in package.json keeps resources/icons/** on disk, next to
 * app.asar (inside app.asar Electron's own fs reads it too). Unpackaged: the repo root, a few folders above this file.
 */
function defaultIconRoots(): string[] {
    const roots: string[] = [];
    const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath;
    if (resourcesPath) roots.push(path.join(resourcesPath, 'app.asar.unpacked'));
    try {
        // Under plain Node (tests) require('electron') is a path string: `app` is then undefined.
        const app = require('electron').app;
        if (app && typeof app.getAppPath === 'function') {
            const appPath = String(app.getAppPath());
            roots.push(appPath, path.dirname(appPath));
        }
    } catch { /* not running inside Electron */ }
    roots.push(...ancestors(__dirname, 8), process.cwd());
    return [...new Set(roots)];
}

/** PNG bytes of the app icon, or null when none is reachable (the package is then built without an icon). */
export function findAppIconPng(roots: readonly string[] = defaultIconRoots()): Buffer | null {
    for (const root of roots) {
        for (const file of ICON_FILES) {
            try {
                const data = fs.readFileSync(path.join(root, 'resources', 'icons', file));
                if (isPng(data)) return data;
            } catch { /* not in this folder */ }
        }
    }
    return null;
}

/** The bridge script and the icon. Throws McpbError BRIDGE_MISSING when the script is not packaged with this build. */
export function loadMcpbAssets(): McpbAssets {
    const file = stdioBridgeScriptPath();
    if (!file) throw new McpbError('BRIDGE_MISSING', 'The stdio bridge (deplao-mcp.cjs) is not packaged with this build');
    let script: Buffer;
    try {
        script = fs.readFileSync(file);
    } catch {
        throw new McpbError('BRIDGE_MISSING', 'The stdio bridge (deplao-mcp.cjs) cannot be read');
    }
    return { script, icon: findAppIconPng() };
}

// ─── Package ─────────────────────────────────────────────────────────────────

/** The .mcpb as bytes: manifest.json, server/deplao-mcp.cjs and, when one is reachable, icon.png. */
export function buildMcpb(appVersion: string, assets: McpbAssets = loadMcpbAssets()): Buffer {
    const icon = assets.icon && isPng(assets.icon) ? assets.icon : null;
    const manifest = buildMcpbManifest(appVersion, { icon: icon !== null });
    const entries: ZipEntry[] = [
        { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8') },
        { name: SERVER_ENTRY, data: assets.script },
    ];
    if (icon) entries.push({ name: ICON_ENTRY, data: icon });
    return buildZip(entries);
}

/**
 * Writes the package into `dir` as "Deplao.mcpb"; when that name is taken "Deplao (2).mcpb", "Deplao (3).mcpb"...
 * A file that exists is never overwritten, and a partly written one (disk full) is removed.
 */
export function writeMcpbFile(dir: string, bundle: Buffer): { fileName: string; file: string } {
    fs.mkdirSync(dir, { recursive: true });
    for (let n = 1; n <= 999; n++) {
        const fileName = n === 1 ? `${MCPB_FILE_STEM}${MCPB_FILE_EXT}` : `${MCPB_FILE_STEM} (${n})${MCPB_FILE_EXT}`;
        const file = path.join(dir, fileName);
        let fd: number;
        try {
            fd = fs.openSync(file, 'wx');
        } catch (err: any) {
            if (err?.code === 'EEXIST') continue;
            throw err;
        }
        try {
            fs.writeFileSync(fd, bundle);
        } catch (err) {
            try { fs.closeSync(fd); } catch { /* already failing */ }
            try { fs.unlinkSync(file); } catch { /* nothing more to do */ }
            throw err;
        }
        fs.closeSync(fd);
        return { fileName, file };
    }
    throw Object.assign(new Error('Every file name is taken'), { code: 'EEXIST' });
}
