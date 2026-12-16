/**
 * PluginAiProviderRegistry: AI providers contributed by plugins (contributes.aiProviders), served to the AI core through
 * the PluginAiBridge seam (src/services/ai/pluginAiBridge) so the AI core never imports the plugin platform.
 *
 * Same lifecycle as PluginNodeRegistry: PluginsPlatform registers a plugin when it is activated and drops it on
 * deactivation. providers() also lists installed plugins that are off (running: false), so an assistant whose plugin
 * is disabled can say so instead of vanishing. Only local plugins granted "ai:provide" may serve.
 */
import type { PluginRecord, PluginRuntimeHandle } from './PluginManager';
import { TIMEOUTS, aiCompleteTimeout } from './PluginSandbox';
import { PluginAiError } from '../ai/pluginAiBridge';
import type { PluginAiBridge } from '../ai/pluginAiBridge';
import { isPluginAiErrorCode, pluginAiRef } from '../../shared/ai/pluginAiProvider';
import type {
    PluginAiCompleteRequest, PluginAiCompleteResult, PluginAiModelOption, PluginAiProviderInfo, PluginAiStatus,
    PluginAiTranscribeRequest, PluginAiTranscribeResult,
} from '../../shared/ai/pluginAiProvider';
import { tr } from '../../shared/i18n';

export const AI_PROVIDE_PERMISSION = 'ai:provide';

export interface AiProviderRegistryDeps {
    /** Installed plugins, running or not (PluginManager.list()). */
    installed(): PluginRecord[];
    /** Runtime of an enabled plugin; null while it is off. */
    runtimeFor(pluginId: string): PluginRuntimeHandle | null;
    /** Plugin log, so a failing provider shows up where its developer looks. */
    log?(pluginId: string, level: 'debug' | 'info' | 'warn' | 'error', message: string): void;
}

const MAX_MESSAGE_CHARS = 500;

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined);
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);

function canProvide(rec: PluginRecord): boolean {
    return rec.runtime === 'local' && Array.isArray(rec.granted_permissions) && rec.granted_permissions.includes(AI_PROVIDE_PERMISSION);
}

function declared(rec: PluginRecord) {
    return rec.manifest?.contributes?.aiProviders || [];
}

/**
 * Any runtime failure as a PluginAiError: the AI core decides retry and fallback from the code alone.
 * TIMEOUT (sandbox) → AI_TIMEOUT, an AI_* code thrown by the plugin → same code and message, anything else → AI_UNAVAILABLE.
 */
export function toPluginAiError(err: any, pluginName: string): PluginAiError {
    if (err instanceof PluginAiError) return err;
    const code = err?.code;
    const message = String(err?.message || err || '').slice(0, MAX_MESSAGE_CHARS);
    if (code === 'TIMEOUT') return new PluginAiError('AI_TIMEOUT', tr('Ứng dụng {{name}} không trả lời kịp', { name: pluginName }));
    if (isPluginAiErrorCode(code)) {
        const retry = Number(err?.retryAfterMs);
        return new PluginAiError(code, message || tr('Ứng dụng {{name}} báo lỗi {{code}}', { name: pluginName, code }), Number.isFinite(retry) && retry > 0 ? retry : undefined);
    }
    return new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng {{name}} lỗi: {{message}}', { name: pluginName, message: message || tr('Lỗi không rõ') }));
}

function toStatus(out: any): PluginAiStatus {
    const s = out && typeof out === 'object' ? out : {};
    return { ready: s.ready === true, account: text(s.account, 200), plan: text(s.plan, 100), message: text(s.message, MAX_MESSAGE_CHARS) };
}

function toModels(out: any): PluginAiModelOption[] {
    if (!Array.isArray(out)) return [];
    const seen = new Set<string>();
    const list: PluginAiModelOption[] = [];
    for (const m of out) {
        const value = typeof m === 'string' ? m : m?.value;
        // A truncated model id would be a different model: skip oversized ids instead of cutting them.
        if (typeof value !== 'string' || !value.trim() || value.length > 200 || seen.has(value)) continue;
        seen.add(value);
        list.push({ value, label: text(m?.label, 100) || value });
        if (list.length >= 100) break;
    }
    return list;
}

export class PluginAiProviderRegistry implements PluginAiBridge {
    /** Activation records of running plugins that declare providers (manifest as re-read from disk at start). */
    private active = new Map<string, PluginRecord>();

    constructor(private readonly deps: AiProviderRegistryDeps) {}

    register(rec: PluginRecord): void {
        this.unregister(rec.id);
        if (declared(rec).length) this.active.set(rec.id, rec);
    }

    unregister(pluginId: string): void {
        this.active.delete(pluginId);
    }

