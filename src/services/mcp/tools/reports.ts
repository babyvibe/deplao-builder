/**
 * reports.ts: business reports (docs/mcp/tools.md §3.7).
 *
 *   get_report  getAnalyticsReport (one call per account; the route needs an account for every report except "ai")
 *
 * The route answers with the raw shapes the Reports page uses (camelCase, "14/10" day labels, Vietnamese labels in a few
 * places). This file turns them into a short English summary plus compact snake_case data, adds the ISO date to every day of a
 * timeline, and sums the counts of several accounts where a sum means something. Days and accounts with nothing are left out
 * (and said so): a month of zeros for ten accounts is a few hundred lines that hide the numbers. It never returns ids of customers or
 * conversations: the reports carry none except "label-usage" (recentAssignments), which is dropped. "employee-response-time"
 * names employees (with their ids, which the task tools take) and "orders" names who created them: never a customer.
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import { engagementRates, mergeEngagementCounts } from '../../../shared/analytics/messageEngagement';
import { localDayBuckets } from '../../../shared/analytics/localTimeBuckets';
import {
    DATE_FORMATS, addLocalDays, block, channelName, endOfLocalDay, finish, formatLocalDate, formatLocalTime, localDaySpan, nowLine,
    parseRangeEnd, parseRangeStart, renderSections, shortName,
} from '../present';
import { defineTool, type McpTool, type McpToolContext } from './defineTool';
import { McpApiError, McpToolError } from './errors';
import { READ_ANNOTATIONS, accountRefOf, api, forEachAccount, resolveScope, skippedNote } from './support';

// ─── Numbers and words ───────────────────────────────────────────────────────

type Sum = Record<string, number>;

const num = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

const fmt = (value: number): string => Math.round(value).toLocaleString('en-US');

/** Whole percent, null when there is nothing to divide by. */
const percent = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);

/** 75 -> "1 min 15 s", 3700 -> "1 h 1 min". */
function span(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    if (total < 60) return `${total} s`;
    if (total < 3600) {
        const minutes = Math.floor(total / 60);
        const rest = total % 60;
        return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
    }
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
}

const plural = (count: number, one: string, many: string = `${one}s`): string => `${fmt(count)} ${count === 1 ? one : many}`;

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const RESPONSE_RANGES = ['under 1 min', '1-5 min', '5-15 min', '15-30 min', '30-60 min', '1-2 h', '2-4 h', '4-12 h', '12-24 h', 'over 24 h'];
const hourLabel = (hour: number): string => `${String(Math.max(0, Math.min(23, Math.round(hour)))).padStart(2, '0')}:00`;

/** A daily list is only kept for periods this short: a year of days is noise to an agent. */
const MAX_DAILY_ENTRIES = 62;
const MAX_LIST_ITEMS = 10;
const MAX_ACCOUNTS = 10;
const MAX_SPAN_DAYS = 366;

// ─── The period ──────────────────────────────────────────────────────────────

interface RangeInfo {
    from: number;
    to: number;
    days: number;
}

const RELATIVE_DAYS = /^(\d{1,3})\s*([dw])$/i;

const BAD_RANGE = (argument: string, forms: string): McpToolError => new McpToolError(
    'INVALID_RANGE',
    `${argument} is not a date I can read. Use one of: ${forms}.`,
);

/** `7d` = this day and the 6 before it, `4w` = 28 days. Whole local calendar days, like the report charts. */
function resolveRange(fromText: string | undefined, toText: string | undefined, now: number): RangeInfo {
    let from: number;
    if (!fromText) {
        from = addLocalDays(now, -6);
    } else {
        const relative = RELATIVE_DAYS.exec(fromText.trim());
        if (relative) {
            const days = Number(relative[1]) * (relative[2].toLowerCase() === 'w' ? 7 : 1);
            if (days < 1) throw BAD_RANGE('from', `${DATE_FORMATS}, or a number of days such as 7d, 4w`);
            from = addLocalDays(now, -(days - 1));
        } else {
            const parsed = parseRangeStart(fromText, now);
            if (parsed === null) throw BAD_RANGE('from', `${DATE_FORMATS}, or a number of days such as 7d, 4w`);
            from = parsed;
        }
    }
    let to: number;
    if (!toText) {
        to = endOfLocalDay(now);
    } else {
        const parsed = parseRangeEnd(toText, now);
        if (parsed === null) throw BAD_RANGE('to', DATE_FORMATS);
        to = parsed;
    }
    if (to < from) throw new McpToolError('INVALID_RANGE', 'to is before from. Swap them, or move to later.');
    const days = localDaySpan(from, to);
    if (days > MAX_SPAN_DAYS) {
        throw new McpToolError('INVALID_RANGE', `The period is longer than ${MAX_SPAN_DAYS} days. Ask for a shorter one, or several reports.`);
    }
    return { from, to, days };
}

// ─── One report: raw route data in, compact data and text out ────────────────

interface Built {
    /** Compact data for structuredContent. */
    data: Record<string, any>;
    /** Text lines of this account (they sit inside the untrusted block, which also holds the account name). */
    lines: string[];
    /** Numbers that can be added over accounts. */
    sum?: Sum;
}

