/**
 * In-app Google Maps picker: a small window with the regular Google Maps page (no API key, no fee) and a bar on top.
 * The shop searches or clicks the right spot, then "Dùng vị trí này"; the coordinates are read from what the page shows:
 * - the pin of a search result or an opened place: the page URL (`!3d<lat>!4d<lng>`, read by pointFromMapsUrl);
 * - a click on an empty spot: Google keeps the URL and shows a bottom card whose coordinates button is labelled
 *   "21.013478, 105.806987" (probe 12-13). Any visible button labelled with coordinates is read.
 * Not an official API: when Google changes the page, pasting a link or coordinates still works.
 *
 * The map runs in a session of its own (no Node, sandbox, every permission refused except writing the clipboard), with a
 * plain Chrome user agent. It stays on Google Maps: sign-in pages are refused, other links open in the OS browser.
 * The bar is a local data: page; its buttons navigate to https://deplao-maps.invalid/<action>, caught by will-navigate.
 */
import { BrowserWindow, WebContentsView, session as electronSession, shell, type Session } from 'electron';
import Logger from '../../../src/utils/Logger';
import { tr } from '../../../src/shared/i18n';
import {
  formatPoint, googleMapsPointUrl, googleMapsSearchUrl, isMapsUrl, isValidPoint, parseCoordinateText, placeNameFromMapsUrl,
  pointFromMapsUrl, roundPoint, samePoint, type GeoPoint,
} from '../../../src/shared/maps/googleMapsLink';

const MAP_PARTITION = 'persist:deplao-google-maps';
const ACTION_HOST = 'deplao-maps.invalid';
/** Bar height in DIP at the default font size (16 px root); scaled with the app font size. */
const BAR_HEIGHT = 64;
const PROBE_INTERVAL_MS = 600;
/** executeJavaScript can stay pending while the page navigates: a probe never waits longer than this. */
const PROBE_TIMEOUT_MS = 1500;
const PICKER_TIMEOUT_MS = 30 * 60 * 1000;

export interface MapsPickerOptions {
  parent?: BrowserWindow | null;
  /** Address to search first (when there is no point yet). */
  query?: string;
  /** Point to show first. */
  point?: GeoPoint | null;
  /** Map link to open first (a link whose coordinates could not be read: the page resolves the place). */
  url?: string | null;
  /** Window title, already translated. */
  title?: string;
  /** Google Maps language (`hl`), e.g. "vi", "en", "zh-CN". */
  lang?: string;
  /** App font scale (root font size / 16). */
  uiScale?: number;
  theme?: 'light' | 'dark';
}

export interface MapsPickerResult {
  point: GeoPoint;
  name?: string;
}

type Selection = { point: GeoPoint; source: 'pin' | 'click'; name?: string };

/** Labels of visible buttons that read as coordinates (the bottom card of a click on the map). */
const PROBE_SCRIPT = `(() => {
  const re = /^\\s*-?\\d{1,3}\\.\\d{3,}\\s*,\\s*-?\\d{1,3}\\.\\d{3,}\\s*$/;
  const out = [];
  for (const el of document.querySelectorAll('button[aria-label], [role="button"][aria-label]')) {
    const label = el.getAttribute('aria-label') || '';
    if (re.test(label) && el.getClientRects().length) out.push(label);
    if (out.length >= 4) break;
  }
  return out;
})()`;

let active: { win: BrowserWindow; finish: (result: MapsPickerResult | null) => void } | null = null;
let sessionReady: Session | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}

function chromeUserAgent(): string {
  const platform = process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
}

function mapSession(): Session {
  if (sessionReady) return sessionReady;
  const ses = electronSession.fromPartition(MAP_PARTITION);
  ses.setUserAgent(chromeUserAgent());
  // Geolocation, notifications, camera…: refused. Writing the clipboard stays (Google's "copy coordinates").
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  sessionReady = ses;
  return ses;
}

