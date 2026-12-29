/**
 * Live connection to a Facebook Page inbox, the one the Business Suite page itself uses: MQTT 3.1 over a websocket,
 * requests on /ls_req, answers and live changes on /ls_resp. One line per Page carries everything: chat list, older
 * messages, live messages, sending, reactions, read marks, and the live streams of comments (liveStreams).
 *
 * Measured on the real server on 2026-12-26 (docs/facebook-page/02-giao-thuc-mqtt.md). Breaking any of these gives no
 * error message, only silence:
 *  - the app id is the one of Business Suite (CurrentUserInitialData.APP_ID), not the one in MqttWebConfig: with that
 *    one the sign-in passes and requests are acknowledged, never answered;
 *  - the sign-in names the Page (p, aids): without it the Page mailbox (database 205) stays silent;
 *  - the version is an exact 17 digit number: a rounded one closes the line;
 *  - a first sync sends the mailbox parameters and is only a snapshot. Live changes start after a second sync that
 *    begins from the cursor the first one returned;
 *  - a cursor belongs to the device id it was given to. Keep both: signing in again with the pair brings what was
 *    missed, with another device id the server asks to start over (status 3).
 *
 * Pure protocol: no database, no Electron. The caller opens the socket (open) and stores what onBatch hands over.
 */
import { readCalls, type LineCall } from './lightspeed';
import { PACKET, PING_PACKET, PacketReader, connectPacket, publishPacket, pubackPacket, readPublish, type MqttPacket } from './mqttPackets';

/** Page inbox. A personal inbox is 1, a linked Instagram inbox is 127. */
export const PAGE_MAILBOX = 205;
export const CONTACTS = 2;

/** Leaves out the chats of a linked Instagram account. */
const MESSENGER_FILTER = 24;
/** Only the chats that came from an ad. */
const FROM_ADS = 30;
/** UNIFIED_BUSINESS_INBOX */
const PAGE_INBOX_SOURCE = 4456448;
const NEWEST = 9999999999999;
const KEEP_ALIVE_SEC = 15;
/** This many pings in a row without any packet back: the line is dead even if the socket has not noticed. */
const SILENT_PINGS = 3;

/** Database -> where we are in it. Only valid together with the device id it was given to. */
export type LineCursors = Record<string, string>;

export interface LineConfig {
  endpoint: string;
  /** Admin whose Facebook session is used. */
  accountId: string;
  pageId: string;
  appId: string;
  deviceId: string;
  /** 17 digits, kept as text. */
  version: string;
  userAgent?: string;
  capabilities?: number;
  clientCapabilities?: number;
  chatOn?: boolean;
  hostNameOverride?: string;
  /** What each database is asked for on a first sync (readSuitePage). */
  syncParams: Record<string, string | undefined>;
  cursors?: LineCursors;
}

/**
 * Where a batch comes from:
 *  - snapshot: the first load after a start over (newest chats, one message each);
 *  - live: pushed by the server, also what was missed while the line was down;
 *  - list / history: a page this side asked for;
 *  - sent: the answer to a send.
 */
export type BatchSource = 'snapshot' | 'live' | 'list' | 'history' | 'sent';

export interface LineBatch {
  calls: LineCall[];
  from: BatchSource;
  /** Set when this batch moved a cursor: save it only once the calls are stored. */
  cursors: LineCursors | null;
}

