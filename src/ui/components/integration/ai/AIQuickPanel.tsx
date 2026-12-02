/**
 * AIQuickPanel.tsx
 * Side panel for chatting directly with the AI - shown on the right of the chat window.
 * Lets you pick an assistant, ask questions, and insert an answer into MessageInput.
 * Automatically injects the current Zalo conversation context when a question is sent.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { useChatStore } from '@/store/chat/chatStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { parseStructuredResponse } from '../../../../shared/ai/aiUtils';
import { BotIcon, ClipboardListIcon, DiamondIcon, EditIcon, FileTextIcon, HelpCircleIcon, LightningIcon, SparklesIcon, StarIcon, TargetIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';


interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  segments?: Array<{ type: 'text' | 'image'; content: any }>; // Parsed structured JSON segments
}

interface AssistantSummary {
  id: string;
  name: string;
  platform: string;
  model: string;
  isDefault: boolean;
  enabled: boolean;
  contextMessageCount?: number;
}

const PLATFORM_ICONS: Record<string, React.ReactNode> = {
  openai: <BotIcon className="w-4 h-4" />,
  gemini: <SparklesIcon className="w-4 h-4" />,
  deepseek: <HelpCircleIcon className="w-4 h-4" />,
  grok: <LightningIcon className="w-4 h-4" />,
};
// Text fallback for use in <option> elements (cannot render JSX)
const PLATFORM_ICON_TEXTS: Record<string, string> = {
  openai: '[AI]', gemini: '[G]', deepseek: '[DS]', grok: '[Grok]',
};

const clampContextCount = (value: number) => Math.min(100, Math.max(1, Math.round(value)));

export default function AIQuickPanel({ onClose }: { onClose: () => void }) {
  const [assistants, setAssistants] = useState<AssistantSummary[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingAssistants, setLoadingAssistants] = useState(true);
  const [assistantContextMsgCount, setAssistantContextMsgCount] = useState(30);
  const [contextCountInput, setContextCountInput] = useState('30');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const { activeThreadId } = useChatStore();
  const { activeAccountId } = useAccountStore();
  const {
    aiAutoInjectZaloContext,
    setAiAutoInjectZaloContext,
    aiQuickPanelContextCountOverride,
    setAiQuickPanelContextCountOverride,
    aiThreadAssistantMap,
    setAiThreadAssistant,
  } = useAppStore();

  // Load assistants + restore cached assistant for current thread
  useEffect(() => {
    (async () => {
      setLoadingAssistants(true);
      try {
        const res = await ipc.ai?.listAssistants();
        if (res?.success) {
          const enabled = (res.assistants || []).filter((a: AssistantSummary) => a.enabled);
          setAssistants(enabled);
          // Restore cached assistant for current thread, fallback to default
          const threadKey = activeAccountId && activeThreadId ? `${activeAccountId}_${activeThreadId}` : '';
          const cachedId = threadKey ? aiThreadAssistantMap[threadKey] : '';
          const cached = cachedId ? enabled.find(a => a.id === cachedId) : null;
          const def = cached || enabled.find((a: AssistantSummary) => a.isDefault) || enabled[0];
          if (def) setActiveId(def.id);
        }
      } catch {}
      setLoadingAssistants(false);
    })();
  }, []);

  // Auto scroll
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  // Load conversation when thread OR assistant changes
  useEffect(() => {
    if (!activeAccountId || !activeThreadId || !activeId) {
      setMessages([]);
      setConversationId(null);
      return;
    }

    // Cache assistant selection for this thread
    const threadKey = `${activeAccountId}_${activeThreadId}`;
    setAiThreadAssistant(threadKey, activeId);

    // Fetch contextMessageCount for this assistant
    const currentAssistant = assistants.find(a => a.id === activeId);
    const initialDefault = clampContextCount(currentAssistant?.contextMessageCount || 30);
    setAssistantContextMsgCount(initialDefault);

    (async () => {
      try {
        const res = await ipc.ai?.getAssistant(activeId);
        if (res?.success && res.assistant) {
          setAssistantContextMsgCount(clampContextCount(res.assistant.contextMessageCount || 30));
        }
      } catch {}

      // Load conversation from DB
      try {
        const convRes = await ipc.ai?.getOrCreateConversation({ zaloId: activeAccountId, threadId: activeThreadId, assistantId: activeId });
        if (convRes?.success && convRes.conversation) {
          setConversationId(convRes.conversation.id);
          const msgRes = await ipc.ai?.getConversationMessages({ conversationId: convRes.conversation.id });
          if (msgRes?.success && msgRes.messages?.length > 0) {
            const loaded: ChatMsg[] = msgRes.messages.map((m: any) => ({
              role: m.role,
              content: m.content,
              segments: m.segments_json ? JSON.parse(m.segments_json) : undefined,
            }));
            setMessages(loaded);
          } else {
            setMessages([]);
          }
        } else {
          setConversationId(null);
          setMessages([]);
        }
      } catch {
        setConversationId(null);
        setMessages([]);
      }
    })();
  }, [activeId, activeThreadId, activeAccountId, assistants]);

  const effectiveContextMsgCount = aiQuickPanelContextCountOverride ?? assistantContextMsgCount;
  const isUsingAssistantDefaultContext = aiQuickPanelContextCountOverride === null;

  useEffect(() => {
    setContextCountInput(String(effectiveContextMsgCount));
  }, [effectiveContextMsgCount]);

  /** Get the current Zalo conversation context (returns null if there is none) */
  const getRawZaloChatContext = useCallback((): string | null => {
    if (!activeAccountId || !activeThreadId) return null;
    const key = `${activeAccountId}_${activeThreadId}`;
    const msgs = useChatStore.getState().messages[key] || [];
    const recent = msgs.slice(-effectiveContextMsgCount);
    if (recent.length === 0) return null;
    const contextText = recent.map((m: any) => {
      const content = typeof m.content === 'string'
        ? m.content
        : (m.content?.msg || JSON.stringify(m.content));
      return `${m.is_sent ? 'Tôi' : 'Khách'}: ${content}`;
    }).join('\n');
    return contextText || null;
  }, [activeAccountId, activeThreadId, effectiveContextMsgCount]);

  const getZaloChatContext = useCallback((): string | null => {
    if (!aiAutoInjectZaloContext) return null;
    return getRawZaloChatContext();
  }, [aiAutoInjectZaloContext, getRawZaloChatContext]);

  const handleSend = useCallback(async () => {
    const text = input.trim();
    if (!text || !activeId || loading) return;

    const userMsg: ChatMsg = { role: 'user', content: text };
    setMessages(prev => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    // Save user message to DB
    let convId = conversationId;
    if (activeAccountId && activeThreadId) {
      if (!convId) {
        try {
          const convRes = await ipc.ai?.getOrCreateConversation({ zaloId: activeAccountId, threadId: activeThreadId, assistantId: activeId });
          if (convRes?.success && convRes.conversation) {
            convId = convRes.conversation.id;
            setConversationId(convId);
          }
        } catch {}
      }
      if (convId) {
        ipc.ai?.addConversationMessage({ conversationId: convId, role: 'user', content: text }).catch(() => {});
      }
    }

    try {
      const panelMsgs = [...messages, userMsg];

      // Auto-inject the Zalo chat context if there is an active thread
      const msgsToSend: ChatMsg[] = [];
      const zaloContext = getZaloChatContext();
      if (zaloContext) {
        msgsToSend.push(
          { role: 'user', content: `[Ngữ cảnh hội thoại Zalo hiện tại - ${effectiveContextMsgCount} tin nhắn gần nhất]\n${zaloContext}` },
          { role: 'assistant', content: 'Đã nắm được ngữ cảnh hội thoại. Tôi sẽ trả lời dựa trên ngữ cảnh này.' },
        );
      }
      msgsToSend.push(...panelMsgs);

      const res = await ipc.ai?.chat(activeId, msgsToSend, true);
      if (res?.success && res.result) {
        const segments = parseStructuredResponse(res.result);
        const assistantMsg: ChatMsg = { role: 'assistant', content: res.result!, segments: segments || undefined };
        setMessages(prev => [...prev, assistantMsg]);
        // Save assistant response to DB
        if (convId) {
          ipc.ai?.addConversationMessage({
            conversationId: convId,
            role: 'assistant',
            content: res.result!,
            segmentsJson: segments ? JSON.stringify(segments) : undefined,
          }).catch(() => {});
        }
      } else {
        const errorMsg: ChatMsg = { role: 'assistant', content: `Error: ${res?.error || tr('Không có phản hồi')}` };
        setMessages(prev => [...prev, errorMsg]);
      }
    } catch (e: any) {
      setMessages(prev => [...prev, { role: 'assistant', content: `Error: ${e.message}` }]);
    }
    setLoading(false);
    setTimeout(() => inputRef.current?.focus(), 100);
  }, [input, activeId, loading, messages, getZaloChatContext, effectiveContextMsgCount, conversationId, activeAccountId, activeThreadId]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  /** Insert AI text into MessageInput by dispatching a custom event */
  const insertToChat = (text: string) => {
    window.dispatchEvent(new CustomEvent('ai:insertToChat', { detail: { text } }));
  };

  /** Summarize the conversation: fetch recent messages and send them to the AI to summarize */
  const handleSummarize = useCallback(async () => {
    if (!activeId || loading) return;
    const zaloContext = getRawZaloChatContext();
    if (!zaloContext) return;
    setLoading(true);
    const summaryPrompt = `Hãy tóm tắt cuộc hội thoại sau trong 3-5 dòng, nêu rõ: chủ đề chính, yêu cầu của khách, trạng thái hiện tại.\n\n${zaloContext}`;
    const userMsg: ChatMsg = { role: 'user', content: tr('Tóm tắt hội thoại') };
    setMessages(prev => [...prev, userMsg]);
    try {
      const res = await ipc.ai?.chat(activeId, [{ role: 'user', content: summaryPrompt }]);
      if (res?.success && res.result) {
        setMessages(prev => [...prev, { role: 'assistant', content: res.result! }]);
      } else {
        setMessages(prev => [...prev, { role: 'assistant', content: `Error: ${res?.error || tr('Không có phản hồi')}` }]);
      }
    } catch (e: any) {
      setMessages(prev => [...prev, { role: 'assistant', content: `Error: ${e.message}` }]);
    }
    setLoading(false);
  }, [activeId, loading, getRawZaloChatContext]);

  const activeAssistant = assistants.find(a => a.id === activeId);
  const canUseZaloContext = !!(activeAccountId && activeThreadId);
  const hasZaloContext = canUseZaloContext && aiAutoInjectZaloContext;

  const applyContextCountInput = useCallback(() => {
    const trimmed = contextCountInput.trim();
    if (!trimmed) {
      setContextCountInput(String(effectiveContextMsgCount));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setContextCountInput(String(effectiveContextMsgCount));
      return;
    }
    const next = clampContextCount(parsed);
    setAiQuickPanelContextCountOverride(next);
    setContextCountInput(String(next));
  }, [contextCountInput, effectiveContextMsgCount, setAiQuickPanelContextCountOverride]);

  return (
    <div className="w-[330px] h-full flex flex-col bg-card border-l border-border">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border flex-shrink-0">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-semibold text-foreground flex items-center gap-1.5">{trx('<0/> Trợ lý AI', { 0: <BotIcon className="w-4 h-4 inline" /> })}
          </h2>
          <button onClick={onClose}
            className="w-7 h-7 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>

        {/* Assistant selector */}
        {loadingAssistants ? (
          <div className="text-xs text-muted-foreground">{tr('Đang tải...')}</div>
        ) : assistants.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-2">
            <div className="text-3xl"><BotIcon className="w-4 h-4" /></div>
            <p className="text-xs text-muted-foreground text-center leading-relaxed">
              {trx('Chưa có trợ lý AI nào.<0/>Tạo trợ lý để bắt đầu hỗ trợ chat thông minh.', { 0: <br/> })}
            </p>
            <button
              onClick={() => {
                const { setView, openIntegrationPanelTo } = useAppStore.getState();
                setView('integration');
                openIntegrationPanelTo('ai-assistant', 'list');
                onClose();
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors shadow-lg shadow-blue-900/30"
            >
              {trx('<0/> Tạo trợ lý AI ngay', { 0: <SparklesIcon className="w-4 h-4" /> })}
            </button>
            <div className="w-full pt-1 border-t border-border/60">
              <p className="text-[10px] text-muted-foreground text-center mb-2">{tr('Nền tảng hỗ trợ')}</p>
              <div className="flex justify-center gap-3">
                {[<BotIcon className="w-4 h-4" />,<SparklesIcon className="w-4 h-4" />,<HelpCircleIcon className="w-4 h-4" />,<LightningIcon className="w-4 h-4" />].map((icon, idx) => {
                  const names = ['OpenAI','Gemini','DeepSeek','Grok'];
                  return (
                  <div key={names[idx]} className="flex flex-col items-center gap-0.5">
                    <span className="text-base">{icon}</span>
                    <span className="text-[9px] text-muted-foreground">{names[idx]}</span>
                  </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <select value={activeId} onChange={e => setActiveId(e.target.value)}
            className="w-full bg-card border border-input rounded-lg px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:border-blue-500">
            {assistants.map(a => (
              <option key={a.id} value={a.id}>
                {PLATFORM_ICON_TEXTS[a.platform] || '[AI]'} {a.name}{a.model ? ` - ${a.model}` : ''}
                {a.isDefault ? tr(' [Mac dinh]') : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Auto-context indicator + quick actions */}
      {activeId && canUseZaloContext && (
        <div className="px-3 py-2 border-b border-border/50 flex-shrink-0 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 text-sm text-muted-foreground min-w-0">
              <span>{hasZaloContext ? tr('Ngữ cảnh bật') : tr('Ngữ cảnh tắt')}</span>
              <button
                type="button"
                role="switch"
                aria-checked={hasZaloContext}
                onClick={() => setAiAutoInjectZaloContext(!aiAutoInjectZaloContext)}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors flex-shrink-0 ${hasZaloContext ? 'bg-green-600' : 'bg-accent hover:bg-accent'}`}
                title={hasZaloContext ? tr('Tắt tự động gửi ngữ cảnh Zalo') : tr('Bật tự động gửi ngữ cảnh Zalo')}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${hasZaloContext ? 'translate-x-5' : 'translate-x-1'}`}
                />
              </button>
            </div>
            <button
              onClick={handleSummarize}
              disabled={loading}
              className="text-[12px] px-2 py-0.5 rounded bg-purple-900/60 text-purple-100 hover:bg-purple-800/50 disabled:opacity-40 transition-colors flex-shrink-0"
              title={tr('AI tóm tắt hội thoại hiện tại')}
            >{trx('<0/> Tóm tắt', { 0: <FileTextIcon className="w-4 h-4 inline" /> })}
            </button>
          </div>

          {hasZaloContext && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground">{tr('Số ngữ cảnh')}</span>
              <input
                type="number"
                min={1}
                max={1000}
                step={1}
                value={contextCountInput}
                onChange={(e) => setContextCountInput(e.target.value)}
                onBlur={applyContextCountInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyContextCountInput();
                  }
                }}
                className="w-16 bg-card border border-input rounded-md px-2 py-1 text-[11px] text-foreground focus:outline-none focus:border-blue-500"
                title={tr('Số lượng tin nhắn dùng làm ngữ cảnh')}
              />
              <span className="text-[11px] text-muted-foreground">{tr('Tối đa 1000 tin')}</span>
            </div>
          )}
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.length === 0 && activeId && (
          <div className="text-center py-10">
            <p className="text-xs text-muted-foreground">
              {canUseZaloContext
                ? (hasZaloContext
                    ? tr('Hỏi bất kỳ điều gì - trợ lý AI sẽ tự động nắm ngữ cảnh hội thoại Zalo hiện tại')
                    : tr('Hỏi bất kỳ điều gì - đang chat với trợ lý AI nội bộ, không tự gửi lịch sử chat Zalo'))
                : tr('Hỏi bất kỳ điều gì - AI sẽ trả lời dựa trên prompt và dữ liệu đã cấu hình')}
            </p>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-xl px-3 py-2 text-sm leading-relaxed ${
              msg.role === 'user'
                ? 'bg-blue-600 text-white'
                : 'bg-card text-foreground border border-border'
            }`}>
              {/* Render structured segments (text + images) or plain text */}
              {msg.segments && msg.segments.length > 0 ? (
                <div className="space-y-2">
                  {msg.segments.map((seg, si) => (
                    seg.type === 'image' && Array.isArray(seg.content) ? (
                      <div key={si} className="flex flex-wrap gap-1.5">
                        {seg.content.map((url: string, ui: number) => (
                          <img key={ui} src={url} alt="" className="max-w-full max-h-32 rounded-lg object-cover border border-input/30"
                            onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                        ))}
                      </div>
                    ) : seg.type === 'text' && seg.content ? (
                      <div key={si} className="whitespace-pre-wrap break-words">{seg.content}</div>
                    ) : null
                  ))}
                </div>
              ) : (
                <div className="whitespace-pre-wrap break-words">{msg.content}</div>
              )}
              {msg.role === 'assistant' && !msg.content.startsWith('Error:') && (
                <div className="flex items-center gap-1.5 mt-2 pt-1.5 border-t border-border/50">
                  <button onClick={() => {
                    const textToInsert = msg.segments
                      ? msg.segments.filter(s => s.type === 'text').map(s => s.content).join('\n')
                      : msg.content;
                    insertToChat(textToInsert);
                  }}
                    className="text-[10px] px-2 py-0.5 rounded bg-blue-900/40 text-blue-400 hover:bg-blue-800/50 transition-colors"
                    title={tr('Chèn vào ô chat')}>
                    {trx('<0/> Chèn vào chat', { 0: <EditIcon className="w-4 h-4 inline" /> })}
                  </button>
                  <button onClick={() => {
                    const textToCopy = msg.segments
                      ? msg.segments.filter(s => s.type === 'text').map(s => s.content).join('\n')
                      : msg.content;
                    navigator.clipboard.writeText(textToCopy);
                  }}
                    className="text-[10px] px-2 py-0.5 rounded bg-muted text-muted-foreground hover:text-foreground transition-colors"
                    title={tr('Copy')}>{trx('<0/> Copy', { 0: <ClipboardListIcon className="w-4 h-4 inline" /> })}
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex justify-start">
            <div className="bg-card border border-border rounded-xl px-3 py-2">
              <div className="flex items-center gap-1">
                <span className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}/>
                <span className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}/>
                <span className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}/>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Input */}
      {activeId && (
        <div className="px-3 pb-3 pt-1 flex-shrink-0">
          <div className="flex items-end gap-2 bg-card border border-border rounded-xl px-3 py-2">
            <textarea ref={inputRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={tr('Nhập câu hỏi...')}
              rows={1}
              className="flex-1 bg-transparent text-sm text-foreground placeholder-subtle-foreground resize-none outline-none max-h-24 overflow-y-auto"
              style={{ minHeight: '1.5rem' }}
            />
            <button onClick={handleSend} disabled={loading || !input.trim()}
              className="w-7 h-7 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 flex items-center justify-center text-white transition-colors flex-shrink-0">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>
              </svg>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