function isGoogleHost(host: string): boolean {
  return /(^|\.)google\.(com|com\.[a-z]{2}|co\.[a-z]{2}|[a-z]{2})$/i.test(host)
    || /^(maps\.app\.)?goo\.gl$/i.test(host) || host === 'g.page' || host === 'share.google';
}

/** Pages the map view may show: Google (maps, consent, search redirects), never the sign-in pages. */
function mapViewAllows(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (host === 'accounts.google.com' || host.startsWith('accounts.')) return false;
    return isGoogleHost(host);
  } catch {
    return false;
  }
}

function openOutside(rawUrl: string): void {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
    if (url.hostname.toLowerCase().startsWith('accounts.')) return;
    void shell.openExternal(url.href).catch(() => {});
  } catch { /* not a URL */ }
}

function startUrl(opts: MapsPickerOptions): string {
  const lang = opts.lang && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(opts.lang) ? opts.lang : undefined;
  if (opts.url) {
    try {
      const url = new URL(opts.url);
      if (url.protocol === 'https:' && isMapsUrl(url)) return url.href;
    } catch { /* fall through */ }
  }
  if (opts.point && isValidPoint(opts.point)) return googleMapsPointUrl(opts.point, lang);
  const query = String(opts.query || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return googleMapsSearchUrl(query || 'Việt Nam', lang);
}

function barHtml(theme: 'light' | 'dark', scale: number): string {
  const dark = theme === 'dark';
  const texts = {
    title: tr('Chọn vị trí trên bản đồ'),
    cancel: tr('Huỷ'),
    use: tr('Dùng vị trí này'),
    retry: tr('Tải lại'),
  };
  const colors = dark
    ? { bg: '#16181d', fg: '#e8eaed', muted: '#9aa0a6', border: '#2a2d34', ghost: '#2a2d34', ghostFg: '#e8eaed' }
    : { bg: '#ffffff', fg: '#1f2329', muted: '#5f6670', border: '#e3e6ea', ghost: '#f1f3f5', ghostFg: '#1f2329' };
  // The bar is not part of the renderer: sizes follow the app font scale through the root font size.
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html{font-size:${(16 * scale).toFixed(2)}px}
*{box-sizing:border-box}
body{margin:0;height:100vh;display:flex;align-items:center;gap:1rem;padding:0 1.25rem;font:0.875rem/1.35 "Segoe UI",system-ui,-apple-system,sans-serif;background:${colors.bg};color:${colors.fg};border-bottom:1px solid ${colors.border};user-select:none;overflow:hidden}
.text{flex:1;min-width:0}
.title{font-weight:600;font-size:0.9375rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hint{color:${colors.muted};font-size:0.8125rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hint.ok{color:${dark ? '#7ee2a8' : '#137a3f'}}
.hint.err{color:${dark ? '#ff8a80' : '#c62828'}}
a.btn{display:inline-flex;align-items:center;justify-content:center;height:2.5rem;padding:0 1rem;border-radius:0.5rem;font-weight:600;text-decoration:none;white-space:nowrap;cursor:pointer}
a.btn:active{transform:scale(0.97)}
a.ghost{background:${colors.ghost};color:${colors.ghostFg}}
a.primary{background:#2563eb;color:#fff}
a.primary[aria-disabled="true"]{opacity:.45;pointer-events:none}
a[hidden]{display:none}
</style></head><body>
<div class="text"><div class="title" id="title"></div><div class="hint" id="hint"></div></div>
<a class="btn ghost" id="retry" href="https://${ACTION_HOST}/retry" hidden></a>
<a class="btn ghost" id="cancel" href="https://${ACTION_HOST}/cancel"></a>
<a class="btn primary" id="use" href="https://${ACTION_HOST}/use" aria-disabled="true"></a>
<script>
const T=${JSON.stringify(texts)};
document.getElementById('title').textContent=T.title;
document.getElementById('cancel').textContent=T.cancel;
document.getElementById('use').textContent=T.use;
document.getElementById('retry').textContent=T.retry;
window.__deplaoMapsState=(s)=>{
  const hint=document.getElementById('hint');
  hint.textContent=s.hint||'';
  hint.className='hint'+(s.tone?' '+s.tone:'');
  document.getElementById('use').setAttribute('aria-disabled',s.canUse?'false':'true');
  document.getElementById('retry').hidden=!s.canRetry;
};
document.addEventListener('keydown',(e)=>{
  if(e.key==='Escape'){location.href='https://${ACTION_HOST}/cancel';}
  if(e.key==='Enter'&&document.getElementById('use').getAttribute('aria-disabled')==='false'){location.href='https://${ACTION_HOST}/use';}
});
</script></body></html>`;
}

/**
 * Opens the picker and resolves with the chosen point, or null when the window is closed / cancelled.
 * One picker at a time: opening another one cancels the previous one.
 */
export function openMapsPicker(opts: MapsPickerOptions): Promise<MapsPickerResult | null> {
  if (active) active.finish(null);
  const scale = Math.min(2, Math.max(0.75, Number(opts.uiScale) || 1));
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  const barHeight = Math.round(BAR_HEIGHT * scale);
  const parent = opts.parent && !opts.parent.isDestroyed() ? opts.parent : null;

  const win = new BrowserWindow({
    width: Math.round(1000 * Math.min(scale, 1.25)),
    height: Math.round(720 * Math.min(scale, 1.25)),
    minWidth: 640,
    minHeight: 480,
    title: opts.title || tr('Chọn vị trí trên bản đồ'),
    parent: parent ?? undefined,
    // A modal sheet on macOS would cover the whole parent window: there it is only a child window.
    modal: !!parent && process.platform !== 'darwin',
    autoHideMenuBar: true,
    show: false,
    backgroundColor: theme === 'dark' ? '#16181d' : '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const mapView = new WebContentsView({
    webPreferences: { session: mapSession(), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.contentView.addChildView(mapView);

  return new Promise<MapsPickerResult | null>((resolve) => {
    let done = false;
    let selection: Selection | null = null;
    let lastUrlPoint: GeoPoint | null = null;
    let lastCardPoint: GeoPoint | null = null;
    let loadError = false;
    let probing = false;
    let lastState = '';

    const layout = () => {
      if (win.isDestroyed()) return;
      const [width, height] = win.getContentSize();
      mapView.setBounds({ x: 0, y: barHeight, width, height: Math.max(0, height - barHeight) });
    };

    const pushState = () => {
      if (win.isDestroyed()) return;
      const state = loadError
        ? { hint: tr('Không tải được Google Maps. Kiểm tra mạng rồi bấm Tải lại.'), tone: 'err', canUse: false, canRetry: true }
        : selection
          ? {
            hint: selection.source === 'pin' && selection.name
              ? tr('Ghim: {{name}} · {{point}}', { name: selection.name, point: formatPoint(selection.point) })
              : tr('Điểm đã chọn: {{point}}', { point: formatPoint(selection.point) }),
            tone: 'ok',
            canUse: true,
            canRetry: false,
          }
          : {
            hint: tr('Bấm vào đúng chỗ trên bản đồ, hoặc tìm địa chỉ ở ô tìm kiếm của Google.'),
            tone: '',
            canUse: false,
            canRetry: false,
          };
      const json = JSON.stringify(state);
      if (json === lastState) return;
      lastState = json;
      win.webContents.executeJavaScript(`window.__deplaoMapsState && window.__deplaoMapsState(${json})`).catch(() => {});
    };

    const probe = async () => {
      if (probing || done || mapView.webContents.isDestroyed()) return;
      probing = true;
      try {
        const url = mapView.webContents.getURL();
        const urlPoint = url ? pointFromMapsUrl(url) : null;
        const raw = await withTimeout<unknown>(mapView.webContents.executeJavaScript(PROBE_SCRIPT), PROBE_TIMEOUT_MS, []);
        const labels = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
        if (done) return;
        const cardPoints = labels.map((label) => parseCoordinateText(label)).filter((p): p is GeoPoint => !!p);
        // A click shows coordinates that differ from the pin in the URL; a card about the pinned place repeats it.
        const cardPoint = cardPoints.find((p) => !samePoint(p, urlPoint)) || null;

        if (cardPoint && !samePoint(cardPoint, lastCardPoint)) {
          selection = { point: cardPoint, source: 'click' };
        } else if (!cardPoint && lastCardPoint && selection?.source === 'click') {
          selection = urlPoint ? { point: urlPoint, source: 'pin', name: placeNameFromMapsUrl(url) || undefined } : null;
        }
        if (urlPoint && !samePoint(urlPoint, lastUrlPoint)) {
          selection = { point: urlPoint, source: 'pin', name: placeNameFromMapsUrl(url) || undefined };
        }
        lastUrlPoint = urlPoint;
        lastCardPoint = cardPoint;
        pushState();
      } finally {
        probing = false;
      }
    };

    const timer = setInterval(() => { void probe(); }, PROBE_INTERVAL_MS);
    const giveUp = setTimeout(() => finish(null), PICKER_TIMEOUT_MS);

    const finish = (result: MapsPickerResult | null) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(giveUp);
      if (active?.win === win) active = null;
      resolve(result);
      if (!win.isDestroyed()) win.close();
    };
    active = { win, finish };

    const onAction = (action: string) => {
      if (action === 'use' && selection) {
        const name = selection.source === 'pin' ? selection.name : undefined;
        finish({ point: roundPoint(selection.point), ...(name ? { name } : {}) });
      } else if (action === 'cancel') {
        finish(null);
      } else if (action === 'retry') {
        loadError = false;
        pushState();
        mapView.webContents.loadURL(startUrl(opts)).catch(() => {});
      }
    };

    // ── Bar ───────────────────────────────────────────────────────────────
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, rawUrl) => {
      event.preventDefault();
      try {
        const url = new URL(rawUrl);
        if (url.hostname === ACTION_HOST) onAction(url.pathname.replace(/^\/+/, ''));
      } catch { /* ignore */ }
    });
    win.webContents.on('did-finish-load', () => {
      lastState = '';
      pushState();
    });

    // ── Map ───────────────────────────────────────────────────────────────
    const maps = mapView.webContents;
    maps.setWindowOpenHandler(({ url }) => {
      if (mapViewAllows(url)) maps.loadURL(url).catch(() => {});
      else openOutside(url);
      return { action: 'deny' };
    });
    maps.on('will-navigate', (event, url) => {
      if (mapViewAllows(url)) return;
      event.preventDefault();
      openOutside(url);
    });
    maps.on('will-redirect', (event, url) => {
      if (!mapViewAllows(url)) event.preventDefault();
    });
    maps.on('did-navigate', () => { void probe(); });
    maps.on('did-navigate-in-page', () => { void probe(); });
    maps.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      // -3 = replaced by another navigation (redirect), not a failure.
      if (!isMainFrame || code === -3) return;
      Logger.warn(`[MapsPicker] Không tải được Google Maps: ${code} ${description}`);
      loadError = true;
      pushState();
    });
    maps.on('did-finish-load', () => {
      loadError = false;
      // Zoom is kept per host by Chromium: set it on every page so Google Maps follows the app font size.
      if (scale !== 1) maps.setZoomFactor(scale);
      void probe();
    });

    win.on('resize', layout);
    const reveal = () => {
      if (win.isDestroyed() || win.isVisible()) return;
      layout();
      win.show();
    };
    win.once('ready-to-show', reveal);
    // A modal window that never shows would leave the parent disabled: show it anyway after a moment.
    setTimeout(reveal, 2000);
    win.on('closed', () => {
      finish(null);
      try { if (!maps.isDestroyed()) maps.close(); } catch { /* already gone */ }
    });

    layout();
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(barHtml(theme, scale))}`).catch(() => {});
    maps.loadURL(startUrl(opts)).catch(() => {});
  });
}
