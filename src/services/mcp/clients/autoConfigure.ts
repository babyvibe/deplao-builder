/**
 * autoConfigure.ts: puts Deplao's MCP server into the config files of the AI agents on this computer, and takes it out again
 * (docs/mcp/plan.md C3). Where each file is, which key holds the servers and what an entry looks like: docs/mcp/research.md
 * section 3.5. The entry itself comes from the catalog (src/shared/mcp/clientCatalog.ts, mcpServerEntry / codexServerLines): the
 * same object or lines the "paste this" guide of the agent shows.
 *
 * Rules every write follows:
 *  - only an agent that is on this computer: its own folder must exist (no program is started, no PATH is searched). Folders
 *    below that one are created when missing, nothing above it is;
 *  - the person's file is edited, not rewritten: comments, indentation, line endings, the byte order mark and every other key
 *    stay. JSON files: jsonc-parser edits, the new entry goes first, so no neighbouring line is touched. ChatGPT's (Codex)
 *    config.toml: whole lines of the [mcp_servers.deplao] table only (tomlConfig.ts);
 *  - nothing is written when the file is a symbolic link, bigger than 5 MB, does not parse, or has a root that is not an object
 *    (TOML: keeps its servers in a form tomlConfig.ts does not edit);
 *  - the old file is copied to "<name>.deplao-backup" first. The new one is written to a temporary file in the same folder and
 *    renamed over the old one, so a crash never leaves a half-written config;
 *  - the edit is checked in memory (parsed again, deep-compared with what was meant) before anything touches the disk;
 *  - errors carry a code and a fixed English text: never a path, never the token.
 *
 * Every fact about the operating system comes in as AutoConfigureEnv (default: this computer), so tests run on temporary folders.
 * Everything here is synchronous fs: a few small files, called when the install dialog opens and when the person confirms.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import { applyEdits, findNodeAtLocation, modify, parse, parseTree, type FormattingOptions, type ParseError, type ParseOptions } from 'jsonc-parser';
import {
    CLAUDE_DESKTOP_STORE_PACKAGE, CODEX_SERVERS_TABLE, MCP_SERVER_NAME, codexServerLines, mcpConfigRootKey, mcpServerEntry,
    type McpInstallContext, type McpOs, type McpStdioBridge,
} from '../../../shared/mcp/clientCatalog';
import { MCP_TOKEN_RE, type McpClientDetect, type McpConfigError } from '../../../shared/mcp/types';
import { TomlConfigError, inspectServerToml, removeServerToml, writeServerToml } from './tomlConfig';

/** The biggest config file Deplao reads or writes. Real ones are a few KB. */
export const AUTO_CONFIGURE_MAX_BYTES = 5 * 1024 * 1024;
/** Added to the file name for the copy of the old file made before every write. */
export const BACKUP_SUFFIX = '.deplao-backup';

export type AutoConfigureCode =
    | 'NOT_SUPPORTED'
    | 'NOT_INSTALLED'
    | 'INVALID_TOKEN'
    | 'BRIDGE_MISSING'
    | 'CONFIG_INVALID'
    | 'CONFIG_SYMLINK'
    | 'CONFIG_TOO_LARGE'
    | 'WRITE_FAILED';

/** `message` is fixed English text. `detail` is an operating system code (EACCES, ENOSPC...) and safe to log. */
export class AutoConfigureError extends Error {
    constructor(
        public readonly code: AutoConfigureCode,
        message: string,
        /** What detectClients reports for the file when this is the reason it cannot be used. */
        public readonly configError?: McpConfigError,
        public readonly detail?: string,
    ) {
        super(message);
        this.name = 'AutoConfigureError';
    }
}

// ─── Machine facts ───────────────────────────────────────────────────────────

export interface AutoConfigureEnv {
    /** process.platform. 'win32' and 'darwin' are known; anything else is treated like Linux. */
    platform: NodeJS.Platform;
    /** The person's home folder (os.homedir()). Must be absolute: a relative one means no agent is found. */
    homeDir: string;
    /** %APPDATA% (Windows). Unset = <home>\AppData\Roaming. */
    appData?: string;
    /** %LOCALAPPDATA% (Windows), where apps from the Microsoft Store keep their files. Unset = <home>\AppData\Local. */
    localAppData?: string;
    /** $XDG_CONFIG_HOME. Unset or relative = <home>/.config. */
    xdgConfigHome?: string;
    /**
     * The variables some agents read themselves: COPILOT_HOME, CLINE_MCP_SETTINGS_PATH, CODEX_HOME, CLAUDE_CONFIG_DIR,
     * CLAUDE_CODE_CUSTOM_OAUTH_URL.
     */
    env: Record<string, string | undefined>;
}

