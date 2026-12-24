/**
 * Text a Telegram bot row stores for a message without words of its own (a photo without a caption…), so the chat list has something to
 * show. Stored data: compared as it is, never translated.
 */
export function botMediaLabel(msgType: string): string {
  if (msgType === 'photo') return '🖼️ Hình ảnh';
  if (msgType === 'video') return '🎬 Video';
  if (msgType === 'audio') return '🎵 Audio';
  if (msgType === 'voice') return '🎤 Voice';
  if (msgType === 'sticker') return '🎨 Sticker';
  return msgType === 'text' ? '' : '📎 Tệp đính kèm';
}

/** The words a person wrote in a stored bot message: '' when the row only holds the label of its media. */
export function botMessageWords(msgType: string, content: string): string {
  return content === botMediaLabel(msgType) ? '' : content;
}
