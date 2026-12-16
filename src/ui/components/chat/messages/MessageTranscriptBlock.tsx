/**
 * AI transcript under a voice message / call recording bubble. Loads the saved transcript once and updates live from
 * `event:messageTranscript`. Errors (no assistant, missing file, provider refusal) can be retried here.
 */
import React, { useEffect } from 'react';
import { tr } from '../../../../shared/i18n';
import { transcriptKey, useMessageTranscriptStore } from '@/store/chat/messageTranscriptStore';

export function MessageTranscriptBlock({ zaloId, threadId, msgId, compact }: {
    zaloId: string;
    threadId: string;
    msgId: string;
    /** Inside a voice bubble: smaller text, no extra padding */
    compact?: boolean;
}) {
    const key = transcriptKey(zaloId, msgId);
    const item = useMessageTranscriptStore((s) => s.items[key]);

    useEffect(() => {
        if (zaloId && msgId) void useMessageTranscriptStore.getState().load(zaloId, msgId);
    }, [zaloId, msgId]);

    if (!item) return null;
    if (item.status === 'loading') {
        return (
            <div className={compact ? 'mt-1 text-10 text-muted-foreground' : 'mt-2 text-xs text-muted-foreground'}>
                {tr('Đang chép lời…')}
            </div>
        );
    }
    if (item.status === 'error') {
        return (
            <div className={compact ? 'mt-1 text-10 text-destructive' : 'mt-2 text-xs text-destructive'}>
                {tr('Không chép được lời: {{error}}', { error: item.error || tr('Lỗi không xác định') })}
                <button
                    type="button"
                    className="ml-1 font-medium text-primary hover:underline"
                    onClick={() => void useMessageTranscriptStore.getState().transcribe(zaloId, threadId, msgId, true)}
                >
                    {tr('Thử lại')}
                </button>
            </div>
        );
    }
    return (
        <div className={compact ? 'mt-1 border-t border-foreground/10 pt-1' : 'mt-2 border-t border-foreground/10 pt-2'}>
            <p className={compact ? 'text-10 font-medium text-muted-foreground' : 'text-11 font-medium text-muted-foreground'}>{tr('Chép lời')}</p>
            <p className={compact ? 'mt-0.5 whitespace-pre-wrap break-words text-11 text-foreground' : 'mt-0.5 whitespace-pre-wrap break-words text-sm text-foreground'}>
                {item.text}
            </p>
        </div>
    );
}