interface ReportSpec {
    /** English, for the text. */
    label: string;
    /** false: one answer for the whole app (the ai report). */
    perAccount: boolean;
    /** false: a snapshot of now, the period does not change the numbers. */
    ranged: boolean;
    build(raw: any, range: RangeInfo): Built;
    /** The total of several accounts from the sum of their `sum`. Absent: the numbers cannot be added. */
    combine?(sum: Sum): { totals: Sum; line: string };
    /** What the numbers do not cover, said once with the results so an agent does not claim more than they show. */
    note?: string;
}

/** Pairs every row of a daily series with its ISO date (the route labels days "14/10", without the year). */
function datedRows(rows: any[], range: RangeInfo): Array<{ date: string; row: any }> {
    const buckets = localDayBuckets(range.from, range.to);
    const aligned = buckets.length === rows.length;
    return rows.map((row, index) => ({ date: aligned ? buckets[index].key : shortName(row?.bucket), row }));
}

const sumKeys = (items: ReadonlyArray<Sum | undefined>): Sum => {
    const out: Sum = {};
    for (const item of items) {
        if (!item) continue;
        for (const key of Object.keys(item)) out[key] = (out[key] || 0) + num(item[key]);
    }
    return out;
};

const top = <T>(rows: unknown, limit: number = MAX_LIST_ITEMS): T[] => (Array.isArray(rows) ? (rows.slice(0, limit) as T[]) : []);

type DayRow = { date: string } & Record<string, string | number>;

/** `daily` of a report: only the days that had something. Nothing at all when every day was 0. */
function dailyData(days: DayRow[]): { daily?: DayRow[]; days_left_out?: number } {
    const active = days.filter(day => Object.values(day).some(value => typeof value === 'number' && value !== 0));
    if (active.length === 0) return {};
    return { daily: active, ...(active.length < days.length ? { days_left_out: days.length - active.length } : {}) };
}

/** True when a report holds no number other than 0, at any depth. */
function isAllZero(value: unknown): boolean {
    if (typeof value === 'number') return value === 0;
    if (Array.isArray(value)) return value.every(isAllZero);
    if (value && typeof value === 'object') return Object.values(value).every(isAllZero);
    return true;
}

// dashboard

const dashboardLine = (s: Sum): string =>
    `${fmt(s.messages_total)} messages in the period (${fmt(s.messages_sent)} sent, ${fmt(s.messages_received)} received). `
    + `Now: ${fmt(s.contacts_total)} contacts, ${fmt(s.friends_total)} friends, ${fmt(s.groups_total)} groups. `
    + `Today: ${fmt(s.messages_today)} messages (${fmt(s.sent_today)} sent, ${fmt(s.received_today)} received), yesterday ${fmt(s.messages_yesterday)}. `
    + `Campaigns: ${fmt(s.campaigns_active)} running of ${fmt(s.campaigns_total)}.`;

const dashboard: ReportSpec = {
    label: 'Overview',
    perAccount: true,
    ranged: true,
    build(raw) {
        const data: Sum = {
            messages_total: num(raw?.totalMessages), messages_sent: num(raw?.totalSent), messages_received: num(raw?.totalReceived),
            contacts_total: num(raw?.totalContacts), friends_total: num(raw?.totalFriends), groups_total: num(raw?.totalGroups),
            messages_today: num(raw?.todayMessages), sent_today: num(raw?.todaySent), received_today: num(raw?.todayReceived),
            messages_yesterday: num(raw?.yesterdayMessages),
            campaigns_active: num(raw?.activeCampaigns), campaigns_total: num(raw?.totalCampaigns),
        };
        return { data, lines: [dashboardLine(data)], sum: data };
    },
    combine: sum => ({ totals: sum, line: dashboardLine(sum) }),
};

// message-volume

const volumeLine = (s: Sum): string =>
    s.messages_total > 0
        ? `${fmt(s.messages_total)} messages (${fmt(s.messages_sent)} sent, ${fmt(s.messages_received)} received).`
        : 'No messages in the period.';

const messageVolume: ReportSpec = {
    label: 'Messages per day',
    perAccount: true,
    ranged: true,
    build(raw, range) {
        const rows: any[] = Array.isArray(raw?.data) ? raw.data : [];
        const days = datedRows(rows, range);
        const sum: Sum = { messages_total: 0, messages_sent: 0, messages_received: 0 };
        let busiest: { date: string; messages: number } | null = null;
        for (const { date, row } of days) {
            sum.messages_sent += num(row?.sent);
            sum.messages_received += num(row?.received);
            sum.messages_total += num(row?.total);
            if (num(row?.total) > (busiest ? busiest.messages : 0)) busiest = { date, messages: num(row?.total) };
        }
        const data: Record<string, any> = { ...sum };
        if (busiest) data.busiest_day = busiest;
        if (rows.length <= MAX_DAILY_ENTRIES) {
            Object.assign(data, dailyData(days.map(({ date, row }) => ({ date, sent: num(row?.sent), received: num(row?.received), total: num(row?.total) }))));
        }
        const lines = [volumeLine(sum)];
        if (busiest) lines.push(`Busiest day: ${busiest.date} with ${fmt(busiest.messages)} messages.`);
        return { data, lines, sum };
    },
    combine: sum => ({ totals: sum, line: volumeLine(sum) }),
};

// peak-hours