export function realEnv(): AutoConfigureEnv {
    return {
        platform: process.platform,
        homeDir: os.homedir(),
        appData: process.env.APPDATA,
        localAppData: process.env.LOCALAPPDATA,
        xdgConfigHome: process.env.XDG_CONFIG_HOME,
        env: process.env,
    };
}

/** Fills in what a caller left out. A caller that names the home folder describes a whole computer of its own: nothing is taken from this one. */
function resolveEnv(given?: Partial<AutoConfigureEnv>): AutoConfigureEnv {
    const real = realEnv();
    if (!given) return real;
    const own = given.homeDir !== undefined;
    return {
        platform: given.platform ?? real.platform,
        homeDir: given.homeDir ?? real.homeDir,
        appData: 'appData' in given ? given.appData : own ? undefined : real.appData,
        localAppData: 'localAppData' in given ? given.localAppData : own ? undefined : real.localAppData,
        xdgConfigHome: 'xdgConfigHome' in given ? given.xdgConfigHome : own ? undefined : real.xdgConfigHome,
        env: given.env ?? (own ? {} : real.env),
    };
}

function mcpOs(platform: NodeJS.Platform): McpOs {
    return platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux';
}

/** `value` when it is an absolute path, else null (a relative path in an environment variable would depend on the working folder). */
function absoluteOrNull(value: string | undefined): string | null {
    return typeof value === 'string' && value !== '' && path.isAbsolute(value) ? value : null;
}

/** Where desktop programs keep per-user settings: %APPDATA%, ~/Library/Application Support, or the XDG config folder. */
function settingsDir(env: AutoConfigureEnv): string {
    if (env.platform === 'win32') return absoluteOrNull(env.appData) ?? path.join(env.homeDir, 'AppData', 'Roaming');
    if (env.platform === 'darwin') return path.join(env.homeDir, 'Library', 'Application Support');
    return xdgConfigDir(env);
}

function xdgConfigDir(env: AutoConfigureEnv): string {
    return absoluteOrNull(env.xdgConfigHome) ?? path.join(env.homeDir, '.config');
}

/** %LOCALAPPDATA% (Windows only). */
function localDataDir(env: AutoConfigureEnv): string {
    return absoluteOrNull(env.localAppData) ?? path.join(env.homeDir, 'AppData', 'Local');
}

function homeDot(env: AutoConfigureEnv, ...parts: string[]): string {
    return path.join(env.homeDir, ...parts);
}

// ─── The agents ──────────────────────────────────────────────────────────────

interface Candidate {
    file: string;
    /** The folder that must already exist. Folders between it and the file are created when missing. */
    root: string;
    /**
     * An older file the agent still reads first while it has something in it. Used only then, never created: an empty or
     * missing one falls through to the next candidate.
     */
    legacy?: true;
}

interface AgentSpec {
    id: string;
    /** JSON (jsonc-parser edits), or TOML for ChatGPT / Codex (tomlConfig.ts). */
    format: 'json' | 'toml';
    /**
     * JSON: "mcpServers", or "context_servers" for Zed. TOML: the table of servers, "mcp_servers". From the catalog, so the guide
     * and the writer cannot drift apart.
     */
    rootKey: string;
    /** Folders whose presence means the agent is on this computer. */
    detect(env: AutoConfigureEnv): string[];
    /** Optional override when folder presence alone can match another tool (Gemini CLI vs Antigravity sharing ~/.gemini). */
    installed?(env: AutoConfigureEnv): boolean;
    /** Config files, best first. */
    candidates(env: AutoConfigureEnv): Candidate[];
}

function rootKeyOf(id: string): string {
    const key = mcpConfigRootKey(id);
    if (!key) throw new Error(`autoConfigure: the catalog has no config root key for ${id}`);
    return key;
}

/** An agent with one config folder and one file in it. */
function folderAgent(id: string, dir: (env: AutoConfigureEnv) => string, fileName: string): AgentSpec {
    return {
        id,
        format: 'json',
        rootKey: rootKeyOf(id),
        detect: env => [dir(env)],
        candidates: env => [{ file: path.join(dir(env), fileName), root: dir(env) }],
    };
}

/** The data folders of VS Code and VS Code Insiders. */
function vscodeDataDirs(env: AutoConfigureEnv): string[] {
    return [path.join(settingsDir(env), 'Code'), path.join(settingsDir(env), 'Code - Insiders')];
}

/** Cline from before it moved its data to ~/.cline: a folder inside the global storage of the VS Code extension. */
function clineExtensionDirs(env: AutoConfigureEnv): string[] {
    return vscodeDataDirs(env).map(dir => path.join(dir, 'User', 'globalStorage', 'saoudrizwan.claude-dev'));
}

const CLINE_FILE = 'cline_mcp_settings.json';

/** CLINE_MCP_SETTINGS_PATH moves the file (absolute .json paths only). */
function clineOverride(env: AutoConfigureEnv): string | null {
    const file = absoluteOrNull(env.env.CLINE_MCP_SETTINGS_PATH);
    return file && file.toLowerCase().endsWith('.json') ? file : null;
}

