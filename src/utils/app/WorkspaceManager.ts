import * as path from 'path';
import * as fs from 'fs';
import { app } from 'electron';
import Logger from '../Logger';
import { readJsonFile, writeJsonFile } from './jsonFile';
import { inUiRemoteScope } from '../../services/database/dbScope';
import { tr } from '../../shared/i18n';

// ── Types ───────────────────────────────────────────────────────────────────

export interface Workspace {
    id: string;
    name: string;
    type: 'local' | 'remote';
    icon?: string;           // emoji or avatar URL
    createdAt: number;

    // Local workspace (boss/standalone)
    dbPath?: string;          // relative to userData, e.g. "workspace-ws001.db"
    relayEnabled?: boolean;
    relayPort?: number;
    relayAutoStart?: boolean;   // auto-start relay server on app launch

    // Remote workspace (employee)
    bossUrl?: string;         // http://192.168.1.100:9900
    token?: string;           // JWT token from boss
    employeeId?: string;
    employeeName?: string;
    employeeUsername?: string; // login username (for auto re-login)
    autoConnect?: boolean;    // auto-connect on app start
    lastSyncTs?: number;      // last successful sync timestamp (for auto delta sync on SSE reconnect)

    // Cached employee data (so UI works while offline / before boss sends initialState)
    cachedPermissions?: Array<{ module: string; can_access: boolean }>;
    cachedAssignedAccounts?: string[];
    cachedErpRole?: string;
    cachedErpExtraJson?: string;
    cachedEmployeesData?: Array<{
        employee_id: string;
        username: string;
        display_name: string;
        avatar_url?: string;
        role?: string;
        is_active?: number;
        permissions?: Array<{ module: string; can_access: boolean }>;
        assigned_accounts?: string[];
    }>;
    cachedAccountsData?: Array<{
        zalo_id: string;
        full_name: string;
        avatar_url: string;
        phone?: string;
        is_business?: number;
        is_active?: number;
        listener_active?: number;
    }>;
}

/**
 * Saved employee password for a remote workspace ("Kết nối lại" (Reconnect) does not need it typed again). Encrypted with Electron safeStorage
 * (Windows DPAPI) in workspaceIpc: WorkspaceManager only keeps the encrypted copy. It sits OUTSIDE the Workspace object, so it never reaches the renderer
 * through workspace:list / getActive / switched…
 */
export interface SavedRemotePassword {
    /** base64 of safeStorage.encryptString(password) */
    enc: string;
    /** Login name (lowercase) at save time, only reused for this same account. '' = unknown. */
    username: string;
    savedAt: number;
}

interface WorkspaceConfig {
    activeWorkspaceId: string;
    /**
     * The most recently opened local workspace = the workspace the main process runs in the background (main DB, accounts, workflows…) while the UI
     * is showing a remote workspace, including when the app was opened while on a remote workspace.
     */
    lastLocalWorkspaceId?: string;
    workspaces: Workspace[];
    /** workspaceId → saved password (encrypted). */
    savedPasswords?: Record<string, SavedRemotePassword>;
}

// ── Constants ───────────────────────────────────────────────────────────────

const CONFIG_FILENAME = 'workspaces.json';
const DEFAULT_WORKSPACE_ID = 'default';
const DEFAULT_DB_NAME = 'deplao-tool.db';           // existing DB
const MAX_WORKSPACES = 5;

// ── WorkspaceManager ────────────────────────────────────────────────────────

class WorkspaceManager {
    private static instance: WorkspaceManager;
    private config: WorkspaceConfig = { activeWorkspaceId: DEFAULT_WORKSPACE_ID, workspaces: [] };
    private configPath: string = '';
    private userDataPath: string = '';
    private initialized = false;

    /** Listeners notified when active workspace changes */
    private switchListeners: Array<(workspace: Workspace) => void> = [];

    public static getInstance(): WorkspaceManager {
        if (!WorkspaceManager.instance) {
            WorkspaceManager.instance = new WorkspaceManager();
        }
        return WorkspaceManager.instance;
    }

    // ─── Initialization ──────────────────────────────────────────────