/** The parts of a WebSocket the line uses (the ws package and browsers both fit). */
export interface LineSocket {
  binaryType: string;
  onopen: ((e: any) => void) | null;
  onmessage: ((e: { data: any }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
  onerror: ((e: any) => void) | null;
  send(data: Uint8Array): void;
  close(): void;
  terminate?(): void;
}

export type LineErrorCode = 'AUTH' | 'TIMEOUT' | 'CLOSED' | 'REFUSED' | 'HOST';

export class LineError extends Error {
  readonly code: LineErrorCode;
  constructor(code: LineErrorCode, message: string) {
    super(message);
    this.name = 'LineError';
    this.code = code;
  }
}

export interface PageLineOptions {
  config: LineConfig;
  open: (url: string) => LineSocket;
  onBatch?: (batch: LineBatch) => void;
  /** A line that was live is gone (network, server, close()): called once. A failed connect() only rejects. */
  onClose?: (code: number) => void;
  /** The server no longer knows the cursor: changes may have been lost in between. */
  onStartOver?: (database: number) => void;
  /** Everything that does not belong to the inbox itself: the streams answer on /sr_res. */
  onTopic?: (topic: string, text: string) => void;
  /** A packet that could not be read (never the content, only what kind). */
  onBadPacket?: (info: { kind: number; bytes: number; error: string }) => void;
  /** Tests connect to their own server. */
  allowHost?: (url: URL) => boolean;
  timeoutMs?: number;
  pingMs?: number;
}

export interface ThreadMark { at: number; threadId: string }
export interface ThreadPage {
  threads: ThreadMark[];
  /** Mark for the next page; null at the end of the list. */
  next: ThreadMark | null;
}
export interface MessagePage {
  calls: LineCall[];
  /** The chat has more messages further in the direction asked for. */
  more: boolean;
}
export interface PageContactCard { id: string; name: string; picture: string }

export type SendResult =
  | { ok: true; messageId: string }
  /** uncertain: neither a confirmation nor a refusal came, so it may have been sent. Never send it again by itself. */
  | { ok: false; reason: string; uncertain: boolean };

export interface SendOptions { replyTo?: string; clientId?: string }

export const isMetaHost = (url: URL): boolean =>
  url.protocol === 'wss:' && (url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com'));

/** JSON with every BigInt written as a plain, unrounded number. */
const exact = (value: unknown): string =>
  JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `@n${v}@` : v)).replace(/"@n(\d+)@"/g, '$1');

/** Time in ms shifted by 22 bits plus noise: how Facebook clients number their own messages. */
export const newClientId = (now = Date.now()): string =>
  String((BigInt(now) << BigInt(22)) | BigInt(Math.floor(Math.random() * 4194304)));

interface Waiter<T> { resolve: (v: T) => void; reject: (e: Error) => void }

export class PageLine {
  readonly config: LineConfig;
  /** Kept with the device id: the next sign-in asks for exactly what was missed. */
  cursors: LineCursors;

  private readonly o: PageLineOptions;
  private readonly timeoutMs: number;
  private readonly pingMs: number;
  private ws: LineSocket | null = null;
  private reader = new PacketReader();
  private pinger: ReturnType<typeof setInterval> | null = null;
  /** Pings sent since the last packet came in. Counted, not timed: a busy app must not look like a dead line. */
  private unanswered = 0;
  private closed = false;
  private live = false;
  private packetId = 0;
  private requestId = 0;
  private taskId = 0;
  private readonly acks = new Map<string, Waiter<number>>();
  private readonly answers = new Map<number, Waiter<any>>();
  /** Messages asked for (rangeKey): the page follows as a push. */
  private readonly ranges = new Map<string, Waiter<MessagePage>>();
  private readonly listWaiter = new Map<'list', Waiter<LineCall[]>>();
  /** Where the list page being waited for starts, and whether it is one of the chats from ads. */
  private listAfter: ThreadMark | null = null;
  private listOfAds = false;
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(options: PageLineOptions) {
    this.o = options;
    this.config = options.config;
    this.cursors = { ...(options.config.cursors || {}) };
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.pingMs = options.pingMs ?? 10_000;
  }

  get isOpen(): boolean {
    return this.live && !this.closed;
  }

  // ─── Opening and closing ──────────────────────────────────────────────────

  private address(session: number): string {
    const url = new URL(this.config.endpoint);
    // The session goes wherever this address points, so never trust it blindly.
    if (!(this.o.allowHost ?? isMetaHost)(url)) throw new LineError('HOST', `refusing to connect to ${url.host}`);
    url.searchParams.set('sid', String(session));
    url.searchParams.set('cid', this.config.deviceId);
    return url.toString();
  }