/** Folder of the Copilot config: COPILOT_HOME (absolute) or ~/.copilot. */
function copilotDir(env: AutoConfigureEnv): string {
    return absoluteOrNull(env.env.COPILOT_HOME) ?? homeDot(env, '.copilot');
}

/** Windsurf is now Devin Desktop: a config folder of its own. Older builds read ~/.codeium/windsurf. */
function devinDir(env: AutoConfigureEnv): string {
    return path.join(env.platform === 'win32' ? settingsDir(env) : xdgConfigDir(env), 'devin');
}

/** Antigravity shares ~/.gemini with Gemini CLI; these subfolders mark an Antigravity install. */
function antigravityDirs(env: AutoConfigureEnv): string[] {
    return [
        homeDot(env, '.gemini', 'config'),
        homeDot(env, '.gemini', 'antigravity'),
        homeDot(env, '.gemini', 'antigravity-cli'),
    ];
}

/** Entries Gemini CLI leaves directly in ~/.gemini (Antigravity puts its own installation_id inside ~/.gemini/antigravity). */
const GEMINI_CLI_MARKERS: readonly string[] = [
    'installation_id', 'oauth_creds.json', 'google_accounts.json', 'tmp', 'extensions', 'commands',
];

function isGeminiCliInstalled(env: AutoConfigureEnv): boolean {
    const geminiDir = homeDot(env, '.gemini');
    if (!isDirectory(geminiDir)) return false;
    if (!antigravityDirs(env).some(isDirectory)) return true;
    if (GEMINI_CLI_MARKERS.some(name => pathExists(path.join(geminiDir, name)))) return true;
    // Keep Gemini CLI visible when a previous Deplao build already wrote deplao into ~/.gemini/settings.json so the user can remove it.
    try {
        return loadDocument(path.join(geminiDir, 'settings.json'), 'mcpServers').entryExists;
    } catch {
        return false;
    }
}

/** ChatGPT / Codex: CODEX_HOME (absolute) or ~/.codex. One config.toml there serves the ChatGPT app, the CLI and the IDE extension. */
function codexDir(env: AutoConfigureEnv): string {
    return absoluteOrNull(env.env.CODEX_HOME) ?? homeDot(env, '.codex');
}

function zedDir(env: AutoConfigureEnv): string {
    if (env.platform === 'win32') return path.join(settingsDir(env), 'Zed');
    return path.join(env.platform === 'darwin' ? homeDot(env, '.config') : xdgConfigDir(env), 'zed');
}

/**
 * Claude Desktop's folders, best first. On Windows the Microsoft Store build comes first: Windows redirects what that build
 * writes under AppData into its package folder, which exists only while it is installed, and the build still reads a file left
 * in %APPDATA%\Claude when it has none of its own. Then the folder of the installer build.
 */
function claudeDesktopDirs(env: AutoConfigureEnv): string[] {
    const classic = path.join(settingsDir(env), 'Claude');
    if (env.platform !== 'win32') return [classic];
    return [path.join(localDataDir(env), 'Packages', CLAUDE_DESKTOP_STORE_PACKAGE, 'LocalCache', 'Roaming', 'Claude'), classic];
}

/** Claude Code's own folder: CLAUDE_CONFIG_DIR (absolute) or ~/.claude. */
function claudeCodeDir(env: AutoConfigureEnv): string {
    return absoluteOrNull(env.env.CLAUDE_CONFIG_DIR) ?? homeDot(env, '.claude');
}

/**
 * Claude Code's global config, where `claude mcp add --scope user` writes: .claude.json in CLAUDE_CONFIG_DIR (absolute) or in the
 * home folder. With a sign-in server of its own (CLAUDE_CODE_CUSTOM_OAUTH_URL) Claude Code uses another name.
 */
function claudeCodeConfig(env: AutoConfigureEnv): Candidate {
    const root = absoluteOrNull(env.env.CLAUDE_CONFIG_DIR) ?? env.homeDir;
    const suffix = env.env.CLAUDE_CODE_CUSTOM_OAUTH_URL ? '-custom-oauth' : '';
    return { file: path.join(root, `.claude${suffix}.json`), root };
}

