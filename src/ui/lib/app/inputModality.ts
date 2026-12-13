/**
 * Remembers whether the last input was the keyboard or the mouse. Sets `data-input="kbd" | "mouse"` on <html>:
 * index.css turns off menu and dialog motion for keyboard-opened popups (ui-motion section 5, `[data-kit-pop]`).
 * Modifier keys pressed alone do not count as input.
 */

type InputMode = 'kbd' | 'mouse';

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

let installed = false;
let lastInput: InputMode = 'mouse';

function setInput(mode: InputMode): void {
  lastInput = mode;
  document.documentElement.dataset.input = mode;
}

/** Install the window listeners once. Capture phase, so the mode is set before any component handler runs. */
export function installInputModality(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('keydown', (event) => {
    if (MODIFIER_KEYS.has(event.key)) return;
    setInput('kbd');
  }, true);
  window.addEventListener('pointerdown', () => setInput('mouse'), true);
}

export function lastInputWasKeyboard(): boolean {
  return lastInput === 'kbd';
}