  /** Signs in and catches up. When this resolves the line is live. */
  async connect(): Promise<void> {
    const c = this.config;
    const session = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
    const ws = this.o.open(this.address(session));
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new LineError('TIMEOUT', 'the socket did not open')), this.timeoutMs);
        ws.onopen = () => { clearTimeout(timer); resolve(); };
        ws.onerror = (e: any) => { clearTimeout(timer); reject(new LineError('CLOSED', `the socket could not be opened${e?.message ? `: ${e.message}` : ''}`)); };
        ws.onclose = (e) => { clearTimeout(timer); reject(new LineError('CLOSED', `the socket was closed (${e?.code})`)); };
      });
      ws.onmessage = (e) => this.receive(Buffer.from(e.data));
      ws.onclose = (e) => this.finish(Number(e?.code) || 0);
      ws.onerror = () => undefined; // a close always follows

      const accepted = this.wait(this.acks, 'connect', 'sign-in');
      ws.send(connectPacket('mqttwsclient', JSON.stringify({
        a: c.userAgent ?? '', u: c.accountId, s: session, cp: c.clientCapabilities ?? 3, ecp: c.capabilities ?? 10,
        chat_on: c.chatOn ?? false, fg: false, d: c.deviceId, ct: 'websocket', mqtt_sid: '', aid: Number(c.appId),
        st: ['/ls_foreground_state', '/ls_resp', '/sr_res', '/br_sr'],
        pm: [{ isBase64Publish: false, messageId: 65536, payload: JSON.stringify({ ls_fdid: '', ls_sv: c.version }), qos: 1, topic: '/ls_app_settings' }],
        dc: '', no_auto_fg: true, gas: null, pack: [], php_override: c.hostNameOverride ?? '', p: c.pageId, aids: { PAGE: c.pageId }, asi: null,
      }), KEEP_ALIVE_SEC));
      const code = await accepted;
      if (code !== 0) throw new LineError('AUTH', `Facebook refused the session (code ${code})`);

      this.unanswered = 0;
      this.pinger = setInterval(() => this.ping(), this.pingMs);
      (this.pinger as any).unref?.();
      await Promise.all([this.sync(CONTACTS), this.sync(PAGE_MAILBOX)]);
      if (this.closed) throw new LineError('CLOSED', 'connection lost while signing in');
      this.live = true;
    } catch (err) {
      this.close();
      throw err;
    }
  }

  close(): void {
    const ws = this.ws;
    if (!ws) return;
    try { ws.close(); } catch { /* already gone */ }
    // A socket that never answers its closing handshake would keep the line "open": end it here.
    this.finish(1000);
  }

  /** After sleep or a network change: does the server still answer? A line that does not is ended here. */
  async check(timeoutMs = 5000): Promise<boolean> {
    if (!this.isOpen) return false;
    const answered = this.wait(this.acks, 'alive', 'ping', timeoutMs).then(() => true, () => false);
    try { this.ws?.send(PING_PACKET); } catch { /* the timer decides */ }
    if (await answered) return true;
    this.giveUp();
    return false;
  }

  private ping(): void {
    if (this.unanswered >= SILENT_PINGS) { this.giveUp(); return; }
    this.unanswered++;
    try { this.ws?.send(PING_PACKET); } catch { /* onclose follows */ }
  }

  private giveUp(): void {
    try { (this.ws?.terminate ?? this.ws?.close)?.call(this.ws); } catch { /* already gone */ }
    this.finish(4000);
  }

  private finish(code: number): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pinger) clearInterval(this.pinger);
    this.pinger = null;
    const error = new LineError('CLOSED', `connection lost (${code})`);
    for (const map of [this.acks, this.answers, this.ranges, this.listWaiter] as Array<Map<any, Waiter<any>>>) {
      for (const w of [...map.values()]) w.reject(error);
    }
    if (this.live) this.o.onClose?.(code);
  }

  // ─── Packets ──────────────────────────────────────────────────────────────

  private wait<K, V>(map: Map<K, Waiter<V>>, key: K, what: string, timeoutMs = this.timeoutMs): Promise<V> {
    return new Promise<V>((resolve, reject) => {
      const timer = setTimeout(() => { map.delete(key); reject(new LineError('TIMEOUT', `${what}: no answer`)); }, timeoutMs);
      map.set(key, {
        resolve: (v) => { clearTimeout(timer); map.delete(key); resolve(v); },
        reject: (e) => { clearTimeout(timer); map.delete(key); reject(e); },
      });
    });
  }

  /** Resolves once the server has it. */
  publish(topic: string, body: string): Promise<number> {
    if (this.closed || !this.ws) return Promise.reject(new LineError('CLOSED', 'the line is closed'));
    this.packetId = (this.packetId % 65535) + 1;
    const id = this.packetId;
    const done = this.wait(this.acks, `4:${id}`, `sending to ${topic}`);
    this.ws.send(publishPacket(topic, id, body));
    return done;
  }

  private receive(chunk: Buffer): void {
    this.unanswered = 0;
    this.acks.get('alive')?.resolve(0);
    for (const p of this.reader.push(chunk)) {
      // One unreadable packet must not block the ones behind it.
      try { this.handle(p); } catch (e: any) { this.o.onBadPacket?.({ kind: p.kind, bytes: p.body.length, error: e?.message || String(e) }); }
    }
  }

  private handle(p: MqttPacket): void {
    if (p.kind === PACKET.CONNACK) this.acks.get('connect')?.resolve(p.body[1]);
    else if (p.kind === PACKET.PUBACK) this.acks.get(`4:${p.body.readUInt16BE(0)}`)?.resolve(0);
    else if (p.kind === PACKET.PUBLISH) {
      const m = readPublish(p);
      if (m.confirm) this.ws?.send(pubackPacket(m.confirm));
      if (m.topic === '/ls_resp') this.answer(JSON.parse(m.payload.toString('utf8')));
      else this.o.onTopic?.(m.topic, m.payload.toString('utf8'));
    }
  }

  private answer(message: any): void {
    const waiting = message?.request_id == null ? undefined : this.answers.get(message.request_id);
    if (waiting) { waiting.resolve(message); return; }
    if (!message?.payload) return;
    const calls = readCalls(message.payload);
    const moved = this.remember(calls).moved;
    // A page of the chat list carries message ranges too: those answer nobody.
    const list = isListPage(calls);
    const page = list ? undefined : calls.flatMap(rangeAnswers).find((r) => this.ranges.has(r.key));
    this.hand(calls, page ? 'history' : list ? 'list' : 'live', moved);
    if (page) this.ranges.get(page.key)?.resolve({ calls, more: page.more });
    // News about a chat above the mark is not the page that was asked for, nor is a page of the other list.
    if (list && isListOfAds(calls) === this.listOfAds && !threadsOf(calls).some((t) => this.listAfter && t.at > this.listAfter.at)) {
      this.listWaiter.get('list')?.resolve(calls);
    }
  }

  private hand(calls: LineCall[], from: BatchSource, moved: boolean): void {
    this.o.onBatch?.({ calls, from, cursors: moved ? { ...this.cursors } : null });
  }

  /** Every batch says where the next one starts, and whether the server wants the parameters again. */
  private remember(calls: LineCall[]): { startOver: boolean; wantsParams: boolean; moved: boolean } {
    const next = { startOver: false, wantsParams: false, moved: false };
    for (const { name, args } of calls) {
      const v4 = name === 'executeFirstBlockForSyncTransactionV4';
      if (!v4 && name !== 'executeFirstBlockForSyncTransaction') continue;
      const cursor = args[3];
      if (cursor && cursor !== 'dummy_cursor' && this.cursors[args[0]] !== cursor) {
        this.cursors[args[0]] = String(cursor);
        next.moved = true;
      }
      if (String(args[v4 ? 5 : 4]) === '3') next.startOver = true;
      if (args[v4 ? 6 : 5] === true) next.wantsParams = true;
    }
    return next;
  }

  private async request(type: number, payload: string): Promise<LineCall[]> {
    const id = ++this.requestId;
    const answer = this.wait(this.answers, id, 'request');
    answer.catch(() => undefined);
    await this.publish('/ls_req', JSON.stringify({ app_id: String(this.config.appId), payload, request_id: id, type }));
    const message = await answer;
    return message.payload ? readCalls(message.payload) : [];
  }

  /**
   * Asks until an answer that began from a cursor is accepted: from then on the server pushes changes by itself,
   * beginning with everything missed since that cursor.
   */
  private async sync(database: number): Promise<void> {
    let withParams = !this.cursors[database];
    for (let round = 0; round < 6; round++) {
      const calls = await this.request(withParams ? 1 : 2, exact({
        database, epoch_id: BigInt(newClientId()), failure_count: null, last_applied_cursor: this.cursors[database] ?? null,
        sync_params: withParams ? this.config.syncParams?.[database] ?? '{"locale":"en_US"}' : null, version: BigInt(this.config.version),
      }));
      const next = this.remember(calls);
      this.hand(calls, withParams ? 'snapshot' : 'live', next.moved);
      if (next.startOver) this.o.onStartOver?.(database);
      else if (!withParams) return;
      withParams = next.startOver && next.wantsParams;
    }
    throw new LineError('TIMEOUT', `database ${database} never caught up`);
  }

  // ─── Tasks ────────────────────────────────────────────────────────────────

  private tasks(list: Array<{ label: string; queue: string; payload: Record<string, unknown> }>): Promise<LineCall[]> {
    return this.request(3, JSON.stringify({
      epoch_id: newClientId(), version_id: this.config.version,
      tasks: list.map(({ label, queue, payload }) => ({
        failure_count: null, label, queue_name: queue, task_id: ++this.taskId, payload: exact(payload),
      })),
    }));
  }

  /** For tasks that only fail or work: the server names the failure in handleFailedTask. */
  private async task(label: string, queue: string, payload: Record<string, unknown>): Promise<LineCall[]> {
    const calls = await this.tasks([{ label, queue, payload }]);
    const failed = calls.find((c) => c.name === 'handleFailedTask');
    if (failed) throw new LineError('REFUSED', String(failed.args[2] || 'the server refused the request'));
    return calls;
  }

  /** One request at a time per key: the pages are recognised by their chat, not by a request id. */
  private inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(run, run);
    const settled = next.catch(() => undefined).then(() => { if (this.chains.get(key) === settled) this.chains.delete(key); });
    this.chains.set(key, settled);
    return next;
  }

  /** The newest chats, or the ones after a known chat, each with its newest message. `ads`: only those that came from an ad. */
  loadThreads(after?: ThreadMark | null, { ads = false }: { ads?: boolean } = {}): Promise<ThreadPage> {
    return this.inTurn('list', async () => {
      this.listAfter = after ?? null;
      this.listOfAds = ads;
      const arrived = this.wait(this.listWaiter, 'list', 'loading the chat list');
      arrived.catch(() => undefined);
      const answered = await this.task('313', 'trq', {
        cursor: this.cursors[PAGE_MAILBOX] ?? null, filter: ads ? FROM_ADS : 0, // an empty text is refused
        filter_value: '', is_after: 0, parent_thread_key: 0,
        reference_activity_timestamp: after?.at ?? NEWEST, reference_thread_key: BigInt(after?.threadId || 0),
        secondary_filter: MESSENGER_FILTER, sync_group: PAGE_MAILBOX,
      }).catch((err) => { this.listWaiter.get('list')?.reject(err); throw err; });
      let calls = answered;
      if (isListPage(answered)) {
        this.hand(answered, 'list', this.remember(answered).moved);
        // Whoever stores the page may have ended the line because it could not: then this page does not count.
        if (this.closed) throw new LineError('CLOSED', 'the line was closed');
        this.listWaiter.get('list')?.resolve(answered);
      } else calls = await arrived;
      return threadPage(calls, after, ads);
    });
  }

  /**
   * About 20 messages of one chat before a time (the newest of them), or after it (the oldest of them). The time itself
   * is left out. Any time will do: the server does not need to know a message there. The answer is empty: the messages
   * follow as a push, and only on a line that is already live.
   */
  loadMessages(threadId: string, { at, newer = false }: { at: number; newer?: boolean }): Promise<MessagePage> {
    return this.inTurn(`mrq.${threadId}`, async () => {
      const key = rangeKey(threadId, newer, at);
      const arrived = this.wait(this.ranges, key, 'loading messages');
      arrived.catch(() => undefined);
      await this.task('228', `mrq.${threadId}`, {
        thread_key: BigInt(threadId), direction: newer ? 1 : 0, reference_timestamp_ms: at, reference_message_id: '',
        sync_group: PAGE_MAILBOX, cursor: this.cursors[PAGE_MAILBOX] ?? null,
      }).catch((err) => { this.ranges.get(key)?.reject(err); throw err; });
      return arrived;
    });
  }

  /** Asks for the labels of a chat, Facebook's own ones about ads among them: the answer goes the way of every batch. */
  async loadLabels(threadId: string): Promise<void> {
    const calls = await this.task('820', 'fetch_business_thread_labels', { thread_key: BigInt(threadId), sync_group: PAGE_MAILBOX });
    this.hand(calls, 'list', this.remember(calls).moved);
  }

  async loadContact(id: string): Promise<PageContactCard | null> {
    const calls = await this.task('207', 'cpq_v2', { contact_id: BigInt(id) });
    const card = calls.find((c) => c.name === 'deleteThenInsertContact')?.args;
    return card ? { id: String(card[0]), name: String(card[9] ?? ''), picture: String(card[5] ?? card[2] ?? '') } : null;
  }

  async markRead(threadId: string, at: number): Promise<void> {
    await this.task('21', threadId, { thread_id: BigInt(threadId), last_read_watermark_ts: at, offline_threading_id: null, sync_group: PAGE_MAILBOX });
  }

  /** The Page's own reaction on a message. Without an emoji it is taken back. */
  async react(threadId: string, messageId: string, emoji = ''): Promise<void> {
    await this.task('29', `reaction:${messageId}`, {
      thread_key: BigInt(threadId), timestamp_ms: Date.now(), message_id: messageId, actor_id: BigInt(this.config.pageId), reaction: emoji,
      reaction_style: null, sync_group: PAGE_MAILBOX, send_attribution: PAGE_INBOX_SOURCE, dataclass_params: null, attachment_fbid: null,
    });
  }

  sendText(threadId: string, text: string, options?: SendOptions): Promise<SendResult> {
    return this.send(threadId, { send_type: 1, text }, options);
  }

  /** Photos, videos and files: they go up over HTTP first, this sends the ids the upload gave back. */
  sendFiles(threadId: string, fileIds: string[], options?: SendOptions): Promise<SendResult> {
    return this.send(threadId, { send_type: 3, text: null, attachment_fbids: fileIds.map((id) => BigInt(id)) }, options);
  }

  private async send(threadId: string, content: Record<string, unknown>, { replyTo, clientId = newClientId() }: SendOptions = {}): Promise<SendResult> {
    if (!this.isOpen) throw new LineError('CLOSED', 'the line is closed'); // nothing left this machine
    let calls: LineCall[];
    try {
      calls = await this.tasks([{ label: '46', queue: threadId, payload: {
        thread_id: threadId, otid: clientId, source: PAGE_INBOX_SOURCE,
        sync_group: PAGE_MAILBOX, mark_thread_read: 1, ...content,
        ...(replyTo ? { reply_metadata: { reply_source_attachment_id: null, reply_source_id: replyTo, reply_source_type: 1, reply_type: 0 } } : {}),
      } }]);
    } catch (err: any) {
      // It was on its way when the answer stayed out: only the chat itself can tell whether it arrived.
      if (err instanceof LineError && (err.code === 'TIMEOUT' || err.code === 'CLOSED')) return { ok: false, reason: err.message, uncertain: true };
      throw err;
    }
    this.hand(calls, 'sent', this.remember(calls).moved);
    const failed = calls.find((c) => c.name === 'markOptimisticMessageFailed') ?? calls.find((c) => c.name === 'handleFailedTask');
    // "Optimsitic" is Facebook's own spelling.
    const sent = calls.find((c) => /^replaceOptim(si|is)ticMessage$/.test(c.name) && String(c.args[0]) === clientId);
    if (sent) return { ok: true, messageId: String(sent.args[1]) };
    const reason = failed?.args[failed.name === 'handleFailedTask' ? 2 : 1];
    return { ok: false, reason: String(reason || 'not confirmed'), uncertain: !failed };
  }
}

