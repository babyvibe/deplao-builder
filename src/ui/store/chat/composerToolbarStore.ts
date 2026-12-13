/**
 * The user's composer toolbar layout (lib/chat/composer/composerToolbarLayout), kept on this machine like the pinned
 * integration shortcuts. `layout` null = the default layout.
 */
import { create } from 'zustand';
import {
  parseComposerToolbarLayout,
  type ComposerToolbarLayout,
} from '@/lib/chat/composer/composerToolbarLayout';

export const COMPOSER_TOOLBAR_STORAGE_KEY = 'composer_toolbar_layout';

function loadLayout(): ComposerToolbarLayout | null {
  try {
    const raw = globalThis.localStorage?.getItem(COMPOSER_TOOLBAR_STORAGE_KEY);
    return raw ? parseComposerToolbarLayout(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveLayout(layout: ComposerToolbarLayout | null): void {
  try {
    if (layout) globalThis.localStorage?.setItem(COMPOSER_TOOLBAR_STORAGE_KEY, JSON.stringify({ v: 1, ...layout }));
    else globalThis.localStorage?.removeItem(COMPOSER_TOOLBAR_STORAGE_KEY);
  } catch { /* storage full or blocked: the layout still applies until the app closes */ }
}

interface ComposerToolbarStore {
  layout: ComposerToolbarLayout | null;
  setLayout: (layout: ComposerToolbarLayout) => void;
  resetLayout: () => void;
}

export const useComposerToolbarStore = create<ComposerToolbarStore>((set) => ({
  layout: loadLayout(),
  setLayout: (layout) => {
    const next = { bar: [...layout.bar], more: [...layout.more] };
    saveLayout(next);
    set({ layout: next });
  },
  resetLayout: () => {
    saveLayout(null);
    set({ layout: null });
  },
}));
