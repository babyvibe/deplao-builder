/**
 * html.ts: task descriptions are stored as HTML (the rich text editor of Deplao), but an agent reads and writes plain text.
 *
 *  - htmlToText: tags removed, paragraphs and list items kept as lines, pictures become "[image]" (their source can be a data URL
 *    or a file on this machine, so it never leaves), links keep their address, entities decoded. One linear pass, so a huge or
 *    broken description cannot make it slow.
 *  - textToHtml: plain text as escaped paragraphs (a blank line starts a new one, a line break stays a line break).
 */

/** The longest HTML read: a description with an embedded picture can be megabytes, the text of one is never that long. */
const MAX_HTML_CHARS = 200_000;

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** `&amp;` `&#39;` `&#x1F600;` in one pass, so `&amp;lt;` stays the text `&lt;` and is never decoded twice. */
export function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, body: string) => {
        if (body[0] === '#') {
            const hex = body[1] === 'x' || body[1] === 'X';
            const code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            const usable = Number.isFinite(code) && code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
            return usable ? String.fromCodePoint(code) : whole;
        }
        const named = NAMED_ENTITIES[body.toLowerCase()];
        return named !== undefined ? named : whole;
    });
}

export function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const isLetter = (code: number): boolean => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

const BLOCK_END = new Set(['/p', '/div', '/h1', '/h2', '/h3', '/h4', '/h5', '/h6', '/li', '/ul', '/ol', '/blockquote', '/pre', '/tr']);

function tagNameOf(tag: string): string {
    const match = /^\/?[a-z][a-z0-9]*/i.exec(tag);
    return match ? match[0].toLowerCase() : '';
}

function hrefOf(tag: string): string {
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    return match ? decodeEntities(String(match[1] ?? match[2] ?? match[3] ?? '')).trim() : '';
}

/** Plain text of an HTML description. Not HTML (no tag in it) comes back as it is, apart from decoded entities. */
export function htmlToText(html: unknown): string {
    const src = String(html ?? '').slice(0, MAX_HTML_CHARS);
    if (!src) return '';
    let out = '';
    let link = '';
    let linkStart = -1;
    let i = 0;
    while (i < src.length) {
        const lt = src.indexOf('<', i);
        if (lt === -1) {
            out += src.slice(i);
            break;
        }
        out += src.slice(i, lt);
        const next = src.charCodeAt(lt + 1);
        const startsTag = next === 47 ? isLetter(src.charCodeAt(lt + 2)) : isLetter(next);
        if (!startsTag) {
            // "a < b": not a tag, keep the character.
            out += '<';
            i = lt + 1;
            continue;
        }
        const gt = src.indexOf('>', lt + 1);
        if (gt === -1) {
            out += src.slice(lt);
            break;
        }
        const tag = src.slice(lt + 1, gt);
        i = gt + 1;
        const name = tagNameOf(tag);
        if (name === 'img') out += ' [image] ';
        else if (name === 'br') out += '\n';
        else if (name === 'li') out += out === '' || out.endsWith('\n') ? '- ' : '\n- ';
        else if (BLOCK_END.has(name)) out += '\n';
        else if (name === 'a') {
            link = hrefOf(tag);
            linkStart = out.length;
        } else if (name === '/a') {
            if (/^https?:\/\//i.test(link) && out.slice(linkStart).trim() !== link) out += ` (${link})`;
            link = '';
            linkStart = -1;
        }
    }
    return decodeEntities(out)
        .replace(/[ \t\f\v]+\n/g, '\n')
        .replace(/\n[ \t\f\v]+/g, '\n')
        .replace(/[ \t\f\v]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Plain text as paragraphs of escaped HTML. */
export function textToHtml(text: string): string {
    return String(text ?? '')
        .replace(/\r\n?/g, '\n')
        .split(/\n{2,}/)
        .map(paragraph => paragraph.trim())
        .filter(Boolean)
        .map(paragraph => `<p>${paragraph.split('\n').map(line => escapeHtml(line.trim())).join('<br>')}</p>`)
        .join('');
}