const SPECS: readonly AgentSpec[] = [
    {
        id: 'claude-desktop',
        format: 'json',
        rootKey: rootKeyOf('claude-desktop'),
        detect: claudeDesktopDirs,
        candidates: env => claudeDesktopDirs(env).map(dir => ({ file: path.join(dir, 'claude_desktop_config.json'), root: dir })),
    },
    {
        // Claude Code: the user-scope servers in its global config, the same entry its own command writes. Claude Code reads that
        // file again before each of its own writes, so an entry added from outside stays. Installs from before .claude.json keep
        // reading <its folder>/.config.json while that file has content.
        id: 'claude-code',
        format: 'json',
        rootKey: rootKeyOf('claude-code'),
        detect: env => [claudeCodeDir(env)],
        candidates: env => [
            { file: path.join(claudeCodeDir(env), '.config.json'), root: claudeCodeDir(env), legacy: true },
            claudeCodeConfig(env),
        ],
    },
    folderAgent('cursor', env => homeDot(env, '.cursor'), 'mcp.json'),
    {
        // The native Copilot config (shared with the GitHub Copilot CLI), never the old editor-managed mcp.json. VS Code does not
        // create ~/.copilot until it needs it, so the home folder is the root: that folder alone may be created.
        id: 'vscode',
        format: 'json',
        rootKey: rootKeyOf('vscode'),
        detect: env => [...vscodeDataDirs(env), copilotDir(env)],
        candidates: env => [{ file: path.join(copilotDir(env), 'mcp-config.json'), root: path.dirname(copilotDir(env)) }],
    },
    {
        ...folderAgent('gemini-cli', env => homeDot(env, '.gemini'), 'settings.json'),
        installed: isGeminiCliInstalled,
    },
    {
        // Google Antigravity (App, IDE and agy CLI share ~/.gemini/config/mcp_config.json). Older builds read ~/.gemini/antigravity/mcp_config.json.
        id: 'antigravity',
        format: 'json',
        rootKey: rootKeyOf('antigravity'),
        detect: antigravityDirs,
        candidates: env => {
            if (isDirectory(homeDot(env, '.gemini', 'config')) || isDirectory(homeDot(env, '.gemini', 'antigravity-cli'))) {
                return [{ file: homeDot(env, '.gemini', 'config', 'mcp_config.json'), root: homeDot(env, '.gemini') }];
            }
            return [{ file: homeDot(env, '.gemini', 'antigravity', 'mcp_config.json'), root: homeDot(env, '.gemini', 'antigravity') }];
        },
    },
    {
        // ChatGPT (Codex): TOML, the [mcp_servers.deplao] table. The ChatGPT app and `codex` make the folder on first use.
        id: 'codex',
        format: 'toml',
        rootKey: CODEX_SERVERS_TABLE,
        detect: env => [codexDir(env)],
        candidates: env => [{ file: path.join(codexDir(env), 'config.toml'), root: codexDir(env) }],
    },
    {
        id: 'windsurf',
        format: 'json',
        rootKey: rootKeyOf('windsurf'),
        detect: env => [devinDir(env), homeDot(env, '.codeium', 'windsurf')],
        candidates: env => [
            { file: path.join(devinDir(env), 'mcp_config.json'), root: devinDir(env) },
            { file: homeDot(env, '.codeium', 'windsurf', 'mcp_config.json'), root: homeDot(env, '.codeium', 'windsurf') },
        ],
    },
    {
        id: 'cline',
        format: 'json',
        rootKey: rootKeyOf('cline'),
        detect: env => {
            const override = clineOverride(env);
            return [...(override ? [path.dirname(override)] : []), homeDot(env, '.cline'), ...clineExtensionDirs(env)];
        },
        candidates: env => {
            const override = clineOverride(env);
            return [
                ...(override ? [{ file: override, root: path.dirname(override) }] : []),
                { file: homeDot(env, '.cline', 'data', 'settings', CLINE_FILE), root: homeDot(env, '.cline') },
                ...clineExtensionDirs(env).map(dir => ({ file: path.join(dir, 'settings', CLINE_FILE), root: dir })),
            ];
        },
    },
    folderAgent('zed', zedDir, 'settings.json'),
    folderAgent('lm-studio', env => homeDot(env, '.lmstudio'), 'mcp.json'),
];

/** The agents Deplao writes the config of, in the order of the catalog. */
export const AUTO_CONFIG_AGENT_IDS: readonly string[] = SPECS.map(spec => spec.id);

export function isAutoConfigAgent(id: unknown): id is string {
    return typeof id === 'string' && SPECS.some(spec => spec.id === id);
}

function specFor(agentId: unknown): AgentSpec {
    const spec = SPECS.find(s => s.id === agentId);
    if (!spec) throw new AutoConfigureError('NOT_SUPPORTED', 'No config writer for this agent');
    return spec;
}

// ─── File system helpers ─────────────────────────────────────────────────────

function fsCode(err: unknown): string | undefined {
    const code = (err as { code?: unknown } | null)?.code;
    return typeof code === 'string' ? code : undefined;
}

function isMissing(err: unknown): boolean {
    const code = fsCode(err);
    return code === 'ENOENT' || code === 'ENOTDIR';
}

function isDirectory(dir: string): boolean {
    try {
        return fs.statSync(dir).isDirectory();
    } catch {
        return false;
    }
}

