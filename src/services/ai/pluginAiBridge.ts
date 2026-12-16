/**
 * Seam between the AI core and the plugin platform.
 *
 * The AI core (AIProviderAdapter, AIAssistantService, AI IPC) only talks to this module; the plugin
 * platform registers the implementation at start-up. This keeps src/services/ai free of plugin imports
 * and lets tests swap in a fake bridge.
 */
import type {
    PluginAiCompleteRequest,
    PluginAiCompleteResult,
    PluginAiErrorCode,
    PluginAiModelOption,
    PluginAiProviderInfo,
    PluginAiStatus,
    PluginAiTranscribeRequest,
    PluginAiTranscribeResult,
} from '../../shared/ai/pluginAiProvider';
import { parsePluginAiRef } from '../../shared/ai/pluginAiProvider';
import { tr } from '../../shared/i18n';

/**
 * Code of the error thrown when an employee or an API key uses an assistant on a plugin provider that is not
 * declared `sharedUse` (a personal plan on the owner's machine). Routes map it to HTTP 403; it never triggers a fallback.
 */
export const AI_SHARED_USE_DISABLED = 'AI_SHARED_USE_DISABLED';

/**
 * Code of the error thrown when a plugin asks for an assistant that its own provider serves (its backend would wait on
 * itself until the deadline). Routes map it to HTTP 409; it never triggers a fallback.
 */
export const AI_LOOP = 'AI_LOOP';

export interface PluginAiBridge {
    /** Providers declared by installed plugins (running or not). */
    providers(): PluginAiProviderInfo[];
    complete(pluginId: string, providerId: string, req: PluginAiCompleteRequest): Promise<PluginAiCompleteResult>;
    /** Optional per provider: voice message / call recording → text. Throws AI_UNSUPPORTED when unavailable. */
    transcribe(pluginId: string, providerId: string, req: PluginAiTranscribeRequest): Promise<PluginAiTranscribeResult>;
    status(pluginId: string, providerId: string): Promise<PluginAiStatus>;
    models(pluginId: string, providerId: string): Promise<PluginAiModelOption[]>;
}

/** Error raised for a failed plugin completion; `code` decides retry and fallback in the AI core. */
export class PluginAiError extends Error {
    readonly code: PluginAiErrorCode;
    readonly retryAfterMs?: number;

    constructor(code: PluginAiErrorCode, message: string, retryAfterMs?: number) {
        super(message);
        this.name = 'PluginAiError';
        this.code = code;
        this.retryAfterMs = retryAfterMs;
    }
}

let bridge: PluginAiBridge | null = null;

export function setPluginAiBridge(next: PluginAiBridge | null): void {
    bridge = next;
}

export function getPluginAiBridge(): PluginAiBridge | null {
    return bridge;
}

/** Bridge and provider ids for an assistant ref `plugin://<pluginId>/<providerId>`; PluginAiError AI_UNAVAILABLE when unusable. */
export function requirePluginAiProvider(ref: string | null | undefined): { bridge: PluginAiBridge; pluginId: string; providerId: string } {
    const parsed = parsePluginAiRef(ref);
    if (!parsed) throw new PluginAiError('AI_UNAVAILABLE', tr('Trợ lý chưa chọn ứng dụng cung cấp AI'));
    if (!bridge) throw new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng AI chưa sẵn sàng, hãy mở lại Deplao'));
    return { bridge, ...parsed };
}
