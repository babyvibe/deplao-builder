/**
 * App font (Cài đặt → Giao diện → Phông chữ): a Google Fonts family with Vietnamese letters, or a font installed on this
 * machine. The family goes in front of the system stack through --app-font-family (index.css body, tailwind font-sans, the
 * Telegram text stack COLOR_EMOJI_TEXT_FONT), so letters the font lacks, or a font that cannot load, fall back to the
 * system font.
 *
 * Google's CSS is fetched and put in a <style>: the app CSP (electron/app/rendererCsp.ts) allows https fetches and https
 * fonts but not https style sheets. Only its @font-face rules that load from fonts.gstatic.com are kept. The last CSS is kept
 * in localStorage, so a start without network still finds the font files in the browser cache.
 */

/** Same stack as the default --app-font-family in index.css. */
export const DEFAULT_FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

/** Google Fonts families that have Vietnamese letters (css2 API returns a "vietnamese" subset for each). */
export const APP_FONT_CHOICES = [
  'Be Vietnam Pro', 'Inter', 'Roboto', 'Open Sans', 'Noto Sans', 'Nunito', 'Mulish', 'Montserrat', 'Lexend', 'Quicksand',
  'Source Sans 3', 'Work Sans', 'Plus Jakarta Sans', 'Manrope', 'IBM Plex Sans', 'Fira Sans', 'Arimo',
  'Lora', 'Merriweather', 'Noto Serif',
] as const;

export type AppFontStatus =
  | 'default' // system font
  | 'ready' // the font is loaded
  | 'local' // not a Google font, installed on this machine
  | 'missing' // neither a Google font nor installed: the system font shows
  | 'offline'; // Google could not be reached and nothing was cached: the system font shows

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,47}$/;

/**
 * A font name that is safe in CSS and in a URL, '' otherwise. Emoji / symbol fonts are refused: first in the stack they
 * also draw digits, "#" and spaces (keycap emoji), which broke text on macOS.
 */
export function normalizeFontName(name: unknown): string {
  const n = String(name ?? '').replace(/["'`]/g, '').replace(/\s+/g, ' ').trim();
  if (!NAME_RE.test(n) || /emoji|symbol/i.test(n)) return '';
  return n;
}

/** Value of --app-font-family for a font name ('' = the system stack). */
export function appFontStack(name: string): string {
  const n = normalizeFontName(name);
  return n ? `"${n}", ${DEFAULT_FONT_STACK}` : DEFAULT_FONT_STACK;
}

export function googleFontCssUrl(name: string, weights = true): string {
  const family = encodeURIComponent(name).replace(/%20/g, '+');
  return `https://fonts.googleapis.com/css2?family=${family}${weights ? ':wght@400;500;600;700' : ''}&display=swap`;
}

/** The @font-face rules of Google's answer whose files all come from fonts.gstatic.com; nothing else reaches the page. */
export function fontFaceRules(css: string): string {
  const blocks: string[] = String(css || '').match(/@font-face\s*\{[^{}]*\}/g) || [];
  return blocks.filter(block => {
    const urls = [...block.matchAll(/url\(([^)]*)\)/g)].map(m => m[1].trim().replace(/^["']|["']$/g, ''));
    return urls.length > 0 && urls.every(u => u.startsWith('https://fonts.gstatic.com/'));
  }).join('\n');
}

type CssResult = { kind: 'css'; css: string } | { kind: 'not_found' } | { kind: 'offline' };

/** Google's CSS for the family: with the four weights the app uses, then without (a family with one weight refuses the list). */
export async function fetchGoogleFontCss(name: string, fetcher: typeof fetch = fetch): Promise<CssResult> {
  for (const weights of [true, false]) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetcher(googleFontCssUrl(name, weights), { signal: ctrl.signal });
      if (res.ok) {
        const css = fontFaceRules(await res.text());
        return css ? { kind: 'css', css } : { kind: 'not_found' };
      }
      if (res.status !== 400) return { kind: 'offline' }; // Google trouble: same as no network
    } catch {
      return { kind: 'offline' };
    } finally {
      clearTimeout(timer);
    }
  }
  return { kind: 'not_found' }; // 400 both ways: not a Google Fonts family
}

/** Whether a font with this name is installed: text measured with it differs from the generic fallback. */
export function isFontInstalled(name: string): boolean {
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return false;
    const sample = 'mmmmmmmmmmlli WQ Đức Hạnh 0123';
    return ['monospace', 'serif'].some(generic => {
      ctx.font = `72px ${generic}`; // canvas probe size, not a layout size
      const base = ctx.measureText(sample).width;
      ctx.font = `72px "${name}", ${generic}`; // canvas probe size, not a layout size
      return ctx.measureText(sample).width !== base;
    });
  } catch {
    return false;
  }
}

const STYLE_ID = 'app-font-face';
const CSS_CACHE_KEY = 'app_fontFamily_css';

function setFontFaceStyle(css: string): void {
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!css) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_ID;
    document.head.appendChild(el);
  }
  if (el.textContent !== css) el.textContent = css;
}

function cachedCss(name: string): string {
  try {
    const c = JSON.parse(localStorage.getItem(CSS_CACHE_KEY) || 'null');
    return c && c.name === name && typeof c.css === 'string' ? fontFaceRules(c.css) : '';
  } catch {
    return '';
  }
}

function cacheCss(name: string, css: string): void {
  try { localStorage.setItem(CSS_CACHE_KEY, JSON.stringify({ name, css })); } catch { /* storage full: next start fetches again */ }
}

/** Whether the font files could be loaded (false without network when the browser cache has no copy). */
async function facesLoad(name: string): Promise<boolean> {
  const fonts = (document as any).fonts;
  if (!fonts?.load) return true;
  try {
    const faces = await fonts.load(`16px "${name}"`, 'Aa Đđ'); // px-ok: font load request, not a layout size
    return Array.isArray(faces) ? faces.length > 0 : true;
  } catch {
    return false;
  }
}

let current: { name: string; promise: Promise<AppFontStatus> } | null = null;

/**
 * Puts the font in use for the whole window and loads it. The same name again shares the load in progress (App applies the
 * stored font, the settings page asks for its status). `retry` loads again after a failure.
 */
export function applyAppFont(name: string, opts: { retry?: boolean } = {}): Promise<AppFontStatus> {
  const n = normalizeFontName(name);
  if (current && current.name === n && !opts.retry) return current.promise;
  const root = document.documentElement;
  if (!n) {
    root.style.removeProperty('--app-font-family');
    setFontFaceStyle('');
    current = { name: '', promise: Promise.resolve('default') };
    return current.promise;
  }
  root.style.setProperty('--app-font-family', appFontStack(n));
  const cached = cachedCss(n);
  setFontFaceStyle(cached);
  const promise = (async (): Promise<AppFontStatus> => {
    const res = await fetchGoogleFontCss(n);
    if (current?.name !== n) return 'default'; // another font was chosen meanwhile: this answer is not shown
    if (res.kind === 'css') {
      setFontFaceStyle(res.css);
      cacheCss(n, res.css);
      return (await facesLoad(n)) ? 'ready' : 'offline';
    }
    if (res.kind === 'offline' && cached) return (await facesLoad(n)) ? 'ready' : 'offline';
    if (isFontInstalled(n)) return 'local';
    return res.kind === 'offline' ? 'offline' : 'missing';
  })();
  current = { name: n, promise };
  return promise;
}