/** Something is there (a file, a folder, a link, even a broken one). */
function pathExists(file: string): boolean {
    try {
        fs.lstatSync(file);
        return true;
    } catch (err) {
        return !isMissing(err);
    }
}

/** A file with something in it, links followed (as the agent itself reads it). */
function hasContent(file: string): boolean {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.size > 0;
    } catch {
        return false;
    }
}

/**
 * The file to read and write for an agent, or null when the agent is not on this computer: the first existing candidate (a
 * legacy one only with content), else the first non-legacy one whose root folder exists. Nothing is created here.
 */
function resolveTarget(spec: AgentSpec, env: AutoConfigureEnv): Candidate | null {
    // A relative home folder would put every path below the working folder of the app.
    if (!path.isAbsolute(env.homeDir)) return null;
    if (!(spec.installed ? spec.installed(env) : spec.detect(env).some(isDirectory))) return null;
    const candidates = spec.candidates(env);
    const inUse = (c: Candidate) => (c.legacy ? hasContent(c.file) : pathExists(c.file));
    return candidates.find(inUse) || candidates.find(c => !c.legacy && isDirectory(c.root)) || null;
}

/** The file as shown to the person: the home folder becomes "~". */
function displayPath(file: string, env: AutoConfigureEnv): string {
    const home = env.homeDir.replace(/[\\/]+$/, '');
    if (!home) return file;
    const fold = (text: string) => (env.platform === 'win32' ? text.toLowerCase() : text);
    const separator = file.charAt(home.length);
    if (fold(file.slice(0, home.length)) === fold(home) && (separator === '/' || separator === '\\')) {
        return `~${file.slice(home.length)}`;
    }
    return file;
}

// ─── Reading and editing the file ────────────────────────────────────────────

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** Comments and trailing commas are fine: Gemini CLI and Zed write them, the others only read what the person typed. */
const PARSE_OPTIONS: ParseOptions = { allowTrailingComma: true, disallowComments: false };
/** JSON whitespace only: String.trim would also strip characters a JSON file may not contain. */
const BLANK = /^[ \t\r\n]*$/;

interface ConfigFile {
    exists: boolean;
    /** The bytes on disk (empty when the file is missing): the backup is exactly these. */
    raw: Buffer;
    bom: boolean;
    /** The text without the byte order mark ('' when the file is missing). */
    text: string;
    /** Permission bits of the file; a new file is private. */
    mode: number;
}

interface ConfigDocument extends ConfigFile {
    /** The root object ({} for a missing or empty file). */
    value: Record<string, unknown>;
    /** `<root key>.deplao` is in the file. */
    entryExists: boolean;
}

/** config.toml of ChatGPT (Codex). */
interface TomlDocument extends ConfigFile {
    /** The [mcp_servers.deplao] table is there. */
    configured: boolean;
    /** Any line of it is (its sub-tables alone count): removing has something to do. */
    present: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(object, key);
}

function invalid(configError: McpConfigError, message: string, detail?: string): AutoConfigureError {
    return new AutoConfigureError('CONFIG_INVALID', message, configError, detail);
}

/** Reads the file as UTF-8 text. Throws CONFIG_* for a file Deplao will not touch. A missing file is an empty one. */
function readConfigFile(file: string): ConfigFile {
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(file);
    } catch (err) {
        if (isMissing(err)) return { exists: false, raw: Buffer.alloc(0), bom: false, text: '', mode: 0o600 };
        throw invalid('parse', 'Config file cannot be read', fsCode(err));
    }
    if (stat.isSymbolicLink()) {
        throw new AutoConfigureError('CONFIG_SYMLINK', 'Config file is a symbolic link', 'symlink');
    }
    if (!stat.isFile()) throw invalid('parse', 'Config path is not a file');
    if (stat.size > AUTO_CONFIGURE_MAX_BYTES) {
        throw new AutoConfigureError('CONFIG_TOO_LARGE', 'Config file is bigger than 5 MB', 'too_large');
    }

    let raw: Buffer;
    try {
        raw = fs.readFileSync(file);
    } catch (err) {
        throw invalid('parse', 'Config file cannot be read', fsCode(err));
    }
    if (raw.length > AUTO_CONFIGURE_MAX_BYTES) {
        throw new AutoConfigureError('CONFIG_TOO_LARGE', 'Config file is bigger than 5 MB', 'too_large');
    }

    // The parser takes no byte order mark: strip it here and put it back on write.
    const bom = raw.length >= 3 && raw[0] === BOM[0] && raw[1] === BOM[1] && raw[2] === BOM[2];
    const body = bom ? raw.subarray(3) : raw;
    const text = body.toString('utf8');
    // Bytes that are not UTF-8 (UTF-16, a binary file) would come back changed: refuse instead of damaging the file.
    if (!Buffer.from(text, 'utf8').equals(body)) throw invalid('parse', 'Config file is not UTF-8 text');
    return { exists: true, raw, bom, text, mode: stat.mode & 0o777 };
}

