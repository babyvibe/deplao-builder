/**
 * Dialog: modal overlay portaled into `document.body`.
 *
 * ```tsx
 * <Dialog open={open} onOpenChange={setOpen} size="md" dirty={hasInput}>
 *   <DialogHeader>
 *     <div className="min-w-0">
 *       <DialogTitle>Title</DialogTitle>
 *       <DialogDescription>Short description</DialogDescription>
 *     </div>
 *     <DialogClose />
 *   </DialogHeader>
 *   <DialogBody>…</DialogBody>
 *   <DialogFooter>
 *     <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
 *     <Button autoFocus>Save</Button>
 *   </DialogFooter>
 * </Dialog>
 * ```
 *
 * Behavior: Escape closes only the topmost open dialog; a click on the backdrop closes unless the
 * press started inside the panel; body scroll is locked while any dialog is open. On open, focus
 * moves to a child with `autoFocus` / `[data-autofocus]`, else to the first field (input, select,
 * textarea, contenteditable, combobox), else to the panel. On close focus is returned to the
 * previously focused element. Tab is trapped inside the panel.
 *
 * Motion: the overlay fades in 200 ms and out 150 ms; the panel grows from scale(.96) with opacity,
 * 220 ms in and 150 ms out, ease-out. Reduced motion keeps the fades only. The dialog stays mounted
 * for the exit (`data-state="closed"`).
 *
 * `dirty`: when true, Escape, a backdrop click and the X button first ask "Bỏ thông tin đang nhập?".
 * A programmatic `onOpenChange(false)` (for example from a Save handler) is never intercepted.
 *
 * Layering: the overlay is `z-[9999]`, above the custom full-screen modals, below only the lock
 * screen (`z-[10000]`). Kit layers (Dialog, Popover, DropdownMenu, Tooltip) all use `z-[9999]` and
 * rely on DOM order: each is appended to `<body>` when it opens, so the newest one is on top. A floating
 * panel that closes on an outside press checks `isInLayerAbove` (layers.ts) before it closes.
 */
import React, {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

// useLayoutEffect warns on server render; the effects are client-only anyway.
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// Server render (renderToString) has no document and no portals: render the tree in place there.
const portal = (node: React.ReactNode) => (typeof document === 'undefined' ? node : createPortal(node, document.body));
import { cn } from '@/lib/cn';
import { CloseIcon } from '@/components/common/icons';
import { tr } from '../../../shared/i18n';
import { Button } from './button';
import { motionAllowed, usePresence } from './popover';
import { lastInputWasKeyboard } from '@/lib/app/inputModality';

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | 'full';

const SIZE_CLASSES: Record<DialogSize, string> = {
  sm: 'max-w-[27rem]',
  md: 'max-w-[33rem]',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  full: 'max-w-[95vw]',
};

// Timings in ms, from the motion spec (docs/skills/ui-motion, section 7).
const OVERLAY_IN_MS = 200;
const OVERLAY_OUT_MS = 150;
const PANEL_IN_MS = 220;
const PANEL_OUT_MS = 150;
const DEFAULT_EASE_OUT = 'cubic-bezier(.23,1,.32,1)';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

const FIRST_FIELD_SELECTOR = [
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[role="combobox"]:not([disabled])',
].join(',');

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

// ─── Module-level stack of open dialogs (bottom → top) ───────────────────────
// Only the topmost dialog handles Escape / Tab; body scroll is locked while the
// stack is non-empty and restored when the last dialog closes.
const openStack: string[] = [];
let savedBodyOverflow: string | null = null;

function pushDialog(id: string) {
  if (openStack.length === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  openStack.push(id);
}

function popDialog(id: string) {
  const index = openStack.lastIndexOf(id);
  if (index !== -1) openStack.splice(index, 1);
  if (openStack.length === 0 && savedBodyOverflow !== null) {
    document.body.style.overflow = savedBodyOverflow;
    savedBodyOverflow = null;
  }
}

function isTopDialog(id: string) {
  return openStack[openStack.length - 1] === id;
}

// ─── Motion helpers: enter, exit, and the ghost left behind by an unmounted dialog ───
const REPLACED_SELECTOR = 'iframe, video, audio, canvas, object, embed';
/** The ghost is removed after this long even if an animation never reports finished. */
const GHOST_FALLBACK_MS = 250;

function easeOut(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--ease-out').trim() || DEFAULT_EASE_OUT;
}

/** Cancel whatever enter or exit is still running, so the next one starts from a clean state. */
function cancelMotion(...elements: (HTMLElement | null)[]) {
  for (const el of elements) el?.getAnimations().forEach((a) => a.cancel());
}

/** Enter: the overlay fades in, the panel grows from scale(.96) (fade only with reduced motion). */
function playEnter(overlay: HTMLElement, panel: HTMLElement) {
  cancelMotion(overlay, panel);
  const moves = motionAllowed();
  overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OVERLAY_IN_MS, easing: 'ease' });
  panel.animate(
    moves
      ? [
          { opacity: 0, transform: 'scale(0.96)' },
          { opacity: 1, transform: 'scale(1)' },
        ]
      : [{ opacity: 0 }, { opacity: 1 }],
    { duration: PANEL_IN_MS, easing: easeOut() },
  );
}