/** A page of the chat list says how far the list is known now. */
const isListPage = (calls: LineCall[]): boolean => calls.some((c) => c.name === 'updateFilteredThreadsRanges');
const isListOfAds = (calls: LineCall[]): boolean => calls.some((c) => c.name === 'updateFilteredThreadsRanges' && Number(c.args[2]) === FROM_ADS);

const threadsOf = (calls: LineCall[]): ThreadMark[] => calls.filter((c) => c.name === 'deleteThenInsertThread' && c.args[7])
  .map((c) => ({ threadId: String(c.args[7]), at: Number(c.args[0]) || 0 }));

const rangeKey = (threadId: unknown, newer: boolean, at: unknown): string => `${threadId} ${newer ? 'after' : 'before'} ${Number(at)}`;

/** The questions a batch may answer: each range repeats the time it was asked for. */
function rangeAnswers({ name, args }: LineCall): Array<{ key: string; more: boolean }> {
  if (name === 'insertNewMessageRange') {
    return [{ key: rangeKey(args[0], false, args[6]), more: args[7] === true }, { key: rangeKey(args[0], true, args[5]), more: args[8] === true }];
  }
  // Nothing there: the server only says so with this call, in an otherwise empty batch.
  if (name === 'updateExistingMessageRange') return [{ key: rangeKey(args[0], args[2] === true, args[1]), more: false }];
  return [];
}

/** Reads the chats of a list page and where the next one starts. */
function threadPage(calls: LineCall[], after: ThreadMark | null | undefined, ads: boolean): ThreadPage {
  const threads = threadsOf(calls);
  // Column 3 = oldest activity the server considers known; 1 (or less) = the whole list is known.
  const known = Number(calls.find((c) => c.name === 'updateFilteredThreadsRanges' && (Number(c.args[2]) === FROM_ADS) === ads)?.args[3]);
  const last = threads.reduce<ThreadMark | null>((low, t) => (!low || t.at < low.at ? t : low), null);
  const stuck = !!last && !!after && last.at === after.at && last.threadId === after.threadId;
  return { threads, next: !last || stuck || (Number.isFinite(known) && known <= 1) ? null : last };
}
