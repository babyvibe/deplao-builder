/**
 * range.ts: the `from` / `to` / `due` / `start` arguments of the calendar, task and report tools (docs/mcp/tools.md §1).
 *
 * Same dialect as `since` of the conversation list (parseSince in time.ts), plus `tomorrow`, `now` and a day word with a time:
 *   today | yesterday | tomorrow | now | tomorrow 09:30 | 2026-12-19 | 2026-12-19T09:30 | 2026-12-19T09:30:00+07:00 | 24h | 7d | 2w
 * A date means a whole local day: as the START of a range it is 00:00 of that day, as the END of a range it is the last
 * millisecond of that day, so `from=2026-12-19 to=2026-12-19` is exactly one day. A date-time is exact. `24h`, `7d`, `2w`
 * count back from now, so they only make sense for a start in the past and are switched off for times in the future.
 */
import { formatLocalDate, parseSince, startOfLocalDay, type TimeFormat } from './time';

const DAY_MS = 86_400_000;
const HALF_DAY_MS = 43_200_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_WORD = /^(today|yesterday|tomorrow)$/i;
const DAY_WORD_TIME = /^(today|yesterday|tomorrow)\s+(\d{1,2}):(\d{2})$/i;
const RELATIVE = /^\d{1,4}\s*[hdw]$/i;

export interface RangeOptions extends TimeFormat {
    /** Accept `24h`, `7d`, `2w` (counted back from now). Default false: only the reports ask for a period in the past. */
    relative?: boolean;
}

/** What the tools tell an agent when an argument is none of the accepted forms. */
export const DATE_FORMATS = 'today, yesterday, tomorrow, "tomorrow 09:30", 2026-12-19 or 2026-12-19T09:30 (local time)';
export const PAST_FORMATS = `${DATE_FORMATS}, or a period back from now such as 24h, 7d, 2w`;

/**
 * Start (00:00) of the local day `days` calendar days after (before, when negative) the day that contains `ms`.
 * Counted by calendar day, not by 24 hours, so a daylight saving change cannot shift it.
 */
export function addLocalDays(ms: number, days: number, opts?: TimeFormat): number {
    return startOfLocalDay(startOfLocalDay(ms, opts) + days * DAY_MS + HALF_DAY_MS, opts);
}

/** Last millisecond of the local day that contains `ms`. */
export function endOfLocalDay(ms: number, opts?: TimeFormat): number {
    return addLocalDays(ms, 1, opts) - 1;
}

/** How many local calendar days [from, to] touches (the same day = 1). */
export function localDaySpan(from: number, to: number, opts?: TimeFormat): number {
    return Math.max(1, Math.round((startOfLocalDay(to, opts) - startOfLocalDay(from, opts)) / DAY_MS) + 1);
}

/** 00:00 of today / yesterday / tomorrow, or null when the word is none of them. */
function dayOfWord(word: string, nowMs: number, opts?: TimeFormat): number | null {
    switch (word.toLowerCase()) {
        case 'today': return startOfLocalDay(nowMs, opts);
        case 'yesterday': return addLocalDays(nowMs, -1, opts);
        case 'tomorrow': return addLocalDays(nowMs, 1, opts);
        default: return null;
    }
}

/** `tomorrow 09:30`: the clock time on that day, null when it is not a real time of day. */
function dayWordWithTime(text: string, nowMs: number, opts?: TimeFormat): number | null {
    const match = DAY_WORD_TIME.exec(text);
    if (!match) return null;
    const hour = Number(match[2]);
    const minute = Number(match[3]);
    if (hour > 23 || minute > 59) return null;
    const day = dayOfWord(match[1], nowMs, opts);
    if (day === null) return null;
    return parseSince(`${formatLocalDate(day, opts)}T${String(hour).padStart(2, '0')}:${match[3]}`, nowMs, opts);
}

/** The start of a range: a date is 00:00 of that day. null when the text is none of the accepted forms. */
export function parseRangeStart(input: string, nowMs: number, opts: RangeOptions = {}): number | null {
    const text = String(input ?? '').trim();
    if (!text) return null;
    if (text.toLowerCase() === 'now') return nowMs;
    if (DAY_WORD.test(text)) return dayOfWord(text, nowMs, opts);
    if (DAY_WORD_TIME.test(text)) return dayWordWithTime(text, nowMs, opts);
    if (RELATIVE.test(text) && !opts.relative) return null;
    return parseSince(text, nowMs, opts);
}

/**
 * The end of a range: a date (or today / yesterday / tomorrow) is the LAST millisecond of that day, a date-time is exact.
 * null when the text is none of the accepted forms.
 */
export function parseRangeEnd(input: string, nowMs: number, opts: RangeOptions = {}): number | null {
    const text = String(input ?? '').trim();
    if (!text) return null;
    if (DAY_WORD.test(text) || DATE_ONLY.test(text)) {
        const start = parseRangeStart(text, nowMs, opts);
        return start === null ? null : endOfLocalDay(start, opts);
    }
    return parseRangeStart(text, nowMs, opts);
}

/** True when the text is a whole date (an ISO date, today, yesterday or tomorrow) with no time of day. */
export function isDateOnly(input: string): boolean {
    const text = String(input ?? '').trim();
    return DAY_WORD.test(text) || DATE_ONLY.test(text);
}
