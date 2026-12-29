/**
 * Message search (the search box of the conversation list, employee machines through REST, Public API), shared by
 * DatabaseService.searchMessages and the tests.
 *
 * Measured on a real DB (1.6 million messages, the largest account 1.36 million, 10/2026):
 *  - Old way: FTS5 exact-word match + ORDER BY timestamp over EVERY matching row ("anh" ≈ 0.6-0.8 s). When FTS returns 0 results (partial typing, typos, rare words),
 *    LIKE '%…%' scans the whole table ≈ 16-30 s. It runs on Electron's main process, so the whole app freezes.
 *  - Now: FTS5 by prefix, then the newest matches: a common word is looked for from the newest message back, on the time indexes of
 *    messages; the matches of a rare word are all read and sorted (services/database/search/messageSearchPlan.ts). With no match,
 *    LIKE only runs on the newest messages.
 *  - Index v2 (11/2026): the v1 triggers were lost when a migration rebuilt the messages table, so ~91 % of the messages were
 *    never indexed, and the v1 tokenizer did not fold Vietnamese letters with two marks. See MESSAGE_FTS_CREATE_SQL below and
 *    services/database/search/messageSearchIndex.ts (repair at open, background fill).
 */

/** Default page size (the callers that take one page: Public API, employee REST). */
export const MESSAGE_SEARCH_LIMIT = 100;
/** Largest page a caller may ask for. */
export const MESSAGE_SEARCH_MAX_PAGE = 200;
/** Up to this many matching messages (all accounts) are simply all read and sorted by time. */
export const MESSAGE_SEARCH_READ_EVERY = 300;
/**
 * More matches than this are never all read (one page read each: 23,000 reads for 20,000 of them on a real DB), even when the newest
 * messages hold too few of them.
 */
export const MESSAGE_SEARCH_FULL_SORT_MAX = 20_000;
/** What is looked at then: this many of the matches stored last. Also how far the pages of a search go. */
export const MESSAGE_SEARCH_FTS_CANDIDATES = 2_000;
/** No FTS / FTS has no match: LIKE only runs on this many of the account's newest messages (not a scan of the whole table). */
export const MESSAGE_SEARCH_RECENT_SCAN = 10_000;

const MAX_TOKENS = 8;
const MAX_TOKEN_LENGTH = 64;
/** Max number of "d" / "đ" characters that are tried in both spellings within one word (2^3 = 8 variants). */
const MAX_D_POSITIONS = 3;

/** The "d" / "đ" variants of a word: unicode61 drops diacritics ("à" → "a", "ơ" → "o") but keeps "đ", so typing "don" without accents must also try "đon". */
function dVariants(token: string): string[] {
  const positions: number[] = [];
  for (let i = 0; i < token.length && positions.length < MAX_D_POSITIONS; i += 1) {
    if (token[i] === 'd' || token[i] === 'đ') positions.push(i);
  }
  if (!positions.length) return [token];
  const out = new Set<string>();
  for (let mask = 0; mask < 1 << positions.length; mask += 1) {
    const chars = token.split('');
    positions.forEach((pos, bit) => { chars[pos] = mask & (1 << bit) ? 'đ' : 'd'; });
    out.add(chars.join(''));
  }
  return [...out];
}

/**
 * Keywords typed by the user → FTS5 query for the messages_fts table (unicode61 tokenizer):
 *  - split on every character that is not a letter / digit (punctuation, FTS5 syntax special characters, emoji), so there are no syntax errors;
 *  - each word goes inside "…" and is matched by prefix ("xin ch" matches "xin chào" while typing), and the words are joined with AND;
 *  - a word with "d" / "đ" tries both spellings ("don hang" matches "Đơn hàng").
 * Returns null when no words are left to search through FTS.
 */
export function buildMessageFtsQuery(text: string): string | null {
  const tokens = String(text ?? '')
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter(Boolean)
    .slice(0, MAX_TOKENS)
    .map(token => token.slice(0, MAX_TOKEN_LENGTH));
  if (!tokens.length) return null;
  return tokens
    .map((token) => {
      const variants = dVariants(token).map(v => `"${v}"*`);
      return variants.length === 1 ? variants[0] : `(${variants.join(' OR ')})`;
    })
    .join(' AND ');
}

// ─── The index (messages_fts) ────────────────────────────────────────────────────────────────────────────────────

