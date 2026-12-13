/**
 * WhatsApp text formatting <-> Deplao rich text (pure, shared by main + renderer).
 *
 * WhatsApp keeps formatting as markers inside the text: *bold*, _italic_, ~strike~, `inline code`, ```mono```,
 * "> " quote lines, "- " / "* " bullets, "1. " numbered lists. Mentions are "@<user part of the JID>" tokens plus the
 * JID list in ContextInfo.MentionedJID.
 *
 * Deplao rich text = the Zalo style ranges the bubbles draw ({ start, len, st }: b, i, s, u, colours, sizes, lst_1 / lst_2)
 * and mention ranges ({ pos, len, uid }). Offsets are UTF-16 indexes.
 *
 * Read (fromWhatsAppText): bold / italic / strike markers become styles and leave the text; code, quote and list markers stay
 * in the text (the bubbles have no style for them); "@<number>" tokens become "@<name>" mentions.
 * Write (toWhatsAppText): b / i / s become markers, lst_1 / lst_2 line prefixes, mentions "@<number>" tokens; styles WhatsApp
 * cannot show (underline, colours, sizes) are dropped. Reading what was written gives back the same text and styles.
 */

export interface WaRichStyle { start: number; len: number; st: string }
export interface WaRichMention { pos: number; len: number; uid: string }

export interface WaRichText {
  text: string;
  styles: WaRichStyle[];
  mentions: WaRichMention[];
}

const INLINE_MARKERS: Record<string, string> = { b: '*', i: '_', s: '~' };
const MARKER_STYLE: Record<string, string> = { '*': 'b', _: 'i', '~': 's' };
/** Characters allowed right before an opening / after a closing marker besides spaces and line ends. */
const EDGE_PUNCTUATION = ',.;:!?()[]{}"\'«»“”‘’-/\\<>*_~`';

const isSpace = (c: string | undefined): boolean => c === undefined || /\s/u.test(c);
const isEdge = (c: string | undefined): boolean => isSpace(c) || EDGE_PUNCTUATION.includes(c as string);

/** User part of a JID ('84901234567@s.whatsapp.net' -> '84901234567', device / agent removed). */
function jidUser(jid: string): string {
  const user = String(jid || '').split('@')[0] || '';
  return user.split(':')[0].split('.')[0];
}

// ─── Read ─────────────────────────────────────────────────────────────────

/** Ranges ([start, end)) of ``` blocks and `inline code`, where no formatting applies. */
function protectedRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('```', i)) {
      const close = text.indexOf('```', i + 3);
      if (close > i + 3) { out.push([i, close + 3]); i = close + 3; continue; }
      i += 3;
      continue;
    }
    if (text[i] === '`') {
      const lineEnd = text.indexOf('\n', i + 1);
      const close = text.indexOf('`', i + 1);
      if (close > i + 1 && (lineEnd < 0 || close < lineEnd)) { out.push([i, close + 1]); i = close + 1; continue; }
    }
    i++;
  }
  return out;
}

interface MarkerMatch { open: number; close: number; st: string }

function findMarkerMatches(text: string, marker: string, blocked: (pos: number) => boolean): MarkerMatch[] {
  const out: MarkerMatch[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf(marker, i);
    if (open < 0) break;
    i = open + 1;
    if (blocked(open) || !isEdge(text[open - 1]) || isSpace(text[open + 1]) || text[open + 1] === marker) continue;
    const lineEnd = text.indexOf('\n', open);
    const limit = lineEnd < 0 ? text.length : lineEnd;
    for (let c = text.indexOf(marker, open + 1); c >= 0 && c < limit; c = text.indexOf(marker, c + 1)) {
      if (blocked(c) || isSpace(text[c - 1]) || !isEdge(text[c + 1])) continue;
      out.push({ open, close: c, st: MARKER_STYLE[marker] });
      i = c + 1;
      break;
    }
  }
  return out;
}

/** Shift a position of the original text past removed markers (sorted positions). */
function shiftPos(pos: number, removed: number[]): number {
  let n = 0;
  for (const r of removed) { if (r < pos) n++; else break; }
  return pos - n;
}

/**
 * WhatsApp text -> Deplao rich text.
 * @param mentions MentionedJID list of the message
 * @param nameOf   display name of a mentioned JID (falls back to the number / id)
 */
