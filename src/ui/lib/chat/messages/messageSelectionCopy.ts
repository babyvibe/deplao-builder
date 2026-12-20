/**
 * Copying a text selection that runs over several messages of the chat (Ctrl+C): only what the messages say, one message
 * per line. Sao chép of a message's right-click menu copies the selection the same way, also inside one message.
 *
 * The browser's own copy also took the sender's avatar (the alt text of its picture), names, quoted messages, the forward
 * header, link cards and the line breaks of the row layout. A selection inside one message keeps the browser's copy on Ctrl+C.
 *
 * Inside a message bubble everything selectable is copied except controls (buttons, inputs), unselectable parts (time,
 * reactions, "đã chỉnh sửa": `select-none`), hidden parts and elements marked `data-copy-skip`.
 */
import type React from 'react';

/** What the walk needs to know about an element. */
export interface CopyElementInfo {
  /** Left out with everything inside it. */
  skip: boolean;
  /** Takes a line of its own (block, flex item, list item…). */
  block: boolean;
}

export interface SelectionWalkEnv {
  inspect(el: Element): CopyElementInfo;
  /** The selected part of a text node, [start, end); null when none of it is selected. */
  clip(text: Text): readonly [number, number] | null;
}

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const SVG_NS = 'http://www.w3.org/2000/svg';
const SKIP: CopyElementInfo = { skip: true, block: false };
const SKIP_TAGS = new Set(['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
const INLINE_DISPLAY = /^(inline|contents|ruby)/;

/** A message row of the chat (one message, a photo album or a sticker run). */
export const MESSAGE_ROW_SELECTOR = '[data-msg-ids]';
/** The frame holding what a message says (MessageRow). */
export const MESSAGE_BUBBLE_SELECTOR = '.msg-bubble';
/** The scrolling message list of the chat window (ChatWindow). */
export const MESSAGE_LIST_SELECTOR = '[data-message-list]';

/** Selected text under `root`: the selected part of each text node, a line break around blocks, nothing from skipped elements. */
export function selectedTextUnder(root: Node, env: SelectionWalkEnv): string {
  let out = '';
  const lineBreak = () => {
    if (out && !out.endsWith('\n')) out += '\n';
  };
  const walk = (node: Node): void => {
    if (node.nodeType === TEXT_NODE) {
      const part = env.clip(node as Text);
      if (part) out += (node as Text).data.slice(part[0], part[1]);
      return;
    }
    if (node.nodeType !== ELEMENT_NODE) return;
    const el = node as Element;
    if (el.nodeName === 'BR') {
      if (out) out += '\n';
      return;
    }
    const info = env.inspect(el);
    if (info.skip) return;
    if (info.block) lineBreak();
    el.childNodes.forEach(walk);
    if (info.block) lineBreak();
  };
  walk(root);
  return out.trim();
}

/**
 * Text to copy when a selection runs over message rows, each given by the elements holding its content: one message per line.
 * Null (the browser copies) for a selection within one row or with nothing to copy.
 */
export function messageRowsSelectionText(rows: ReadonlyArray<ReadonlyArray<Node>>, env: SelectionWalkEnv): string | null {
  if (rows.length < 2) return null;
  return rowsSelectionText(rows, env) || null;
}

/** The selected text of each row (given by the elements holding its content), one message per line. */
function rowsSelectionText(rows: ReadonlyArray<ReadonlyArray<Node>>, env: SelectionWalkEnv): string {
  return rows
    .map(roots => roots.map(root => selectedTextUnder(root, env)).filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n');
}

function inspectElement(el: Element): CopyElementInfo {
  if (SKIP_TAGS.has(el.nodeName) || el.namespaceURI === SVG_NS) return SKIP;
  if (el.hasAttribute('data-copy-skip') || el.getAttribute('aria-hidden') === 'true') return SKIP;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.userSelect === 'none') return SKIP;
  return { skip: false, block: !INLINE_DISPLAY.test(style.display) };
}

function rangeWalkEnv(range: Range): SelectionWalkEnv {
  return {
    inspect: inspectElement,
    clip(text) {
      if (!range.intersectsNode(text)) return null;
      const start = text === range.startContainer ? range.startOffset : 0;
      const end = text === range.endContainer ? range.endOffset : text.data.length;
      return end > start ? [start, end] : null;
    },
  };
}

/** The rows of `list` that the range touches, each given by its bubbles (the whole row when it has none). */
function selectedRows(list: Element, range: Range): Element[][] {
  return Array.from(list.querySelectorAll(MESSAGE_ROW_SELECTOR))
    .filter(row => range.intersectsNode(row))
    .map((row) => {
      const bubbles = row.querySelectorAll(MESSAGE_BUBBLE_SELECTOR);
      return bubbles.length ? Array.from(bubbles) : [row];
    });
}

/** `onCopy` of the message list: a selection over several messages copies their text, one message per line. */
export function copyMessagesSelection(e: React.ClipboardEvent<HTMLElement>): void {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const list = e.currentTarget;
  if (!list.contains(range.commonAncestorContainer)) return;
  const text = messageRowsSelectionText(selectedRows(list, range), rangeWalkEnv(range));
  if (text === null) return;
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
}

/**
 * What Sao chép of the right-click menu copies when text is selected in the chat: the selection over one or several
 * messages, cleaned like Ctrl+C over several (no time, names or controls). Null when nothing is selected in the message
 * list or the selection does not reach `row`, the right-clicked message row: the menu then copies that message.
 */
export function messageListSelectionText(row: Element): string | null {
  const list = row.closest(MESSAGE_LIST_SELECTOR);
  const selection = window.getSelection();
  if (!list || !selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!list.contains(range.commonAncestorContainer) || !range.intersectsNode(row)) return null;
  // Only left-out parts selected (a quote, a link card): what the browser selected
  const text = rowsSelectionText(selectedRows(list, range), rangeWalkEnv(range)) || selection.toString().trim();
  return text || null;
}
