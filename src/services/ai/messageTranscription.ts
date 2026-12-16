/**
 * AI transcription of voice messages and call recordings (Deplao): reads the local audio file of a message, asks the
 * default AI assistant (API-key assistant, or a plugin provider when it supports audio) for the text, stores it in
 * message_transcripts and emits event:messageTranscript so every window / the employee machine updates at once.
 *
 * Supported providers: OpenAI-compatible /audio/transcriptions endpoints (model auto: a whisper/transcribe model of the
 * assistant, else whisper-1; Mistral → voxtral), Gemini (audio sent inline as a WAV converted with the bundled ffmpeg)
 * and plugin providers whose backend implements transcribe(). A plugin provider without transcribe() may use the
 * assistant's configured fallback assistant. Claude assistants still do not accept audio → a clear error.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import axios from 'axios';
import { spawn } from 'child_process';
import DatabaseService from '../database/DatabaseService';
import AIAssistantService from './AIAssistantService';
import EventBroadcaster from '../event/EventBroadcaster';
import FileStorageService from '../file/FileStorageService';
import { ffmpegBinary } from '../media/ffmpegPath';
import Logger from '../../utils/Logger';
import { tr } from '../../shared/i18n';
import { PluginAiError, requirePluginAiProvider } from './pluginAiBridge';
import type { AIAssistant } from '../../models/ai/ai';
import type { MessageTranscript } from '../../shared/zalo/zaloCallRecording';

const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
const PLUGIN_TRANSCRIBE_DEADLINE_MS = 180_000;

function mimeOf(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case '.webm': return 'audio/webm';
        case '.ogg':
        case '.opus': return 'audio/ogg';
        case '.m4a':
        case '.mp4': return 'audio/mp4';
        case '.mp3': return 'audio/mpeg';
        case '.wav': return 'audio/wav';
        case '.flac': return 'audio/flac';
        case '.aac': return 'audio/aac';
        default: return 'application/octet-stream';
    }
}

/** Absolute path of the audio of a message row (call recording: local_paths.main; voice: file/voice/main/att_0). */
export function messageAudioPath(zaloId: string, msgId: string, threadId?: string): string {
    try {
        const row = DatabaseService.getInstance().getMessageById(zaloId, msgId, threadId) as any;
        if (!row) return '';
        let lp: any = {};
        try { lp = typeof row.local_paths === 'string' ? JSON.parse(row.local_paths || '{}') : (row.local_paths || {}); } catch { lp = {}; }
        const raw = lp.main || lp.file || lp.voice || lp.audio || lp.att_0 || '';
        if (!raw) return '';
        const abs = String(raw);
        if (path.isAbsolute(abs)) return fs.existsSync(abs) ? abs : '';
        const resolved = FileStorageService.resolveAbsolutePath(abs);
        return resolved && fs.existsSync(resolved) ? resolved : '';
    } catch {
        return '';
    }
}

