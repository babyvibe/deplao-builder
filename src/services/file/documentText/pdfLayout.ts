/**
 * pdfLayout.ts: from the pieces of text on a PDF page to lines and table rows.
 *
 * A PDF knows no words, columns or cells: only "draw these letters there" and "draw a line from here to there". An empty cell
 * leaves no trace at all, so a price list read piece by piece puts a price into the column before its own. Tables are therefore
 * read by the lines drawn around their cells, and tables without lines by the places of their columns.
 */

export interface TextItem { str: string; transform: number[]; width: number }
/** A straight line on the page: x1, y1, x2, y2. */
export type Ruling = readonly [number, number, number, number];

/** A piece of text, measured along the direction it runs in: many wide tables stand on a page that is turned on its side. */
interface Piece { text: string; spaced: boolean; x: number; y: number; start: number; end: number; base: number; size: number; cos: number; sin: number }
interface Range { start: number; end: number }
interface Cell extends Range { text: string }
interface Line { cells: Cell[]; base: number; size: number; first: Piece }

const SEPARATOR = ' | ';

function piecesOf(items: readonly TextItem[]): Piece[] {
    const pieces: Piece[] = [];
    let spaced = false;
    for (const item of items) {
        if (typeof item?.str !== 'string') continue;
        const text = item.str.trim();
        if (!text) {
            spaced = spaced || item.str.length > 0;
            continue;
        }
        const last = pieces[pieces.length - 1];
        const [a, b, c, d, x, y] = item.transform;
        const size = Math.hypot(c, d) || last?.size || 1;
        const stretch = Math.hypot(a, b);
        const cos = stretch > 0 ? a / stretch : 1;
        const sin = stretch > 0 ? b / stretch : 0;
        const start = x * cos + y * sin;
        const base = y * cos - x * sin;
        // Bold letters and shadows made by writing the same words twice, a hair apart
        if (last?.text === text && Math.abs(start - last.start) < size * 0.3 && Math.abs(base - last.base) < size * 0.3) continue;
        pieces.push({ text, spaced: spaced || /^\s/.test(item.str), x, y, start, end: start + (item.width || 0), base, size, cos, sin });
        spaced = /\s$/.test(item.str);
    }
    return pieces;
}

const sameWay = (one: { cos: number; sin: number }, two: { cos: number; sin: number }): boolean => one.cos * two.cos + one.sin * two.sin > 0.98;
const meets = (one: Range, two: Range): boolean => one.start < two.end && one.end > two.start;

// ─── Lines ───────────────────────────────────────────────────────────────────

/** "1.", "a)", "-": belongs to the words after it, however far away they stand. */
const LIST_MARK = /^(?:[-\u2013\u2022\u25cf\u25aa\u25e6\uf0b7+*]|\(?(?:\d{1,2}|\p{L}|[ivx]{1,4})[.)])$/u;

/** Puts pieces together to lines in the order they were drawn. null = an empty line. */
function linesOf(pieces: readonly Piece[]): Array<Line | null> {
    const lines: Array<Line | null> = [];
    let line: Line | null = null;
    let cell: Cell | null = null;
    let last: Piece | null = null;
    for (const piece of pieces) {
        const { text, start, end, base, size } = piece;
        const tallest = Math.max(size, line?.size ?? 0);
        const drop = line ? Math.abs(base - line.base) : 0;
        const turned = !!last && !sameWay(last, piece);
        last = piece;
        if (line && cell && !turned && drop <= tallest * 0.5) {
            const gap = start - cell.end;
            if (gap <= size * 0.7 && gap > -tallest * 1.5) {
                cell.text += (piece.spaced || gap > size * 0.2 ? ' ' : '') + text;
                cell.end = Math.max(cell.end, end);
                continue;
            }
            // Another cell of the row, drawn in any order. Over a cell that is there: something else
            if (!line.cells.some(other => meets(other, piece))) {
                cell = { text, start, end };
                line.cells.push(cell);
                line.cells.sort((one, two) => one.start - two.start);
                continue;
            }
        }
        if (line && (turned || drop > tallest * 2.2)) lines.push(null);
        cell = { text, start, end };
        line = { cells: [cell], base, size, first: piece };
        lines.push(line);
    }
    for (const one of lines) if (one) joinWords(one);
    return lines;
}

