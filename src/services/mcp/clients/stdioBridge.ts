/**
 * stdioBridge.ts: how an AI agent that can only start a program (stdio) runs the stdio <-> HTTP bridge on this machine
 * (docs/mcp/plan.md C4). The bridge is resources/mcp/deplao-mcp.cjs: plain Node, no dependencies, it talks to the MCP
 * endpoint of Deplao over HTTP and finds that endpoint itself (DEPLAO_MCP_URL, else <userData>/mcp/endpoint.json).
 *
 * The command is Deplao's own executable started as a Node (ELECTRON_RUN_AS_NODE=1): Deplao.exe when packaged, electron.exe
 * in a dev run. The person needs no Node install. The agent adds the token (DEPLAO_MCP_TOKEN) to the environment: this file
 * never sees one.
 *
 * Electron is required lazily and only to learn whether the app is packaged, so the file also loads under plain Node (tests).
 */
import * as fs from 'fs';
import * as path from 'path';

export const STDIO_BRIDGE_FILE = 'deplao-mcp.cjs';

export interface StdioBridgeInfo {
    command: string;
    args: string[];
    env: Record<string, string>;
}

/** What the lookup needs from the running app. Tests pass their own. */
export interface StdioBridgeRuntime {
    /** app.isPackaged */
    isPackaged: boolean;
    /** process.resourcesPath: the folder the extraResources of the installer land in (packaged builds). */
    resourcesPath?: string;
    /** Folders that may be the repo root, nearest first (unpackaged runs). */
    repoRoots: string[];
    /** The program that starts the bridge: process.execPath. */
    execPath: string;
    exists(file: string): boolean;
}

/** This file and the folders above it: the repo root in a raw-TS run (src/...) and in a compiled run (dist-electron/src/...). */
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

function defaultRuntime(): StdioBridgeRuntime {
    let isPackaged = false;
    let appPath: string | undefined;
    try {
        // Under plain Node require('electron') is the path of the binary, not the API: `app` is then undefined.
        const app = require('electron').app;
        if (app) {
            isPackaged = app.isPackaged === true;
            if (typeof app.getAppPath === 'function') appPath = app.getAppPath();
        }
    } catch { /* not running inside Electron */ }

    const repoRoots = ancestors(__dirname, 8);
    if (appPath) repoRoots.push(appPath, path.dirname(appPath));
    repoRoots.push(process.cwd());

    return {
        isPackaged,
        resourcesPath: (process as any).resourcesPath as string | undefined,
        repoRoots,
        execPath: process.execPath,
        exists: file => fs.existsSync(file),
    };
}

/**
 * Absolute path of deplao-mcp.cjs, or null when it is not there.
 * Packaged: <resources>/mcp/ (extraResources in package.json, outside app.asar so any Node can read it).
 * Unpackaged: <repo>/resources/mcp/.
 */
export function stdioBridgeScriptPath(runtime: StdioBridgeRuntime = defaultRuntime()): string | null {
    if (runtime.isPackaged) {
        if (!runtime.resourcesPath) return null;
        const packaged = path.resolve(runtime.resourcesPath, 'mcp', STDIO_BRIDGE_FILE);
        return runtime.exists(packaged) ? packaged : null;
    }
    for (const root of runtime.repoRoots) {
        const file = path.resolve(root, 'resources', 'mcp', STDIO_BRIDGE_FILE);
        if (runtime.exists(file)) return file;
    }
    return null;
}

/** Same as stdioBridgeInfo with the environment given (tests). */
export function buildStdioBridgeInfo(url: string, runtime: StdioBridgeRuntime): StdioBridgeInfo | null {
    const script = stdioBridgeScriptPath(runtime);
    if (!script) return null;
    return {
        command: runtime.execPath,
        args: [script],
        env: { ELECTRON_RUN_AS_NODE: '1', DEPLAO_MCP_URL: url },
    };
}

/**
 * How to start the bridge on this machine, for McpStatus.stdioBridge: { command, args, env } without a token.
 * `url` is the address of the running MCP listener (McpStatus.url). null when the bridge file is missing.
 */
export function stdioBridgeInfo(url: string): StdioBridgeInfo | null {
    return buildStdioBridgeInfo(url, defaultRuntime());
}