export function fromWhatsAppText(
  input: string,
  opts: { mentions?: string[]; nameOf?: (jid: string) => string | undefined | null } = {},
): WaRichText {
  const raw = String(input ?? '');
  const prot = protectedRanges(raw);
  const blocked = (pos: number) => prot.some(([s, e]) => pos >= s && pos < e);

  // Accept proper nesting only: a match that partly overlaps an accepted one is dropped.
  const accepted: MarkerMatch[] = [];
  for (const marker of ['*', '_', '~']) {
    for (const m of findMarkerMatches(raw, marker, blocked)) {
      const clash = accepted.some((a) => {
        const nested = (m.open > a.open && m.close < a.close) || (a.open > m.open && a.close < m.close);
        const disjoint = m.close < a.open || m.open > a.close;
        return !nested && !disjoint;
      });
      if (!clash) accepted.push(m);
    }
  }
  const removed = accepted.flatMap((m) => [m.open, m.close]).sort((a, b) => a - b);
  const removedSet = new Set(removed);
  let text = '';
  for (let i = 0; i < raw.length; i++) if (!removedSet.has(i)) text += raw[i];
  let styles: WaRichStyle[] = accepted
    .map((m) => {
      const start = shiftPos(m.open + 1, removed);
      return { start, len: shiftPos(m.close, removed) - start, st: m.st };
    })
    .filter((s) => s.len > 0)
    .sort((a, b) => a.start - b.start || b.len - a.len);

  // Mentions: "@<user>" -> "@<name>", styles shifted by the length change.
  const mentions: WaRichMention[] = [];
  const jids = [...new Set((opts.mentions || []).filter(Boolean))];
  if (jids.length) {
    const byUser = new Map(jids.map((j) => [jidUser(j), j]));
    const users = [...byUser.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
    if (users.length) {
      const re = new RegExp(`@(${users.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?!\\d)`, 'g');
      let out = '';
      let last = 0;
      let delta = 0;
      const edits: Array<{ at: number; oldLen: number; newLen: number }> = [];
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const jid = byUser.get(m[1])!;
        const name = (opts.nameOf?.(jid) || '').trim() || m[1];
        const token = `@${name}`;
        out += text.slice(last, m.index);
        mentions.push({ pos: m.index + delta, len: token.length, uid: jid });
        out += token;
        edits.push({ at: m.index, oldLen: m[0].length, newLen: token.length });
        delta += token.length - m[0].length;
        last = m.index + m[0].length;
      }
      out += text.slice(last);
      const map = (pos: number): number => {
        let d = 0;
        for (const e of edits) {
          if (pos >= e.at + e.oldLen) d += e.newLen - e.oldLen;
          else if (pos > e.at) return e.at + d + e.newLen; // inside a token: snap to its end
        }
        return pos + d;
      };
      styles = styles.map((s) => {
        const start = map(s.start);
        return { ...s, start, len: map(s.start + s.len) - start };
      }).filter((s) => s.len > 0);
      text = out;
    }
  }
  return { text, styles, mentions };
}

// ─── Write ────────────────────────────────────────────────────────────────

