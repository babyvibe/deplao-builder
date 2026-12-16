/**
 * Renderer cache of AI transcripts of voice messages and call recordings. Loaded from main when a bubble mounts (only
 * once per message) and updated live by `event:messageTranscript` (also relayed to employees).
 */
import { create } from 'zustand';
import ipc from '@/lib/ipc';
import type { MessageTranscript } from '../../../shared/zalo/zaloCallRecording';

export interface TranscriptItem {
    status: 'loading' | 'done' | 'error';
    text: string;
    error?: string;
}

interface TranscriptState {
    items: Record<string, TranscriptItem>;
    loaded: Record<string, boolean>;
    load(zaloId: string, msgId: string): Promise<void>;
    apply(zaloId: string, msgId: string, transcript: MessageTranscript): void;
    transcribe(zaloId: string, threadId: string, msgId: string, force?: boolean): Promise<void>;
    clear(zaloId: string, msgId: string): void;
}

export const transcriptKey = (zaloId: string, msgId: string): string => `${zaloId}_${msgId}`;

const inflight = new Map<string, Promise<void>>();

function fromMessage(t: MessageTranscript): TranscriptItem {
    return { status: t.status === 'pending' ? 'loading' : t.status === 'error' ? 'error' : 'done', text: t.text || '', ...(t.error ? { error: t.error } : {}) };
}

export const useMessageTranscriptStore = create<TranscriptState>((set, get) => ({
    items: {},
    loaded: {},
    load: async (zaloId, msgId) => {
        const key = transcriptKey(zaloId, msgId);
        if (get().loaded[key]) return;
        const running = inflight.get(key);
        if (running) return running;
        set((s) => ({ loaded: { ...s.loaded, [key]: true } }));
        const task = (async () => {
            try {
                const res = await ipc.ai?.getMessageTranscript({ zaloId, msgId });
                if (res?.success && res.transcript) {
                    set((s) => ({ items: { ...s.items, [key]: fromMessage(res.transcript!) } }));
                }
            } catch { /* no IPC (tests) → stay empty */ }
        })().finally(() => { inflight.delete(key); });
        inflight.set(key, task);
        return task;
    },
    apply: (zaloId, msgId, transcript) => {
        const key = transcriptKey(zaloId, msgId);
        set((s) => ({
            loaded: { ...s.loaded, [key]: true },
            items: { ...s.items, [key]: fromMessage(transcript) },
        }));
    },
    transcribe: async (zaloId, threadId, msgId, force = false) => {
        const key = transcriptKey(zaloId, msgId);
        const current = get().items[key];
        set((s) => ({
            loaded: { ...s.loaded, [key]: true },
            items: { ...s.items, [key]: { status: 'loading', text: current?.text || '' } },
        }));
        try {
            const res = await ipc.ai?.transcribeMessage({ zaloId, threadId, msgId, force });
            if (res?.transcript) {
                set((s) => ({ items: { ...s.items, [key]: fromMessage(res.transcript!) } }));
            } else {
                set((s) => ({ items: { ...s.items, [key]: { status: 'error', text: '', error: res?.error || 'error' } } }));
            }
        } catch (err: any) {
            set((s) => ({ items: { ...s.items, [key]: { status: 'error', text: '', error: String(err?.message || err) } } }));
        }
    },
    clear: (zaloId, msgId) => {
        const key = transcriptKey(zaloId, msgId);
        set((s) => {
            const items = { ...s.items };
            const loaded = { ...s.loaded };
            delete items[key];
            delete loaded[key];
            return { items, loaded };
        });
    },
}));