    /**
     * Initialize WorkspaceManager. Must be called BEFORE DatabaseService.initialize().
     * Handles first-time migration from legacy single-DB setup.
     */
    public initialize(): void {
        if (this.initialized) return;

        this.userDataPath = app.getPath('userData');
        this.configPath = path.join(this.userDataPath, CONFIG_FILENAME);

        if (fs.existsSync(this.configPath)) {
            this.loadConfig();
        } else {
            this.migrateFromLegacy();
        }

        // Validate: ensure active workspace exists
        const activeWs = this.config.workspaces.find(w => w.id === this.config.activeWorkspaceId);
        if (!activeWs && this.config.workspaces.length > 0) {
            this.config.activeWorkspaceId = this.config.workspaces[0].id;
            this.saveConfig();
        }
        // Older versions did not record the background local workspace: use the open workspace if it is local (recorded on the next save)
        if (activeWs && activeWs.type !== 'remote' && !this.config.lastLocalWorkspaceId) {
            this.config.lastLocalWorkspaceId = activeWs.id;
        }

        this.initialized = true;
        Logger.log(`[WorkspaceManager] Initialized. ${this.config.workspaces.length} workspace(s), active: "${this.config.activeWorkspaceId}"`);
    }

    /**
     * First-time migration: create default workspace from existing DB.
     * Existing deplao-tool.db stays in place - the default workspace simply points to it.
     */
    private migrateFromLegacy(): void {
        Logger.log('[WorkspaceManager] No workspaces.json found - creating default workspace from legacy DB');

        // Check for custom dbFolder config
        let dbFolder = this.userDataPath;
        const deplaoConfigPath = path.join(this.userDataPath, 'deplao-config.json');
        if (fs.existsSync(deplaoConfigPath)) {
            try {
                const cfg = JSON.parse(fs.readFileSync(deplaoConfigPath, 'utf-8'));
                if (cfg.dbFolder && fs.existsSync(cfg.dbFolder)) {
                    dbFolder = cfg.dbFolder;
                }
            } catch { /* ignore */ }
        }

        const legacyDbPath = path.join(dbFolder, DEFAULT_DB_NAME);
        const hasLegacyDb = fs.existsSync(legacyDbPath);

        const defaultWorkspace: Workspace = {
            id: DEFAULT_WORKSPACE_ID,
            name: tr('Mặc định'),
            type: 'local',
            icon: '🏠',
            createdAt: Date.now(),
            dbPath: DEFAULT_DB_NAME,       // relative - DatabaseService resolves it
            relayEnabled: false,
            relayPort: 9900,
        };

        this.config = {
            activeWorkspaceId: DEFAULT_WORKSPACE_ID,
            workspaces: [defaultWorkspace],
        };

        this.saveConfig();
        Logger.log(`[WorkspaceManager] Default workspace created. Legacy DB ${hasLegacyDb ? 'found' : 'not found'} at ${legacyDbPath}`);
    }

    // ─── Config persistence ──────────────────────────────────────────

    private loadConfig(): void {
        let reason = 'no workspace in it';
        try {
            const parsed = readJsonFile<WorkspaceConfig>(this.configPath);
            if (Array.isArray(parsed?.workspaces) && parsed.workspaces.length > 0) {
                this.config = parsed;
                return;
            }
        } catch (err: any) {
            reason = err.message;
        }
        // A new list goes in its place: the old file is the only trace of the other workspaces, so it stays under another name
        const kept = `${this.configPath}.broken-${Date.now()}`;
        try { fs.copyFileSync(this.configPath, kept); } catch { /* not readable at all */ }
        Logger.error(`[WorkspaceManager] ${CONFIG_FILENAME} cannot be used (${reason}), kept as ${kept}`);
        this.migrateFromLegacy();
    }

    private saveConfig(): void {
        try {
            writeJsonFile(this.configPath, this.config);
        } catch (err: any) {
            Logger.error(`[WorkspaceManager] Failed to save config: ${err.message}`);
        }
    }

    // ─── CRUD ────────────────────────────────────────────────────────

    public listWorkspaces(): Workspace[] {
        return [...this.config.workspaces];
    }

    public getWorkspaceById(id: string): Workspace | undefined {
        return this.config.workspaces.find(w => w.id === id);
    }