    providers(): PluginAiProviderInfo[] {
        const records = new Map<string, PluginRecord>();
        for (const rec of this.installed()) records.set(rec.id, rec);
        for (const rec of this.active.values()) records.set(rec.id, rec);
        const out: PluginAiProviderInfo[] = [];
        for (const rec of records.values()) {
            if (!canProvide(rec)) continue;
            const running = this.isRunning(rec.id);
            for (const p of declared(rec)) {
                out.push({
                    pluginId: rec.id, pluginName: rec.name, providerId: p.id, label: p.label, description: p.description,
                    sharedUse: p.sharedUse === true, running, ref: pluginAiRef(rec.id, p.id),
                });
            }
        }
        return out;
    }

    async complete(pluginId: string, providerId: string, req: PluginAiCompleteRequest): Promise<PluginAiCompleteResult> {
        const { rec, runtime } = this.target(pluginId, providerId);
        const out = await this.call(rec, runtime, providerId, 'ai.complete', { providerId, req }, aiCompleteTimeout(req?.deadlineMs));
        if (!out || typeof out !== 'object' || typeof out.text !== 'string') {
            const err = new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng {{name}} trả kết quả AI không hợp lệ', { name: rec.name }));
            this.deps.log?.(rec.id, 'warn', `AI "${providerId}" ai.complete: ${err.code} ${err.message}`);
            throw err;
        }
        const usage = out.usage && typeof out.usage === 'object' ? { input: count(out.usage.input), output: count(out.usage.output) } : undefined;
        return { text: out.text, model: text(out.model, 200), usage };
    }

    async transcribe(pluginId: string, providerId: string, req: PluginAiTranscribeRequest): Promise<PluginAiTranscribeResult> {
        const { rec, runtime } = this.target(pluginId, providerId);
        const out = await this.call(rec, runtime, providerId, 'ai.transcribe', { providerId, req }, aiCompleteTimeout(req?.deadlineMs));
        if (!out || typeof out !== 'object' || typeof out.text !== 'string') {
            const err = new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng {{name}} trả kết quả AI không hợp lệ', { name: rec.name }));
            this.deps.log?.(rec.id, 'warn', `AI "${providerId}" ai.transcribe: ${err.code} ${err.message}`);
            throw err;
        }
        const usage = out.usage && typeof out.usage === 'object' ? { input: count(out.usage.input), output: count(out.usage.output) } : undefined;
        return { text: out.text, model: text(out.model, 200), usage };
    }

    async status(pluginId: string, providerId: string): Promise<PluginAiStatus> {
        const { rec, runtime } = this.target(pluginId, providerId);
        return toStatus(await this.call(rec, runtime, providerId, 'ai.status', { providerId }, TIMEOUTS.aiStatus));
    }

    async models(pluginId: string, providerId: string): Promise<PluginAiModelOption[]> {
        const { rec, runtime } = this.target(pluginId, providerId);
        return toModels(await this.call(rec, runtime, providerId, 'ai.models', { providerId }, TIMEOUTS.aiModels));
    }

    private installed(): PluginRecord[] {
        // The AI core calls providers() before every plugin completion: a DB hiccup must not break unrelated assistants.
        try { return this.deps.installed() || []; } catch { return []; }
    }

    private isRunning(pluginId: string): boolean {
        if (!this.active.has(pluginId)) return false;
        try { return !!this.deps.runtimeFor(pluginId)?.stats().running; } catch { return false; }
    }

    /** The running plugin allowed to serve providerId, or a PluginAiError saying why not. */
    private target(pluginId: string, providerId: string): { rec: PluginRecord; runtime: PluginRuntimeHandle } {
        const rec = this.active.get(pluginId);
        // Not registered: the installed record still gives the user a name to look for on the Apps page.
        const known = rec || this.installed().find(r => r.id === pluginId);
        if (!known) throw new PluginAiError('AI_UNAVAILABLE', tr('Chưa cài ứng dụng {{pluginId}}', { pluginId }));
        if (!canProvide(known) || !declared(known).some(p => p.id === providerId)) {
            throw new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng {{name}} không có trợ lý AI "{{providerId}}"', { name: known.name, providerId }));
        }
        const runtime = this.deps.runtimeFor(pluginId);
        if (!runtime) throw new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng {{name}} đang tắt', { name: known.name }));
        // Enabled but not ready: activate() has not returned yet, or the sandbox is between a crash and its restart.
        if (!rec || !this.isRunning(pluginId)) throw new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng {{name}} đang khởi động', { name: known.name }));
        return { rec, runtime };
    }

    private async call(rec: PluginRecord, runtime: PluginRuntimeHandle, providerId: string, method: string, params: any, timeoutMs: number): Promise<any> {
        try {
            return await runtime.call(method, params, timeoutMs);
        } catch (err: any) {
            const e = toPluginAiError(err, rec.name);
            this.deps.log?.(rec.id, 'warn', `AI "${providerId}" ${method}: ${e.code} ${err?.message || err}`);
            throw e;
        }
    }
}

export default PluginAiProviderRegistry;