/**
 * messages_fts v2: the searchable text of each message in `body` (see messageSearchBodySql), the account and the conversation
 * to filter on. unicode61 with remove_diacritics 2 folds every Vietnamese letter: the default (1) keeps the letters with two
 * marks (ộ, ồ, ể, ố, ễ, ữ…) as they are, so "cong" did not find "Cộng" and "chuyen" did not find "Chuyển". "đ" is never
 * folded (no decomposition): buildMessageFtsQuery tries both spellings.
 */
export const MESSAGE_FTS_CREATE_SQL =
  "CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(body, owner_zalo_id UNINDEXED, thread_id UNINDEXED, tokenize='unicode61 remove_diacritics 2')";

/** The messages_fts in the DB has the v2 layout (v1: column `content`, default tokenizer). */
export function isCurrentMessageFtsSql(sql: unknown): boolean {
  const text = String(sql ?? '');
  return /\(\s*body\b/i.test(text) && /remove_diacritics\s+2/i.test(text);
}

/** Zalo JSON notices that are not conversation text (call log, birthday card): kept out of the index. */
const NOTICE_ACTIONS = ['recommened.calltime', 'recommened.misscall', 'show.profile'];

/**
 * SQL expression: the searchable text of the messages row `row` (an alias, or new / old in a trigger).
 *  - plain text (Telegram / Facebook text and captions, Zalo text): as it is;
 *  - Zalo JSON content: title (photo / video caption, file name, link title, rich text), description, msg (recalled), content
 *    and params.mediaTitle (link). URLs, ids and keys stay out: "https" or "jpg" used to match every photo;
 *  - Telegram documents: the file_name of each attachment.
 * It never raises (a trigger error would make the message insert fail): every JSON function runs inside a nested CASE, only on
 * text that json_valid accepted (SQLite does not promise to short-circuit AND).
 */
export function messageSearchBodySql(row: string): string {
  const c = `${row}.content`;
  const a = `${row}.attachments`;
  const p = `json_extract(${c}, '$.params')`;
  const field = (path: string) => `coalesce(CASE WHEN json_type(${c}, '${path}') = 'text' THEN json_extract(${c}, '${path}') END, '')`;
  const mediaTitle = `coalesce(CASE WHEN json_type(${c}, '$.params') = 'text' THEN CASE WHEN json_valid(${p}) THEN `
    + `CASE WHEN json_type(${p}, '$.mediaTitle') = 'text' THEN json_extract(${p}, '$.mediaTitle') END END END, '')`;
  const action = `coalesce(CASE WHEN json_type(${c}, '$.action') = 'text' THEN json_extract(${c}, '$.action') END, '')`;
  const notice = NOTICE_ACTIONS.map(v => `'${v}'`).join(', ');
  const jsonText = `CASE WHEN ${action} IN (${notice}) THEN '' ELSE `
    + `${field('$.title')} || ' ' || ${field('$.description')} || ' ' || ${field('$.msg')} || ' ' || ${field('$.content')} || ' ' || ${mediaTitle} END`;
  const contentText = `CASE WHEN substr(${c}, 1, 1) = '{' THEN CASE WHEN json_valid(${c}) THEN ${jsonText} ELSE ${c} END ELSE coalesce(${c}, '') END`;
  const fileNames = `coalesce(CASE WHEN substr(${a}, 1, 1) = '[' THEN CASE WHEN json_valid(${a}) THEN `
    + `(SELECT group_concat(json_extract(e.value, '$.file_name'), ' ') FROM json_each(${a}) AS e `
    + `WHERE e.type = 'object' AND json_type(e.value, '$.file_name') = 'text') END END, '')`;
  return `trim(${contentText} || ' ' || ${fileNames})`;
}

export const MESSAGE_FTS_TRIGGER_NAMES = ['messages_fts_ai', 'messages_fts_ad', 'messages_fts_au'] as const;

/**
 * Keeps messages_fts in step with messages. The update trigger only runs when a column of the index changes (reactions,
 * read state, local paths… no longer rewrite the index row).
 */
export function messageFtsTriggerSql(): string[] {
  const insertNew = 'INSERT INTO messages_fts(rowid, body, owner_zalo_id, thread_id) '
    + `VALUES (new.rowid, ${messageSearchBodySql('new')}, new.owner_zalo_id, new.thread_id);`;
  return [
    `CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN ${insertNew} END`,
    'CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN DELETE FROM messages_fts WHERE rowid = old.rowid; END',
    'CREATE TRIGGER messages_fts_au AFTER UPDATE OF content, attachments, owner_zalo_id, thread_id ON messages BEGIN '
      + `DELETE FROM messages_fts WHERE rowid = old.rowid; ${insertNew} END`,
  ];
}