const peakHours: ReportSpec = {
    label: 'Busiest hours',
    perAccount: true,
    ranged: true,
    build(raw) {
        const rows: any[] = Array.isArray(raw?.data) ? raw.data : [];
        const weekday = new Array<number>(7).fill(0);
        const hour = new Array<number>(24).fill(0);
        const slots: Array<{ weekday: string; hour: string; messages: number }> = [];
        let total = 0;
        for (const row of rows) {
            const day = Math.round(num(row?.dayOfWeek));
            const h = Math.round(num(row?.hour));
            const count = num(row?.count);
            if (day < 0 || day > 6 || h < 0 || h > 23 || count <= 0) continue;
            weekday[day] += count;
            hour[h] += count;
            total += count;
            slots.push({ weekday: WEEKDAYS[day], hour: hourLabel(h), messages: count });
        }
        slots.sort((a, b) => b.messages - a.messages);
        const busiest = slots.slice(0, 5);
        const data = {
            messages_total: total,
            by_weekday: weekday.map((messages, index) => ({ weekday: WEEKDAYS[index], messages })),
            by_hour: hour.map((messages, index) => ({ hour: hourLabel(index), messages })),
            busiest_slots: busiest,
        };
        const lines: string[] = [];
        if (total === 0) lines.push('No messages in the period.');
        else {
            lines.push(`Busiest times: ${busiest.map(slot => `${slot.weekday} ${slot.hour} (${fmt(slot.messages)})`).join(', ')}.`);
            const bestDay = weekday.indexOf(Math.max(...weekday));
            const bestHour = hour.indexOf(Math.max(...hour));
            lines.push(`Busiest weekday: ${WEEKDAYS[bestDay]} (${fmt(weekday[bestDay])}). Busiest hour of the day: ${hourLabel(bestHour)} (${fmt(hour[bestHour])}). ${fmt(total)} messages counted.`);
        }
        return { data, lines, sum: { messages_total: total } };
    },
    combine: sum => ({ totals: sum, line: `${fmt(sum.messages_total)} messages counted by weekday and hour. Ask for one account to see its busiest times.` }),
};

// contact-growth

const growthLine = (s: Sum): string => `${fmt(s.new_contacts)} new contacts and ${fmt(s.new_friends)} new friends in the period.`;

const contactGrowth: ReportSpec = {
    label: 'Contact growth',
    perAccount: true,
    ranged: true,
    build(raw, range) {
        const rows: any[] = Array.isArray(raw?.data) ? raw.data : [];
        const days = datedRows(rows, range);
        const sum: Sum = { new_contacts: 0, new_friends: 0 };
        for (const { row } of days) {
            sum.new_contacts += num(row?.newContacts);
            sum.new_friends += num(row?.newFriends);
        }
        const data: Record<string, any> = { ...sum };
        if (rows.length <= MAX_DAILY_ENTRIES) {
            Object.assign(data, dailyData(days.map(({ date, row }) => ({ date, new_contacts: num(row?.newContacts), new_friends: num(row?.newFriends) }))));
        }
        return { data, lines: [growthLine(sum)], sum };
    },
    combine: sum => ({ totals: sum, line: growthLine(sum) }),
};

// segmentation

const segmentationLine = (s: Sum): string =>
    `${fmt(s.friends)} friends, ${fmt(s.non_friends)} contacts who are not friends, ${fmt(s.groups)} groups. `
    + `${fmt(s.tagged)} tagged or labelled, ${fmt(s.untagged)} not. ${fmt(s.with_notes)} with notes, ${fmt(s.without_notes)} without.`;

const SEGMENT_TYPES: Record<string, string> = { 'Bạn bè': 'friends', 'Người lạ': 'non_friends', 'Nhóm': 'groups' };

const segmentation: ReportSpec = {
    label: 'Contact segments',
    perAccount: true,
    ranged: false,
    build(raw) {
        const sum: Sum = { friends: 0, non_friends: 0, groups: 0, tagged: num(raw?.tagged), untagged: num(raw?.untagged), with_notes: num(raw?.withNotes), without_notes: num(raw?.withoutNotes) };
        for (const row of Array.isArray(raw?.byType) ? raw.byType : []) {
            const key = SEGMENT_TYPES[String(row?.type)];
            if (key) sum[key] += num(row?.count);
        }
        return { data: { ...sum }, lines: [segmentationLine(sum)], sum };
    },
    combine: sum => ({ totals: sum, line: segmentationLine(sum) }),
};

// campaign-comparison

const campaignComparison: ReportSpec = {
    label: 'Campaigns',
    perAccount: true,
    ranged: false,
    build(raw) {
        const rows: any[] = Array.isArray(raw?.data) ? raw.data : [];
        const campaigns = top<any>(rows).map(row => {
            const sendsMessage = row?.sendsMessage !== false;
            const item: Record<string, any> = {
                campaign_id: String(row?.id ?? ''),
                name: shortName(row?.name),
                type: String(row?.type || 'message'),
                status: String(row?.status || ''),
                created_at: formatLocalTime(num(row?.created_at)),
                contacts: num(row?.total),
                sent: num(row?.sent),
                failed: num(row?.failed),
                pending: num(row?.pending),
                replied: num(row?.replied),
                sent_percent: num(row?.deliveryRate),
                replied_percent: num(row?.replyRate),
                channel: String(row?.channel || ''),
            };
            if (sendsMessage) {
                item.seen = num(row?.seen);
                item.seen_percent = num(row?.seenRate);
                if (num(row?.deliveredBase) > 0) {
                    item.received = num(row?.delivered);
                    if (row?.receivedRate !== null && row?.receivedRate !== undefined) item.received_percent = num(row?.receivedRate);
                }
            }
            return item;
        });
        const lines: string[] = [rows.length === 0 ? 'No campaigns.' : `${plural(rows.length, 'campaign')}${rows.length > campaigns.length ? `, the ${campaigns.length} newest shown` : ''}:`];
        for (const item of campaigns) {
            lines.push(
                `- ${item.name || '(no name)'} (${item.type}, ${item.status || 'unknown status'}): sent ${fmt(item.sent)} of ${fmt(item.contacts)} (${item.sent_percent}%), `
                + `failed ${fmt(item.failed)}, replied ${fmt(item.replied)} (${item.replied_percent}%)${item.seen !== undefined ? `, seen ${fmt(item.seen)}` : ''}`,
            );
        }
        return { data: { campaigns_total: rows.length, campaigns }, lines };
    },
};

