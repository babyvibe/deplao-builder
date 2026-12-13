import React, {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '@/lib/cn';
import { rem } from '@/lib/app/uiScale';
import { tr } from '../../../shared/i18n';
import { parseMarkup, serializeMarkup } from '../../../services/crm/message-markup';
import { CONTROL_CLASSES, INVALID_CLASSES, Textarea } from './input';
import { FormFieldContext } from './label';
import {
  charStyleSets,
  commonStyles,
  EMPTY_RICH_MODEL,
  fromCharSets,
  normalize,
  replaceRange,
  sameModel,
  setRangeStyles,
  stylesAt,
  toggleInSet,
  toggleStyle,
  type RichTextModel,
} from './rich-text-model';

/**
 * RichTextInput: WYSIWYG editor for formatted message text. The value is the markup string
 * used for storage and sending ([b]…[/b], [red]…[/red], …, see services/crm/message-markup);
 * the editor shows the formatting itself, never the tags.
 *
 * How it edits: plain typing (including Vietnamese Telex / VNI and IME composition) is left to
 * the browser, then the DOM is read back into the model after each input event. Formatting,
 * Enter, paste, typing over a selection and typing with pending caret styles go through the
 * model, which re-renders the DOM and restores the caret by plain-text offset. Because the DOM is
 * rebuilt, native undo does not work: the editor keeps its own undo / redo stack.
 */

export interface RichTextInputHandle {
  focus(): void;
  /** Inserts plain text at the caret (end of text if the editor was never focused). */
  insertText(text: string): void;
}

export interface RichTextInputProps {
  /** Markup string, e.g. "Chào [b]{name}[/b]". */
  value: string;
  onChange: (markup: string) => void;
  /** false: plain kit Textarea, brackets stay literal (channels without formatting). */
  formatting?: boolean;
  placeholder?: string;
  /** Class of the outer wrapper (toolbar + editor). */
  className?: string;
  /** Class of the editable box (e.g. a min height: `min-h-40`). */
  editorClassName?: string;
  /** Max height of the text box in px at the 16 px root (converted to rem); scrolls above it. */
  maxHeight?: number;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  'aria-label'?: string;
  onBlur?: () => void;
  autoFocus?: boolean;
}

interface Caret { start: number; end: number }
interface Snapshot { model: RichTextModel; caret: Caret }

const TYPING_GROUP_MS = 1000;
const HISTORY_LIMIT = 100;

const STYLE_CSS: Record<string, (s: CSSStyleDeclaration) => void> = {
  b: (s) => { s.fontWeight = '700'; },
  i: (s) => { s.fontStyle = 'italic'; },
  f_18: (s) => { s.fontSize = '1.15em'; },
  f_13: (s) => { s.fontSize = '0.85em'; },
};

const COLORS: ReadonlyArray<{ code: string; hex: string; title: () => string }> = [
  { code: 'c_db342e', hex: '#db342e', title: () => tr('Màu đỏ') },
  { code: 'c_f27806', hex: '#f27806', title: () => tr('Màu cam') },
  { code: 'c_f7b503', hex: '#f7b503', title: () => tr('Màu vàng') },
  { code: 'c_15a85f', hex: '#15a85f', title: () => tr('Màu xanh lá') },
];

const END_SENTINEL = 'rtEnd';

// ── DOM <-> model ─────────────────────────────────────────────────────────────

function applyCodesToStyle(el: HTMLElement, codes: Set<string>): void {
  for (const c of codes) {
    STYLE_CSS[c]?.(el.style);
    if (c.startsWith('c_')) el.style.color = `#${c.slice(2)}`;
  }
  const deco = [codes.has('u') && 'underline', codes.has('s') && 'line-through'].filter(Boolean).join(' ');
  if (deco) el.style.textDecoration = deco;
}

/** Canonical DOM for a model: text nodes, styled spans (data-st), a sentinel <br> after a final '\n'. */
function buildNodes(model: RichTextModel): Node[] {
  const { text } = model;
  if (!text) return [];
  const sets = charStyleSets(model);
  const nodes: Node[] = [];
  let i = 0;
  while (i < text.length) {
    const cur = sets[i];
    let j = i + 1;
    while (j < text.length && sameSet(sets[j], cur)) j++;
    const chunk = document.createTextNode(text.slice(i, j));
    if (cur.size === 0) nodes.push(chunk);
    else {
      const span = document.createElement('span');
      span.dataset.st = [...cur].join(' ');
      applyCodesToStyle(span, cur);
      span.appendChild(chunk);
      nodes.push(span);
    }
    i = j;
  }
  if (text.endsWith('\n')) {
    const br = document.createElement('br');
    br.dataset[END_SENTINEL] = '1';
    nodes.push(br);
  }
  return nodes;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE']);
const TAG_CODES: Record<string, string> = {
  B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', INS: 'u', S: 's', STRIKE: 's', DEL: 's',
};
const COLOR_BY_RGB: Record<string, string> = Object.fromEntries(
  COLORS.map(({ code, hex }) => {
    const n = parseInt(hex.slice(1), 16);
    return [`${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`, code];
  }),
);

/** Style codes an element adds: our data-st, or what the browser's own editing produced. */
function elementCodes(el: HTMLElement): string[] {
  if (el.dataset.st != null) return el.dataset.st.split(' ').filter(Boolean);
  const codes: string[] = [];
  const tagCode = TAG_CODES[el.tagName];
  if (tagCode) codes.push(tagCode);
  const s = el.style;
  if (s.fontWeight === 'bold' || Number(s.fontWeight) >= 600) codes.push('b');
  if (s.fontStyle === 'italic') codes.push('i');
  const deco = `${s.textDecoration} ${s.textDecorationLine}`;
  if (deco.includes('underline')) codes.push('u');
  if (deco.includes('line-through')) codes.push('s');
  const rgb = s.color.replace(/\s/g, '').match(/^rgba?\((\d+),(\d+),(\d+)/);
  const colour = rgb ? COLOR_BY_RGB[`${rgb[1]},${rgb[2]},${rgb[3]}`] : undefined;
  if (colour) codes.push(colour);
  else if (/^#[0-9a-f]{6}$/i.test(s.color)) {
    const code = `c_${s.color.slice(1).toLowerCase()}`;
    if (COLORS.some((c) => c.code === code)) codes.push(code);
  }
  return codes;
}

interface DomPoint { node: Node; offset: number }

/**
 * Reads the editor DOM back into a model. Text nodes inherit codes from their ancestors;
 * <br> and block elements become '\n'; unknown elements keep their text.
 * `points` (DOM positions) are converted to plain-text offsets on the way.
 */
function readDom(root: HTMLElement, points: DomPoint[] = []): { model: RichTextModel; offsets: number[] } {
  let text = '';
  const sets: Set<string>[] = [];
  const offsets = points.map(() => -1);
  let pendingBreak = false;
  const flush = (codes: Set<string>) => {
    if (!pendingBreak) return;
    pendingBreak = false;
    text += '\n';
    sets.push(new Set(codes));
  };
  const mark = (node: Node, offset: number, base: number) => {
    points.forEach((p, k) => {
      if (offsets[k] === -1 && p.node === node && p.offset === offset) offsets[k] = base;
    });
  };
  const walk = (node: Node, codes: Set<string>) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = (node.nodeValue ?? '').replace(/\r\n?/g, '\n').replace(/\u200b/g, '');
      if (data) flush(codes);
      points.forEach((p, k) => {
        if (offsets[k] === -1 && p.node === node) offsets[k] = text.length + Math.min(p.offset, data.length);
      });
      text += data;
      for (let i = 0; i < data.length; i++) sets.push(new Set(codes));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === 'BR') {
      if (el.dataset[END_SENTINEL]) return;
      const parent = el.parentElement;
      const placeholderBr = parent && parent !== root && BLOCK_TAGS.has(parent.tagName) && parent.lastChild === el;
      flush(codes);
      if (!placeholderBr) {
        text += '\n';
        sets.push(new Set(codes));
      }
      return;
    }
    const block = BLOCK_TAGS.has(el.tagName);
    if (block && text.length > 0) pendingBreak = true;
    const own = elementCodes(el);
    const next = own.length ? new Set([...codes, ...own]) : codes;
    el.childNodes.forEach((child, idx) => {
      mark(el, idx, text.length);
      walk(child, next);
    });
    mark(el, el.childNodes.length, text.length);
    if (block) pendingBreak = true;
  };
  root.childNodes.forEach((child, idx) => {
    mark(root, idx, text.length);
    walk(child, new Set());
  });
  mark(root, root.childNodes.length, text.length);
  const model = normalize(fromCharSets(text, sets));
  return { model, offsets: offsets.map((o) => (o === -1 ? text.length : o)) };
}

/** DOM position of a plain-text offset in the canonical DOM; prefers the end of the earlier node. */
function pointAt(root: HTMLElement, offset: number): DomPoint {
  const sentinel = root.lastChild instanceof HTMLElement && root.lastChild.dataset[END_SENTINEL]
    ? root.lastChild : null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let last: Text | null = null;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const len = n.data.length;
    if (offset <= pos + len) {
      // After a trailing '\n' at the very end, the caret belongs on the sentinel line.
      if (sentinel && offset === pos + len && !walker.nextNode()) {
        return { node: root, offset: root.childNodes.length - 1 };
      }
      return { node: n, offset: offset - pos };
    }
    pos += len;
    last = n;
  }
  if (sentinel) return { node: root, offset: root.childNodes.length - 1 };
  return last ? { node: last, offset: last.data.length } : { node: root, offset: 0 };
}

