/**
 * What a Facebook Page message says besides its text and files (services/facebookPage/ingest/fbpMessageMap.ts): the button the
 * customer pressed, the quick replies offered under it, who answered for the Page, forwarded, hidden by Facebook; and of a comment
 * whether it is hidden, edited, answered in private. No React here.
 */
import { extractAttachments } from '@/lib/media/mediaResolver';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { FBP_ENTRY, FBP_MAX_TEXT } from '../../../../shared/facebookPage/ids';
import { tr } from '../../../../shared/i18n';
import type { FbpChoice } from '../../../../models/facebookPage';

export interface FbpExtras {
  pressed: { isButton: boolean; payload: string } | null;
  choices: FbpChoice[];
  /** `name` '' = an app through the official API of Pages, which gives no name. */
  by: { name: string } | null;
  forwarded: boolean;
  /** Of a comment under a post: what became of it. */
  comment: { hidden: boolean; edited: boolean; answeredPrivately: boolean } | null;
}

const entries = (msg: any): any[] => (isFacebookPage(msg?.channel) && msg.attachments ? (extractAttachments(msg) as any[]).filter(Boolean) : []);

/** null = nothing to add under the message. */
export function fbpExtras(msg: any): FbpExtras | null {
  const list = entries(msg);
  const find = (type: string) => list.find((a) => a.type === type);
  const [pressed, offered, by, forwarded, state] = [FBP_ENTRY.pressed, FBP_ENTRY.choices, FBP_ENTRY.by, FBP_ENTRY.forwarded, FBP_ENTRY.comment].map(find);
  const comment = state && (state.hidden || state.edited || state.privateReply === 'done')
    ? { hidden: !!state.hidden, edited: !!state.edited, answeredPrivately: state.privateReply === 'done' } : null;
  if (!pressed && !offered && !by && !forwarded && !comment) return null;
  return {
    pressed: pressed ? { isButton: pressed.pressType !== 'quick_reply', payload: String(pressed.payload || '') } : null,
    choices: Array.isArray(offered?.choices) ? offered.choices : [],
    by: by ? { name: String(by.name || '') } : null,
    forwarded: !!forwarded,
    comment,
  };
}

/** What a quote says of a message without words. */
export function fbpQuoteLabel(msgType: string | undefined): string {
  switch (msgType) {
    case 'image': return tr('[Hình ảnh]');
    case 'video': return tr('[Video]');
    case 'gif': return tr('[GIF]');
    case 'voice': return tr('[Tin nhắn thoại]');
    case 'file': return tr('[Tệp]');
    case 'sticker': return tr('[Sticker]');
    default: return tr('[Tin nhắn]');
  }
}

/** Length of the text being typed, counted like the service counts it: shown from 80 % of what a Page may send in one message. */
export function fbpTextCounter(text: string): { show: boolean; remaining: number; over: boolean } {
  if (text.length < FBP_MAX_TEXT * 0.8) return { show: false, remaining: FBP_MAX_TEXT - text.length, over: false };
  const length = Array.from(text).length;
  return { show: length >= FBP_MAX_TEXT * 0.8, remaining: FBP_MAX_TEXT - length, over: length > FBP_MAX_TEXT };
}

/** Facebook does not show this content to the Page: the stored text only says so. */
export const isFbpUnavailable = (msg: any): boolean => entries(msg).some((a) => a.type === FBP_ENTRY.unavailable);
