/**
 * Message previews ("🖼 Hình ảnh", "📎 report.pdf", "📍 [Vị trí]"…) are built in many places (main process, event hooks,
 * old rows in the DB) with a leading emoji that marks the kind of message. Screens show that mark as a line icon
 * instead of a colour emoji: split it off here, PreviewText draws the icon.
 *
 * Only marks the preview builders use are mapped, so a text message that starts with a smiley keeps its emoji.
 * Group previews may start with the sender ("Lan: 🖼️ Hình ảnh"): that prefix is kept in front of the icon.
 */

export type PreviewIconKind =
  | 'image' | 'video' | 'film' | 'audio' | 'sticker' | 'voice' | 'attachment' | 'file' | 'link' | 'bell' | 'news'
  | 'megaphone' | 'poll' | 'location' | 'note' | 'missedCall' | 'call' | 'bank' | 'contact';

const PREVIEW_EMOJI_KIND: Record<string, PreviewIconKind> = {
  '🖼': 'image', '📷': 'image', '📸': 'image',
  '🎥': 'video', '📹': 'video',
  '🎬': 'film', '🎞': 'film',
  '🎵': 'audio', '🎶': 'audio',
  '🎭': 'sticker', '🎨': 'sticker',
  '🎙': 'voice', '🎤': 'voice',
  '📎': 'attachment',
  '📂': 'file', '📁': 'file', '📄': 'file',
  '🔗': 'link',
  '🔔': 'bell',
  '📰': 'news',
  '📢': 'megaphone',
  '📊': 'poll',
  '📍': 'location',
  '📝': 'note',
  '📵': 'missedCall',
  '📞': 'call',
  '🏦': 'bank',
  '👤': 'contact',
};

// An optional "Sender: " prefix, one pictograph, an optional variation selector, then the spaces after it.
const KIND_MARK = /^([^\n:]{1,64}: )?(\p{Extended_Pictographic})\uFE0F?[ \t]*/u;

export interface SplitPreview {
  /** "Sender: " in front of the mark (group previews), else ''. */
  prefix: string;
  kind: PreviewIconKind | null;
  /** The rest after the mark; the whole preview when there is no known mark. */
  text: string;
}

/** Splits a known kind mark off a preview: "🖼️ Hình ảnh" → { prefix: '', kind: 'image', text: 'Hình ảnh' }. */
export function splitPreviewEmoji(preview: string | null | undefined): SplitPreview {
  const value = preview == null ? '' : String(preview);
  const match = KIND_MARK.exec(value);
  const kind = match ? PREVIEW_EMOJI_KIND[match[2]] : undefined;
  if (!match || !kind) return { prefix: '', kind: null, text: value };
  return { prefix: match[1] || '', kind, text: value.slice(match[0].length) };
}

/** The preview without its kind mark, for places that show plain text only (tooltips, aria labels). */
export function stripPreviewEmoji(preview: string | null | undefined): string {
  const { prefix, text } = splitPreviewEmoji(preview);
  return prefix + text;
}
