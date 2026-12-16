/**
 * Contract between Deplao and plugins that provide AI (the "Ứng dụng" platform of an assistant).
 *
 * Pure module shared by main and renderer: no Node or Electron imports.
 * An assistant on the plugin platform stores `platform = 'plugin'` and points at its provider with
 * `base_url = plugin://<pluginId>/<providerId>`, so the ai_assistants table keeps its shape.
 */

export const PLUGIN_AI_PLATFORM = 'plugin' as const;

const REF_PREFIX = 'plugin://';

/** Reference stored in ai_assistants.base_url for an assistant served by a plugin provider. */
export function pluginAiRef(pluginId: string, providerId: string): string {
    return `${REF_PREFIX}${pluginId}/${providerId}`;
}

/** Parses `plugin://<pluginId>/<providerId>`; anything else (a normal base URL, empty) returns null. */
export function parsePluginAiRef(value: string | null | undefined): { pluginId: string; providerId: string } | null {
    const raw = String(value ?? '').trim();
    if (!raw.startsWith(REF_PREFIX)) return null;
    const rest = raw.slice(REF_PREFIX.length);
    const slash = rest.lastIndexOf('/');
    if (slash <= 0 || slash === rest.length - 1) return null;
    return { pluginId: rest.slice(0, slash), providerId: rest.slice(slash + 1) };
}

/** Which Deplao feature asked for the completion; plugins show it in their activity log. */
export type AiOriginFeature = 'suggestions' | 'chat' | 'workflow' | 'plugin' | 'employee' | 'api' | 'test';

export interface AiRequestOrigin {
    feature: AiOriginFeature;
    assistantId?: string;
    assistantName?: string;
    workflowId?: string;
    runId?: string;
    /** Plugin that called the public aiChat API (used to refuse a provider calling itself). */
    callerPluginId?: string;
    accountId?: string;
    threadId?: string;
}

export interface PluginAiMessage {
    role: 'system' | 'user' | 'assistant';
    content: string;
}

export interface PluginAiCompleteRequest {
    requestId: string;
    model?: string;
    messages: PluginAiMessage[];
    maxTokens: number;
    temperature?: number;
    origin: AiRequestOrigin;
    /** Epoch milliseconds after which Deplao stops waiting. */
    deadlineMs: number;
}

export interface PluginAiCompleteResult {
    text: string;
    model?: string;
    usage?: { input?: number; output?: number };
}

/** A transcription request for a plugin AI provider (voice message / call recording). */
export interface PluginAiTranscribeRequest {
    requestId: string;
    /** Empty/omitted = the provider's default transcription model. */
    model?: string;
    /** Absolute path of the local audio file. The provider reads it only for this transcription. */
    filePath: string;
    /** MIME type of the file (audio/webm, audio/ogg, audio/wav, audio/mpeg...). */
    mimeType: string;
    origin: AiRequestOrigin;
    /** Epoch milliseconds after which Deplao stops waiting. */
    deadlineMs: number;
}

export interface PluginAiTranscribeResult {
    text: string;
    model?: string;
    usage?: { input?: number; output?: number };
}

export const PLUGIN_AI_ERROR_CODES = [
    'AI_LIMIT',
    'AI_AUTH',
    'AI_NOT_ELIGIBLE',
    'AI_UNAVAILABLE',
    'AI_TIMEOUT',
    'AI_BAD_REQUEST',
    'AI_UNSUPPORTED',
] as const;

export type PluginAiErrorCode = typeof PLUGIN_AI_ERROR_CODES[number];

/** Error codes after which Deplao may call the assistant's fallback assistant (one hop only). */
export const FALLBACK_ERROR_CODES: ReadonlySet<PluginAiErrorCode> = new Set<PluginAiErrorCode>([
    'AI_LIMIT',
    'AI_AUTH',
    'AI_NOT_ELIGIBLE',
    'AI_UNAVAILABLE',
    'AI_TIMEOUT',
]);

export function isPluginAiErrorCode(value: unknown): value is PluginAiErrorCode {
    return typeof value === 'string' && (PLUGIN_AI_ERROR_CODES as readonly string[]).includes(value);
}

export interface PluginAiStatus {
    ready: boolean;
    account?: string;
    plan?: string;
    message?: string;
}

export interface PluginAiModelOption {
    value: string;
    label: string;
}

/** One provider declared in a plugin manifest (`contributes.aiProviders`). */
export interface PluginAiProviderInfo {
    pluginId: string;
    pluginName: string;
    providerId: string;
    label: string;
    description?: string;
    /** false = employees and external API keys may not use assistants on this provider. */
    sharedUse: boolean;
    /** Plugin runtime is up and the provider can be called now. */
    running: boolean;
    /** Value for ai_assistants.base_url. */
    ref: string;
}
