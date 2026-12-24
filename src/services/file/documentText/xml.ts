/**
 * xml.ts: a walk over the tags and texts of one XML part of an Office file. Office writes regular XML without a DTD, so this is
 * all it takes: no tree in memory, and no entity can expand to anything (only the five standard ones and character numbers).
 */
import { decodeText } from './decodeText';

export interface XmlHandler {
    /** `name` without its prefix ("w:t" → "t"), `prefix` apart. Called for a self-closing tag too, followed by its close. */
    open?(name: string, attributes: string, prefix: string): void;
    close?(name: string, prefix: string): void;
    text?(value: string): void;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(value: string): string {
    if (!value.includes('&')) return value;
    return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{2,4});/gi, (whole, entity: string) => {
        if (entity[0] !== '#') return NAMED[entity] ?? whole;
        const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    });
}

/** The value of one attribute ("w:val"), null when the tag does not have it. */
export function attribute(attributes: string, name: string): string | null {
    const found = new RegExp(`(?:^|\\s)${name.replace(/[^\w:-]/g, '')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
    return found ? decodeEntities(found[1] ?? found[2] ?? '') : null;
}

/** Where a tag that starts at `from` ends: the first ">" outside quotes. */
function tagEnd(xml: string, from: number): number {
    for (let i = from; i < xml.length; i++) {
        const c = xml.charCodeAt(i);
        if (c === 0x3e) return i;
        if (c === 0x22 || c === 0x27) {
            i = xml.indexOf(xml[i], i + 1);
            if (i < 0) return -1;
        }
    }
    return -1;
}

export function walkXml(xml: string, handler: XmlHandler): void {
    let p = 0;
    while (p < xml.length) {
        const start = xml.indexOf('<', p);
        if (start < 0) return;
        if (start > p) handler.text?.(decodeEntities(xml.slice(p, start)));
        if (xml.startsWith('<!--', start)) {
            const end = xml.indexOf('-->', start + 4);
            if (end < 0) return;
            p = end + 3;
            continue;
        }
        if (xml.startsWith('<![CDATA[', start)) {
            const end = xml.indexOf(']]>', start + 9);
            if (end < 0) return;
            handler.text?.(xml.slice(start + 9, end));
            p = end + 3;
            continue;
        }
        const end = tagEnd(xml, start + 1);
        if (end < 0) return;
        p = end + 1;
        const first = xml[start + 1];
        if (first === '?' || first === '!') continue;
        const closing = first === '/';
        const selfClosing = xml[end - 1] === '/';
        const inner = xml.slice(start + (closing ? 2 : 1), selfClosing ? end - 1 : end);
        const split = inner.search(/\s/);
        const full = split < 0 ? inner : inner.slice(0, split);
        const colon = full.indexOf(':');
        const prefix = colon < 0 ? '' : full.slice(0, colon);
        const name = colon < 0 ? full : full.slice(colon + 1);
        if (!closing) handler.open?.(name, split < 0 ? '' : inner.slice(split), prefix);
        if (closing || selfClosing) handler.close?.(name, prefix);
    }
}

/** The targets of a "_rels/….rels" part by id. */
export function relationships(part: Buffer | null): Map<string, { target: string; type: string; external: boolean }> {
    const out = new Map<string, { target: string; type: string; external: boolean }>();
    if (!part) return out;
    walkXml(decodeText(part), {
        open(name, attributes) {
            const id = name === 'Relationship' ? attribute(attributes, 'Id') : null;
            if (!id) return;
            out.set(id, {
                target: attribute(attributes, 'Target') ?? '',
                type: attribute(attributes, 'Type') ?? '',
                external: attribute(attributes, 'TargetMode') === 'External',
            });
        },
    });
    return out;
}
