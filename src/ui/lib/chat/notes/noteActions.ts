/**
 * Conversation notes: turning chat messages into a note ("Thêm vào ghi chú hội thoại", the multi-select bar) and saving a draft.
 *
 * A message becomes a quote (sender, time, text, its id to jump back) and its photos become images of the note: the note keeps
 * its own copy, so it still shows when the chat media is cleaned up or the platform link expires.
 */
import DataAccessor from '@/lib/data/DataAccessor';
import { isFacebook, isTelegram } from '@/lib/channels/channelHelper';
import { messageImageCaption, messageImageDataUrl, messageImageSource } from '@/lib/chat/erp/messageTaskImages';
import type { ErpSourceMessage } from '@/lib/chat/erp/messageToErp';
import { useAppStore } from '@/store/app/appStore';
import type { CRMNote } from '@/store/crm/crmStore';
import { noteDraftKey, useNotesPanelStore, type NoteDraft } from '@/store/chat/notesPanelStore';
import {
  NOTE_MAX_IMAGES, noteImages, type NoteAttachment, type NoteImageAttachment, type NoteMessageQuote,
} from '../../../../shared/crm/noteAttachments';
import { blobToBase64, dataUrlToBlob, extForMime, noteImageErrorText, toPendingNoteImage } from './noteImageInput';
import { tr } from '../../../../shared/i18n';

/** Messages of one sender this close together become one quote, like a chat snippet. */
export const QUOTE_MERGE_WINDOW_MS = 5 * 60_000;

const MEDIA_LABEL = /^[🖼🎬🎞🎨📎]/u;

function byTime(a: any, b: any): number {
  return (Number(a?.timestamp) || 0) - (Number(b?.timestamp) || 0)
    || (Number(a?.msg_id) || 0) - (Number(b?.msg_id) || 0);
}

/** Text a message brings into a note: the caption of a photo, the text as typed on Telegram / Facebook, else the parsed text. */
export function noteTextOfMessage(msg: any, source: ErpSourceMessage): string {
  const photo = !!messageImageSource(msg);
  if (isTelegram(msg?.channel) || isFacebook(msg?.channel)) {
    const raw = typeof msg?.content === 'string' ? msg.content.trim() : '';
    if (!raw || raw === 'null' || MEDIA_LABEL.test(raw)) return '';
    return raw;
  }
  if (photo) return messageImageCaption(msg);
  const text = (source.text || '').trim();
  return text === '[Tin nhắn]' ? '' : text;
}

/**
 * Quotes for a note, in time order. Consecutive messages of one sender at most QUOTE_MERGE_WINDOW_MS apart merge into one
 * quote (lines joined); `images` counts the photos they had. Messages with neither text nor photo are left out.
 */
export function noteQuotesFromMessages(msgs: readonly any[], sourceOf: (msg: any) => ErpSourceMessage): NoteMessageQuote[] {
  const quotes: NoteMessageQuote[] = [];
  let last: { quote: NoteMessageQuote; sender: string; at: number } | null = null;
  for (const msg of [...msgs].sort(byTime)) {
    const source = sourceOf(msg);
    const text = noteTextOfMessage(msg, source);
    const photo = !!messageImageSource(msg);
    if (!text && !photo) continue;
    const at = Number(msg?.timestamp) || source.timestamp || 0;
    const sender = `${msg?.sender_id ?? ''}|${source.sender}`;
    if (last && last.sender === sender && at - last.at <= QUOTE_MERGE_WINDOW_MS) {
      if (text) last.quote.text = last.quote.text ? `${last.quote.text}\n${text}` : text;
      if (photo) last.quote.images = (last.quote.images || 0) + 1;
      last.at = at;
      continue;
    }
    const quote: NoteMessageQuote = { type: 'message', sender: source.sender, time: at, text };
    const id = String(msg?.msg_id ?? '');
    if (id && !/^(temp|retry)_/.test(id)) quote.msgId = id;
    if (photo) quote.images = 1;
    quotes.push(quote);
    last = { quote, sender, at };
  }
  return quotes;
}

