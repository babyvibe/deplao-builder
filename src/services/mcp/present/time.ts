/**
 * time.ts: times in tool results (docs/mcp/tools.md §1).
 *
 * Every time is shown in the time zone of this machine as `2026-12-19 09:12 (+07:00)`, and every list result starts with
 * a `now:` line so the agent knows what "today" is. Raw values in the database are epoch milliseconds, but older rows of
 * `contacts.last_message_time` hold epoch seconds: `toEpochMs` normalizes both.
 */

export interface TimeFormat {
    /** Minutes EAST of UTC (+420 = +07:00). Default: the zone of this machine at that instant. Tests pass a fixed value. */
    tzOffsetMinutes?: number;
}

/** Below this an epoch value is in seconds (1e11 ms is 1973, 1e11 s is the year 5138). */
const SECONDS_LIMIT = 1e11;

const pad2 = (n: number): string => String(Math.trunc(Math.abs(n))).padStart(2, '0');

function zoneOffset(ms: number, opts?: TimeFormat): number {
    if (opts && typeof opts.tzOffsetMinutes === 'number' && Number.isFinite(opts.tzOffsetMinutes)) return opts.tzOffsetMinutes;
    return -new Date(ms).getTimezoneOffset();
}

/** Epoch milliseconds from a database value that may be seconds. 0 when it is not a usable time. */
export function toEpochMs(value: unknown): number {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n < SECONDS_LIMIT ? Math.round(n * 1000) : Math.round(n);
}

/** +07:00 */
export function formatOffset(minutesEast: number): string {
    const sign = minutesEast < 0 ? '-' : '+';
    const abs = Math.abs(Math.round(minutesEast));
    return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

interface LocalParts {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    offset: number;
}

function localParts(ms: number, opts?: TimeFormat): LocalParts {
    const offset = zoneOffset(ms, opts);
    const shifted = new Date(ms + offset * 60_000);
    return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour: shifted.getUTCHours(),
        minute: shifted.getUTCMinutes(),
        offset,
    };
}

export const UNKNOWN_TIME = 'unknown time';

/** `2026-12-19` in local time. */
export function formatLocalDate(ms: number, opts?: TimeFormat): string {
    const t = toEpochMs(ms);
    if (!t) return UNKNOWN_TIME;
    const p = localParts(t, opts);
    return `${String(p.year).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** `09:12` in local time. */
export function formatLocalClock(ms: number, opts?: TimeFormat): string {
    const t = toEpochMs(ms);
    if (!t) return '--:--';
    const p = localParts(t, opts);
    return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** `2026-12-19 09:12 (+07:00)` */
export function formatLocalTime(ms: number, opts?: TimeFormat): string {
    const t = toEpochMs(ms);
    if (!t) return UNKNOWN_TIME;
    const p = localParts(t, opts);
    return `${formatLocalDate(t, opts)} ${pad2(p.hour)}:${pad2(p.minute)} (${formatOffset(p.offset)})`;
}

/** First line of every list result. */
export function nowLine(nowMs: number, opts?: TimeFormat): string {
    return `now: ${formatLocalTime(nowMs, opts)}`;
}

const HOUR_MS = 3_600_000;
const RELATIVE = /^(\d{1,4})\s*([hdw])$/i;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_NO_ZONE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const HAS_ZONE = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** 2026-02-31 is not a date: the calendar must not roll it over to March. */
function isRealDate(y: number, mo: number, d: number): boolean {
    const probe = new Date(Date.UTC(y, mo - 1, d));
    return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

/** Local wall-clock time (in the zone of the options, or of this machine) to epoch ms. */
function localWallClockToMs(y: number, mo: number, d: number, h: number, mi: number, s: number, opts?: TimeFormat): number {
    if (opts && typeof opts.tzOffsetMinutes === 'number' && Number.isFinite(opts.tzOffsetMinutes)) {
        return Date.UTC(y, mo - 1, d, h, mi, s) - opts.tzOffsetMinutes * 60_000;
    }
    return new Date(y, mo - 1, d, h, mi, s, 0).getTime();
}

/** Start (00:00) of the local day that contains `ms`. */
export function startOfLocalDay(ms: number, opts?: TimeFormat): number {
    const p = localParts(ms, opts);
    return localWallClockToMs(p.year, p.month, p.day, 0, 0, 0, opts);
}

/** The zone as the tools print it: `2026-12-19 09:12 (+07:00)`. */
const PRINTED_ZONE = /\s*\(([+-]\d{2}:\d{2})\)$/;
const EPOCH_MS = /^\d{13}$/;

/**
 * `since` of the conversation list: `24h`, `7d`, `2w` (counted back from now), `today`, `yesterday`, an ISO date
 * (`2026-12-01` = start of that day, local time) or an ISO date-time. A time copied from a tool result works too, as
 * printed (`2026-12-19 09:12 (+07:00)`) or as its epoch milliseconds. null when the text is none of these.
 */
export function parseSince(input: string, nowMs: number, opts?: TimeFormat): number | null {
    const text = String(input ?? '').trim().replace(PRINTED_ZONE, '$1');
    if (!text) return null;
    if (EPOCH_MS.test(text)) return Number(text);
    const lower = text.toLowerCase();
    if (lower === 'today') return startOfLocalDay(nowMs, opts);
    if (lower === 'yesterday') return startOfLocalDay(startOfLocalDay(nowMs, opts) - 12 * HOUR_MS, opts);

    const rel = RELATIVE.exec(text);
    if (rel) {
        const unit = rel[2].toLowerCase() === 'h' ? HOUR_MS : rel[2].toLowerCase() === 'd' ? 24 * HOUR_MS : 7 * 24 * HOUR_MS;
        return nowMs - Number(rel[1]) * unit;
    }

    const dateOnly = DATE_ONLY.exec(text);
    if (dateOnly) {
        const [y, mo, d] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
        if (!isRealDate(y, mo, d)) return null;
        return localWallClockToMs(y, mo, d, 0, 0, 0, opts);
    }

    const local = DATE_TIME_NO_ZONE.exec(text);
    if (local) {
        const n = local.slice(1).map(v => (v === undefined ? 0 : Number(v)));
        if (!isRealDate(n[0], n[1], n[2]) || n[3] > 23 || n[4] > 59 || n[5] > 59) return null;
        return localWallClockToMs(n[0], n[1], n[2], n[3], n[4], n[5], opts);
    }

    if (/^\d{4}-\d{2}-\d{2}[T ]/.test(text) && HAS_ZONE.test(text)) {
        const parsed = Date.parse(text.replace(' ', 'T'));
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}
