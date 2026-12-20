/**
 * settings.ts: settings of the MCP server (docs/mcp/design.md §5.4).
 *
 * Same storage as src/services/api/settings.ts: the app_settings table of the open (local) workspace, through the same
 * SettingsStore interface and the same short cache. Defaults come from MCP_SETTING_DEFAULTS (src/shared/mcp/types.ts).
 */
import { MCP_SETTING_DEFAULTS, MCP_SETTING_KEYS, type McpSettingKey } from '../../shared/mcp/types';
import type { SettingsStore } from '../api/settings';

export type { SettingsStore } from '../api/settings';

let store: SettingsStore | null = null;

/** Reads from DatabaseService by default; tests can replace it with a fake store. */
export function setMcpSettingsStore(next: SettingsStore | null): void {
    store = next;
    cache.clear();
}

function getStore(): SettingsStore {
    if (store) return store;
    // Lazy require: keeps the module importable in tests without Electron.
    const DatabaseService = require('../database/DatabaseService').default;
    return {
        get: (key: string) => DatabaseService.getInstance().getSetting(key),
        set: (key: string, value: string) => DatabaseService.getInstance().setSetting(key, value),
    };
}

/** 2-second cache: settings are read on every request, so there is no DB query each time. */
const cache = new Map<string, { value: string; at: number }>();
const CACHE_MS = 2000;

export function isMcpSettingKey(key: unknown): key is McpSettingKey {
    return typeof key === 'string' && (MCP_SETTING_KEYS as string[]).includes(key);
}

export function getMcpSetting(key: McpSettingKey): string {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < CACHE_MS) return hit.value;
    let value: string | null = null;
    try { value = getStore().get(key); } catch { value = null; }
    const resolved = value === null || value === undefined ? MCP_SETTING_DEFAULTS[key] : String(value);
    cache.set(key, { value: resolved, at: now });
    return resolved;
}

/** Whole number setting (ports, seconds, days). An empty value or one that is not a number falls back to the default. */
export function getMcpSettingInt(key: McpSettingKey): number {
    const raw = getMcpSetting(key).trim();
    const n = raw === '' ? NaN : Math.trunc(Number(raw));
    return Number.isFinite(n) ? n : Math.trunc(Number(MCP_SETTING_DEFAULTS[key])) || 0;
}

export function getMcpSettingBool(key: McpSettingKey): boolean {
    return getMcpSetting(key) === '1';
}

export function setMcpSetting(key: McpSettingKey, value: string): void {
    if (!isMcpSettingKey(key)) throw new Error(`Unknown MCP setting: ${String(key)}`);
    getStore().set(key, String(value));
    cache.delete(key);
}

export function getAllMcpSettings(): Record<McpSettingKey, string> {
    const out = {} as Record<McpSettingKey, string>;
    for (const key of MCP_SETTING_KEYS) out[key] = getMcpSetting(key);
    return out;
}

export function clearMcpSettingsCache(): void {
    cache.clear();
}
