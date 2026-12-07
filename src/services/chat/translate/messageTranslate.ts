/**
 * Message translation (Cài đặt → Hội thoại → Dịch tin nhắn) through the free Google Translate endpoint
 * (translate_a/t, client=gtx: no key, source language detected by Google).
 *
 * That endpoint answers 429 when one machine asks too often (one request per message under auto-translate was enough
 * to get blocked), so requests are few and paced:
 *  - texts asked within BATCH_WINDOW_MS (a screen of messages under auto-translate) share ONE request, up to
 *    BATCH_MAX_ITEMS texts / BATCH_MAX_CHARS characters; one request at a time, at least MIN_GAP_MS apart;
 *    "Dịch" from the message menu (`urgent`) goes first;
 *  - after a 429 every request fails at once with `rate_limited` + `retryAt` for a cool-down (1 min, doubling up to
 *    10 min, back to 1 min after a success) instead of hammering Google while it blocks;
 *  - cache by (text, language); the same text in flight is asked once; texts over MAX_TRANSLATE_CHARS are cut.
 * Each text is one `q` of a form body, HTML-escaped: the endpoint reads its input as HTML (a literal "&amp;" would come
 * back as "&") and answers plain text, one [translation, detected language] per `q`, in order.
 * The renderer calls it through chat:translate (electron/ipc/chat/chatIpc.ts), which passes Electron's net.fetch so the
 * system proxy applies.
 */
import Logger from '../../../utils/Logger';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/t?client=gtx';
export const MAX_TRANSLATE_CHARS = 5000;
export const BATCH_MAX_ITEMS = 20;
const BATCH_MAX_CHARS = 4500;
export const BATCH_WINDOW_MS = 150;
export const MIN_GAP_MS = 500;
export const COOLDOWN_FIRST_MS = 60_000;
const COOLDOWN_MAX_MS = 10 * 60_000;
const CACHE_LIMIT = 500;
const TIMEOUT_MS = 15_000;

export interface TranslateResult {
  /** The translation ('' when `same`). */
  text: string;
  /** Language Google detected ("en", "zh-CN"…). */
  from: string;
  /** The text is already in the target language. */
  same: boolean;
}

export type TranslateErrorCode = 'invalid' | 'rate_limited' | 'network' | 'bad_response';

export class TranslateError extends Error {
  /** `rate_limited`: when Google may be asked again (ms since epoch). */
  public readonly retryAt?: number;

  constructor(public readonly code: TranslateErrorCode, message?: string, retryAt?: number) {
    super(message || code);
    this.retryAt = retryAt;
  }
}

type Fetcher = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

const LANG_RE = /^[a-z]{2,3}(-[a-z]{2,4})?$/i;

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Google's answer to `count` texts: [["Xin chào","en"], …], one [translation, detected language] per text, in order. */
export function parseGoogleBatch(data: unknown, count: number): Array<{ text: string; from: string }> | null {
  if (count === 1 && typeof data === 'string') return [{ text: data, from: '' }];
  if (!Array.isArray(data)) return null;
  // A single text may come back flat: ["Xin chào","en"]
  if (count === 1 && data.length === 2 && typeof data[0] === 'string' && typeof data[1] === 'string') {
    return [{ text: data[0], from: data[1] }];
  }
  if (data.length !== count) return null;
  const out: Array<{ text: string; from: string }> = [];
  for (const item of data) {
    if (typeof item === 'string') out.push({ text: item, from: '' });
    else if (Array.isArray(item) && typeof item[0] === 'string') out.push({ text: item[0], from: typeof item[1] === 'string' ? item[1] : '' });
    else return null;
  }
  return out;
}

/** "en" and "en-US" are the same language; "zh-CN" and "zh-TW" are not (two scripts). */
export function sameLanguage(a: string, b: string): boolean {
  const x = String(a || '').toLowerCase();
  const y = String(b || '').toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const [bx, rx] = x.split('-');
  const [by, ry] = y.split('-');
  return bx === by && (!rx || !ry);
}

interface Job {
  text: string;
  to: string;
  fetcher: Fetcher;
  resolve: (result: TranslateResult) => void;
  reject: (error: unknown) => void;
}