// outreach

function outreachLine(s: Sum): string {
    const rates = engagementRates({ sent: s.sent, delivered: s.delivered, deliveredBase: s.delivered_base, seen: s.seen, replied: s.replied });
    if (s.sent <= 0) return 'No first messages sent to people in the period.';
    const received = rates.deliveredRate === null ? 'received: not reported by this channel' : `received ${fmt(s.delivered)} (${rates.deliveredRate}%)`;
    return `${plural(s.sent, 'person', 'people')} messaged for the first time in the period: ${received}, seen ${fmt(s.seen)} (${rates.seenRate}%), replied ${fmt(s.replied)} (${rates.repliedRate}%).`;
}

function outreachTotals(s: Sum): Sum {
    const rates = engagementRates({ sent: s.sent, delivered: s.delivered, deliveredBase: s.delivered_base, seen: s.seen, replied: s.replied });
    return {
        people_messaged: s.sent, received: s.delivered, seen: s.seen, replied: s.replied,
        ...(rates.deliveredRate !== null ? { received_percent: rates.deliveredRate } : {}),
        ...(rates.seenRate !== null ? { seen_percent: rates.seenRate } : {}),
        ...(rates.repliedRate !== null ? { replied_percent: rates.repliedRate } : {}),
    };
}

const outreach: ReportSpec = {
    label: 'Messages sent: received, seen, replied',
    perAccount: true,
    ranged: true,
    build(raw) {
        const counts = mergeEngagementCounts([raw]);
        const sum: Sum = { sent: counts.sent, delivered: counts.delivered, delivered_base: counts.deliveredBase, seen: counts.seen, replied: counts.replied };
        const support = raw?.support || {};
        const data: Record<string, any> = {
            ...outreachTotals(sum),
            channel: String(raw?.channel || ''),
            channel_reports_received: !!support.delivered,
            channel_reports_seen: !!support.seen,
        };
        return { data, lines: [outreachLine(sum)], sum };
    },
    combine: sum => ({ totals: outreachTotals(sum), line: outreachLine(sum) }),
};

// friend-requests

const friendLine = (s: Sum): string => `${plural(s.sent, 'friend request')} sent, ${fmt(s.received)} received in the period.`;

const friendRequests: ReportSpec = {
    label: 'Friend requests',
    perAccount: true,
    ranged: true,
    build(raw) {
        const sum: Sum = { sent: num(raw?.totalSent), received: num(raw?.totalReceived) };
        return { data: { ...sum }, lines: [friendLine(sum)], sum };
    },
    combine: sum => ({ totals: sum, line: friendLine(sum) }),
};

// workflows (a workflow of several accounts is counted for each of them, so the accounts are not added up)

const workflows: ReportSpec = {
    label: 'Workflow runs',
    perAccount: true,
    ranged: true,
    build(raw) {
        const runs = num(raw?.totalRuns);
        const topWorkflows = top<any>(raw?.topWorkflows, 5).map(row => ({ name: shortName(row?.workflowName), runs: num(row?.runs), success_percent: num(row?.successRate) }));
        const duration = num(raw?.avgDuration);
        const data = {
            runs,
            succeeded: num(raw?.successRuns),
            failed: num(raw?.errorRuns),
            success_percent: num(raw?.successRate),
            average_duration_ms: duration,
            top_workflows: topWorkflows,
        };
        const lines = [
            runs === 0
                ? 'No workflow runs in the period.'
                : `${plural(runs, 'run')}: ${fmt(data.succeeded)} succeeded, ${fmt(data.failed)} failed (${data.success_percent}% success), average ${duration < 1000 ? `${fmt(duration)} ms` : span(duration / 1000)}.`,
        ];
        if (topWorkflows.length > 0) lines.push(`Most active: ${topWorkflows.map(item => `${item.name || '(no name)'} (${fmt(item.runs)} runs, ${item.success_percent}% success)`).join('; ')}.`);
        return { data, lines };
    },
};

// ai (the whole app)