/** Reads and checks a JSON config. Throws CONFIG_* for a file Deplao will not touch. A missing file is an empty document. */
function loadDocument(file: string, rootKey: string): ConfigDocument {
    const found = readConfigFile(file);
    if (BLANK.test(found.text)) return { ...found, value: {}, entryExists: false };

    const errors: ParseError[] = [];
    const value: unknown = parse(found.text, errors, PARSE_OPTIONS);
    if (errors.length > 0) throw invalid('parse', 'Config file is not valid JSON');
    if (!isPlainObject(value)) throw invalid('not_object', 'Config file is not a JSON object');
    const servers = hasOwn(value, rootKey) ? value[rootKey] : undefined;
    if (servers !== undefined && !isPlainObject(servers)) {
        throw invalid('not_object', `"${rootKey}" is not a JSON object`);
    }
    return { ...found, value, entryExists: isPlainObject(servers) && hasOwn(servers, MCP_SERVER_NAME) };
}

/** The [<servers>.deplao] table path of a TOML agent. */
function tomlServer(spec: AgentSpec): string[] {
    return [spec.rootKey, MCP_SERVER_NAME];
}

/** A TomlConfigError as the CONFIG_INVALID it means. */
function tomlRefusal(err: unknown): AutoConfigureError {
    if (err instanceof TomlConfigError) return invalid(err.reason, err.message);
    return invalid('parse', 'Config file cannot be read as TOML');
}

/** Reads and checks a TOML config (ChatGPT / Codex). Throws CONFIG_* for a file Deplao will not touch. */
function loadTomlDocument(file: string, spec: AgentSpec): TomlDocument {
    const found = readConfigFile(file);
    try {
        return { ...found, ...inspectServerToml(found.text, tomlServer(spec)) };
    } catch (err) {
        throw tomlRefusal(err);
    }
}

/** The new text of a TOML config, from tomlConfig.ts: its refusals become CONFIG_INVALID. */
function editToml(edit: () => string): string {
    try {
        return edit();
    } catch (err) {
        throw tomlRefusal(err);
    }
}

interface Layout {
    insertSpaces: boolean;
    tabSize: number;
    eol: string;
}

const DEFAULT_LAYOUT: Layout = { insertSpaces: true, tabSize: 2, eol: '\n' };

/** Indentation and line ending of the file, so the new lines look like the person's own. */
function detectLayout(text: string): Layout {
    const firstBreak = text.indexOf('\n');
    const eol = firstBreak > 0 && text.charAt(firstBreak - 1) === '\r' ? '\r\n' : '\n';
    let spaces = 0;
    let tabs = false;
    // The property lines ("key": ...) of the first levels show the step; braces and comments may be aligned any way.
    for (const line of text.slice(0, 20000).split(/\r?\n/).slice(0, 200)) {
        const match = /^([ \t]+)"/.exec(line);
        if (!match) continue;
        if (match[1].charAt(0) === '\t') {
            tabs = true;
            break;
        }
        if (spaces === 0 || match[1].length < spaces) spaces = match[1].length;
    }
    if (tabs) return { insertSpaces: false, tabSize: 1, eol };
    return { insertSpaces: true, tabSize: spaces >= 1 && spaces <= 8 ? spaces : DEFAULT_LAYOUT.tabSize, eol };
}

function cloneJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Index of the comma that follows the node ending at `from`, looking only at whitespace and comments up to `limit`; -1 when there is none.
 */
function commaAfter(text: string, from: number, limit: number): number {
    let i = from;
    while (i < limit) {
        const c = text.charAt(i);
        if (c === ',') return i;
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
            i++;
        } else if (c === '/' && text.charAt(i + 1) === '/') {
            while (i < limit && text.charAt(i) !== '\n') i++;
        } else if (c === '/' && text.charAt(i + 1) === '*') {
            const close = text.indexOf('*/', i + 2);
            if (close < 0) return -1;
            i = close + 2;
        } else {
            return -1;
        }
    }
    return -1;
}

/**
 * The text without the `deplao` property, when that property sits on lines of its own: those lines go (with the comment after
 * it on its last line) and not a character of any other line changes, apart from the comma before it when it was the last one
 * and the file has no trailing commas. null when it shares a line with something else (a file written compactly): the caller
 * then lets jsonc-parser edit and re-indent.
 */