const cache = new Map<string, TranslateResult>();
const inFlight = new Map<string, Promise<TranslateResult>>();
const queue: Job[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let pumping = false;
let lastRequestAt = 0;
let blockedUntil = 0;
let cooldownMs = 0;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const rateLimited = () => new TranslateError('rate_limited', 'Google Translate is cooling down', blockedUntil);

function remember(key: string, result: TranslateResult): void {
  cache.delete(key);
  cache.set(key, result);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
}

/** One request for `texts`: a result per text, null when Google sent back an empty translation for it. */
async function requestGoogle(texts: string[], to: string, fetcher: Fetcher): Promise<Array<TranslateResult | null>> {
  const body = new URLSearchParams();
  for (const text of texts) body.append('q', escapeHtml(text));
  let res: Awaited<ReturnType<Fetcher>>;
  try {
    res = await fetcher(`${ENDPOINT}&sl=auto&tl=${encodeURIComponent(to)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body.toString(),
      // Only the texts and the target language leave the machine: never attach
      // cookies or auth data that the Electron session may hold for Google.
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err: any) {
    throw new TranslateError('network', String(err?.message || err));
  }
  if (res.status === 429) throw new TranslateError('rate_limited', 'HTTP 429');
  if (!res.ok) throw new TranslateError(res.status >= 500 ? 'network' : 'bad_response', `HTTP ${res.status}`);
  const parsed = parseGoogleBatch(await res.json().catch(() => null), texts.length);
  if (!parsed) throw new TranslateError('bad_response', 'unexpected answer');
  return parsed.map(({ text, from }) => {
    const same = sameLanguage(from, to);
    if (!same && !text.trim()) return null;
    return { text: same ? '' : text, from, same };
  });
}

/** The next request: the first waiting text plus the following ones for the same language, within the limits. */
function takeBatch(): Job[] {
  const head = queue[0];
  const batch: Job[] = [];
  let chars = 0;
  for (let i = 0; i < queue.length && batch.length < BATCH_MAX_ITEMS;) {
    const job = queue[i];
    if (job.to !== head.to || job.fetcher !== head.fetcher) {
      i++;
      continue;
    }
    const size = escapeHtml(job.text).length;
    if (batch.length && chars + size > BATCH_MAX_CHARS) break;
    batch.push(job);
    chars += size;
    queue.splice(i, 1);
  }
  return batch;
}

/** Sends the waiting texts, one request at a time, until none is left (or Google blocks). */
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      if (Date.now() < blockedUntil) {
        const err = rateLimited();
        for (const job of queue.splice(0)) job.reject(err);
        break;
      }
      const wait = lastRequestAt + MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      if (!queue.length) break;
      const batch = takeBatch();
      lastRequestAt = Date.now();
      try {
        const results = await requestGoogle(batch.map(job => job.text), batch[0].to, batch[0].fetcher);
        cooldownMs = 0;
        batch.forEach((job, i) => {
          const result = results[i];
          if (result) job.resolve(result);
          else job.reject(new TranslateError('bad_response', 'empty translation'));
        });
      } catch (err) {
        if (err instanceof TranslateError && err.code === 'rate_limited') {
          cooldownMs = Math.min(cooldownMs ? cooldownMs * 2 : COOLDOWN_FIRST_MS, COOLDOWN_MAX_MS);
          blockedUntil = Date.now() + cooldownMs;
          Logger.warn(`[translate] Google answered 429, pausing translation for ${Math.round(cooldownMs / 1000)} s`);
          const limited = rateLimited();
          for (const job of batch) job.reject(limited);
          continue; // the loop start fails the other waiting texts at once
        }
        Logger.warn(`[translate] request failed: ${(err as any)?.code || ''} ${(err as any)?.message || err}`);
        for (const job of batch) job.reject(err);
      }
    }
  } finally {
    pumping = false;
  }
}

function schedule(delayMs: number): void {
  if (pumping) return; // the running loop takes the new text too
  if (timer) {
    if (delayMs > 0) return;
    clearTimeout(timer); // "Dịch" from the menu: no batch window
  }
  timer = setTimeout(() => {
    timer = null;
    void pump();
  }, delayMs);
}

/**
 * Translates `text` into `to` (a Google language code). `urgent`: asked from the message menu, goes before
 * auto-translate. Throws TranslateError (`rate_limited` carries `retryAt`).
 */
export async function translateMessageText(
  text: string,
  to: string,
  opts: { fetcher?: Fetcher; urgent?: boolean } = {},
): Promise<TranslateResult> {
  const source = String(text || '').trim().slice(0, MAX_TRANSLATE_CHARS);
  const target = String(to || '').trim();
  if (!source || !LANG_RE.test(target)) throw new TranslateError('invalid');
  const key = `${target}\u0000${source}`;
  const hit = cache.get(key);
  if (hit) {
    remember(key, hit);
    return hit;
  }
  const pending = inFlight.get(key);
  if (pending) return pending;
  if (Date.now() < blockedUntil) throw rateLimited();
  const fetcher: Fetcher = opts.fetcher || ((url, init) => fetch(url, init));
  const promise = new Promise<TranslateResult>((resolve, reject) => {
    const job: Job = { text: source, to: target, fetcher, resolve, reject };
    if (opts.urgent) queue.unshift(job);
    else queue.push(job);
  })
    .then(result => {
      remember(key, result);
      return result;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  schedule(opts.urgent ? 0 : BATCH_WINDOW_MS);
  return promise;
}

/** Tests: forget translations, waiting texts and any cool-down. */
export function resetTranslator(): void {
  cache.clear();
  inFlight.clear();
  queue.splice(0);
  if (timer) clearTimeout(timer);
  timer = null;
  pumping = false;
  lastRequestAt = 0;
  blockedUntil = 0;
  cooldownMs = 0;
}
