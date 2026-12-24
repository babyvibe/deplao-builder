/**
 * Text a Messenger row stores for a photo, video, file… that came without words (DatabaseService.saveFBMessage), so the
 * chat list has something to show. Stored data: compared as it is, never translated.
 */
const FILE_LABELS = new Set(['🖼️ Hình ảnh', '🎬 Video', '🎵 Audio', '🎨 Sticker']);
/** "📎 <file name>" or "📎 Tệp đính kèm". */
const ATTACHMENT_MARK = '📎 ';

/** The words a person wrote in a stored Messenger message: '' when the row only holds the label of its file. */
export function facebookMessageWords(msgType: string, content: string): string {
  if (!msgType || msgType === 'text') return content;
  return FILE_LABELS.has(content) || content.startsWith(ATTACHMENT_MARK) ? '' : content;
}