/** Takes back the cells that are none: a list mark, and the words of a line that was stretched to the full width. */
function joinWords({ cells, size }: Line): void {
    if (cells.length < 2) return;
    const gaps = cells.slice(1).map((cell, i) => cell.start - cells[i].end);
    const widest = Math.max(...gaps);
    const stretched = gaps.length >= 3 && widest < size * 1.5 && widest - Math.min(...gaps) < widest * 0.15;
    const count = stretched ? cells.length : LIST_MARK.test(cells[0].text) && gaps[0] < size * 4 ? 2 : 1;
    if (count > 1) cells.splice(0, count, { text: cells.slice(0, count).map(cell => cell.text).join(' '), start: cells[0].start, end: cells[count - 1].end });
}

// ─── Tables with lines ───────────────────────────────────────────────────────

/** Points: a border is up to this thick, and lines this far apart still touch. */
const SNAP = 2.5;
/** More lines than this make a drawing, not a table. */
const MAX_RULES = 1500;

/** One line in the direction of the text (`at` = its height) or across it (`at` = its place in the row). */
interface Rule { at: number; from: number; to: number }

interface Table {
    /** Borders between the columns from left to right, between the rows from top to bottom. */
    xs: number[];
    ys: number[];
    upright: Rule[];
    level: Rule[];
    /** The pieces by row and column. */
    cells: Piece[][][];
}

/** Every cell draws its own stretch of a border, often as a thin box with two long edges: puts them together. */
function joinRules(rules: Rule[]): Rule[] {
    const out: Rule[] = [];
    for (const rule of rules.sort((one, two) => one.from - two.from)) {
        const known = out.find(other => Math.abs(other.at - rule.at) <= SNAP && rule.from <= other.to + SNAP);
        if (known) known.to = Math.max(known.to, rule.to);
        else if (out.push({ ...rule }) > MAX_RULES) return [];
    }
    return out;
}

function borders(values: number[]): number[] {
    const out: number[] = [];
    for (const value of values.sort((one, two) => one - two)) if (out.length === 0 || value - out[out.length - 1] > SNAP * 2) out.push(value);
    return out;
}

const reaches = (rule: Rule, at: number): boolean => at >= rule.from - SNAP && at <= rule.to + SNAP;

function findTables(rulings: readonly Ruling[], cos: number, sin: number): Table[] {
    const upright: Rule[] = [];
    const level: Rule[] = [];
    for (const [x1, y1, x2, y2] of rulings) {
        const [left, right] = [x1 * cos + y1 * sin, x2 * cos + y2 * sin].sort((one, two) => one - two);
        const [low, high] = [y1 * cos - x1 * sin, y2 * cos - x2 * sin].sort((one, two) => one - two);
        if (right - left < 1 && high - low >= 4) upright.push({ at: (left + right) / 2, from: low, to: high });
        else if (high - low < 1 && right - left >= 4) level.push({ at: (low + high) / 2, from: left, to: right });
    }
    const freeUpright = new Set(joinRules(upright));
    const freeLevel = new Set(joinRules(level));
    const tables: Table[] = [];
    for (const first of [...freeUpright]) {
        if (!freeUpright.delete(first)) continue;
        // Everything that touches a line of the table belongs to it
        const own = { upright: [first], level: [] as Rule[] };
        for (let i = 0, j = 0; i < own.upright.length || j < own.level.length;) {
            const [rule, others, kind] = i < own.upright.length ? [own.upright[i++], freeLevel, own.level] as const : [own.level[j++], freeUpright, own.upright] as const;
            for (const other of others) {
                if (!reaches(rule, other.at) || !reaches(other, rule.at)) continue;
                others.delete(other);
                kind.push(other);
            }
        }
        const xs = borders([...own.upright.map(rule => rule.at), ...own.level.flatMap(rule => [rule.from, rule.to])]);
        const ys = borders([...own.level.map(rule => rule.at), ...own.upright.flatMap(rule => [rule.from, rule.to])]).reverse();
        // One column is a frame around text
        if (xs.length >= 3 && ys.length >= 2) tables.push({ ...own, xs, ys, cells: ys.slice(1).map(() => xs.slice(1).map(() => [])) });
    }
    const area = ({ xs, ys }: Table): number => (xs[xs.length - 1] - xs[0]) * (ys[0] - ys[ys.length - 1]);
    // A table inside a larger frame comes first
    return tables.sort((one, two) => area(one) - area(two));
}