/** Exit: the mirror of playEnter. `fill: forwards` holds the end state until the element is removed. */
function playExit(overlay: HTMLElement, panel: HTMLElement | null): Animation[] {
  cancelMotion(overlay, panel);
  const moves = motionAllowed();
  const ease = easeOut();
  const anims = [
    overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: OVERLAY_OUT_MS,
      easing: 'ease',
      fill: 'forwards',
    }),
  ];
  if (panel) {
    anims.push(
      panel.animate(
        moves
          ? [
              { opacity: 1, transform: 'scale(1)' },
              { opacity: 0, transform: 'scale(0.96)' },
            ]
          : [{ opacity: 1 }, { opacity: 0 }],
        { duration: PANEL_OUT_MS, easing: ease, fill: 'forwards' },
      ),
    );
  }
  return anims;
}

/**
 * Copy of the overlay for the exit after the caller unmounted the dialog. Frames and media are swapped
 * for empty boxes of the same size (read from the original), so nothing reloads or plays in the copy.
 */
function cloneForGhost(overlay: HTMLElement): HTMLElement {
  const ghost = overlay.cloneNode(true) as HTMLElement;
  // Sizes go in rem: offsetWidth is in real px, the root font size turns it into rem.
  const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const originals = overlay.querySelectorAll<HTMLElement>(REPLACED_SELECTOR);
  const copies = ghost.querySelectorAll<HTMLElement>(REPLACED_SELECTOR);
  copies.forEach((copy, index) => {
    const original = originals[index];
    if (!original) return;
    const box = document.createElement('div');
    box.style.width = `${original.offsetWidth / rootPx}rem`;
    box.style.height = `${original.offsetHeight / rootPx}rem`;
    copy.replaceWith(box);
  });
  return ghost;
}

/** A ghost is not focusable, not clickable, hidden from assistive tech and outside the scroll lock. */
function setGhostAttributes(ghost: HTMLElement) {
  ghost.style.pointerEvents = 'none';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
}

/** Remove the ghost once its animations finish, or after `fallbackMs` at the latest (only once). */
function removeWhenDone(ghost: HTMLElement, anims: Animation[], fallbackMs: number) {
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    ghost.remove();
  };
  void Promise.all(anims.map((a) => a.finished.catch(() => undefined))).then(remove);
  window.setTimeout(remove, fallbackMs);
}

/** Play the exit on a ghost, then remove it. The ghost never takes focus, clicks or the scroll lock. */
function playGhostExit(ghost: HTMLElement) {
  setGhostAttributes(ghost);
  document.body.appendChild(ghost);
  const panel = ghost.firstElementChild instanceof HTMLElement ? ghost.firstElementChild : null;
  removeWhenDone(ghost, playExit(ghost, panel), GHOST_FALLBACK_MS);
}

// ─── Overlay motion hook: custom overlays that are not a kit Dialog ──────────

export type OverlayMotionKind = 'dialog' | 'drawer-right' | 'drawer-left' | 'popover';

