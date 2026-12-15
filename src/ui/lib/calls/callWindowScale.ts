/**
 * Root font size of the call window: the same setting as the main window (Settings → Appearance → font size, or automatic by
 * screen size). Read from the same localStorage keys as store/app/appStore.ts, without loading the app store.
 */
import { FONT_SCALE_MAX, FONT_SCALE_MIN, rootFontPxFor, snapFontScale } from '../app/uiScale';

const FONT_SCALE_KEY = 'app_fontSizeScale';
const FONT_AUTO_KEY = 'app_fontSizeAuto';

export function callWindowRootFontPx(): number {
    let scale = 1;
    let auto = true;
    try {
        const stored = localStorage.getItem(FONT_SCALE_KEY);
        const parsed = stored !== null ? Number(stored) : NaN;
        if (parsed >= FONT_SCALE_MIN && parsed <= FONT_SCALE_MAX) scale = snapFontScale(parsed);
        const autoStored = localStorage.getItem(FONT_AUTO_KEY);
        auto = autoStored !== null ? autoStored === '1' : stored === null;
    } catch { /* storage unavailable: defaults */ }
    return rootFontPxFor({ auto, scale, screenWidth: window.screen.width, screenHeight: window.screen.height });
}