const ai: ReportSpec = {
    label: 'AI usage',
    perAccount: false,
    ranged: true,
    build(raw) {
        const requests = num(raw?.totalRequests);
        const byModel = top<any>(raw?.byModel, 5).map(row => ({ model: shortName(row?.model), requests: num(row?.requests), tokens: num(row?.tokens) }));
        const byAssistant = top<any>(raw?.byAssistant, 5).map(row => ({ assistant: shortName(row?.assistantName), requests: num(row?.requests), tokens: num(row?.tokens) }));
        const data = {
            requests,
            tokens: num(raw?.totalTokens),
            prompt_tokens: num(raw?.totalPromptTokens),
            completion_tokens: num(raw?.totalCompletionTokens),
            by_model: byModel,
            by_assistant: byAssistant,
        };
        const lines = [
            requests === 0
                ? 'No AI requests in the period.'
                : `${plural(requests, 'AI request')}, ${fmt(data.tokens)} tokens (${fmt(data.prompt_tokens)} in, ${fmt(data.completion_tokens)} out).`,
        ];
        if (byModel.length > 0) lines.push(`By model: ${byModel.map(item => `${item.model || 'unknown'} (${fmt(item.requests)} requests, ${fmt(item.tokens)} tokens)`).join('; ')}.`);
        if (byAssistant.length > 0) lines.push(`By assistant: ${byAssistant.map(item => `${item.assistant || 'unknown'} (${fmt(item.requests)} requests)`).join('; ')}.`);
        return { data, lines };
    },
};

// response-time (1-1 chats: how long until the team answered the customer's last message)

const responseTime: ReportSpec = {
    label: 'Reply speed',
    perAccount: true,
    ranged: true,
    build(raw) {
        const replies = num(raw?.totalReplies);
        const conversations = num(raw?.totalConversations);
        if (replies <= 0) {
            return { data: { replies: 0, conversations: 0 }, lines: ['No replies in the period (only 1-1 chats count).'], sum: { replies: 0, conversations: 0, weighted_seconds: 0 } };
        }
        const buckets: any[] = Array.isArray(raw?.distribution) ? raw.distribution : [];
        const distribution = buckets.map((item, index) => ({ range: RESPONSE_RANGES[index] ?? shortName(item?.bucket), replies: num(item?.count) }));
        const fast = percent(num(buckets[0]?.count) + num(buckets[1]?.count), replies);
        const byHour = top<any>(raw?.byHour, 24)
            .filter(item => num(item?.count) > 0)
            .map(item => ({ hour: hourLabel(num(item?.hour)), average_seconds: num(item?.avgSeconds), replies: num(item?.count) }));
        const data = {
            replies,
            conversations,
            average_seconds: num(raw?.avgSeconds),
            median_seconds: num(raw?.medianSeconds),
            fastest_seconds: num(raw?.minSeconds),
            slowest_seconds: num(raw?.maxSeconds),
            ...(fast !== null ? { answered_within_5_min_percent: fast } : {}),
            distribution,
            by_hour_of_customer_message: byHour,
        };
        const line = `${plural(replies, 'reply', 'replies')} in ${plural(conversations, 'conversation')} (1-1 chats). Average ${span(data.average_seconds)}, median ${span(data.median_seconds)}, `
            + `fastest ${span(data.fastest_seconds)}, slowest ${span(data.slowest_seconds)}${fast !== null ? `. ${fast}% were answered within 5 minutes` : ''}.`;
        return { data, lines: [line], sum: { replies, conversations, weighted_seconds: data.average_seconds * replies } };
    },
    combine: sum => {
        const average = sum.replies > 0 ? Math.round(sum.weighted_seconds / sum.replies) : 0;
        return {
            totals: { replies: sum.replies, conversations: sum.conversations, average_seconds: average },
            line: sum.replies > 0 ? `${plural(sum.replies, 'reply', 'replies')} in ${plural(sum.conversations, 'conversation')}, average ${span(average)}.` : 'No replies in the period.',
        };
    },
};

// employee-response-time (1-1 chats: the replies of each employee, and the customers still waiting)

/** An account rarely has more; the rest is counted in a note. */
const MAX_EMPLOYEES = 20;

/** The speed numbers of one sender, from the route's camelCase. */
function speedData(raw: any): Record<string, number> {
    const replies = num(raw?.replies);
    const within = percent(num(raw?.within5Min), replies);
    return {
        replies,
        conversations: num(raw?.conversations),
        median_seconds: num(raw?.medianSeconds),
        average_seconds: num(raw?.avgSeconds),
        ...(within !== null ? { answered_within_5_min_percent: within } : {}),
        replies_after_1_hour: num(raw?.over1Hour),
    };
}

const speedText = (s: Record<string, any>): string =>
    `${plural(s.replies, 'reply', 'replies')} in ${plural(s.conversations, 'conversation')}, median ${span(s.median_seconds)}, average ${span(s.average_seconds)}`
    + (s.answered_within_5_min_percent !== undefined ? `, ${s.answered_within_5_min_percent}% within 5 minutes` : '')
    + (s.replies_after_1_hour > 0 ? `, ${fmt(s.replies_after_1_hour)} after more than an hour` : '');

