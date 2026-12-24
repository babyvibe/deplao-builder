import { githubIssueUrl } from './appLinks';

/**
 * Markdown to HTML with the tags GitHub makes for a release of Deplao: headings, nested lists, rules, quotes, code, bold,
 * italic, strikethrough, links, pictures, "#123" (an issue); a single line break stays a line break. No library. HTML
 * written in the text is shown as text, comments are dropped. "@name" stays text too: GitHub links it to whoever has that
 * name. What it returns still goes through DOMPurify where it is drawn.
 */
const HEADING = /^ {0,3}(#{1,6}) +(.+?)(?: +#+)? *$/;
const RULE = /^ {0,3}([-*_]) *(?:\1 *){2,}$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}> ?/;
/** "- ", "  * ", "12. ": the whole match is as wide as the indentation of the item's own lines. */
const ITEM = /^ *(?:[-*+]|\d{1,9}[.)]) +(?=\S)/;

const startsBlock = (line: string) => [HEADING, RULE, FENCE, QUOTE, ITEM].some((block) => block.test(line));
const indentOf = (line: string) => line.length - line.trimStart().length;
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function markdownToHtml(markdown: string): string {
  const text = String(markdown || '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').replace(/\t/g, '    ');
  return blocksToHtml(text.split('\n'));
}

function blocksToHtml(lines: string[]): string {
  const html: string[] = [];
  let at = 0;
  /** Lines from here to the first one that fails the test. */
  const takeWhile = (belongs: (line: string) => boolean) => {
    const from = at;
    while (at < lines.length && belongs(lines[at])) at += 1;
    return lines.slice(from, at);
  };
  while (at < lines.length) {
    const line = lines[at];
    const heading = HEADING.exec(line);
    const fence = FENCE.exec(line)?.[1];
    if (!line.trim()) {
      at += 1;
    } else if (heading) {
      html.push(`<h${heading[1].length}>${inlineToHtml(heading[2])}</h${heading[1].length}>`);
      at += 1;
    } else if (RULE.test(line)) {
      html.push('<hr>');
      at += 1;
    } else if (fence) {
      at += 1;
      html.push(`<pre><code>${escapeHtml(takeWhile((next) => !next.trim().startsWith(fence)).join('\n'))}</code></pre>`);
      at += 1;
    } else if (QUOTE.test(line)) {
      html.push(`<blockquote>${blocksToHtml(takeWhile((next) => QUOTE.test(next)).map((next) => next.replace(QUOTE, '')))}</blockquote>`);
    } else if (ITEM.test(line)) {
      const list = readList(lines, at);
      html.push(list.html);
      at = list.end;
    } else {
      const first = at;
      html.push(`<p>${paragraph(takeWhile((next) => at === first || (next.trim() !== '' && !startsBlock(next))))}</p>`);
    }
  }
  return html.join('\n');
}

const paragraph = (lines: string[]) => lines.map((line) => inlineToHtml(line.trim())).join('<br>');

/** The list starting at `start`: an item owns the lines indented as far as its text, nested lists included. */
function readList(lines: string[], start: number): { html: string; end: number } {
  const ordered = /^ *\d/.test(lines[start]);
  const isSibling = (line: string) => ITEM.test(line) && /^ *\d/.test(line) === ordered;
  const items: string[] = [];
  let at = start;
  while (at < lines.length && isSibling(lines[at])) {
    const width = ITEM.exec(lines[at])![0].length;
    const own = [lines[at].slice(width)];
    at += 1;
    while (at < lines.length) {
      const blank = !lines[at].trim();
      const inside = indentOf(blank ? lines[at + 1] ?? '' : lines[at]) >= width;
      // Text right below an item goes on with it even without indentation; anything else has to be indented
      if (!inside && (blank || startsBlock(lines[at]))) break;
      own.push(lines[at].slice(Math.min(width, indentOf(lines[at]))));
      at += 1;
    }
    let textLines = own.findIndex((line, index) => index > 0 && (!line.trim() || startsBlock(line)));
    if (textLines < 0) textLines = own.length;
    items.push(`<li>${paragraph(own.slice(0, textLines))}${blocksToHtml(own.slice(textLines))}</li>`);
    // Blank lines between two items do not end the list
    let next = at;
    while (next < lines.length && !lines[next].trim()) next += 1;
    if (next < lines.length && isSibling(lines[next])) at = next;
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: `<${tag}>\n${items.join('\n')}\n</${tag}>`, end: at };
}

function inlineToHtml(text: string): string {
  // Finished pieces wait behind a mark, so that the rules after them leave their content alone
  const done: string[] = [];
  const keep = (html: string) => `\u0000${done.push(html) - 1}\u0000`;
  return escapeHtml(text)
    // Whichever comes first: "\*" is a plain star, but a backslash inside code is a backslash
    .replace(/\\([\\`*_{}[\]()#+\-.!~|])|(`+)(.+?)\2(?!`)/g, (_all, char, _ticks, code) => keep(char ?? `<code>${code.trim()}</code>`))
    .replace(/!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)/g, (_all, alt, src) => keep(`<img src="${src}" alt="${alt}">`))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_all, label, href) => `${keep(`<a href="${href}">`)}${label}</a>`)
    .replace(/(^|[\s(])(https?:\/\/[^\s<]*[^\s<.,:;!?"')\]])/g, (_all, before, href) => `${before}${keep(`<a href="${href}">${href}</a>`)}`)
    .replace(/(^|[\s([])#(\d+)(?![\p{L}\p{N}_])/gu, (_all, before, issue) => `${before}${keep(`<a href="${githubIssueUrl(Number(issue))}">#${issue}</a>`)}`)
    .replace(/(\*\*|__)(?=\S)(.+?[*_]*)(?<=\S)\1/g, '<strong>$2</strong>')
    .replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\p{L}\p{N}*])/gu, '<em>$1</em>')
    .replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![\p{L}\p{N}_])/gu, '<em>$1</em>')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<del>$1</del>')
    .replace(/\u0000(\d+)\u0000/g, (_all, index) => done[Number(index)]);
}
