/** The texts of a row of the conversation list: its last message on one line and its time. */
import { isFacebook } from '@/lib/channels/channelHelper';
import { stripMessengerFormatting } from '../../../../shared/facebook/messengerFormatting';
import { dateTimeFormat, tr } from '../../../../shared/i18n';

/** List preview of a conversation; Messenger formatting marks are dropped so the line reads clean (the bubble shows the formatting). */
export function listPreview(msg: string | undefined, channel?: string | null): string {
  const text = formatLastMessage(msg);
  return isFacebook(channel) ? stripMessengerFormatting(text) : text;
}

/** The words of the last message: what a stored text or card reads like on one line. */
export function formatLastMessage(msg: string | undefined): string {
  if (!msg) return '';
  if (!msg.startsWith('{')) {
    // Handle legacy "text[Type]" format stored from old Zalo API responses
    // e.g. "0[Hình ảnh]" (empty text + image) or "Hello[Hình ảnh]" (text + image)
    const bracketMatch = msg.match(/^(.*?)\[([^\]]+)\]$/);
    if (bracketMatch) {
      const textPart = bracketMatch[1];
      const typePart = bracketMatch[2];
      // Return the text part if it's meaningful (not empty / "0" / "null")
      if (textPart && textPart !== '0' && textPart !== 'null' && textPart.trim()) return textPart;
      // Otherwise map type label to emoji label
      const typeMap: Record<string, string> = {
        'Hình ảnh': tr('🖼 Hình ảnh'),
        'Video': '🎥 Video',
        'Sticker': tr('🎭 Nhãn dán'),
        'GIF': '🎬 GIF',
        'File': 'File: ',
        'Giọng nói': tr('🎙 Tin nhắn thoại'),
        'Âm thanh': tr('🎙 Tin nhắn thoại'),
      };
      return typeMap[typePart] ?? `[${typePart}]`;
    }
    return msg;
  }
  try {
    const p = JSON.parse(msg);
    const mt = (p?.msgType || '').toLowerCase();
    // chat.recommended with a call action (recommened.calltime / recommened.misscall)
    const action = String(p?.action || '');
    if (action === 'recommened.misscall') return tr('📵 Cuộc gọi nhỡ');
    if (action === 'recommened.calltime') {
      const params = (() => { try { const pr = p?.params; return typeof pr === 'string' ? JSON.parse(pr) : (pr || {}); } catch { return {}; } })();
      const secs = params.duration || 0;
      if (secs > 0) {
        const m = Math.floor(secs / 60), s = secs % 60;
        return tr('Cuộc gọi ({{v1}}{{s}}s)', { v1: m > 0 ? `${m}p ` : '', s });
      }
      return tr('📞 Cuộc gọi');
    }
    // Handle chat.recommended messages
    if (action.startsWith('recommened.') || action.startsWith('chat.recommended')) {
      const params = (() => { try { const pr = p?.params; return typeof pr === 'string' ? JSON.parse(pr) : (pr || {}); } catch { return {}; } })();

      // Link preview (recommened.link) - show media title prominently
      if (action === 'recommened.link') {
        const mediaTitle = params.mediaTitle || params.src || '';
        // Only show title, not description (matching Zalo's conversation list style)
        if (mediaTitle) {
          return mediaTitle;
        }
        // Fallback to URL hostname if no title
        const href = p?.href || p?.title || '';
        if (href && href.includes('://')) {
          try {
            const url = new URL(href);
            return `Link: ${url.hostname}`;
          } catch { }
        }
        return 'Link: ';
      }

      // Other recommended messages (text suggestions, etc.)
      const textContent = params.content || params.message || params.text || p?.content || p?.msg;
      if (textContent && typeof textContent === 'string' && textContent.trim()) {
        return textContent;
      }
      return tr('[Tin nhắn gợi ý]');
    }
    // Call messages (legacy format)
    if (mt.includes('call') || p?.call_id || p?.callId || p?.callType !== undefined) {
      if (p?.missed || p?.status === 2) return tr('📵 Cuộc gọi nhỡ');
      const secs = p?.duration || p?.call_duration;
      if (secs) {
        const m = Math.floor(secs / 60), s = secs % 60;
        return tr('Cuộc gọi ({{v1}}{{s}}s)', { v1: m > 0 ? `${m}p ` : '', s });
      }
      return tr('📞 Cuộc gọi');
    }
    // Voice / audio messages
    if (mt.includes('voice') || mt.includes('audio')) {
      const secs = p?.duration || 0;
      return tr('🎙 Tin nhắn thoại{{v1}}', { v1: secs ? ` (${secs}s)` : '' });
    }
    // Sticker
    if (mt.includes('sticker') || p?.sticker_id || p?.stickerId) {
      return tr('🎭 Nhãn dán');
    }
    // GIF
    if (mt.includes('gif')) {
      return '🎬 GIF';
    }
    // Video
    if (mt.includes('video')) {
      return '🎥 Video';
    }
    // File with title - only when msgType is file OR content has file-specific fields
    if (mt.includes('file') || mt === 'share.file') return p?.title ? `File: ${p.title}` : 'File: ';
    // Location
    if (mt === 'chat.location.new') {
      const desc = p?.description || '';
      return desc ? `📍 ${desc}` : tr('📍 [Vị trí]');
    }
    // Parse params for further checks
    const par = (() => { try { return typeof p?.params === 'string' ? JSON.parse(p.params) : (p?.params || {}); } catch { return {}; } })();
    // File heuristic: title + file-specific fields
    if (p?.title && (par?.fileSize || par?.fileExt || par?.fileUrl || p?.normalUrl || p?.fileUrl)) return `File: ${p.title}`;
    // Image (by URL fields) - but prefer text content if the message has both
    if (p?.href || par?.hd || par?.rawUrl || p?.thumb) {
      const textContent = (typeof p?.content === 'string' ? p.content : null) || (typeof p?.msg === 'string' ? p.msg : null);
      if (textContent && textContent.trim() && textContent !== '0' && textContent !== 'null') return textContent;
      return tr('🖼 Hình ảnh');
    }
    // title without file markers → plain text (reminder, link preview, etc.)
    if (p?.title && typeof p.title === 'string') return p.title;
    // Wrapped text
    if (p?.content && typeof p.content === 'string') return p.content;
    if (p?.msg && typeof p.msg === 'string') return p.msg;
    return tr('[Đính kèm]');
  } catch {}
  return msg;
}

const LIST_TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const LIST_DAY_MONTH: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit' };

/** Today: the hour; then "yesterday", days, and the date after a week. */
export function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  // Cached formatters: every row formats its time on every render of the list
  if (days === 0) return dateTimeFormat(LIST_TIME).format(date);
  if (days === 1) return tr('Hôm qua');
  if (days < 7) return tr('{{days}} ngày', { days });
  return dateTimeFormat(LIST_DAY_MONTH).format(date);
}