const employeeResponseTime: ReportSpec = {
    label: 'Reply speed of each employee',
    perAccount: true,
    ranged: true,
    note: 'A reply counts for an employee only when they sent it from their own Deplao. Replies from the owner, a phone or another device, '
        + 'or automation are not attributed. Conversations are not assigned to employees, so the customers still waiting are counted per account.',
    build(raw) {
        const rows: any[] = Array.isArray(raw?.employees) ? raw.employees : [];
        const employees = rows.slice(0, MAX_EMPLOYEES).map((row): Record<string, any> => {
            const deleted = row?.deleted === true;
            const item: Record<string, any> = {
                employee_id: String(row?.employeeId ?? ''),
                name: shortName(row?.name),
                assigned: row?.assigned === true,
                ...(deleted ? { deleted: true } : row?.active === false ? { active: false } : {}),
            };
            return num(row?.replies) > 0 ? { ...item, ...speedData(row) } : { ...item, replies: 0 };
        });
        const others = speedData(raw?.notAttributed);
        const waiting = raw?.waiting || {};
        const waitingNow = {
            conversations: num(waiting.conversations),
            over_1_hour: num(waiting.over1Hour),
            over_24_hours: num(waiting.over24Hours),
            longest_wait_seconds: num(waiting.longestWaitSeconds),
        };
        const total = num(raw?.totalReplies);
        const data: Record<string, any> = {
            replies: total,
            replies_by_employees: Math.max(0, total - others.replies),
            employees,
            not_attributed: others,
            waiting_now: waitingNow,
        };

        const lines: string[] = [];
        if (total <= 0) lines.push('No replies in the period (only 1-1 chats count).');
        else lines.push(`${plural(total, 'reply', 'replies')} in 1-1 chats, ${fmt(data.replies_by_employees)} of them sent by employees.`);
        if (employees.length > 0) {
            lines.push('By employee, fastest first:');
            for (const item of employees) {
                const who = item.deleted ? '(deleted employee)' : item.name || '(no name)';
                const state = item.deleted || item.active !== false ? '' : ' (account turned off)';
                lines.push(item.replies > 0
                    ? `- ${who}${state}: ${speedText(item)}.`
                    : `- ${who}${state}: assigned to this account, no reply in the period.`);
            }
            if (rows.length > employees.length) lines.push(`- ${fmt(rows.length - employees.length)} more employees not shown.`);
        } else if (total > 0) {
            lines.push('No reply was sent by an employee.');
        }
        if (others.replies > 0) lines.push(`Not attributed (the owner, a phone or another device, or automation): ${speedText(others)}.`);
        lines.push(waitingNow.conversations > 0
            ? `Still waiting: ${plural(waitingNow.conversations, 'customer')} wrote last in the period and got no reply yet `
                + `(${fmt(waitingNow.over_1_hour)} for over an hour, ${fmt(waitingNow.over_24_hours)} for over a day, longest ${span(waitingNow.longest_wait_seconds)}).`
            : 'No customer who wrote in the period is still waiting for a reply.');
        return {
            data,
            lines,
            sum: { replies: total, replies_by_employees: data.replies_by_employees, customers_waiting: waitingNow.conversations },
        };
    },
    combine: sum => ({
        totals: sum,
        line: `${plural(sum.replies, 'reply', 'replies')}, ${fmt(sum.replies_by_employees)} by employees; ${plural(sum.customers_waiting, 'customer')} still waiting. `
            + 'Speeds are per account: compare employees inside each account.',
    }),
};

// orders (Ship Nhanh delivery orders made in Deplao on this computer, cash on delivery)

const STATUS_WORDS: Record<string, string> = {
    draft: 'draft', pending_pickup: 'waiting for pickup', in_transit: 'in transit', delivered: 'delivered', failed: 'delivery failed',
    returning: 'returning', returned: 'returned', cancelled: 'cancelled', deleted: 'deleted', unknown: 'unknown status',
};

const CREATOR_WORDS: Record<string, string> = {
    owner: 'the shop owner', workflow: 'workflows', api: 'the API', plugin: 'apps (plugins)', excel: 'Excel import',
};

const vnd = (amount: number): string => `${fmt(amount)} VND`;

function ordersLine(s: Sum): string {
    if (s.orders <= 0 && s.cancelled <= 0 && s.delivered_in_period <= 0) return 'No delivery orders in the period.';
    const created = `${plural(s.orders, 'delivery order')} created, cash on delivery ${vnd(s.cod_amount)}`
        + (s.cancelled > 0 ? ` (${fmt(s.cancelled)} more ${s.cancelled === 1 ? 'was' : 'were'} cancelled)` : '');
    return `${created}. Delivered in the period: ${plural(s.delivered_in_period, 'order')}, ${vnd(s.cod_collected)} collected on delivery.`;
}