function removeWholeLines(text: string, rootKey: string): string | null {
    const errors: ParseError[] = [];
    const tree = parseTree(text, errors, PARSE_OPTIONS);
    if (!tree || errors.length > 0) return null;
    const servers = findNodeAtLocation(tree, [rootKey]);
    if (!servers || servers.type !== 'object' || !servers.children) return null;
    const index = servers.children.findIndex(prop => !!prop.children && prop.children.length > 0 && prop.children[0].value === MCP_SERVER_NAME);
    if (index < 0) return null;

    const property = servers.children[index];
    const start = property.offset;
    const end = property.offset + property.length;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (!/^[ \t]*$/.test(text.slice(lineStart, start))) return null;
    // After the property: a comma, a comment, then the end of the line.
    const tail = /^[ \t]*(,)?[ \t]*(?:\/\/[^\r\n]*|\/\*[^\r\n]*?\*\/)?[ \t]*(?:\r?\n|$)/.exec(text.slice(end));
    if (!tail) return null;
    const lineEnd = end + tail[0].length;

    if (tail[1] !== ',' && index > 0) {
        // The last property of a file without trailing commas: the one before it must not keep its comma.
        const previous = servers.children[index - 1];
        const comma = commaAfter(text, previous.offset + previous.length, start);
        if (comma < 0) return null;
        return text.slice(0, comma) + text.slice(comma + 1, lineStart) + text.slice(lineEnd);
    }
    return text.slice(0, lineStart) + text.slice(lineEnd);
}

/**
 * The text of the file after adding `entry` under `<rootKey>.deplao` (replacing the old one), or removing it when `entry` is
 * undefined. Only that property changes. Throws CONFIG_INVALID when the result does not come out as meant.
 */
function editText(doc: ConfigDocument, rootKey: string, entry: Record<string, unknown> | undefined): string {
    // The document as it must read after the edit: the original plus the one change.
    const expected = cloneJson(doc.value);
    if (entry) {
        const servers = isPlainObject(expected[rootKey]) ? (expected[rootKey] as Record<string, unknown>) : (expected[rootKey] = {});
        (servers as Record<string, unknown>)[MCP_SERVER_NAME] = cloneJson(entry);
    } else if (isPlainObject(expected[rootKey])) {
        delete (expected[rootKey] as Record<string, unknown>)[MCP_SERVER_NAME];
    }
    // Parse what we are about to write and compare it with that.
    const comesOutRight = (candidate: string): boolean => {
        const errors: ParseError[] = [];
        const reparsed: unknown = parse(candidate, errors, PARSE_OPTIONS);
        return errors.length === 0 && isDeepStrictEqual(reparsed, expected);
    };

    // The same entry is already there: leave the person's file exactly as it is.
    if (entry && !BLANK.test(doc.text) && comesOutRight(doc.text)) return doc.text;

    if (!entry) {
        const exact = removeWholeLines(doc.text, rootKey);
        if (exact !== null && comesOutRight(exact)) return exact;
    }

    const blank = BLANK.test(doc.text);
    const base = blank ? '{}' : doc.text;
    const layout = blank ? DEFAULT_LAYOUT : detectLayout(doc.text);
    const formattingOptions: FormattingOptions = { insertSpaces: layout.insertSpaces, tabSize: layout.tabSize, eol: layout.eol };
    let next: string;
    try {
        // Index 0: a new property goes first. Appending would re-indent a neighbour written on one line and misplace the
        // comment after it. A property that already exists is replaced where it is.
        const edits = modify(base, [rootKey, MCP_SERVER_NAME], entry, { formattingOptions, getInsertionIndex: () => 0 });
        next = applyEdits(base, edits);
    } catch {
        throw invalid('parse', 'Config file cannot be edited');
    }
    if (blank && entry) next += layout.eol;
    if (!comesOutRight(next)) throw invalid('parse', 'Config file would not come out as intended');
    return next;
}

// ─── Writing ─────────────────────────────────────────────────────────────────

/** Temporary file in the same folder, then rename: the target is the old file or the new one, never half of one. */
function writeAtomic(file: string, data: Buffer, mode: number): void {
    const temp = path.join(path.dirname(file), `${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}.deplao-tmp`);
    let fd: number | null = null;
    try {
        fd = fs.openSync(temp, 'wx', mode);
        fs.writeFileSync(fd, data);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(temp, file);
    } catch (err) {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch { /* already closed */ }
        }
        try { fs.rmSync(temp, { force: true }); } catch { /* nothing left to remove */ }
        throw err;
    }
}