function runFfmpegToWav(src: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const out = path.join(os.tmpdir(), `deplao-transcribe-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
        let child: any;
        try {
            child = spawn(ffmpegBinary(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out], { windowsHide: true });
        } catch (err: any) {
            reject(err);
            return;
        }
        let stderr = '';
        const timer = setTimeout(() => {
            try { child.kill(); } catch { /* gone */ }
            reject(new Error('ffmpeg timeout'));
        }, 120_000);
        child.stderr?.on('data', (d: any) => { stderr = (stderr + String(d)).slice(-600); });
        child.on('error', (err: any) => { clearTimeout(timer); reject(err); });
        child.on('close', (code: number) => {
            clearTimeout(timer);
            if (code === 0 && fs.existsSync(out) && fs.statSync(out).size > 0) resolve(out);
            else reject(new Error(stderr.trim() || `ffmpeg exit ${code}`));
        });
    });
}

function openAiTranscriptionUrl(platform: string, baseUrl: string | null): string {
    const base = (baseUrl || '').trim().replace(/\/+$/, '');
    if (base) {
        if (base.endsWith('/audio/transcriptions')) return base;
        if (base.endsWith('/chat/completions')) return base.replace(/\/chat\/completions$/, '/audio/transcriptions');
        if (base.endsWith('/responses')) return base.replace(/\/responses$/, '/audio/transcriptions');
        if (base.endsWith('/messages')) return base.replace(/\/messages$/, '/audio/transcriptions');
        if (base.endsWith('/v1')) return `${base}/audio/transcriptions`;
        if (base.includes('/v1/')) return `${base.replace(/\/v1\/.*$/, '')}/v1/audio/transcriptions`;
        return `${base}/v1/audio/transcriptions`;
    }
    switch (platform) {
        case 'mistral': return 'https://api.mistral.ai/v1/audio/transcriptions';
        case 'deepseek': return 'https://api.deepseek.com/v1/audio/transcriptions';
        case 'grok': return 'https://api.x.ai/v1/audio/transcriptions';
        case 'openrouter': return 'https://openrouter.ai/api/v1/audio/transcriptions';
        case '9router': return 'http://localhost:20128/v1/audio/transcriptions';
        default: return 'https://api.openai.com/v1/audio/transcriptions';
    }
}

function transcriptionModel(platform: string, model: string): string {
    const m = String(model || '').trim();
    if (/whisper|transcribe|voxtral/i.test(m)) return m;
    if (platform === 'mistral') return 'voxtral-mini-latest';
    return 'whisper-1';
}

async function transcribeOpenAi(assistant: AIAssistant, filePath: string, mime: string): Promise<{ text: string; model: string }> {
    const model = transcriptionModel(assistant.platform, assistant.model);
    const url = openAiTranscriptionUrl(assistant.platform, assistant.baseUrl || null);
    const buf = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('file', new Blob([buf], { type: mime }), path.basename(filePath));
    form.append('model', model);
    form.append('response_format', 'json');
    const res = await axios.post(url, form, {
        headers: { Authorization: `Bearer ${assistant.apiKey}` },
        timeout: 180_000,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
    });
    const text = String(res.data?.text || res.data?.transcript || '').trim();
    if (!text) throw new Error(tr('Trợ lý AI không trả về nội dung chép lời'));
    return { text, model };
}

async function transcribeGemini(assistant: AIAssistant, filePath: string, mime: string): Promise<{ text: string; model: string }> {
    const model = String(assistant.model || '').trim() || 'gemini-2.5-flash';
    const base = (assistant.baseUrl || '').trim().replace(/\/+$/, '');
    const url = base.includes(':generateContent')
        ? base
        : (base
            ? `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(assistant.apiKey)}`
            : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(assistant.apiKey)}`);
    const buf = fs.readFileSync(filePath);
    const body = {
        contents: [{
            role: 'user',
            parts: [
                { inline_data: { mime_type: mime, data: buf.toString('base64') } },
                { text: 'Transcribe this audio into text in its original language. Return only the transcript, without comments.' },
            ],
        }],
        generationConfig: { temperature: 0, maxOutputTokens: 8192 },
    };
    const res = await axios.post(url, body, { headers: { 'Content-Type': 'application/json' }, timeout: 180_000, maxBodyLength: Infinity, maxContentLength: Infinity });
    const text = (res.data?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim();
    if (!text) throw new Error(tr('Trợ lý AI không trả về nội dung chép lời'));
    return { text, model };
}

async function transcribePlugin(assistant: AIAssistant, filePath: string, mime: string): Promise<{ text: string; model: string }> {
    const { bridge, pluginId, providerId } = requirePluginAiProvider(assistant.baseUrl);
    // Pass the assistant's model only when it is a transcription model; otherwise the plugin picks its own default
    // (the assistant's chat model is usually not an audio model).
    const model = /whisper|transcribe|voxtral/i.test(String(assistant.model || '')) ? assistant.model : undefined;
    const result = await bridge.transcribe(pluginId, providerId, {
        requestId: randomUUID(),
        ...(model ? { model } : {}),
        filePath,
        mimeType: mime,
        origin: { feature: 'chat', assistantId: assistant.id, assistantName: assistant.name },
        deadlineMs: Date.now() + PLUGIN_TRANSCRIBE_DEADLINE_MS,
    });
    const text = String(result?.text || '').trim();
    if (!text) throw new Error(tr('Trợ lý AI không trả về nội dung chép lời'));
    return { text, model: result?.model || model || 'plugin' };
}

interface TranscriptionOutcome {
    result: { text: string; model: string };
    tempWav: string;
}

/** One assistant, whichever provider it uses. */
async function transcribeWithAssistant(assistant: AIAssistant, filePath: string, mime: string): Promise<TranscriptionOutcome> {
    if (assistant.platform === 'plugin') {
        return { result: await transcribePlugin(assistant, filePath, mime), tempWav: '' };
    }
    if (assistant.platform === 'claude') {
        throw new Error(tr('Trợ lý Claude chưa hỗ trợ chép lời'));
    }
    if (assistant.platform === 'gemini') {
        // Gemini inline audio accepts wav/mp3/ogg; MediaRecorder WebM is not on its list → convert with our ffmpeg.
        let sendPath = filePath;
        let sendMime = mime;
        let tempWav = '';
        if (!/\.(wav|mp3|ogg|opus|m4a|mp4|flac|aac|aiff?)$/i.test(filePath)) {
            tempWav = await runFfmpegToWav(filePath);
            sendPath = tempWav;
            sendMime = 'audio/wav';
        }
        try {
            return { result: await transcribeGemini(assistant, sendPath, sendMime), tempWav };
        } catch (err) {
            if (tempWav) {
                try { fs.unlinkSync(tempWav); } catch { /* ignore */ }
            }
            throw err;
        }
    }
    return { result: await transcribeOpenAi(assistant, filePath, mime), tempWav: '' };
}

/**
 * Voice transcription follows the default assistant. A plugin assistant without transcribe() may use its configured
 * fallback assistant once (a fallback that cannot transcribe ends with a clear error instead of a loop).
 */