const PANEL_SELECTOR = '[data-overlay-panel]';
const BACKDROP_SELECTOR = '[data-overlay-backdrop]';
const BACKDROP_FADE_MS = 200;
const DRAWER_IN_MS = 340;
const DRAWER_OUT_MS = 260;
const DRAWER_EASE_DEFAULT = 'cubic-bezier(.32,.72,0,1)';
const POPOVER_IN_MS = 180;
const POPOVER_OUT_MS = 120;

function drawerEase(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--ease-drawer').trim() || DRAWER_EASE_DEFAULT;
}

/** The moving part: the first `[data-overlay-panel]` inside the node, else the node itself. */
function panelOf(node: HTMLElement): HTMLElement {
  return node.querySelector<HTMLElement>(PANEL_SELECTOR) ?? node;
}

/** The fading part: the first `[data-overlay-backdrop]` inside the node, if there is one. */
function backdropOf(node: HTMLElement): HTMLElement | null {
  return node.querySelector<HTMLElement>(BACKDROP_SELECTOR);
}

/** Backdrop fade: opacity of the marked backdrop, else the node's own background colour. */
function backdropAnimation(
  node: HTMLElement,
  backdrop: HTMLElement | null,
  direction: 'in' | 'out',
  duration: number,
  fill: 'none' | 'forwards',
): Animation {
  if (backdrop) {
    const keys = direction === 'in' ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
    return backdrop.animate(keys, { duration, easing: 'ease', fill });
  }
  const colour = getComputedStyle(node).backgroundColor;
  const keys =
    direction === 'in'
      ? [{ backgroundColor: 'transparent' }, { backgroundColor: colour }]
      : [{ backgroundColor: colour }, { backgroundColor: 'transparent' }];
  return node.animate(keys, { duration, easing: 'ease', fill });
}

/** Enter for a mounted overlay node. Keyboard-opened popovers show at once. */
function playOverlayEnter(node: HTMLElement, kind: OverlayMotionKind) {
  const panel = panelOf(node);
  if (kind === 'dialog') {
    playEnter(node, panel);
    return;
  }
  if (kind === 'popover' && lastInputWasKeyboard()) return;

  const moves = motionAllowed();
  cancelMotion(node, panel, backdropOf(node));
  if (kind === 'popover') {
    panel.animate(
      moves
        ? [
            { opacity: 0, transform: 'scale(0.97)' },
            { opacity: 1, transform: 'scale(1)' },
          ]
        : [{ opacity: 0 }, { opacity: 1 }],
      { duration: POPOVER_IN_MS, easing: easeOut() },
    );
    return;
  }
  // Drawers slide with transform only, so the panel keeps its opacity. Reduced motion fades instead.
  const from = kind === 'drawer-left' ? '-100%' : '100%';
  if (moves) {
    panel.animate([{ transform: `translateX(${from})` }, { transform: 'translateX(0)' }], {
      duration: DRAWER_IN_MS,
      easing: drawerEase(),
    });
  } else {
    panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OVERLAY_IN_MS, easing: 'ease' });
  }
  backdropAnimation(node, backdropOf(node), 'in', BACKDROP_FADE_MS, 'none');
}

