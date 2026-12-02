/**
 * Message search results in the conversation list (GlobalSearchPanel): which rows to show, the preview text and the parts to
 * highlight. The DB matches accent-insensitively by word prefix (shared/chat/messageSearch), so the highlight does too:
 * "cong" lights up "Cộng", "duc" lights up "Đức".
 */
import { foldSearchText } from '../../../../shared/chat/searchFold';

/** Message types that are not conversation text (system notices, call log, unsupported). */
const NOT_TEXT_TYPES = new Set(['system', 'call', 'deleted', 'telegram.unsupported', 'chat.undo']);
/** Zalo JSON notices (call log, birthday card…), as kept out of the index. */
const NOTICE_ACTIONS = new Set(['recommened.calltime', 'recommened.misscall', 'show.profile']);

/** A JSON content with no searchable text (photo without caption, sticker…), for rows without search_text (old Boss). */
function legacyJsonHasText(content: string): boolean {
  try {
    const p = JSON.parse(content);
    if (!p || typeof p !== 'object') return typeof p === 'string' && !!p.trim();
    if (NOTICE_ACTIONS.has(String(p.action || ''))) return false;
    const has = (v: unknown) => typeof v === 'string' && !!v.trim() && v !== '0' && v !== 'null';
    if (has(p.title) || has(p.description) || has(p.msg) || has(p.content)) return true;
    const params = typeof p.params === 'string' ? JSON.parse(p.params) : p.params;
    return has(params?.mediaTitle);
  } catch {
    return true; // not JSON after all: plain text
  }
}

/** A search result worth showing: it has text that the search can have matched, and is not a system notice. */
export function isSearchableResult(msg: any): boolean {
  if (!msg || NOT_TEXT_TYPES.has(String(msg.msg_type || ''))) return false;
  if (typeof msg.search_text === 'string') return !!msg.search_text.trim();
  const content = String(msg.content ?? '');
  if (!content.trim()) return false;
  return content.startsWith('{') ? legacyJsonHasText(content) : true;
}

export type ResultKind = 'photo' | 'video' | 'file' | 'link' | null;

/** What the matched text belongs to, for a short label before it. */
export function resultKind(msg: any): ResultKind {
  const type = String(msg?.msg_type || '').toLowerCase();
  if (type === 'share.file' || type === 'file') return 'file';
  if (type.includes('photo') || type === 'image') return 'photo';
  if (type.includes('video')) return 'video';
  if (type === 'chat.recommended' || type === 'telegram.webpage') return 'link';
  return null;
}

/** The matched text in one line (null = no search_text: the caller builds the old preview from content). */
export function resultText(msg: any): string | null {
  if (typeof msg?.search_text !== 'string') return null;
  return msg.search_text.replace(/\s+/g, ' ').trim();
}

/** Same words as the DB query (shared/chat/messageSearch): letters / digits, folded. */
export function searchTokens(query: string): string[] {
  return String(query ?? '')
    .normalize('NFC')
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .map(foldSearchText)
    .filter(Boolean)
    .slice(0, 8);
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;

/**
 * Splits `text` into plain / matched parts for the query words: accent-insensitive ("đ" = "d"), at the start of a word like
 * the DB match; a word found only inside other words (the LIKE fallback) is highlighted there.
 */
export function highlightParts(text: string, query: string): HighlightPart[] {
  // NFC: a decomposed letter ("o" + marks) folds as one character
  const source = String(text ?? '').normalize('NFC');
  const tokens = searchTokens(query);
  if (!source || tokens.length === 0) return source ? [{ text: source, match: false }] : [];
  // Fold character by character, keeping where each folded unit came from in the original text
  let folded = '';
  const origin: number[] = [];
  for (let i = 0; i < source.length;) {
    const cp = source.codePointAt(i) as number;
    const ch = String.fromCodePoint(cp);
    let f = foldSearchText(ch);
    if (!f) f = ch.toLowerCase(); // a lone combining mark folds to '' (keep the position)
    for (let k = 0; k < f.length; k += 1) origin.push(i);
    folded += f;
    i += ch.length;
  }
  origin.push(source.length);
  const marked = new Array<boolean>(source.length).fill(false);
  for (const token of tokens) {
    const starts: number[] = [];
    let anywhere: number[] = [];
    for (let at = folded.indexOf(token); at !== -1; at = folded.indexOf(token, at + 1)) {
      const atWordStart = at === 0 || !WORD_CHAR.test(folded[at - 1]);
      if (atWordStart) starts.push(at);
      else anywhere.push(at);
    }
    if (starts.length === 0) anywhere = anywhere.slice(0, 20);
    for (const at of starts.length ? starts : anywhere) {
      const from = origin[at];
      const to = origin[at + token.length] ?? source.length;
      for (let i = from; i < to; i += 1) marked[i] = true;
    }
  }
  const parts: HighlightPart[] = [];
  for (let i = 0; i < source.length;) {
    let j = i;
    while (j < source.length && marked[j] === marked[i]) j += 1;
    parts.push({ text: source.slice(i, j), match: marked[i] });
    i = j;
  }
  return parts;
}