/** Creates the folders between the agent's own folder (`root`) and the folder of the file; never anything above `root`. */
function ensureFolder(root: string, dir: string): void {
    if (isDirectory(dir)) return;
    const relative = path.relative(root, dir);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new AutoConfigureError('WRITE_FAILED', 'Config folder is outside the agent folder');
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** Backs up the old file, then replaces it. Nothing happens when the text did not change (the older backup stays). */
function commit(target: Candidate, doc: ConfigFile, nextText: string): void {
    const next = Buffer.concat([doc.bom ? BOM : Buffer.alloc(0), Buffer.from(nextText, 'utf8')]);
    if (next.length > AUTO_CONFIGURE_MAX_BYTES) {
        throw new AutoConfigureError('CONFIG_TOO_LARGE', 'Config file would be bigger than 5 MB', 'too_large');
    }
    if (doc.exists && next.equals(doc.raw)) return;
    try {
        ensureFolder(target.root, path.dirname(target.file));
        // The backup first: when it fails the config is untouched.
        if (doc.exists) writeAtomic(target.file + BACKUP_SUFFIX, doc.raw, doc.mode);
        writeAtomic(target.file, next, doc.mode);
    } catch (err) {
        if (err instanceof AutoConfigureError) throw err;
        throw new AutoConfigureError('WRITE_FAILED', 'Config file cannot be written', undefined, fsCode(err));
    }
}

// ─── Public API ──────────────────────────────────────────────────────────────

/** What the page needs to know about one agent. Never throws. */
function inspectAgent(spec: AgentSpec, env: AutoConfigureEnv): McpClientDetect {
    const target = resolveTarget(spec, env);
    if (!target) return { id: spec.id, installed: false, autoConfig: true };
    const found: McpClientDetect = { id: spec.id, installed: true, autoConfig: true, configFile: displayPath(target.file, env) };
    try {
        const configured = spec.format === 'toml'
            ? loadTomlDocument(target.file, spec).configured
            : loadDocument(target.file, spec.rootKey).entryExists;
        return { ...found, configured };
    } catch (err) {
        const configError = err instanceof AutoConfigureError && err.configError ? err.configError : 'parse';
        return { ...found, configured: false, configError };
    }
}

/**
 * The agents Deplao can write, each with whether it is on this computer and whether its config already has the "deplao"
 * entry. Reads a few small files; starts nothing. An agent that is not installed is listed with `installed: false`.
 */
export function detectClients(given?: Partial<AutoConfigureEnv>): McpClientDetect[] {
    const env = resolveEnv(given);
    return SPECS.map(spec => inspectAgent(spec, env));
}

export interface ConfigureInput {
    /** The MCP address of this app (McpStatus.url). */
    url: string;
    /** The connection's token, already checked against the connection list by the caller. */
    token: string;
    /** McpStatus.stdioBridge: how Claude Desktop starts the bridge. null when this build has none. */
    bridge: McpStdioBridge | null;
}

/**
 * Adds the "deplao" entry to the agent's config file, replacing an old one. Creates the file (and folders below the agent's own)
 * when missing. Returns the agent's new state. Throws AutoConfigureError.
 */
export function configureClient(agentId: string, input: ConfigureInput, given?: Partial<AutoConfigureEnv>): McpClientDetect {
    const spec = specFor(agentId);
    if (typeof input?.token !== 'string' || !MCP_TOKEN_RE.test(input.token)) {
        throw new AutoConfigureError('INVALID_TOKEN', 'Not a Deplao MCP token');
    }
    if (typeof input.url !== 'string' || !/^https?:\/\/[^\s]+$/i.test(input.url)) throw new Error('Invalid MCP address');
    const env = resolveEnv(given);
    const target = resolveTarget(spec, env);
    if (!target) throw new AutoConfigureError('NOT_INSTALLED', 'Agent not found on this computer');

    const ctx: McpInstallContext = {
        url: input.url,
        token: input.token,
        serverName: MCP_SERVER_NAME,
        stdioBridge: input.bridge || null,
        os: mcpOs(env.platform),
    };
    if (spec.format === 'toml') {
        const doc = loadTomlDocument(target.file, spec);
        const [header, ...body] = codexServerLines(ctx);
        commit(target, doc, editToml(() => writeServerToml(doc.text, tomlServer(spec), { header, body })));
        return inspectAgent(spec, env);
    }

    const entry = mcpServerEntry(spec.id, ctx);
    if (!entry) throw new AutoConfigureError('BRIDGE_MISSING', 'This build has no stdio bridge');

    const doc = loadDocument(target.file, spec.rootKey);
    commit(target, doc, editText(doc, spec.rootKey, entry));
    return inspectAgent(spec, env);
}

/**
 * Removes only `<root key>.deplao` (TOML: the [mcp_servers.deplao] table and its sub-tables); the other servers, keys and comments
 * stay. No such entry: nothing changes. Returns the new state.
 */
export function unconfigureClient(agentId: string, given?: Partial<AutoConfigureEnv>): McpClientDetect {
    const spec = specFor(agentId);
    const env = resolveEnv(given);
    const target = resolveTarget(spec, env);
    if (!target) throw new AutoConfigureError('NOT_INSTALLED', 'Agent not found on this computer');
    if (spec.format === 'toml') {
        const toml = loadTomlDocument(target.file, spec);
        if (toml.present) commit(target, toml, editToml(() => removeServerToml(toml.text, tomlServer(spec))));
        return inspectAgent(spec, env);
    }
    const doc = loadDocument(target.file, spec.rootKey);
    if (doc.entryExists) commit(target, doc, editText(doc, spec.rootKey, undefined));
    return inspectAgent(spec, env);
}