    public createWorkspace(params: {
        name: string;
        type: 'local' | 'remote';
        icon?: string;
        bossUrl?: string;
        token?: string;
        employeeId?: string;
        employeeName?: string;
        employeeUsername?: string;
        autoConnect?: boolean;
        relayPort?: number;
    }): { success: boolean; workspace?: Workspace; error?: string } {
        if (this.config.workspaces.length >= MAX_WORKSPACES) {
            return { success: false, error: tr('Tối đa {{MAX_WORKSPACES}} workspace', { MAX_WORKSPACES }) };
        }

        // Check duplicate name
        if (this.config.workspaces.some(w => w.name === params.name)) {
            return { success: false, error: tr('Tên "{{name}}" đã tồn tại', { name: params.name }) };
        }

        const id = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const workspace: Workspace = {
            id,
            name: params.name,
            type: params.type,
            icon: params.icon || (params.type === 'local' ? '🏠' : '👤'),
            createdAt: Date.now(),
        };

        // Each additional workspace lives in its own folder:
        //   workspace-{id}/deplao-tool.db + workspace-{id}/media/
        const wsFolder = `workspace-${id}`;
        const wsDbRelative = `${wsFolder}/deplao-tool.db`;

        if (params.type === 'local') {
            workspace.dbPath = wsDbRelative;
            workspace.relayEnabled = false;
            workspace.relayPort = params.relayPort || 9900;
        } else {
            workspace.bossUrl = params.bossUrl || '';
            workspace.token = params.token || '';
            workspace.employeeId = params.employeeId || '';
            workspace.employeeName = params.employeeName || '';
            workspace.employeeUsername = params.employeeUsername || '';
            workspace.autoConnect = params.autoConnect ?? true;
            workspace.dbPath = wsDbRelative; // Local DB for synced data
        }

        // Ensure the workspace folder exists
        const wsFolderAbs = path.join(path.dirname(this.resolveDbPath(wsDbRelative)), '');
        if (!fs.existsSync(wsFolderAbs)) {
            fs.mkdirSync(wsFolderAbs, { recursive: true });
        }

        this.config.workspaces.push(workspace);
        this.saveConfig();

        Logger.log(`[WorkspaceManager] Created workspace "${params.name}" (${params.type}) → ${id}`);
        return { success: true, workspace };
    }

    public updateWorkspace(id: string, updates: Partial<Omit<Workspace, 'id' | 'createdAt'>>): { success: boolean; error?: string } {
        const idx = this.config.workspaces.findIndex(w => w.id === id);
        if (idx < 0) return { success: false, error: tr('Workspace không tồn tại') };

        // Check duplicate name
        if (updates.name && this.config.workspaces.some(w => w.id !== id && w.name === updates.name)) {
            return { success: false, error: tr('Tên "{{name}}" đã tồn tại', { name: updates.name }) };
        }

        Object.assign(this.config.workspaces[idx], updates);
        this.saveConfig();
        return { success: true };
    }