/** Exit animations for a ghost, mirroring the enter. Returns them with the longest duration. */
function playOverlayExit(ghost: HTMLElement, kind: OverlayMotionKind): { anims: Animation[]; duration: number } {
  const panel = panelOf(ghost);
  if (kind === 'dialog') {
    return { anims: playExit(ghost, panel), duration: PANEL_OUT_MS };
  }
  const moves = motionAllowed();
  if (kind === 'popover') {
    const anim = panel.animate(
      moves
        ? [
            { opacity: 1, transform: 'scale(1)' },
            { opacity: 0, transform: 'scale(0.97)' },
          ]
        : [{ opacity: 1 }, { opacity: 0 }],
      { duration: POPOVER_OUT_MS, easing: 'ease', fill: 'forwards' },
    );
    return { anims: [anim], duration: POPOVER_OUT_MS };
  }
  const to = kind === 'drawer-left' ? '-100%' : '100%';
  const panelAnim = moves
    ? panel.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${to})` }], {
        duration: DRAWER_OUT_MS,
        easing: drawerEase(),
        fill: 'forwards',
      })
    : panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: OVERLAY_OUT_MS, easing: 'ease', fill: 'forwards' });
  const backdropAnim = backdropAnimation(ghost, backdropOf(ghost), 'out', BACKDROP_FADE_MS, 'forwards');
  return {
    anims: [panelAnim, backdropAnim],
    duration: Math.max(moves ? DRAWER_OUT_MS : OVERLAY_OUT_MS, BACKDROP_FADE_MS),
  };
}

/** The ghost must already be in the document: its backdrop colour is read from the live copy. */
function playOverlayGhost(ghost: HTMLElement, kind: OverlayMotionKind) {
  setGhostAttributes(ghost);
  const { anims, duration } = playOverlayExit(ghost, kind);
  removeWhenDone(ghost, anims, duration + 100);
}

/** Called when a node leaves: put a ghost copy where it was and play its exit. */
function exitOverlay(node: HTMLElement, kind: OverlayMotionKind) {
  // A popover closed from the keyboard goes at once, without a ghost.
  if (kind === 'popover' && lastInputWasKeyboard()) return;
  // Read now, while React still holds the node in place.
  const parent: Node | null = node.parentNode;
  const next = node.nextSibling;
  const ghost = cloneForGhost(node);
  queueMicrotask(() => {
    // Attached again (React kept or moved the node): no ghost needed.
    if (node.isConnected) return;
    // The whole region left the document: nothing to show.
    if (!parent || !parent.isConnected) return;
    if (next && next.parentNode === parent) parent.insertBefore(ghost, next);
    else parent.appendChild(ghost);
    playOverlayGhost(ghost, kind);
  });
}

function assignRef<T>(ref: React.Ref<T> | undefined, node: T | null) {
  if (typeof ref === 'function') ref(node);
  else if (ref) (ref as React.MutableRefObject<T | null>).current = node;
}

/**
 * Enter and exit motion for a custom overlay (drawer, popover, a hand-made dialog). Use it as the
 * `ref` of the overlay root and mark the parts: `data-overlay-panel` (the moving part, else the root)
 * and `data-overlay-backdrop` (the fading backdrop, else the root's background colour).
 *
 * ```tsx
 * const motionRef = useOverlayMotion('drawer-right', overlayRef);
 * <div ref={motionRef} className="fixed inset-0 …">
 *   <div data-overlay-backdrop className="absolute inset-0 bg-black/40" onClick={close} />
 *   <aside data-overlay-panel className="absolute right-0 …">…</aside>
 * </div>
 * ```
 *
 * On unmount the caller's exit is kept: a ghost copy of the node is put back where it was and plays
 * the exit, then it is removed (no ghost for a keyboard-closed popover).
 *
 * Constraints:
 * - The panel must not rely on its own CSS `transform` (a running animation overrides it while it
 *   plays): move it with the wrapper or with `translate` / `margin` instead.
 * - Do not reuse one overlay node for different content; give a different content a `key`.
 * - Keep the returned callback stable: it is read only at attach time, and `ref` is read at attach
 *   time too, so swapping the `ref` object later has no effect until the node re-mounts.
 *
 * Kinds: `dialog` (node fades 200 ms, panel scale .96 → 1, same as Dialog); `drawer-right` /
 * `drawer-left` (panel slides 340 ms in, 260 ms out, `--ease-drawer`); `popover` (scale .97 → 1,
 * 180 ms in, 120 ms out). Reduced motion keeps the fades only. `kind` defaults to `dialog`.
 */
export function useOverlayMotion<T extends HTMLElement = HTMLDivElement>(
  kind: OverlayMotionKind = 'dialog',
  ref?: React.Ref<T>,
): (node: T | null) => void {
  // Latest values in refs keep the returned callback stable: a new identity would make React detach
  // and re-attach it on every render, which replays the enter and the exit each time.
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const outerRef = useRef(ref);
  outerRef.current = ref;
  const nodeRef = useRef<T | null>(null);

  return useCallback((node: T | null) => {
    const previous = nodeRef.current;
    nodeRef.current = node;
    assignRef(outerRef.current, node);
    if (node === previous) return;
    if (previous) exitOverlay(previous, kindRef.current);
    if (node) playOverlayEnter(node, kindRef.current);
  }, []);
}

// ─── Context ──────────────────────────────────────────────────────────────────
interface DialogContextValue {
  /** Programmatic close: never asks, even for a dirty dialog. */
  onOpenChange: (open: boolean) => void;
  /** User close (Escape, backdrop, X): asks first when the dialog is `dirty`. */
  requestClose: () => void;
  titleId: string;
  descriptionId: string;
  setHasTitle: (has: boolean) => void;
  setHasDescription: (has: boolean) => void;
}

const noop = () => {};

const DialogContext = createContext<DialogContextValue>({
  onOpenChange: noop,
  requestClose: noop,
  titleId: '',
  descriptionId: '',
  setHasTitle: noop,
  setHasDescription: noop,
});

/** Access the enclosing dialog, e.g. a footer button: `const { close } = useDialogContext()`. */
export function useDialogContext() {
  const { onOpenChange } = useContext(DialogContext);
  return useMemo(() => ({ onOpenChange, close: () => onOpenChange(false) }), [onOpenChange]);
}

// ─── Dialog ───────────────────────────────────────────────────────────────────
export interface DialogProps extends React.HTMLAttributes<HTMLDivElement> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  size?: DialogSize;
  /** Click on the backdrop closes the dialog (default `true`). */
  closeOnOverlay?: boolean;
  /** Escape closes the dialog (default `true`). The topmost dialog always swallows Escape. */
  closeOnEscape?: boolean;
  /**
   * The user has typed something. Escape, a backdrop click and the X then ask
   * "Bỏ thông tin đang nhập?" before closing. Default `false`.
   */
  dirty?: boolean;
}

function DialogRoot(
  {
    open,
    onOpenChange,
    size = 'md',
    closeOnOverlay = true,
    closeOnEscape = true,
    dirty = false,
    className,
    style,
    children,
    ...rest
  }: DialogProps,
  ref: React.ForwardedRef<HTMLDivElement>,
): React.ReactElement | null {
  const id = useId();
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;

  const panelRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [hasTitle, setHasTitle] = useState(false);
  const [hasDescription, setHasDescription] = useState(false);
  // Set while the "discard unsaved input?" question is shown (only for a dirty dialog).
  const [confirming, setConfirming] = useState(false);
  // Stays true for the exit animation after `open` turns false.
  const present = usePresence(open, PANEL_OUT_MS);

  // Latest-value refs so the keydown listener (registered once per open) never goes stale.
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const closeOnEscapeRef = useRef(closeOnEscape);
  closeOnEscapeRef.current = closeOnEscape;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const requestClose = useCallback(() => {
    if (dirtyRef.current) setConfirming(true);
    else onOpenChangeRef.current(false);
  }, []);

  // Element to restore focus to. Captured during the render that opens the dialog, i.e. before
  // a child with `autoFocus` steals focus in the commit phase. `wasOpenRef` is synced in a layout
  // effect so re-renders triggered by children (e.g. DialogTitle registering) do not re-capture.
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  // Guarded for server render (renderToString has no document).
  if (open && !wasOpenRef.current && typeof document !== 'undefined') {
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
  }
  useIsoLayoutEffect(() => {
    wasOpenRef.current = open;
  }, [open]);

  // Enter and exit motion, driven by `open`. Runs on mount too, so the first open animates.
  useIsoLayoutEffect(() => {
    const overlay = overlayRef.current;
    const panel = panelRef.current;
    if (!overlay || !panel) return;
    if (open) playEnter(overlay, panel);
    else playExit(overlay, panel);
  }, [open]);

  // The caller may unmount this dialog at once on close (`{show && <XDialog />}`), which would skip
  // the exit. This cleanup runs while the overlay is still in the DOM: it copies the overlay and, when
  // the dialog was open, plays the exit on that copy after the unmount.
  const openRef = useRef(open);
  openRef.current = open;
  const aliveRef = useRef(false);
  useIsoLayoutEffect(() => {
    // StrictMode runs mount → unmount → mount at once; the flag tells that apart from a real unmount.
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      const overlay = overlayRef.current;
      if (!overlay || !overlay.isConnected || !openRef.current) return;
      const ghost = cloneForGhost(overlay);
      queueMicrotask(() => {
        if (aliveRef.current) return;
        playGhostExit(ghost);
      });
    };
  }, []);

  // A closed dialog has no question open.
  useEffect(() => {
    if (!open) setConfirming(false);
  }, [open]);

  const setPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
    },
    [ref],
  );

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;

    pushDialog(id);

    // Initial focus: keep a child React already auto-focused, else [autofocus]/[data-autofocus],
    // else the first field, else the panel itself.
    const active = document.activeElement;
    if (!(active instanceof HTMLElement && panel.contains(active))) {
      const target =
        panel.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ??
        panel.querySelector<HTMLElement>(FIRST_FIELD_SELECTOR) ??
        panel;
      target.focus({ preventScroll: true });
    }

    // Keys are handled only when they originate inside this panel (or from <body> when nothing is
    // focused). Keys coming from other overlays stacked above (e.g. a portaled menu, a legacy
    // ConfirmDialog) are left to those overlays.
    const originatesHere = (target: EventTarget | null) =>
      target === document.body ||
      target === document.documentElement ||
      (target instanceof Node && panel.contains(target));

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopDialog(id) || !originatesHere(e.target)) return;

      if (e.key === 'Escape') {
        e.stopPropagation();
        if (closeOnEscapeRef.current) {
          e.preventDefault();
          requestClose();
        }
        return;
      }

      if (e.key === 'Tab') {
        const focusable = getFocusable(panel);
        if (focusable.length === 0) {
          e.preventDefault();
          panel.focus({ preventScroll: true });
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement as HTMLElement | null;
        const inside = !!current && panel.contains(current);
        if (e.shiftKey) {
          if (!inside || current === first || current === panel) {
            e.preventDefault();
            last.focus();
          }
        } else if (!inside || current === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      popDialog(id);

      // Restore focus only when it was lost (body) or is still inside the (now detached) panel —
      // never steal focus the user has deliberately moved elsewhere.
      const toRestore = restoreFocusRef.current;
      const activeNow = document.activeElement;
      if (
        toRestore &&
        toRestore.isConnected &&
        typeof toRestore.focus === 'function' &&
        (!activeNow || activeNow === document.body || panel.contains(activeNow))
      ) {
        toRestore.focus({ preventScroll: true });
      }
    };
  }, [open, id, requestClose]);

  const context = useMemo<DialogContextValue>(
    () => ({ onOpenChange, requestClose, titleId, descriptionId, setHasTitle, setHasDescription }),
    [onOpenChange, requestClose, titleId, descriptionId, setHasTitle, setHasDescription],
  );

  // Track where the press started so a drag that begins inside the panel and ends on the
  // backdrop (e.g. selecting text) does not close the dialog.
  const pressedOnBackdrop = useRef(false);

  if (!present) return null;

  return (
    <>
      {portal(
        <div
          ref={overlayRef}
          data-dialog-overlay=""
          data-state={open ? 'open' : 'closed'}
          className={cn(
            'fixed inset-0 z-[9999] flex items-center justify-center bg-[rgb(0_0_0/0.55)] p-4',
            // Light theme overlay (dark is the default, see index.css).
            "[html[data-theme='light']_&]:bg-[rgb(15_31_61/0.35)]",
            !open && 'pointer-events-none',
          )}
          onMouseDown={(e) => {
            pressedOnBackdrop.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            const onBackdrop = e.target === e.currentTarget && pressedOnBackdrop.current;
            pressedOnBackdrop.current = false;
            if (onBackdrop && closeOnOverlay) requestClose();
          }}
        >
          <div
            ref={setPanelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={hasTitle ? titleId : undefined}
            aria-describedby={hasDescription ? descriptionId : undefined}
            data-state={open ? 'open' : 'closed'}
            tabIndex={-1}
            className={cn(
              'relative flex max-h-[90vh] w-[calc(100%_-_2rem)] flex-col rounded-2xl border border-border bg-popover text-foreground shadow-2xl outline-none',
              SIZE_CLASSES[size],
              className,
            )}
            style={style}
            {...rest}
          >
            <DialogContext.Provider value={context}>{children}</DialogContext.Provider>
          </div>
        </div>,
      )}
      {/* Nested question for a dirty dialog. Rendered beside the portal so the two trees stay apart. */}
      <Dialog open={open && confirming} onOpenChange={setConfirming} size="sm">
        <DialogHeader>
          <div className="min-w-0">
            <DialogTitle>{tr('Bỏ thông tin đang nhập?')}</DialogTitle>
          </div>
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" autoFocus onClick={() => setConfirming(false)}>
            {tr('Ở lại')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              setConfirming(false);
              onOpenChange(false);
            }}
          >
            {tr('Bỏ')}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

export const Dialog = forwardRef<HTMLDivElement, DialogProps>(DialogRoot);
Dialog.displayName = 'Dialog';

// ─── Sub-components ───────────────────────────────────────────────────────────
export const DialogHeader = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  function DialogHeader({ className, ...rest }, ref) {
    return (
      <div
        ref={ref}
        className={cn('flex items-start justify-between gap-4 pt-6 pr-5 pl-7 pb-0', className)}
        {...rest}
      />
    );
  },
);
DialogHeader.displayName = 'DialogHeader';

export const DialogTitle = forwardRef<HTMLHeadingElement, React.HTMLAttributes<HTMLHeadingElement>>(
  function DialogTitle({ className, ...rest }, ref) {
    const { titleId, setHasTitle } = useContext(DialogContext);
    useIsoLayoutEffect(() => {
      setHasTitle(true);
      return () => setHasTitle(false);
    }, [setHasTitle]);
    return (
      <h2
        ref={ref}
        id={titleId || undefined}
        className={cn('text-lg font-semibold leading-6 text-foreground', className)}
        {...rest}
      />
    );
  },
);
DialogTitle.displayName = 'DialogTitle';

export const DialogDescription = forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(function DialogDescription({ className, ...rest }, ref) {
  const { descriptionId, setHasDescription } = useContext(DialogContext);
  useIsoLayoutEffect(() => {
    setHasDescription(true);
    return () => setHasDescription(false);
  }, [setHasDescription]);
  return (
    <p
      ref={ref}
      id={descriptionId || undefined}
      className={cn('mt-1 text-sm text-muted-foreground', className)}
      {...rest}
    />
  );
});
DialogDescription.displayName = 'DialogDescription';

/**
 * Scrolling body of the panel: a flex column with 1.375rem between children. A `space-y-*` class
 * passed in `className` replaces that gap, so the spacing is not doubled (margin plus gap).
 */
export const DialogBody = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  function DialogBody({ className, ...rest }, ref) {
    const hasSpaceY = /(^|\s)space-y-/.test(className ?? '');
    return (
      <div
        ref={ref}
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-y-auto pt-6 px-7 pb-7',
          !hasSpaceY && 'gap-[1.375rem]',
          className,
        )}
        {...rest}
      />
    );
  },
);
DialogBody.displayName = 'DialogBody';

export const DialogFooter = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  function DialogFooter({ className, ...rest }, ref) {
    return (
      <div
        ref={ref}
        className={cn(
          'flex flex-wrap items-center justify-end gap-3 border-t border-border py-[1.125rem] px-7',
          className,
        )}
        {...rest}
      />
    );
  },
);
DialogFooter.displayName = 'DialogFooter';

/**
 * Icon button that closes the enclosing dialog. Place it as the last child of `DialogHeader`
 * (pushed to the right by `justify-between`) or anywhere in the panel with
 * `className="absolute right-3 top-3"`. Asks first when the dialog is `dirty`.
 */
export const DialogClose = forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(
  function DialogClose({ className, onClick, children, ...rest }, ref) {
    const { requestClose } = useContext(DialogContext);
    return (
      <button
        ref={ref}
        type="button"
        aria-label={tr('Đóng')}
        className={cn(
          'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-subtle-foreground press-sm hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          className,
        )}
        onClick={(e) => {
          onClick?.(e);
          if (!e.defaultPrevented) requestClose();
        }}
        {...rest}
      >
        {children ?? <CloseIcon className="w-4 h-4" />}
      </button>
    );
  },
);
DialogClose.displayName = 'DialogClose';