/** Puts a piece into its cell. A cell that was merged from several is known by the borders that are missing in it. */
function putIntoTable({ xs, ys, upright, level, cells }: Table, piece: Piece): boolean {
    const x = piece.start + Math.min(piece.size * 0.3, (piece.end - piece.start) / 2);
    const y = piece.base + piece.size * 0.3;
    if (x < xs[0] || x > xs[xs.length - 1] || y > ys[0] || y < ys[ys.length - 1]) return false;
    let column = xs.length - 2;
    while (column > 0 && xs[column] > x) column--;
    let row = ys.length - 2;
    while (row > 0 && ys[row] < y) row--;
    const drawn = (rules: Rule[], border: number, at: number): boolean => rules.some(rule => Math.abs(rule.at - border) <= SNAP * 2 && at >= rule.from && at <= rule.to);
    while (column > 0 && !drawn(upright, xs[column], y)) column--;
    while (row > 0 && !drawn(level, ys[row], x)) row--;
    cells[row][column].push(piece);
    return true;
}

const lineText = (line: Line): string => line.cells.map(cell => cell.text).join(' ');
const rowOf = (texts: string[]): string => texts.join(SEPARATOR).replace(/(?: \| ?)+$/, '');

function tableLines(table: Table): string[] {
    const out: string[] = [];
    for (const row of table.cells) {
        const cells = row.map(pieces => linesOf(pieces).filter((line): line is Line => !!line));
        const filled = cells.filter(lines => lines.length > 0);
        if (filled.length === 0) continue;
        // A block of text in a frame ("Đơn vị mua hàng: ...") keeps its lines
        if (filled.length === 1 && filled[0].length > 1) {
            out.push(...filled[0].map(lineText));
            continue;
        }
        // Many invoices draw no line between their rows: then most columns have a text at the same height more than once
        const heights: Array<{ base: number; texts: string[]; count: number }> = [];
        cells.forEach((lines, column) => lines.forEach(line => {
            let height = heights.find(one => Math.abs(one.base - line.base) <= line.size * 0.5);
            if (!height) heights.push(height = { base: line.base, texts: row.map(() => ''), count: 0 });
            if (!height.texts[column]) height.count++;
            height.texts[column] = `${height.texts[column]} ${lineText(line)}`.trim();
        }));
        const most = filled.length <= 3 ? filled.length : Math.ceil(filled.length * 0.6);
        if (filled.length > 1 && heights.filter(height => height.count >= most).length > 1) {
            out.push(...heights.sort((one, two) => two.base - one.base).map(height => rowOf(height.texts)));
        } else {
            out.push(rowOf(cells.map(lines => lines.map(lineText).join(' '))));
        }
    }
    return out;
}

// ─── Tables without lines ────────────────────────────────────────────────────