async function transcribeWithFallback(assistant: AIAssistant, filePath: string, mime: string, allowFallback = true): Promise<TranscriptionOutcome> {
    try {
        return await transcribeWithAssistant(assistant, filePath, mime);
    } catch (err) {
        const unsupported = err instanceof PluginAiError && err.code === 'AI_UNSUPPORTED';
        if (assistant.platform === 'plugin' && unsupported) {
            const fallbackId = assistant.fallbackAssistantId ? String(assistant.fallbackAssistantId) : '';
            const fallback = fallbackId && fallbackId !== assistant.id
                ? AIAssistantService.getInstance().getAssistant(fallbackId)
                : null;
            if (allowFallback && fallback && fallback.enabled) {
                return transcribeWithFallback(fallback, filePath, mime, false);
            }
            throw new Error(tr('Trợ lý AI kiểu plugin chưa hỗ trợ chép lời. Hãy cập nhật ứng dụng AI hoặc chọn trợ lý khác.'));
        }
        throw err;
    }
}

export function getMessageTranscript(zaloId: string, msgId: string): MessageTranscript | null {
    const row = DatabaseService.getInstance().getMessageTranscript(String(zaloId), String(msgId));
    if (!row) return null;
    return {
        text: row.text,
        status: row.status === 'pending' ? 'pending' : row.status === 'error' ? 'error' : 'done',
        ...(row.error ? { error: row.error } : {}),
        updatedAt: row.updated_at,
    };
}

function setAndEmit(zaloId: string, threadId: string, msgId: string, transcript: MessageTranscript): MessageTranscript {
    DatabaseService.getInstance().setMessageTranscript(zaloId, threadId, msgId, {
        text: transcript.text,
        status: transcript.status,
        error: transcript.error,
        model: undefined,
    });
    try {
        EventBroadcaster.emit('event:messageTranscript', { zaloId, threadId, msgId, transcript });
    } catch { /* relay not ready */ }
    return transcript;
}

/**
 * Transcribes the audio of a message with the default AI assistant. A plugin provider can implement transcribe();
 * when it cannot, the assistant's configured fallback assistant is tried once before reporting a clear error.
 */
export async function transcribeMessage(zaloId: string, threadId: string, msgId: string, force = false): Promise<{ success: boolean; transcript?: MessageTranscript; error?: string }> {
    const owner = String(zaloId || '');
    const mid = String(msgId || '');
    const tid = String(threadId || '');
    if (!owner || !mid) return { success: false, error: 'missing_message' };
    const existing = getMessageTranscript(owner, mid);
    if (existing?.status === 'done' && existing.text && !force) return { success: true, transcript: existing };

    let tempWav = '';
    try {
        const filePath = messageAudioPath(owner, mid, tid || undefined);
        if (!filePath) {
            const t: MessageTranscript = { text: '', status: 'error', error: tr('Chưa có tệp âm thanh trên máy'), updatedAt: Date.now() };
            setAndEmit(owner, tid, mid, t);
            return { success: false, transcript: t, error: t.error };
        }
        try {
            if (fs.statSync(filePath).size > MAX_AUDIO_BYTES) throw new Error(tr('Tệp âm thanh quá lớn để chép lời'));
        } catch (err: any) {
            if (err?.message === tr('Tệp âm thanh quá lớn để chép lời')) throw err;
        }
        const assistant = AIAssistantService.getInstance().getDefaultAssistant();
        if (!assistant) throw new Error(tr('Chưa có trợ lý AI nào được bật để chép lời'));
        setAndEmit(owner, tid, mid, { text: existing?.text || '', status: 'pending', updatedAt: Date.now() });

        let result: { text: string; model: string };
        const outcome = await transcribeWithFallback(assistant, filePath, mimeOf(filePath));
        result = outcome.result;
        tempWav = outcome.tempWav;
        const transcript: MessageTranscript = { text: result.text, status: 'done', updatedAt: Date.now() };
        DatabaseService.getInstance().setMessageTranscript(owner, tid, mid, { text: result.text, status: 'done', model: result.model });
        try {
            EventBroadcaster.emit('event:messageTranscript', { zaloId: owner, threadId: tid, msgId: mid, transcript });
        } catch { /* relay not ready */ }
        Logger.info(`[Transcription] ${owner} ${mid}: ${result.text.length} chars (${result.model})`);
        return { success: true, transcript };
    } catch (err: any) {
        const message = String(err?.response?.data?.error?.message || err?.message || err || tr('Không chép được lời'));
        Logger.warn(`[Transcription] ${owner} ${mid} lỗi: ${message}`);
        const t: MessageTranscript = { text: '', status: 'error', error: message.slice(0, 300), updatedAt: Date.now() };
        setAndEmit(owner, tid, mid, t);
        return { success: false, transcript: t, error: t.error };
    } finally {
        if (tempWav) {
            try { fs.unlinkSync(tempWav); } catch { /* ignore */ }
        }
    }
}
