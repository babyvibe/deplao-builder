/**
 * Writing text to the clipboard from a click (menus, copy buttons).
 *
 * The Clipboard API can refuse (window not focused, permission). Callers used to swallow that, so a failed copy looked
 * like it worked. When it refuses, the text goes through the copy command on a hidden text box instead; only when both
 * fail does the promise reject.
 */

/** Copies `text` with the old copy command on a hidden text box; false when the browser refused. */
function copyWithCommand(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.setAttribute('aria-hidden', 'true');
  // Invisible but focusable: the copy command needs a real selection
  box.style.position = 'fixed';
  box.style.top = '0';
  box.style.left = '0';
  box.style.opacity = '0';
  box.style.pointerEvents = 'none';
  const previous = document.activeElement as HTMLElement | null;
  document.body.appendChild(box);
  let ok = false;
  try {
    box.select();
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    box.remove();
    previous?.focus?.({ preventScroll: true });
  }
  return ok;
}

/** Puts `text` on the clipboard; rejects with the Clipboard API's error when no way worked. */
export async function writeClipboardText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    if (copyWithCommand(text)) return;
    throw err instanceof Error ? err : new Error(String(err));
  }
}
