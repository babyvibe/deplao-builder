/**
 * Multi-select bar: copy, "Lưu vào…" menu (conversation notes / task / calendar / work note), forward.
 */
import React, { useEffect, useRef, useState } from 'react';
import { CalendarIcon, CheckSquareIcon, ClipboardListIcon, FileTextIcon } from '@/components/common/icons';
import { messageImageSource } from '@/lib/chat/erp/messageTaskImages';
import { extractMsgText } from '@/lib/chat/messages/messageParser';
import { getForwardBlockReason } from '@/lib/chat/forward/forwardSupport';
import type { useQuickErpAccess } from '@/hooks/erp/useQuickErpAccess';
import type { OpenThread } from '../hooks/useOpenThread';
import type { MessageSelection } from '../hooks/useMessageSelection';
import type { ChatWindowDialogs } from '../hooks/useChatWindowDialogs';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

type SelectionBarProps = Pick<OpenThread, 'msgs' | 'channelCap' | 'showNotification'>
  & Pick<MessageSelection, 'selectedMsgIds' | 'setIsSelecting' | 'setSelectedMsgIds'>
  & Pick<ChatWindowDialogs, 'setErpDraft' | 'setForwardMsgs'>
  & {
    erpAccess: ReturnType<typeof useQuickErpAccess>;
    /** The selected messages (time order) go into the note being written in the notes panel. */
    onAddToNotes?: (msgs: any[]) => void;
  };

export function SelectionBar({ channelCap, erpAccess, msgs, onAddToNotes, selectedMsgIds, setErpDraft, setForwardMsgs, setIsSelecting, setSelectedMsgIds, showNotification }: SelectionBarProps) {
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const saveMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!saveMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (saveMenuRef.current && !saveMenuRef.current.contains(e.target as Node)) setSaveMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSaveMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [saveMenuOpen]);

  const runAddToConversationNotes = () => {
    if (!onAddToNotes) return;
    const selectedMsgs = msgs.filter(m => selectedMsgIds.has(m.msg_id))
      .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    if (!selectedMsgs.length) return;
    onAddToNotes(selectedMsgs);
    setSaveMenuOpen(false);
    setIsSelecting(false);
    setSelectedMsgIds(new Set());
  };

  const runErpAction = (kind: 'task' | 'event' | 'note') => {
    const selectedMsgs = msgs.filter(m => selectedMsgIds.has(m.msg_id))
      .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    const hasText = selectedMsgs.some(m => { const t = extractMsgText(m); return t && t !== '[Tin nhắn]'; });
    // The task takes the message's photos too
    if (!hasText && !(kind === 'task' && selectedMsgs.some(m => messageImageSource(m)))) {
      showNotification(kind === 'task' ? tr('Các tin đã chọn không có chữ hoặc ảnh') : tr('Các tin đã chọn không có nội dung chữ'), 'info');
      setSaveMenuOpen(false);
      return;
    }
    setErpDraft({ kind, msgs: selectedMsgs });
    setSaveMenuOpen(false);
    setIsSelecting(false);
    setSelectedMsgIds(new Set());
  };

  const saveItems: Array<{ key: string; icon: React.ReactNode; label: string; title?: string; onClick: () => void }> = [];
  if (erpAccess.task) saveItems.push({ key: 'task', icon: <CheckSquareIcon className="size-4" />, label: tr('Tạo task'), onClick: () => runErpAction('task') });
  if (erpAccess.event) saveItems.push({ key: 'event', icon: <CalendarIcon className="size-4" />, label: tr('Thêm vào lịch'), onClick: () => runErpAction('event') });
  if (onAddToNotes) saveItems.push({ key: 'conv-note', icon: <FileTextIcon className="size-4" />, label: tr('Ghi chú hội thoại'), title: tr('Thêm các tin đã chọn vào ghi chú của hội thoại này'), onClick: runAddToConversationNotes });
  if (erpAccess.note) saveItems.push({ key: 'work-note', icon: <FileTextIcon className="size-4" />, label: tr('Ghi chú công việc'), onClick: () => runErpAction('note') });

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-card border-t border-blue-500/40 flex-shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <button onClick={() => { setIsSelecting(false); setSelectedMsgIds(new Set()); }}
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-full hover:bg-muted text-muted-foreground hover:text-foreground transition-colors press-sm">
          <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
        <span className="text-sm text-blue-400 font-medium whitespace-nowrap truncate">{trx('Đã chọn {{count}} tin nhắn', { count: selectedMsgIds.size })}</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button onClick={() => {
          // Copy selected text messages
          const selectedMsgs = msgs.filter(m => selectedMsgIds.has(m.msg_id));
          const texts = selectedMsgs.map(m => extractMsgText(m)).filter(t => t && t !== '[Tin nhắn]');
          if (texts.length > 0) {
            navigator.clipboard.writeText(texts.join('\n'));
            showNotification(tr('Đã sao chép {{count}} tin nhắn', { count: texts.length }), 'success');
          } else {
            showNotification(tr('Không có tin nhắn văn bản nào được chọn'), 'info');
          }
        }}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg hover:bg-muted text-foreground/80 hover:text-foreground text-xs whitespace-nowrap transition-colors press">
          <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
          {tr('Sao chép')}
        </button>
        {saveItems.length === 1 && (
          <button
            type="button"
            title={saveItems[0].title}
            onClick={saveItems[0].onClick}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg hover:bg-muted text-foreground/80 hover:text-foreground text-xs whitespace-nowrap transition-colors press"
          >
            {saveItems[0].icon}
            {saveItems[0].label}
          </button>
        )}
        {saveItems.length >= 2 && (
          <div ref={saveMenuRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={saveMenuOpen}
              onClick={() => setSaveMenuOpen(v => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors press ${saveMenuOpen ? 'bg-muted text-foreground' : 'hover:bg-muted text-foreground/80 hover:text-foreground'}`}
            >
              <ClipboardListIcon className="size-3.5" />
              {tr('Lưu vào…')}
              <svg className="size-3 shrink-0 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="18 15 12 9 6 15" />
              </svg>
            </button>
            {saveMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 bottom-full mb-1.5 min-w-[13rem] bg-popover border border-border rounded-xl shadow-2xl py-1 z-50 select-none"
              >
                {saveItems.map(item => (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    title={item.title}
                    onClick={item.onClick}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-13 text-foreground/90 hover:bg-muted whitespace-nowrap transition-colors"
                  >
                    <span className="w-4 flex items-center justify-center shrink-0 text-muted-foreground">{item.icon}</span>
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {channelCap.supportsForward && (
          <button onClick={() => {
            const selectedMsgs = msgs.filter(m => selectedMsgIds.has(m.msg_id));
            // Calls, polls, system messages… cannot be forwarded → removed before choosing the recipient
            const forwardable = selectedMsgs.filter(m => !getForwardBlockReason(m));
            const skipped = selectedMsgs.length - forwardable.length;
            if (skipped > 0) {
              showNotification(
                forwardable.length > 0
                  ? tr('Bỏ qua {{skipped}} tin không chuyển tiếp được (cuộc gọi, bình chọn, tin hệ thống…)', { skipped })
                  : tr('Các tin đã chọn không chuyển tiếp được (cuộc gọi, bình chọn, tin hệ thống…)'),
                'info',
              );
            }
            if (forwardable.length > 0) {
              setForwardMsgs(forwardable);
              setIsSelecting(false);
              setSelectedMsgIds(new Set());
            }
          }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs whitespace-nowrap transition-colors press">
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 014-4h12"/></svg>
            {tr('Chuyển tiếp')}
          </button>
        )}
      </div>
    </div>
  );
}