const orders: ReportSpec = {
    label: 'Delivery orders and cash on delivery',
    perAccount: true,
    ranged: true,
    note: 'Only Ship Nhanh delivery orders created in Deplao on this computer are stored (by the owner, employees and automation). '
        + 'Orders made in a POS (Nhanh.vn, KiotViet, Haravan, Sapo, Pancake) or elsewhere are not counted. '
        + 'cod_amount is the cash collected on delivery, not revenue: a prepaid order has 0.',
    build(raw, range) {
        const created = raw?.created || {};
        const sum: Sum = {
            orders: num(created.orders),
            cod_amount: num(created.cod),
            cancelled: num(raw?.cancelled?.orders),
            delivered_in_period: num(raw?.delivered?.orders),
            cod_collected: num(raw?.delivered?.cod),
        };
        const byStatus = top<any>(raw?.byStatus, MAX_LIST_ITEMS).map(row => ({ status: shortName(row?.group), orders: num(row?.orders), cod_amount: num(row?.cod) }));
        const creatorRows: any[] = Array.isArray(raw?.byCreator) ? raw.byCreator : [];
        const byCreator = creatorRows.slice(0, MAX_EMPLOYEES).map(row => {
            const kind = shortName(row?.kind) || 'owner';
            return {
                kind,
                ...(kind === 'employee' ? { name: shortName(row?.name) } : {}),
                orders: num(row?.orders),
                cod_amount: num(row?.cod),
                cancelled: num(row?.cancelled),
                delivered: num(row?.delivered),
            };
        });
        const dailyRows: any[] = Array.isArray(raw?.daily) ? raw.daily : [];
        const data: Record<string, any> = { ...sum, currency: 'VND', by_status: byStatus, by_creator: byCreator };
        if (dailyRows.length > 0 && dailyRows.length <= MAX_DAILY_ENTRIES && range.days <= MAX_DAILY_ENTRIES) {
            Object.assign(data, dailyData(dailyRows.map(row => ({
                date: shortName(row?.day), orders: num(row?.orders), cod_amount: num(row?.cod), delivered: num(row?.delivered), cod_collected: num(row?.codDelivered),
            }))));
        }

        const lines = [ordersLine(sum)];
        const creators = byCreator.filter(item => item.orders > 0);
        if (creators.length > 0) {
            lines.push(`By who created them: ${creators.map(item => `${item.kind === 'employee' ? item.name || '(no name)' : CREATOR_WORDS[item.kind] || item.kind} ${fmt(item.orders)} (${vnd(item.cod_amount)})`).join(', ')}.`);
        }
        if (creatorRows.length > byCreator.length) lines.push(`${fmt(creatorRows.length - byCreator.length)} more creators not shown.`);
        const statuses = byStatus.filter(item => item.orders > 0);
        if (statuses.length > 0) lines.push(`Orders created in the period, by status now: ${statuses.map(item => `${STATUS_WORDS[item.status] || item.status} ${fmt(item.orders)}`).join(', ')}.`);
        return { data, lines, sum };
    },
    combine: sum => ({ totals: sum, line: ordersLine(sum) }),
};

// label-usage

const labelUsage: ReportSpec = {
    label: 'Label usage',
    perAccount: true,
    ranged: true,
    build(raw) {
        const assignments = num(raw?.totalAssignments);
        // recentAssignments is left out on purpose: it names conversations.
        const labels = top<any>(raw?.byLabel, 10).map(row => ({ name: shortName(row?.name), emoji: shortName(row?.emoji), assignments: num(row?.count) }));
        const data = { assignments, labels_used: num(raw?.totalLabelsUsed), average_per_day: Math.round(num(raw?.avgPerDay) * 10) / 10, top_labels: labels };
        const lines = [
            assignments === 0
                ? 'No labels were assigned in the period.'
                : `${plural(assignments, 'label assignment')} (${fmt(data.labels_used)} different labels, about ${data.average_per_day} a day).`,
        ];
        if (labels.length > 0) lines.push(`Most used: ${labels.slice(0, 5).map(item => `${item.name || '(no name)'} (${fmt(item.assignments)})`).join(', ')}.`);
        return { data, lines, sum: { assignments } };
    },
    combine: sum => ({ totals: sum, line: `${plural(sum.assignments, 'label assignment')} in the period.` }),
};

const REPORT_NAMES = [
    'dashboard', 'message-volume', 'peak-hours', 'contact-growth', 'segmentation', 'campaign-comparison',
    'outreach', 'friend-requests', 'workflows', 'ai', 'response-time', 'employee-response-time', 'orders', 'label-usage',
] as const;

type ReportName = typeof REPORT_NAMES[number];

const REPORTS: Record<ReportName, ReportSpec> = {
    'dashboard': dashboard,
    'message-volume': messageVolume,
    'peak-hours': peakHours,
    'contact-growth': contactGrowth,
    'segmentation': segmentation,
    'campaign-comparison': campaignComparison,
    'outreach': outreach,
    'friend-requests': friendRequests,
    'workflows': workflows,
    'ai': ai,
    'response-time': responseTime,
    'employee-response-time': employeeResponseTime,
    'orders': orders,
    'label-usage': labelUsage,
};

// ─── get_report ──────────────────────────────────────────────────────────────

const reportInput = z.object({
    report: z.enum(REPORT_NAMES).describe('Which report to read'),
    account_id: z.string().min(1).max(200).optional()
        .describe(`One account (from list_accounts). Omit for every allowed account, at most ${MAX_ACCOUNTS}. The ai report covers the whole app and ignores it.`),
    from: z.string().min(1).max(40).optional()
        .describe(`Start of the period, in local calendar days: a date such as 2026-12-01, today, yesterday, or a number of days or weeks counting today such as 7d or 4w. Default 7d. segmentation and campaign-comparison are snapshots and ignore the period.`),
    to: z.string().min(1).max(40).optional()
        .describe('End of the period: a date (that whole day), today or yesterday. Default today. At most 366 days after from.'),
});

const reportOutput = z.object({
    now: z.string(),
    report: z.string(),
    label: z.string(),
    from: z.string().optional().describe('Start of the period, local time (not for snapshots)'),
    to: z.string().optional().describe('End of the period, local time (not for snapshots)'),
    period_days: z.number().int().optional().describe('Local calendar days in the period'),
    results: z.array(z.object({
        account_id: z.string().optional(),
        account_name: z.string().optional().describe('Untrusted: written by other people'),
        channel: z.string().optional(),
        data: z.record(z.string(), z.any()).describe('The numbers of this report for this account; names inside are untrusted'),
    })),
    totals: z.record(z.string(), z.number()).optional().describe('The accounts above added together, only for counts that can be added'),
    notes: z.array(z.string()).optional(),
});

