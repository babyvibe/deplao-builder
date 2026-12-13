/**
 * WhatsApp text with its formatting: *bold*, _italic_, ~strike~ (shared/whatsapp/formatting) and @mentions shown by name.
 * Code, quote and list markers stay as typed (the bubbles have no style for them). Links are made clickable.
 */
import React from 'react';
import { fromWhatsAppText } from '../../../../shared/whatsapp/formatting';
import { linkifyText } from '@/lib/chat/messages/messageParser';

interface NamedContact { contact_id?: string; display_name?: string; alias?: string; userId?: string; displayName?: string }

export interface WaFormattedTextProps {
  text: string;
  /** JIDs mentioned by the message (meta.mentions); when missing, "@<number>" tokens are matched by number. */
  mentions?: string[];
  allContacts?: NamedContact[];
  groupMembersList?: NamedContact[];
  onMentionClick?: (userId: string, e: React.MouseEvent) => void;
  highlight?: string;
}

const userPart = (jid: string): string => String(jid || '').split('@')[0].split(':')[0].split('.')[0];

/** Number tokens of the text that look like a mention ("@84901234567"), as JIDs. */
function tokenJids(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/@(\d{6,})(?!\d)/g)) out.add(`${m[1]}@s.whatsapp.net`);
  return [...out];
}

function highlightParts(str: string, query: string, key: string): React.ReactNode {
  const q = query.trim().toLowerCase();
  if (!q) return <React.Fragment key={key}>{linkifyText(str, { detectMentions: false })}</React.Fragment>;
  const lower = str.toLowerCase();
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (let at = lower.indexOf(q); at !== -1; at = lower.indexOf(q, last)) {
    if (at > last) parts.push(<React.Fragment key={`${key}-t${at}`}>{linkifyText(str.slice(last, at), { detectMentions: false })}</React.Fragment>);
    parts.push(<mark key={`${key}-h${at}`} className="bg-yellow-400/40 text-yellow-200 rounded-sm px-0.5">{str.slice(at, at + q.length)}</mark>);
    last = at + q.length;
  }
  if (last < str.length) parts.push(<React.Fragment key={`${key}-e`}>{linkifyText(str.slice(last), { detectMentions: false })}</React.Fragment>);
  return <React.Fragment key={key}>{parts}</React.Fragment>;
}

export default function WaFormattedText({ text, mentions, allContacts, groupMembersList, onMentionClick, highlight }: WaFormattedTextProps) {
  const nameIndex = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const c of allContacts || []) {
      const id = userPart(c.contact_id || c.userId || '');
      const name = c.alias || c.display_name || c.displayName || '';
      if (id && name && name !== c.contact_id && !map.has(id)) map.set(id, name);
    }
    for (const c of groupMembersList || []) {
      const id = userPart(c.userId || c.contact_id || '');
      const name = c.displayName || c.display_name || '';
      if (id && name && !map.has(id)) map.set(id, name);
    }
    return map;
  }, [allContacts, groupMembersList]);

  const rich = React.useMemo(() => {
    const jids = mentions?.length ? mentions : tokenJids(text);
    return fromWhatsAppText(text, { mentions: jids, nameOf: (jid) => nameIndex.get(userPart(jid)) });
  }, [text, mentions, nameIndex]);

  if (!rich.styles.length && !rich.mentions.length) return <>{highlightParts(rich.text, highlight || '', 'p')}</>;

  const cuts = new Set<number>([0, rich.text.length]);
  for (const s of rich.styles) { cuts.add(s.start); cuts.add(s.start + s.len); }
  for (const m of rich.mentions) { cuts.add(m.pos); cuts.add(m.pos + m.len); }
  const points = [...cuts].filter((p) => p >= 0 && p <= rich.text.length).sort((a, b) => a - b);

  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i];
    const to = points[i + 1];
    const slice = rich.text.slice(from, to);
    if (!slice) continue;
    const mention = rich.mentions.find((m) => from >= m.pos && to <= m.pos + m.len);
    const styles = new Set(rich.styles.filter((s) => from >= s.start && to <= s.start + s.len).flatMap((s) => s.st.split(',').map((x) => x.trim())));
    let node: React.ReactNode = mention
      ? (
        <button type="button" key={`m${from}`} className="chat-link font-medium text-blue-400 hover:underline"
          onClick={(e) => { e.stopPropagation(); onMentionClick?.(mention.uid, e); }}>{slice}</button>
      )
      : highlightParts(slice, highlight || '', `s${from}`);
    if (styles.has('b')) node = <strong key={`b${from}`} className="font-bold">{node}</strong>;
    if (styles.has('i')) node = <em key={`i${from}`} className="italic">{node}</em>;
    if (styles.has('s')) node = <del key={`d${from}`} className="line-through">{node}</del>;
    nodes.push(<React.Fragment key={`f${from}`}>{node}</React.Fragment>);
  }
  return <>{nodes}</>;
}
