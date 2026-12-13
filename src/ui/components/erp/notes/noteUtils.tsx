import React from 'react';
import { appLocale } from '../../../../shared/i18n';
import { MarkdownRenderer } from '../shared/ErpBadges';
import { CheckIcon } from '@/components/common/icons';
import type { ErpNote } from '../../../../models/erp';

export const RECENT_DAYS = 7;

/** Strip markdown syntax so a note body can be shown as a plain excerpt. */
export function stripMarkdown(src: string): string {
  return (src || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** dd/mm/yyyy HH:mm in the app language. */
export function formatNoteTime(ts: number): string {
  return new Intl.DateTimeFormat(appLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
}

export function formatNoteHm(ts: number): string {
  return new Date(ts).toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function isRecent(note: ErpNote, now = Date.now()): boolean {
  return now - note.updated_at <= RECENT_DAYS * 86400000;
}

const CHECK_RE = /^(\s*)[-*+]\s+\[([ xX])\]\s?(.*)$/;

/**
 * Markdown preview. Checklist lines (`- [ ]` / `- [x]`) are drawn here (done items struck through,
 * click to toggle); everything else goes through the shared MarkdownRenderer.
 */
export function NotePreview({ source, onToggleLine }: { source: string; onToggleLine?: (line: number) => void }) {
  const blocks = React.useMemo(() => {
    const lines = (source || '').split('\n');
    const out: Array<{ kind: 'md'; text: string } | { kind: 'check'; items: Array<{ line: number; done: boolean; text: string }> }> = [];
    let inFence = false;
    lines.forEach((raw, i) => {
      if (/^\s*```/.test(raw)) inFence = !inFence;
      const m = !inFence ? raw.match(CHECK_RE) : null;
      if (m) {
        const last = out[out.length - 1];
        const item = { line: i, done: m[2] !== ' ', text: m[3] };
        if (last && last.kind === 'check') last.items.push(item);
        else out.push({ kind: 'check', items: [item] });
      } else {
        const last = out[out.length - 1];
        if (last && last.kind === 'md') last.text += '\n' + raw;
        else out.push({ kind: 'md', text: raw });
      }
    });
    return out;
  }, [source]);

  return (
    <div>
      {blocks.map((b, i) => b.kind === 'md' ? (
        b.text.trim() ? <MarkdownRenderer key={i} source={b.text} /> : null
      ) : (
        <ul key={i} className="my-2 space-y-1.5">
          {b.items.map(it => (
            <li key={it.line} className="flex items-start gap-2 text-sm">
              <button
                type="button"
                role="checkbox"
                aria-checked={it.done}
                onClick={() => onToggleLine?.(it.line)}
                className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border ${it.done ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-field'}`}
              >
                {it.done && <CheckIcon className="size-3" />}
              </button>
              <span className={it.done ? 'text-muted-foreground line-through' : 'text-foreground/80'}>{it.text}</span>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