/**
 * Adds messages to the note draft of a conversation and opens the notes panel with its new-note dialog: the quotes right away, the
 * photos once they are read (in message order, up to the image limit of a note). Returns how many photos could not be read.
 */
export async function addMessagesToConversationNote(params: {
  accountId: string;
  threadId: string;
  msgs: readonly any[];
  sourceOf: (msg: any) => ErpSourceMessage;
}): Promise<{ quotes: number; images: number; failedImages: number }> {
  const { accountId, threadId, msgs, sourceOf } = params;
  const key = noteDraftKey(accountId, threadId);
  const store = useNotesPanelStore.getState();
  const app = useAppStore.getState();
  const quotes = noteQuotesFromMessages(msgs, sourceOf);
  if (!quotes.length) {
    app.showNotification(tr('Tin nhắn này không có chữ hoặc ảnh để ghi chú'), 'info');
    return { quotes: 0, images: 0, failedImages: 0 };
  }
  store.updateDraft(key, draft => ({ ...draft, kept: [...draft.kept, ...quotes] }));
  app.setShowNotesPanel(true);
  store.requestComposer(key);

  const draft = useNotesPanelStore.getState().drafts[key];
  const room = Math.max(0, NOTE_MAX_IMAGES - (draft?.images.length || 0) - noteImages(draft?.kept || []).length);
  const photos = [...msgs].sort(byTime).filter(msg => messageImageSource(msg));
  const wanted = photos.slice(0, room);
  if (photos.length > wanted.length) app.showNotification(tr('Mỗi ghi chú có tối đa {{max}} ảnh', { max: NOTE_MAX_IMAGES }), 'info');
  if (!wanted.length) return { quotes: quotes.length, images: 0, failedImages: 0 };

  store.addPendingImages(key, wanted.length);
  try {
    const read = await Promise.all(wanted.map(async (msg) => {
      try {
        const dataUrl = await messageImageDataUrl(msg);
        const blob = dataUrl ? dataUrlToBlob(dataUrl) : null;
        return blob ? await toPendingNoteImage(blob) : null;
      } catch {
        return null;
      }
    }));
    const images = read.filter((image): image is NonNullable<typeof image> => !!image);
    if (images.length) useNotesPanelStore.getState().updateDraft(key, current => ({ ...current, images: [...current.images, ...images] }));
    const failed = wanted.length - images.length;
    if (failed) app.showNotification(tr('Không đọc được {{count}} ảnh của tin nhắn', { count: failed }), 'error');
    return { quotes: quotes.length, images: images.length, failedImages: failed };
  } finally {
    useNotesPanelStore.getState().addPendingImages(key, -wanted.length);
  }
}

/**
 * Saves a draft as a new note (or as an edit of `note`): writes the new images first, then the note with its kept attachments
 * (quotes, images already saved) followed by the new images.
 */
export async function persistNoteDraft(params: {
  accountId: string;
  threadId: string;
  isGroup: boolean;
  draft: NoteDraft;
  note?: CRMNote | null;
}): Promise<{ success: boolean; error?: string; note?: CRMNote }> {
  const { accountId, threadId, isGroup, draft, note } = params;
  const saved: NoteImageAttachment[] = [];
  for (const image of draft.images) {
    let base64 = '';
    try { base64 = await blobToBase64(image.blob); } catch { return { success: false, error: noteImageErrorText('') }; }
    const res = await DataAccessor.saveNoteImage({
      zaloId: accountId, base64, name: image.name, ext: extForMime(image.blob.type), width: image.width, height: image.height,
    });
    if (!res?.success || !res.attachment) return { success: false, error: noteImageErrorText(res?.error) };
    saved.push(res.attachment);
  }
  const attachments: NoteAttachment[] = [...draft.kept, ...saved];
  const content = draft.text.trim();
  const payload = note
    ? { ...note, content, attachments }
    : { contact_id: threadId, contact_type: isGroup ? 'group' : 'user', content, attachments };
  const res: any = await DataAccessor.saveCRMNote({ zaloId: accountId, note: payload });
  if (!res?.success) return { success: false, error: res?.error || tr('Không lưu được ghi chú') };
  return { success: true, note: res.note };
}