/** One report for one account (or the whole app). A refusal for the ai report becomes advice an agent can act on. */
async function loadReport(ctx: McpToolContext, report: ReportName, accountId: string | undefined, range: RangeInfo): Promise<any> {
    try {
        return await api(ctx, 'getAnalyticsReport', {
            params: { report },
            query: { ...(accountId ? { account_id: accountId } : {}), from: range.from, to: range.to },
        });
    } catch (err) {
        if (report === 'ai' && err instanceof McpApiError && err.code === 'FORBIDDEN_ACCOUNT') {
            throw new McpToolError(
                'REPORT_NOT_ALLOWED',
                'The ai report covers the whole app, so a connection limited to some accounts cannot read it. Ask the user to open it in Deplao (Reports), or to use a connection that has every account.',
            );
        }
        throw err;
    }
}

export const getReportTool = defineTool({
    name: 'get_report',
    title: () => tr('Xem báo cáo'),
    description:
        'Read a business report for one account or every allowed account: dashboard (totals, today), message-volume, peak-hours, contact-growth, '
        + 'segmentation, campaign-comparison, outreach (received, seen, replied), friend-requests, workflows, ai (whole app), '
        + 'response-time (team reply speed), employee-response-time (reply speed of each employee, customers still waiting), '
        + 'orders (Ship Nhanh delivery orders and cash on delivery, per day and per creator) and label-usage. '
        + 'Periods are local calendar days, default the last 7. Returns a short summary and the numbers; it never lists customers.',
    toolset: 'reports',
    access: 'read',
    scopes: ['analytics:read'],
    annotations: READ_ANNOTATIONS,
    input: reportInput,
    output: reportOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const name: ReportName = args.report;
        const spec = REPORTS[name];
        const range = resolveRange(args.from, args.to, now);
        const notes: string[] = [];
        if (!spec.ranged && (args.from || args.to)) notes.push(`${name} is a snapshot of now: from and to were ignored.`);

        const results: Array<{ accountId?: string; label?: string; ref?: { name: string; channel: string }; built: Built }> = [];
        let skipped: string | undefined;

        if (!spec.perAccount) {
            if (args.account_id) notes.push(`${name} covers the whole app: account_id was ignored.`);
            results.push({ built: spec.build(await loadReport(ctx, name, undefined, range), range) });
        } else {
            const scope = await resolveScope(ctx, args.account_id);
            let ids = scope.ids;
            if (ids.length > MAX_ACCOUNTS) {
                notes.push(`Showing the first ${MAX_ACCOUNTS} of ${ids.length} accounts. Pass account_id to read another one.`);
                ids = ids.slice(0, MAX_ACCOUNTS);
            }
            if (ids.length === 0) notes.push('This connection has no account to report on.');
            const { done, failed } = await forEachAccount(ctx, scope, ids, id => loadReport(ctx, name, id, range));
            skipped = skippedNote(scope, failed);
            for (const item of done) {
                const ref = accountRefOf(scope.directory, item.accountId);
                results.push({
                    accountId: item.accountId,
                    label: `${shortName(ref.name)} (${[ref.channel ? channelName(ref.channel) : '', `account_id=${item.accountId}`].filter(Boolean).join(', ')})`,
                    ref: { name: shortName(ref.name), channel: ref.channel },
                    built: spec.build(item.value, range),
                });
            }
        }

        let combined: { totals: Sum; line: string } | undefined;
        if (spec.combine && results.length > 1 && results.every(item => item.built.sum)) {
            combined = spec.combine(sumKeys(results.map(item => item.built.sum)));
        }
        // One account asked for always gets its answer, also when that is 0
        const shown = results.length > 1 ? results.filter(item => !isAllZero(item.built.data)) : results;
        const quiet = results.filter(item => !shown.includes(item));
        if (quiet.length > 0) {
            notes.push(`Nothing to report for ${plural(quiet.length, 'account')}: ${quiet.map(item => item.ref?.name || item.accountId).join(', ')}.`);
        }
        if (shown.some(item => item.built.data.days_left_out)) notes.push('daily lists only the days with activity: a day that is not listed had 0.');
        if (spec.note && results.length > 0) notes.push(spec.note);

        const period = spec.ranged
            ? `${formatLocalDate(range.from)} to ${formatLocalDate(range.to)} (${plural(range.days, 'local day')})`
            : 'a snapshot of now';
        const body = shown
            .map(item => (item.label ? [`${item.label}:`, ...item.built.lines.map(line => `  ${line}`)] : item.built.lines).join('\n'))
            .join('\n');
        const textOut = renderSections([
            nowLine(now),
            `Report ${name} (${spec.label}), ${period}.`,
            shown.length > 0 ? block('report', body) : undefined,
            combined ? `All ${results.length} accounts together: ${combined.line}` : undefined,
            ...notes,
            skipped,
        ]);

        return finish({
            text: textOut,
            data: {
                now: formatLocalTime(now),
                report: name,
                label: spec.label,
                ...(spec.ranged ? { from: formatLocalTime(range.from), to: formatLocalTime(range.to), period_days: range.days } : {}),
                results: shown.map(item => ({
                    ...(item.accountId ? { account_id: item.accountId, account_name: item.ref?.name, channel: item.ref?.channel || undefined } : {}),
                    data: item.built.data,
                })),
                ...(combined ? { totals: combined.totals } : {}),
                ...(notes.length > 0 || skipped ? { notes: [...notes, ...(skipped ? [skipped] : [])] } : {}),
            },
        });
    },
});

export const reportTools: McpTool[] = [getReportTool];
