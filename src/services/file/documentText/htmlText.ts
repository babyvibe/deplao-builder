/**
 * htmlText.ts: the text of a page of HTML. Many web programs (shop software, banks, accounting) export "Excel" and "Word" files
 * that are a page of HTML under the name .xls or .doc. Excel and Word open them, so customers send them like any other file.
 */
import { walkXml } from './xml';

/** The names of the characters 160 to 255, in this order. */
const LATIN = ('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot '
    + 'cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave '
    + 'Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute '
    + 'acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml '
    + 'divide oslash ugrave uacute ucirc uuml yacute thorn yuml').split(' ');
const ENTITIES = new Map<string, string>([
    ...LATIN.map((name, i): [string, string] => [name, String.fromCharCode(160 + i)]),
    ['ndash', '\u2013'], ['mdash', '\u2014'], ['lsquo', '\u2018'], ['rsquo', '\u2019'], ['ldquo', '\u201c'], ['rdquo', '\u201d'],
    ['bull', '\u2022'], ['hellip', '\u2026'], ['euro', '\u20ac'], ['trade', '\u2122'],
]);

const BLOCKS = new Set(['p', 'div', 'table', 'ul', 'ol', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article',
    'header', 'footer', 'blockquote', 'pre', 'form', 'hr', 'caption', 'fieldset', 'title']);

export function htmlText(page: string): string {
    const lines: string[] = [];
    let line = '';
    /** Cells begun in each open row: a table can stand in a cell of another one. */
    const rows: number[] = [];
    const finish = (): void => {
        const text = line.replace(/\s+/g, ' ').trim();
        // An empty row has nothing but its separators
        if (/[^\s|]/.test(text)) lines.push(text);
        line = '';
    };
    walkXml(page.replace(/<(script|style|head|xml)\b[\s\S]*?<\/\1\s*>/gi, ' '), {
        open(tag) {
            const name = tag.toLowerCase();
            if (name === 'tr') { finish(); rows.push(0); }
            else if (name === 'td' || name === 'th') {
                if (rows.length === 0) rows.push(0);
                if (rows[rows.length - 1]++ > 0) line += ' | ';
            } else if (name === 'li') { finish(); line = '- '; }
            // A cell with several paragraphs stays on the line of its row
            else if (name === 'br' || BLOCKS.has(name)) { if (rows.length > 0 && name !== 'table') line += ' '; else finish(); }
        },
        close(tag) {
            const name = tag.toLowerCase();
            if (name === 'tr') { finish(); rows.pop(); }
            else if (name === 'li' || name === 'table' || (rows.length === 0 && BLOCKS.has(name))) finish();
        },
        text(value) {
            line += value.replace(/&([a-z]{2,6}\d{0,2});/gi, (whole, entity: string) => ENTITIES.get(entity) ?? whole);
        },
    });
    finish();
    return lines.join('\n');
}
