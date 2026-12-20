/**
 * A campaign recipient's own message (crm_campaign_contacts.custom_message), set through the public API or MCP
 * (create_campaign / add_campaign_recipients), for example one line per customer of a spreadsheet.
 *
 * When sending, that message is the only text the recipient gets: it takes the place of the first text of the campaign
 * content and the other texts are left out, while the photos, videos and files of the content still go. Template variables
 * ({name}, {phone}...) are filled in it too. The send pace (gap between recipients, daily limit, auto-stop) stays the campaign's.
 * Pure: no DB, no React. Test: src/__tests__/crm/campaignRecipientMessage.test.ts.
 */

/** Longest own message accepted (the same cap as one message version of a campaign made over MCP). */
export const MAX_RECIPIENT_MESSAGE_CHARS = 4000;

export interface RecipientContentBlock {
  id?: string;
  text?: string;
  images?: string[];
  videos?: string[];
  files?: string[];
}

const hasAttachments = (block: RecipientContentBlock): boolean =>
  (block.images?.length ?? 0) + (block.videos?.length ?? 0) + (block.files?.length ?? 0) > 0;

/** The recipient's own message, or '' when it has none (missing or blank). */
export function recipientMessageOf(row: { custom_message?: unknown } | null | undefined): string {
  const value = row?.custom_message;
  return typeof value === 'string' && value.trim() ? value : '';
}

/**
 * The content blocks to send to a recipient that has its own message (see the file comment). Order is kept. Without a message
 * the blocks come back unchanged; a content with no text at all gets the message on its first block (or as the only block).
 */
export function withRecipientMessage<T extends RecipientContentBlock>(blocks: readonly T[], message: string): T[] {
  if (!message.trim()) return blocks.slice();
  let placed = false;
  const out: T[] = [];
  for (const block of blocks) {
    const hasText = !!(block.text || '').trim();
    if (hasText && !placed) {
      placed = true;
      out.push({ ...block, text: message });
    } else if (hasAttachments(block)) {
      out.push(hasText ? { ...block, text: '' } : block);
    }
  }
  if (!placed) {
    if (out.length > 0) out[0] = { ...out[0], text: message };
    else out.push({ id: 'recipient', text: message, images: [], videos: [], files: [] } as unknown as T);
  }
  return out;
}