/** Where the columns stand. The narrow cells decide: a wide one may reach over several columns. */
function columnsOf(lines: ReadonlyArray<Line | null>): Range[] {
    const columns: Range[] = [];
    const cells = lines.flatMap(line => (line && line.cells.length >= 3 ? line.cells : []));
    for (const cell of cells.sort((one, two) => (one.end - one.start) - (two.end - two.start))) {
        const met = columns.filter(column => meets(column, cell));
        if (met.length === 0) columns.push({ start: cell.start, end: cell.end });
        else if (met.length === 1) {
            met[0].start = Math.min(met[0].start, cell.start);
            met[0].end = Math.max(met[0].end, cell.end);
        }
    }
    return columns.sort((one, two) => one.start - two.start);
}

function alignedRow({ cells }: Line, columns: readonly Range[]): string {
    const texts = cells.map(cell => cell.text);
    const plain = texts.join(SEPARATOR);
    if (cells.length < 2 || columns.length < 3) return plain;
    const places = cells.map(cell => {
        const met = columns.flatMap((column, i) => (meets(column, cell) ? [i] : []));
        // Two texts side by side above or below a table (a letterhead, a total) are no row of it
        if (met.length > 1 && cells.length === 2) return -1;
        if (met.length > 0) return met[0];
        const away = columns.map(column => Math.max(column.start - cell.end, cell.start - column.end));
        return away.indexOf(Math.min(...away));
    });
    if (places.some((place, i) => place < 0 || (i > 0 && place <= places[i - 1]))) return plain;
    const row: string[] = new Array(places[places.length - 1] + 1).fill('');
    places.forEach((place, i) => { row[place] = texts[i]; });
    return row.join(SEPARATOR);
}

// ─── A page ──────────────────────────────────────────────────────────────────

/** True when text stands side by side somewhere on the page: only then is it worth looking for the lines of a table. */
export function hasColumns(items: readonly TextItem[]): boolean {
    return linesOf(piecesOf(items)).some(line => !!line && line.cells.length > 1);
}

/** The lines of one page, the cells of a table row separated by " | ". An empty string is an empty line. */
export function pageLines(items: readonly TextItem[], rulings: readonly Ruling[] = []): string[] {
    const pieces = piecesOf(items);
    // The direction most letters run in: a stamp across the page has another one
    const ways: Array<{ cos: number; sin: number; letters: number }> = [];
    for (const piece of pieces) {
        const way = ways.find(one => sameWay(one, piece));
        if (way) way.letters += piece.text.length; else ways.push({ cos: piece.cos, sin: piece.sin, letters: piece.text.length });
    }
    const main = ways.sort((one, two) => two.letters - one.letters)[0];
    if (!main) return [];

    const tables = findTables(rulings, main.cos, main.sin);
    const lines = linesOf(pieces.filter(piece => !sameWay(main, piece) || !tables.some(table => putIntoTable(table, piece))));
    const columns = columnsOf(lines);
    /** Lines of text → the tables that stand before them. */
    const before = new Map<number, Table[]>();
    for (const table of tables.sort((one, two) => two.ys[0] - one.ys[0])) {
        // Text and tables are often drawn apart: a table goes where the fewest lines end up on the wrong side of it
        const above = lines.map(line => (line ? (line.first.y * main.cos - line.first.x * main.sin >= table.ys[0] ? 1 : -1) : 0));
        let wrong = 0;
        let least = 0;
        let place = 0;
        above.forEach((side, i) => {
            wrong -= side;
            if (wrong < least) { least = wrong; place = i + 1; }
        });
        before.set(place, [...(before.get(place) ?? []), table]);
    }
    const out: string[] = [];
    for (let i = 0; i <= lines.length; i++) {
        for (const table of before.get(i) ?? []) out.push('', ...tableLines(table), '');
        const line = lines[i];
        if (i < lines.length) out.push(line ? alignedRow(line, columns) : '');
    }
    return out.map(line => line.replace(/[ \t\u00a0]+/g, ' '));
}