    /** A workspace holds thousands of pictures: out of sight at once (renamed), then deleted without keeping the window waiting. */
    private deleteFolderInBackground(folder: string): void {
        let target = `${folder}.deleted-${Date.now()}`;
        try {
            fs.renameSync(folder, target);
        } catch {
            target = folder; // a file in it is still open
        }
        void fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).then(
            () => Logger.log(`[WorkspaceManager] Deleted workspace folder: ${folder}`),
            (err: any) => Logger.warn(`[WorkspaceManager] Workspace folder not deleted completely: ${target}: ${err?.message || err}`),
        );
    }

    public deleteWorkspace(id: string): { success: boolean; error?: string } {
        if (id === DEFAULT_WORKSPACE_ID) {
            return { success: false, error: tr('Không thể xóa workspace mặc định') };
        }
        if (this.config.workspaces.length <= 1) {
            return { success: false, error: tr('Phải có ít nhất 1 workspace') };
        }

        const ws = this.config.workspaces.find(w => w.id === id);
        if (!ws) return { success: false, error: tr('Workspace không tồn tại') };

        this.config.workspaces = this.config.workspaces.filter(w => w.id !== id);
        // Deleting a workspace also forgets its saved employee password
        if (this.config.savedPasswords) delete this.config.savedPasswords[id];

        // If deleted was active, switch to first remaining
        if (this.config.activeWorkspaceId === id) {
            this.config.activeWorkspaceId = this.config.workspaces[0].id;
        }
        if (this.config.lastLocalWorkspaceId === id) delete this.config.lastLocalWorkspaceId;

        this.saveConfig();

        // Delete the workspace folder (contains DB + media)
        const wsDbPath = ws.dbPath || `workspace-${id}/deplao-tool.db`;
        const fullDbPath = this.resolveDbPath(wsDbPath);
        const wsFolder = path.dirname(fullDbPath);
        const rootDbFolder = path.dirname(this.resolveDbPath(DEFAULT_DB_NAME));
        const rootDbPath = this.resolveDbPath(DEFAULT_DB_NAME);

        Logger.log(`[WorkspaceManager] Delete: fullDbPath=${fullDbPath}, wsFolder=${wsFolder}, rootDbFolder=${rootDbFolder}`);

        // SAFETY: Never delete the root deplao-tool.db (belongs to default workspace)
        if (fullDbPath === rootDbPath) {
            Logger.warn(`[WorkspaceManager] SAFETY: Refusing to delete root DB file: ${fullDbPath}`);
        } else {
            try {
                // Only delete if it's a workspace subfolder (not the root dbFolder)
                if (wsFolder !== rootDbFolder && fs.existsSync(wsFolder)) {
                    this.deleteFolderInBackground(wsFolder);
                } else if (fs.existsSync(fullDbPath)) {
                    fs.unlinkSync(fullDbPath);
                    Logger.log(`[WorkspaceManager] Deleted DB file: ${fullDbPath}`);
                }
            } catch (err: any) {
                Logger.warn(`[WorkspaceManager] Failed to delete workspace data: ${err.message}`);
            }
        }

        Logger.log(`[WorkspaceManager] Deleted workspace "${ws.name}" (${id})`);
        return { success: true };
    }

    // ─── Saved employee password (encrypted copy) ──────────────────────────

    public getSavedPassword(id: string): SavedRemotePassword | null {
        const entry = this.config.savedPasswords?.[id];
        return entry && typeof entry.enc === 'string' && entry.enc ? entry : null;
    }

    public setSavedPassword(id: string, entry: SavedRemotePassword): void {
        if (!this.config.workspaces.some(w => w.id === id)) return;
        this.config.savedPasswords = { ...(this.config.savedPasswords || {}), [id]: entry };
        this.saveConfig();
    }

    /** true if there is a password to delete. */
    public clearSavedPassword(id: string): boolean {
        if (!this.config.savedPasswords?.[id]) return false;
        delete this.config.savedPasswords[id];
        this.saveConfig();
        return true;
    }

    // ─── Active workspace ────────────────────────────────────────────

    /**
     * The workspace the running code belongs to: a command from a UI that has a remote workspace open → that remote workspace; everything else (background
     * jobs, API, plugins, relay…) → the local workspace that is running (getRuntimeWorkspace). When the UI has a local workspace open,
     * the two are the same. See dbScope.ts.
     */
    public getActiveWorkspace(): Workspace {
        return inUiRemoteScope() ? this.getUiActiveWorkspace() : this.getRuntimeWorkspace();
    }

    /** Workspace open in the UI (activeWorkspaceId), regardless of what code is running. */
    public getUiActiveWorkspace(): Workspace {
        const ws = this.config.workspaces.find(w => w.id === this.config.activeWorkspaceId);
        if (!ws) {
            // Fallback: return first workspace
            return this.config.workspaces[0];
        }
        return ws;
    }

    /**
     * The local workspace the main process runs in the background (main DB, media, accounts, workflows, API…): the open workspace if it is
     * local; if the UI has a remote workspace open → the most recently opened local workspace, or the default workspace if there is none.
     */
    public getRuntimeWorkspace(): Workspace {
        const ui = this.getUiActiveWorkspace();
        if (!ui || ui.type !== 'remote') return ui;
        const locals = this.config.workspaces.filter(w => w.type !== 'remote');
        return locals.find(w => w.id === this.config.lastLocalWorkspaceId)
            || locals.find(w => w.id === DEFAULT_WORKSPACE_ID)
            || locals[0]
            || ui;
    }

    public getActiveWorkspaceId(): string {
        return this.config.activeWorkspaceId;
    }

    public switchWorkspace(id: string): { success: boolean; workspace?: Workspace; error?: string } {
        const ws = this.config.workspaces.find(w => w.id === id);
        if (!ws) return { success: false, error: tr('Workspace không tồn tại') };

        if (this.config.activeWorkspaceId === id) {
            return { success: true, workspace: ws }; // already active
        }

        const prevId = this.config.activeWorkspaceId;
        // Local workspace running in the background: the local workspace just left (for a remote one) or just opened
        const prevWs = this.config.workspaces.find(w => w.id === prevId);
        if (prevWs && prevWs.type !== 'remote') this.config.lastLocalWorkspaceId = prevWs.id;
        if (ws.type !== 'remote') this.config.lastLocalWorkspaceId = id;
        this.config.activeWorkspaceId = id;
        this.saveConfig();

        Logger.log(`[WorkspaceManager] Switched workspace: ${prevId} → ${id} ("${ws.name}")`);

        // Notify listeners
        for (const listener of this.switchListeners) {
            try { listener(ws); } catch (e: any) {
                Logger.error(`[WorkspaceManager] Switch listener error: ${e.message}`);
            }
        }

        return { success: true, workspace: ws };
    }

    public restoreActiveWorkspace(id: string): { success: boolean; workspace?: Workspace; error?: string } {
        const ws = this.config.workspaces.find(w => w.id === id);
        if (!ws) return { success: false, error: tr('Workspace không tồn tại') };

        this.config.activeWorkspaceId = id;
        if (ws.type !== 'remote') this.config.lastLocalWorkspaceId = id;
        this.saveConfig();
        Logger.warn(`[WorkspaceManager] Restored active workspace to: ${id} ("${ws.name}")`);
        return { success: true, workspace: ws };
    }

    // ─── Listeners ───────────────────────────────────────────────────

    public onWorkspaceSwitch(listener: (workspace: Workspace) => void): () => void {
        this.switchListeners.push(listener);
        return () => {
            this.switchListeners = this.switchListeners.filter(l => l !== listener);
        };
    }

    // ─── Helpers ─────────────────────────────────────────────────────

    /**
     * Resolve a workspace's dbPath to an absolute filesystem path.
     * Respects custom dbFolder from deplao-config.json.
     */
    public resolveDbPath(relativeDbPath: string): string {
        let dbFolder = this.userDataPath;
        const deplaoConfigPath = path.join(this.userDataPath, 'deplao-config.json');
        if (fs.existsSync(deplaoConfigPath)) {
            try {
                const cfg = JSON.parse(fs.readFileSync(deplaoConfigPath, 'utf-8'));
                if (cfg.dbFolder && fs.existsSync(cfg.dbFolder)) {
                    dbFolder = cfg.dbFolder;
                }
            } catch { /* ignore */ }
        }
        return path.join(dbFolder, relativeDbPath);
    }

    /** Resolve the active workspace's DB path */
    public getActiveDbPath(): string {
        const ws = this.getActiveWorkspace();
        return this.resolveDbPath(ws.dbPath || DEFAULT_DB_NAME);
    }

    /**
     * Resolve the media folder for a workspace.
     * Default workspace: dbFolder/media/
     * Additional workspaces: dbFolder/workspace-{id}/media/
     */
    public resolveMediaPath(ws?: Workspace): string {
        const target = ws || this.getActiveWorkspace();
        const dbFullPath = this.resolveDbPath(target.dbPath || DEFAULT_DB_NAME);
        const wsDir = path.dirname(dbFullPath);
        return path.join(wsDir, 'media');
    }

    /** Get the active workspace's media folder */
    public getActiveMediaPath(): string {
        return this.resolveMediaPath();
    }

    /** Get the workspace type → app mode mapping */
    public getActiveModeType(): 'standalone' | 'boss' | 'employee' {
        const ws = this.getActiveWorkspace();
        if (ws.type === 'remote') return 'employee';
        if (ws.relayEnabled) return 'boss';
        return 'standalone';
    }

    /** Check if the active workspace is a remote (employee) workspace */
    public isActiveRemote(): boolean {
        return this.getActiveWorkspace().type === 'remote';
    }

    /** Check if multi-workspace mode is active (more than 1 workspace) */
    public isMultiWorkspace(): boolean {
        return this.config.workspaces.length > 1;
    }

    /** Get list of remote workspaces that should auto-connect */
    public getAutoConnectRemotes(): Workspace[] {
        return this.config.workspaces.filter(w => w.type === 'remote' && w.autoConnect);
    }

    public getUserDataPath(): string {
        return this.userDataPath;
    }
}

export default WorkspaceManager;