function selectionIn(root: HTMLElement): Selection | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  return sel;
}

function readCaret(root: HTMLElement): Caret | null {
  const sel = selectionIn(root);
  if (!sel) return null;
  const r = sel.getRangeAt(0);
  const { offsets } = readDom(root, [
    { node: r.startContainer, offset: r.startOffset },
    { node: r.endContainer, offset: r.endOffset },
  ]);
  return { start: Math.min(offsets[0], offsets[1]), end: Math.max(offsets[0], offsets[1]) };
}

function writeCaret(root: HTMLElement, caret: Caret): void {
  const sel = window.getSelection();
  if (!sel) return;
  const a = pointAt(root, caret.start);
  const b = caret.end === caret.start ? a : pointAt(root, caret.end);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** True when the editor already shows exactly the canonical DOM of `model`. */
function isCanonical(root: HTMLElement, nodes: Node[]): boolean {
  if (root.childNodes.length !== nodes.length) return false;
  for (let i = 0; i < nodes.length; i++) if (!root.childNodes[i].isEqualNode(nodes[i])) return false;
  return true;
}

// ── Toolbar ───────────────────────────────────────────────────────────────────

const SQUARE_BTN =
  'w-6 h-6 rounded border text-12 transition-colors press-sm disabled:opacity-50 disabled:pointer-events-none';

function toolClass(active: boolean): string {
  return cn(
    SQUARE_BTN,
    active
      ? 'border-primary bg-primary/15 text-foreground'
      : 'border-input text-foreground/80 hover:bg-muted',
  );
}

interface ToolbarProps {
  active: ReadonlySet<string>;
  disabled?: boolean;
  onToggle: (code: string) => void;
}

function RichTextToolbar({ active, disabled, onToggle }: ToolbarProps) {
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const btn = (code: string, label: React.ReactNode, title: string, cls: string) => (
    <button
      key={code}
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active.has(code)}
      disabled={disabled}
      onMouseDown={keep}
      onClick={() => onToggle(code)}
      className={cn(toolClass(active.has(code)), cls)}
    >
      {label}
    </button>
  );
  return (
    <div role="toolbar" aria-label={tr('Định dạng chữ')} className="flex items-center gap-1 flex-wrap flex-shrink-0">
      {btn('b', 'B', tr('In đậm'), 'font-bold')}
      {btn('i', 'I', tr('In nghiêng'), 'italic')}
      {btn('u', 'U', tr('Gạch chân'), 'underline')}
      {btn('s', 'S', tr('Gạch ngang'), 'line-through')}
      <span className="w-px h-4 bg-accent mx-0.5" aria-hidden="true" />
      {COLORS.map(({ code, hex, title }) => (
        <button
          key={code}
          type="button"
          title={title()}
          aria-label={title()}
          aria-pressed={active.has(code)}
          disabled={disabled}
          onMouseDown={keep}
          onClick={() => onToggle(code)}
          className={cn(
            'w-5 h-5 rounded-full border border-border-strong hover:scale-110 transition-transform press-sm',
            'disabled:opacity-50 disabled:pointer-events-none',
            active.has(code) && 'ring-2 ring-primary/60',
          )}
          style={{ background: hex }}
        />
      ))}
      <span className="w-px h-4 bg-accent mx-0.5" aria-hidden="true" />
      {btn('f_18', 'A+', tr('Cỡ lớn'), 'w-auto px-1.5 text-13 font-semibold')}
      {btn('f_13', 'A-', tr('Cỡ nhỏ'), 'w-auto px-1.5 text-10')}
    </div>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export const RichTextInput = React.forwardRef<RichTextInputHandle, RichTextInputProps>((props, ref) => {
  if (props.formatting === false) return <PlainTextInput {...props} handleRef={ref} />;
  return <RichEditor {...props} handleRef={ref} />;
});
RichTextInput.displayName = 'RichTextInput';

type InnerProps = RichTextInputProps & { handleRef: React.ForwardedRef<RichTextInputHandle> };

function PlainTextInput({
  value, onChange, placeholder, className, editorClassName, maxHeight, disabled, invalid, id,
  'aria-label': ariaLabel, onBlur, autoFocus, handleRef,
}: InnerProps) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const focusedOnce = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;

  useImperativeHandle(handleRef, () => ({
    focus: () => taRef.current?.focus(),
    insertText: (text: string) => {
      const ta = taRef.current;
      const cur = valueRef.current;
      const start = ta && focusedOnce.current ? ta.selectionStart : cur.length;
      const end = ta && focusedOnce.current ? ta.selectionEnd : cur.length;
      onChange(cur.slice(0, start) + text + cur.slice(end));
      const caret = start + text.length;
      requestAnimationFrame(() => {
        if (!taRef.current) return;
        taRef.current.focus();
        taRef.current.setSelectionRange(caret, caret);
      });
    },
  }), [onChange]);

  return (
    <Textarea
      ref={taRef}
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={() => { focusedOnce.current = true; }}
      onBlur={onBlur}
      placeholder={placeholder}
      disabled={disabled}
      invalid={invalid}
      aria-label={ariaLabel}
      autoFocus={autoFocus}
      className={cn(className, editorClassName)}
      style={maxHeight ? { maxHeight: rem(maxHeight) } : undefined}
    />
  );
}

function RichEditor({
  value, onChange, placeholder, className, editorClassName, maxHeight, disabled, invalid, id,
  'aria-label': ariaLabel, onBlur, autoFocus, handleRef,
}: InnerProps) {
  const field = useContext(FormFieldContext);
  const isInvalid = invalid || !!field?.invalid;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const modelRef = useRef<RichTextModel>(EMPTY_RICH_MODEL);
  const lastEmitted = useRef<string | null>(null);
  const caretRef = useRef<Caret | null>(null);
  const pending = useRef<{ codes: Set<string>; at: number } | null>(null);
  const composing = useRef(false);
  const compStart = useRef<number | null>(null);
  const undoStack = useRef<Snapshot[]>([]);
  const redoStack = useRef<Snapshot[]>([]);
  const lastTyping = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [active, setActive] = useState<ReadonlySet<string>>(() => new Set());
  const [empty, setEmpty] = useState(true);

  const refreshActive = useCallback(() => {
    const caret = caretRef.current;
    const model = modelRef.current;
    if (pending.current) setActive(new Set(pending.current.codes));
    else if (!caret) setActive(new Set());
    else setActive(commonStyles(model, caret.start, caret.end));
  }, []);

  /** Re-renders the DOM if it differs from the canonical one for the model. */
  const render = useCallback((caret?: Caret | null) => {
    const root = rootRef.current;
    if (!root) return;
    const nodes = buildNodes(modelRef.current);
    if (!isCanonical(root, nodes)) {
      root.replaceChildren(...nodes);
      if (caret && document.activeElement === root) writeCaret(root, caret);
    }
    setEmpty(modelRef.current.text.length === 0);
  }, []);

  const emit = useCallback(() => {
    const markup = serializeMarkup(modelRef.current);
    if (markup === lastEmitted.current) return;
    lastEmitted.current = markup;
    onChangeRef.current(markup);
  }, []);

  const record = useCallback((kind: 'typing' | 'edit', before: RichTextModel, caret: Caret | null) => {
    const now = Date.now();
    if (kind === 'typing' && now - lastTyping.current < TYPING_GROUP_MS && undoStack.current.length) {
      lastTyping.current = now;
      return;
    }
    lastTyping.current = kind === 'typing' ? now : 0;
    undoStack.current.push({ model: before, caret: caret ?? { start: before.text.length, end: before.text.length } });
    if (undoStack.current.length > HISTORY_LIMIT) undoStack.current.shift();
    redoStack.current = [];
  }, []);

  /** Applies a model change made by the editor itself (not read from the DOM). */
  const commit = useCallback((next: RichTextModel, caret: Caret, kind: 'typing' | 'edit') => {
    record(kind, modelRef.current, caretRef.current);
    modelRef.current = next;
    caretRef.current = caret;
    render(caret);
    const root = rootRef.current;
    if (root && document.activeElement === root) writeCaret(root, caret);
    emit();
    refreshActive();
  }, [emit, record, refreshActive, render]);

  const currentCaret = useCallback((): Caret => {
    const root = rootRef.current;
    const live = root ? readCaret(root) : null;
    if (live) return live;
    const n = modelRef.current.text.length;
    return caretRef.current ?? { start: n, end: n };
  }, []);

  /** Inserts text at the selection through the model. */
  const insertAtCaret = useCallback((text: string, kind: 'typing' | 'edit') => {
    const caret = currentCaret();
    const model = modelRef.current;
    const codes = pending.current?.codes ?? (caret.start === caret.end
      ? stylesAt(model, caret.start)
      : commonStyles(model, caret.start, caret.end));
    pending.current = null;
    const next = replaceRange(model, caret.start, caret.end, text, codes);
    const pos = caret.start + text.length;
    commit(next, { start: pos, end: pos }, kind);
  }, [commit, currentCaret]);

  /** Reads the DOM after a native edit. */
  const syncFromDom = useCallback((imeStart: number | null = null) => {
    const root = rootRef.current;
    if (!root || composing.current) return;
    const before = modelRef.current;
    const beforeCaret = caretRef.current;
    let { model } = readDom(root);
    let caret = readCaret(root) ?? { start: model.text.length, end: model.text.length };
    if (imeStart != null && pending.current && caret.end > imeStart) {
      model = setRangeStyles(model, imeStart, caret.end, pending.current.codes);
    }
    if (!sameModel(before, model)) {
      record('typing', before, beforeCaret);
      modelRef.current = model;
      if (imeStart != null) pending.current = null;
    }
    caretRef.current = caret;
    render(caret);
    emit();
    refreshActive();
  }, [emit, record, refreshActive, render]);

  const toggle = useCallback((code: string) => {
    const root = rootRef.current;
    if (!root || disabled) return;
    const caret = currentCaret();
    if (document.activeElement !== root) {
      root.focus();
      writeCaret(root, caret);
    }
    if (caret.start === caret.end) {
      const base = pending.current?.codes ?? stylesAt(modelRef.current, caret.start);
      pending.current = { codes: toggleInSet(base, code), at: caret.start };
      caretRef.current = caret;
      refreshActive();
      return;
    }
    commit(toggleStyle(modelRef.current, caret.start, caret.end, code), caret, 'edit');
  }, [commit, currentCaret, disabled, refreshActive]);

  const restore = useCallback((from: Snapshot[], to: Snapshot[]) => {
    const snap = from.pop();
    if (!snap) return;
    const n = modelRef.current.text.length;
    to.push({ model: modelRef.current, caret: caretRef.current ?? { start: n, end: n } });
    modelRef.current = snap.model;
    caretRef.current = snap.caret;
    pending.current = null;
    lastTyping.current = 0;
    render(snap.caret);
    const root = rootRef.current;
    if (root && document.activeElement === root) writeCaret(root, snap.caret);
    emit();
    refreshActive();
  }, [emit, refreshActive, render]);
  const undo = useCallback(() => restore(undoStack.current, redoStack.current), [restore]);
  const redo = useCallback(() => restore(redoStack.current, undoStack.current), [restore]);

  // External value (first mount, switching block, reset): rebuild when it is not our own echo.
  useLayoutEffect(() => {
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    modelRef.current = normalize(parseMarkup(value ?? ''));
    undoStack.current = [];
    redoStack.current = [];
    pending.current = null;
    const n = modelRef.current.text.length;
    if (caretRef.current) caretRef.current = { start: Math.min(caretRef.current.start, n), end: Math.min(caretRef.current.end, n) };
    render(caretRef.current);
    refreshActive();
  }, [value, render, refreshActive]);

  useEffect(() => {
    if (autoFocus) rootRef.current?.focus();
  }, [autoFocus]);

  // Caret tracking: pending styles are dropped when the caret moves.
  useEffect(() => {
    const onSel = () => {
      const root = rootRef.current;
      if (!root || composing.current || compStart.current != null) return;
      const caret = readCaret(root);
      if (!caret) return;
      caretRef.current = caret;
      if (pending.current && (caret.start !== caret.end || caret.start !== pending.current.at)) pending.current = null;
      refreshActive();
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, [refreshActive]);

  // Native beforeinput: React's onBeforeInput is not an InputEvent with inputType.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const onBeforeInput = (e: InputEvent) => {
      if (e.isComposing || composing.current) return;
      const t = e.inputType;
      if (t === 'historyUndo') { e.preventDefault(); undo(); return; }
      if (t === 'historyRedo') { e.preventDefault(); redo(); return; }
      if (t === 'formatBold' || t === 'formatItalic' || t === 'formatUnderline' || t === 'formatStrikeThrough') {
        e.preventDefault();
        toggle({ formatBold: 'b', formatItalic: 'i', formatUnderline: 'u', formatStrikeThrough: 's' }[t]);
        return;
      }
      if (t.startsWith('format')) { e.preventDefault(); return; }
      if (t === 'insertParagraph' || t === 'insertLineBreak') {
        e.preventDefault();
        insertAtCaret('\n', 'edit');
        return;
      }
      const caret = readCaret(root);
      if (!caret) return;
      const ranged = caret.start !== caret.end;
      if (t === 'insertText' || t === 'insertReplacementText') {
        const data = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
        if (ranged || pending.current) {
          e.preventDefault();
          insertAtCaret(data.replace(/\r\n?/g, '\n'), 'typing');
        }
        return;
      }
      if (t.startsWith('delete') && ranged) {
        e.preventDefault();
        const model = modelRef.current;
        commit(replaceRange(model, caret.start, caret.end, ''), { start: caret.start, end: caret.start }, 'edit');
      }
    };
    root.addEventListener('beforeinput', onBeforeInput);
    return () => root.removeEventListener('beforeinput', onBeforeInput);
  }, [commit, insertAtCaret, redo, toggle, undo]);

  useImperativeHandle(handleRef, () => ({
    focus: () => {
      const root = rootRef.current;
      if (!root) return;
      root.focus();
      const n = modelRef.current.text.length;
      writeCaret(root, caretRef.current ?? { start: n, end: n });
    },
    insertText: (text: string) => {
      const root = rootRef.current;
      if (!root || !text) return;
      const n = modelRef.current.text.length;
      const caret = readCaret(root) ?? caretRef.current ?? { start: n, end: n };
      root.focus();
      writeCaret(root, caret);
      insertAtCaret(text.replace(/\r\n?/g, '\n'), 'edit');
    },
  }), [insertAtCaret]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      insertAtCaret('\n', 'edit');
      return;
    }
    if (!mod || e.altKey) return;
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return; }
    const fmt: Record<string, string> = { b: 'b', i: 'i', u: 'u' };
    if (fmt[key] && !e.shiftKey) { e.preventDefault(); toggle(fmt[key]); }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    if (text) insertAtCaret(text.replace(/\r\n?/g, '\n'), 'edit');
  };

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    // Only plain text may land in the editor; files and HTML are ignored.
    e.preventDefault();
  };

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <RichTextToolbar active={active} disabled={disabled} onToggle={toggle} />
      <div className="relative min-w-0 flex-1 flex flex-col">
        <div
          ref={rootRef}
          id={id}
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          aria-placeholder={placeholder}
          aria-invalid={isInvalid || undefined}
          aria-describedby={field?.describedById}
          aria-disabled={disabled || undefined}
          contentEditable={!disabled}
          suppressContentEditableWarning
          spellCheck
          tabIndex={disabled ? -1 : 0}
          onInput={(e) => {
            if ((e.nativeEvent as InputEvent).isComposing || composing.current) return;
            syncFromDom();
          }}
          onCompositionStart={() => {
            composing.current = true;
            const root = rootRef.current;
            if (compStart.current == null && root) compStart.current = readCaret(root)?.start ?? null;
          }}
          onCompositionEnd={() => {
            composing.current = false;
            // Deferred: rebuilding the DOM inside compositionend can duplicate characters.
            setTimeout(() => {
              if (composing.current) return;
              const start = compStart.current;
              compStart.current = null;
              syncFromDom(start);
            }, 0);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onDrop={onDrop}
          onBlur={onBlur}
          className={cn(
            CONTROL_CLASSES,
            'h-auto min-h-[5.5rem] flex-1 px-4 py-2.5 leading-[1.55] whitespace-pre-wrap break-words overflow-y-auto cursor-text',
            disabled && 'cursor-not-allowed opacity-50',
            isInvalid && INVALID_CLASSES,
            editorClassName,
          )}
          style={maxHeight ? { maxHeight: rem(maxHeight) } : undefined}
        />
        {empty && placeholder && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 border border-transparent px-4 py-2.5 text-sm leading-[1.55] whitespace-pre-wrap break-words text-subtle-foreground overflow-hidden"
          >
            {placeholder}
          </div>
        )}
      </div>
    </div>
  );
}