function styleParts(st: string): string[] {
  return String(st || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Deplao rich text -> WhatsApp text + MentionedJID list.
 * Mention uids must be JIDs (phone JID or LID); a mention whose uid is not a JID keeps its text and is not sent as a mention.
 */
export function toWhatsAppText(input: { text: string; styles?: WaRichStyle[] | null; mentions?: WaRichMention[] | null }): { text: string; mentions: string[] } {
  const src = String(input?.text ?? '');
  const n = src.length;
  // Replace mention ranges by "@<user>" first; keep a map old index -> new index for the styles.
  const mentionList = (input?.mentions || [])
    .filter((m) => m && m.len > 0 && m.pos >= 0 && m.pos + m.len <= n && String(m.uid || '').includes('@'))
    .sort((a, b) => a.pos - b.pos);
  const jids: string[] = [];
  let text = '';
  const indexMap: number[] = new Array(n + 1);
  let cursor = 0;
  for (const m of mentionList) {
    if (m.pos < cursor) continue; // overlapping mention
    for (let i = cursor; i < m.pos; i++) { indexMap[i] = text.length; text += src[i]; }
    const token = `@${jidUser(m.uid)}`;
    for (let i = m.pos; i < m.pos + m.len; i++) indexMap[i] = text.length;
    text += token;
    if (!jids.includes(m.uid)) jids.push(m.uid);
    cursor = m.pos + m.len;
  }
  for (let i = cursor; i < n; i++) { indexMap[i] = text.length; text += src[i]; }
  indexMap[n] = text.length;
  const mapEnd = (end: number): number => (end >= n ? text.length : indexMap[end]);

  // Inline styles on the mention-expanded text, split per line and trimmed (markers must hug non-space characters).
  type Range = { start: number; end: number; marker: string };
  const ranges: Range[] = [];
  const lineStyles: Array<{ start: number; end: number; kind: 'lst_1' | 'lst_2' }> = [];
  for (const style of input?.styles || []) {
    const s0 = Math.max(0, Math.min(Number(style.start) || 0, n));
    const e0 = Math.min(n, s0 + Math.max(0, Number(style.len) || 0));
    if (e0 <= s0) continue;
    const start = indexMap[s0];
    const end = mapEnd(e0);
    for (const part of styleParts(style.st)) {
      if (part === 'lst_1' || part === 'lst_2') { lineStyles.push({ start, end, kind: part }); continue; }
      const marker = INLINE_MARKERS[part];
      if (!marker) continue;
      let ls = start;
      while (ls < end) {
        const nl = text.indexOf('\n', ls);
        const le = nl < 0 || nl >= end ? end : nl;
        let a = ls;
        let b = le;
        while (a < b && isSpace(text[a])) a++;
        while (b > a && isSpace(text[b - 1])) b--;
        if (b > a) ranges.push({ start: a, end: b, marker });
        ls = le + 1;
      }
    }
  }

  // Insert markers: opens sorted so the longer range opens first, closes in reverse nesting order.
  const opens = new Map<number, Range[]>();
  const closes = new Map<number, Range[]>();
  for (const r of ranges) {
    (opens.get(r.start) ?? opens.set(r.start, []).get(r.start)!).push(r);
    (closes.get(r.end) ?? closes.set(r.end, []).get(r.end)!).push(r);
  }
  let out = '';
  const stack: Range[] = [];
  for (let i = 0; i <= text.length; i++) {
    const closing = closes.get(i);
    if (closing) {
      // Close every range ending here; ranges above them on the stack close and reopen to keep nesting valid.
      const reopen: Range[] = [];
      while (closing.some((r) => stack.includes(r))) {
        const top = stack.pop()!;
        out += top.marker;
        if (!closing.includes(top)) reopen.unshift(top);
      }
      for (const r of reopen) { out += r.marker; stack.push(r); }
    }
    const opening = opens.get(i);
    if (opening) {
      opening.sort((a, b) => b.end - a.end);
      for (const r of opening) { out += r.marker; stack.push(r); }
    }
    if (i < text.length) out += text[i];
  }

  // List prefixes per line (after markers so offsets of `text` are used to find the lines).
  if (lineStyles.length) {
    const lines = out.split('\n');
    // Line starts in `text` coordinates: same line count since markers never add line breaks.
    const textLines = text.split('\n');
    let pos = 0;
    const counters = new Map<number, number>();
    for (let li = 0; li < textLines.length; li++) {
      const ls = pos;
      const le = pos + textLines[li].length;
      pos = le + 1;
      const hit = lineStyles.find((s) => s.start <= le && s.end > ls);
      if (!hit || !textLines[li].trim()) continue;
      const already = /^\s*([-*•]\s|\d+[.)]\s)/.test(lines[li]);
      if (already) continue;
      if (hit.kind === 'lst_1') lines[li] = `- ${lines[li]}`;
      else {
        const k = (counters.get(hit.start) ?? 0) + 1;
        counters.set(hit.start, k);
        lines[li] = `${k}. ${lines[li]}`;
      }
    }
    out = lines.join('\n');
  }
  return { text: out, mentions: jids };
}

/** Plain text of a WhatsApp message (markers removed, mentions as names): previews, search, notifications. */
export function whatsAppPlainText(text: string, opts: { mentions?: string[]; nameOf?: (jid: string) => string | undefined | null } = {}): string {
  return fromWhatsAppText(text, opts).text;
}
