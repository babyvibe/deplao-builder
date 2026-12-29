/**
 * FacebookPageService (main process): opens, watches and closes the line of every Facebook Page account.
 *
 *  - One line per Page (line/PageLine), signed in with the session of a Messenger account of this Deplao. Nothing of that
 *    session is kept with the Page: signing in to Messenger again brings the Page back, removing it stops the Page.
 *  - A line that breaks is opened again after 2, 5, 15 seconds... up to 5 minutes, at once when the computer wakes up.
 *    The server then sends exactly what was missed (device id + place reached, accounts/fbpTables).
 *  - A session Facebook does not take any more waits for the person: status auth_error, no more tries.
 *  - A manual disconnect holds until connect. Quitting writes nothing: what was not stored comes again next time.
 *
 * Everything outside is passed in, so the life of a Page is tested with a stand-in server (src/__tests__/facebookPage).
 */
import { randomUUID } from 'crypto';
import type { FbpAccountStatus, FbpAccountStatusInfo, FbpManagedPage } from '../../models/facebookPage';
import { fbpAccountId, fbpPageId, pageIdFromInput } from '../../shared/facebookPage/ids';
import { tr } from '../../shared/i18n';
import { BridgeError } from '../bridges/BridgeError';
import { listFbpAccounts, saveFbpAccount, saveFbpAccountCard, type FbpAccountsDb, type SavedFbpAccount } from './accounts/fbpAccounts';
import { deleteFbpAccountRows, ensureFbpTables, fbpBinding, fbpBindingsOfHost, fbpSyncState, restartFbpList } from './accounts/fbpTables';
import type { GraphQuestion } from './comments/commentDocs';
import { fbpLog, fbpWarn, reasonOf } from './fbpDeps';
import type { FbpEventType } from './fbpEvents';
import { LineError, PAGE_MAILBOX, PageLine, type LineBatch, type LineSocket, type PageLineOptions } from './line/PageLine';
import { SessionError, type HostDb, type HostSession, type LoadedPage, type SessionReason } from './session/hostSession';
import type { UploadAnswer } from './session/suiteFiles';
import type { GraphAnswer, PhotoAnswer } from './session/suiteGraph';
import type { SuiteSession } from './session/suiteSession';

/** Waits before each new try; the last one repeats. */
const RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000];
/** For what only changes at Facebook's side: the role of the admin, a new version of the page. */
const SLOW_RETRY_MS = 30 * 60_000;
/** A line that held this long was a good one: the next break starts with the shortest wait again. */
const STEADY_MS = 60_000;
/** The settings of the inbox page (1.8 MB) serve quick reconnects too. */
const SUITE_MAX_AGE_MS = 6 * 3_600_000;

export interface FbpBroadcaster {
  connected(accountId: string): void;
  disconnected(accountId: string, reason: string): void;
  listenerDead(accountId: string, reason: string): void;
  accountProfile(accountId: string, profile: { full_name?: string; avatar_url?: string }): void;
}

export interface FacebookPageServiceDeps {
  db: () => FbpAccountsDb;
  openHostSession: (db: HostDb, hostAccountId: string, pageAccountId?: string) => HostSession;
  loadSuite: (host: HostSession, pageId: string) => Promise<SuiteSession>;
  loadManagedPages: (host: HostSession) => Promise<{ pages: FbpManagedPage[]; more: boolean }>;
  openSocket: (host: HostSession, url: string) => LineSocket;
  uploadFile: (host: HostSession, suite: SuiteSession, pageId: string, file: string, voice: boolean) => Promise<UploadAnswer>;
  downloadFile: (url: string, target: string, agent?: any) => Promise<void>;
  askGraph: (host: HostSession, suite: SuiteSession, pageId: string, question: GraphQuestion, timeoutMs?: number) => Promise<GraphAnswer>;
  uploadCommentPhoto: (host: HostSession, suite: SuiteSession, profileId: string, placeId: string, file: string) => Promise<PhotoAnswer>;
  loadPage: (host: HostSession, url: string) => Promise<LoadedPage>;
  ingest: (accountId: string, batch: LineBatch) => unknown;
  startHistory: (accountId: string) => unknown;
  stopHistory: (accountId: string) => void;
  startComments: (accountId: string) => unknown;
  stopComments: (accountId: string) => void;
  /** What the line brings besides the inbox: the live comments. */
  onTopic: (accountId: string, topic: string, text: string) => void;
  emit: (type: FbpEventType, accountId: string, data: unknown) => void;
  broadcaster: FbpBroadcaster;
  now?: () => number;
  /** Tests: shorter waits, their own server. */
  retryMs?: number[];
  staggerMs?: number;
  line?: Pick<PageLineOptions, 'allowHost' | 'timeoutMs' | 'pingMs'>;
}

interface Slot {
  accountId: string;
  pageId: string;
  status: FbpAccountStatusInfo;
  line: PageLine | null;
  /** The session the line was opened with. */
  host: HostSession | null;
  suite: SuiteSession | null;
  /** The inbox page is being loaded: everybody who needs its tokens waits for the one load. */
  loading: Promise<SuiteSession> | null;
  clockOffset: number;
  /** Counts every start and stop: an attempt that ends after a newer one changes nothing. */
  turn: number;
  opening: Promise<boolean> | null;
  timer: ReturnType<typeof setTimeout> | null;
  tries: number;
  /** Sign-ins refused in a row. */
  refused: number;
  liveSince: number;
  manualOff: boolean;
}

/** What went wrong, as the screens show it. */
export function sessionText(reason: string): string {
  switch (reason) {
    case 'no_host': return tr('Tài khoản Messenger dùng để mở Page này không còn trong Deplao. Hãy thêm lại Page bằng một tài khoản Messenger đang có.');
    case 'signed_out': return tr('Phiên Facebook đã hết hạn. Hãy đăng nhập lại tài khoản Messenger quản trị Page, Page sẽ tự kết nối lại.');
    case 'checkpoint': return tr('Facebook yêu cầu xác minh tài khoản quản trị Page. Mở facebook.com để xác minh, rồi bấm Kết nối lại.');
    case 'no_access': return tr('Tài khoản Messenger này không mở được hộp thư của Page. Hãy kiểm tra lại quyền quản trị Page.');
    case 'page_changed': return tr('Facebook vừa đổi trang hộp thư nên Deplao chưa đọc được. Hãy cập nhật Deplao bản mới nhất.');
    case 'network': return tr('Mất kết nối Facebook, đang thử lại.');
    case 'manual': return tr('Đã ngắt kết nối.');
    default: return '';
  }
}

export class FacebookPageService {
  private readonly deps: FacebookPageServiceDeps;
  private readonly slots = new Map<string, Slot>();
  private readonly starts = new Set<ReturnType<typeof setTimeout>>();
  private quitting = false;

  constructor(deps: FacebookPageServiceDeps) {
    this.deps = deps;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private slot(accountId: string): Slot {
    let slot = this.slots.get(accountId);
    if (!slot) {
      slot = {
        accountId, pageId: fbpPageId(accountId), status: { accountId, status: 'stopped', updatedAt: 0 }, line: null, host: null, suite: null,
        loading: null, clockOffset: 0, turn: 0, opening: null, timer: null, tries: 0, refused: 0, liveSince: 0, manualOff: false,
      };
      this.slots.set(accountId, slot);
    }
    return slot;
  }

  // ─── Status ───────────────────────────────────────────────────────────────

  getStatus(accountId: string): FbpAccountStatusInfo {
    return this.slots.get(accountId)?.status ?? { accountId, status: 'stopped', updatedAt: 0 };
  }

  listStatuses(): FbpAccountStatusInfo[] {
    return listFbpAccounts(this.deps.db()).map((a) => this.getStatus(String(a.zalo_id)));
  }

  isOnline(accountId: string): boolean {
    return !!this.slots.get(accountId)?.line?.isOpen;
  }

  /** Status of a Page for the screens of this machine, with the Messenger account that opens it. */
  describe(accountId: string): FbpAccountStatusInfo & { online: boolean; hostAccountId: string } {
    const db = this.deps.db();
    ensureFbpTables(db);
    return { ...this.getStatus(accountId), online: this.isOnline(accountId), hostAccountId: fbpBinding(db, accountId)?.hostAccountId ?? '' };
  }

  /** Online, or about to be: a try is running or waits for its turn. */
  isConnected(accountId: string): boolean {
    const slot = this.slots.get(accountId);
    return !!slot && (!!slot.line?.isOpen || !!slot.opening || !!slot.timer);
  }

  private setStatus(slot: Slot, status: FbpAccountStatus, reason = ''): void {
    if (this.quitting) return;
    const message = sessionText(reason);
    slot.status = {
      accountId: slot.accountId, status, ...(reason ? { reason } : {}), ...(message ? { message } : {}), ...(reason === 'manual' ? { manual: true } : {}),
      updatedAt: this.now(),
    };
    this.deps.emit('accountStatus', slot.accountId, { ...slot.status, online: this.isOnline(slot.accountId) });
  }

  // ─── What the other parts of the channel use ──────────────────────────────

  /** The open line of a Page. */
  line(accountId: string): PageLine {
    const line = this.slots.get(accountId)?.line;
    if (!line?.isOpen) throw new BridgeError('NOT_CONNECTED', tr('Page chưa kết nối với Facebook'));
    return line;
  }

  serverNow(accountId: string): number {
    return this.now() + (this.slots.get(accountId)?.clockOffset ?? 0);
  }

  /** The tokens of the inbox page. */
  private async tokens(slot: Slot, host: HostSession): Promise<SuiteSession> {
    if (slot.suite) return slot.suite;
    slot.loading ??= this.deps.loadSuite(host, slot.pageId)
      .then((suite) => { if (slot.host === host) slot.suite = suite; return suite; })
      .finally(() => { slot.loading = null; });
    try {
      return await slot.loading;
    } catch (err) {
      if (err instanceof SessionError) throw new BridgeError('AUTH_EXPIRED', sessionText(err.reason));
      throw new BridgeError('NETWORK', tr('Không kết nối được Facebook, bạn thử lại nhé'));
    }
  }

  /** A request beside the line. `tired`: its form token ran out, so the page is loaded again and the request made once more. */
  private async request<T>(
    accountId: string, send: (host: HostSession, suite: SuiteSession, pageId: string) => Promise<T>, tired: (answer: T) => boolean,
  ): Promise<T> {
    this.line(accountId);
    const slot = this.slot(accountId);
    const host = slot.host!;
    const suite = await this.tokens(slot, host);
    const answer = await send(host, suite, slot.pageId);
    if (!tired(answer)) return answer;
    if (slot.suite === suite) slot.suite = null;
    return send(host, await this.tokens(slot, host), slot.pageId);
  }

  /** Sends a file up and returns the id a message carries it with. */
  async upload(accountId: string, file: string, { voice = false }: { voice?: boolean } = {}): Promise<string> {
    const answer = await this.request(accountId, (host, suite, pageId) => this.deps.uploadFile(host, suite, pageId, file, voice),
      (a) => 'error' in a && !!a.signIn);
    if ('id' in answer) return answer.id;
    throw new BridgeError('BAD_REQUEST', tr('Facebook không nhận tệp này: {{reason}}', { reason: answer.error }));
  }

  /** A question about posts and comments, asked as the Page. */
  graph(accountId: string, question: GraphQuestion, timeoutMs?: number): Promise<GraphAnswer> {
    return this.request(accountId, (host, suite, pageId) => this.deps.askGraph(host, suite, pageId, question, timeoutMs),
      (a) => 'problem' in a && a.problem === 'sign_in');
  }

  /** Sends a photo up that a comment then carries. */
  uploadPhoto(accountId: string, profileId: string, placeId: string, file: string): Promise<PhotoAnswer> {
    return this.request(accountId, (host, suite) => this.deps.uploadCommentPhoto(host, suite, profileId, placeId, file),
      (a) => 'problem' in a && a.problem === 'sign_in');
  }

  /** The page behind an address of Facebook, as the admin's browser gets it. */
  async openLink(accountId: string, url: string): Promise<string> {
    this.line(accountId);
    try {
      return (await this.deps.loadPage(this.slot(accountId).host!, url)).html;
    } catch (err: any) {
      if (err instanceof SessionError) throw new BridgeError('AUTH_EXPIRED', sessionText(err.reason));
      if ([404, 410].includes(Number(err?.response?.status))) throw new BridgeError('NOT_FOUND', tr('Facebook không còn trang này'));
      throw new BridgeError('NETWORK', tr('Không kết nối được Facebook, bạn thử lại nhé'));
    }
  }

  download(accountId: string, url: string, target: string): Promise<void> {
    return this.deps.downloadFile(url, target, this.slots.get(accountId)?.host?.agent);
  }

  // ─── Connecting ───────────────────────────────────────────────────────────

  /** Opens the line of a Page now. false = not yet (the status says why, and whether it is tried again). */
  connect(accountId: string): Promise<boolean> {
    const slot = this.slot(accountId);
    Object.assign(slot, { manualOff: false, tries: 0, refused: 0 });
    return this.open(slot);
  }

  private open(slot: Slot): Promise<boolean> {
    if (this.quitting) return Promise.resolve(false);
    if (slot.line?.isOpen) return Promise.resolve(true);
    this.clearTimer(slot);
    if (!slot.opening) {
      const opening = this.openLine(slot).finally(() => { if (slot.opening === opening) slot.opening = null; });
      slot.opening = opening;
    }
    return slot.opening;
  }

  private async openLine(slot: Slot): Promise<boolean> {
    const turn = ++slot.turn;
    const current = () => !this.quitting && slot.turn === turn;
    let line: PageLine | null = null;
    // The first await comes before the status: `opening` is set by then.
    await Promise.resolve();
    if (!current()) return false;
    this.setStatus(slot, 'connecting');
    try {
      const db = this.deps.db();
      ensureFbpTables(db);
      const binding = fbpBinding(db, slot.accountId);
      if (!binding) throw new SessionError('no_host');
      const host = this.deps.openHostSession(db, binding.hostAccountId, slot.accountId);
      const suite = await this.suiteFor(slot, host);
      if (!current()) return false;
      const state = fbpSyncState(db, slot.accountId, randomUUID);
      line = new PageLine({
        ...this.deps.line,
        config: { ...suite.config, pageId: slot.pageId, deviceId: state.deviceId, cursors: state.cursors },
        open: (url) => this.deps.openSocket(host, url),
        onBatch: (batch) => this.store(slot, line!, batch),
        onStartOver: (database) => { if (database === PAGE_MAILBOX && current()) restartFbpList(db, slot.accountId); },
        onClose: () => this.lineClosed(slot, line!),
        onTopic: (topic, text) => { if (slot.line === line) this.deps.onTopic(slot.accountId, topic, text); },
        onBadPacket: (info) => fbpWarn(`packet of kind ${info.kind} skipped: ${info.error}`),
      });
      slot.line = line;
      slot.host = host;
      await line.connect();
      if (current()) {
        this.live(slot);
        return true;
      }
    } catch (err) {
      if (current()) {
        slot.line = null;
        this.failed(slot, err);
      }
    }
    line?.close();
    return false;
  }

  private async suiteFor(slot: Slot, host: HostSession): Promise<SuiteSession> {
    const known = slot.suite;
    if (known && slot.host?.cookie === host.cookie && this.now() - known.loadedAt < SUITE_MAX_AGE_MS) return known;
    const suite = await this.deps.loadSuite(host, slot.pageId);
    slot.suite = suite;
    slot.clockOffset = suite.clockOffset;
    return suite;
  }

  /** Stores what the line brought. If that is not possible the line ends: the server sends it again next time. */
  private store(slot: Slot, line: PageLine, batch: LineBatch): void {
    if (this.quitting || slot.line !== line) return;
    try {
      this.deps.ingest(slot.accountId, batch);
    } catch (err) {
      fbpWarn(`${slot.accountId}: could not store, the line is closed: ${reasonOf(err)}`);
      line.close();
    }
  }

  private live(slot: Slot): void {
    Object.assign(slot, { liveSince: this.now(), refused: 0 });
    fbpLog(`${slot.accountId} connected`);
    this.deps.db().setListenerActive(slot.accountId, true);
    this.setStatus(slot, 'connected');
    this.deps.broadcaster.connected(slot.accountId);
    this.showCard(slot);
    void this.deps.startHistory(slot.accountId);
    void this.deps.startComments(slot.accountId);
  }

  /** The inbox page names the Page and brings a picture link that works. */
  private showCard({ accountId, suite }: Slot): void {
    const card = suite?.card;
    if (!card || !saveFbpAccountCard(this.deps.db(), accountId, card)) return;
    this.deps.broadcaster.accountProfile(accountId, { full_name: card.name, ...(card.picture ? { avatar_url: card.picture } : {}) });
  }

  private lineClosed(slot: Slot, line: PageLine): void {
    if (slot.line !== line) return;
    slot.line = null;
    this.stopWork(slot);
    if (this.quitting) return;
    if (this.now() - slot.liveSince > STEADY_MS) slot.tries = 0;
    this.setStatus(slot, 'disconnected', 'network');
    this.deps.broadcaster.disconnected(slot.accountId, 'network');
    this.tryLater(slot);
  }

  private failed(slot: Slot, err: unknown): void {
    fbpWarn(`${slot.accountId} could not connect: ${reasonOf(err)}`);
    slot.suite = null; // whatever it was, old settings may be part of it
    let reason: SessionReason | 'network' = err instanceof SessionError ? err.reason : err instanceof LineError && err.code === 'AUTH' ? 'signed_out' : 'network';
    // Facebook shows a signed-out page now and then: the person is only asked when it says so twice in a row.
    if (reason === 'signed_out' && ++slot.refused < 2) reason = 'network';
    if (reason === 'no_host' || reason === 'signed_out' || reason === 'checkpoint') { this.needPerson(slot, reason); return; }
    this.setStatus(slot, 'disconnected', reason);
    this.tryLater(slot, reason === 'network' ? undefined : SLOW_RETRY_MS);
  }

  /** Only the person can go on from here: no more tries until the Messenger account is signed in, or connect(). */
  private needPerson(slot: Slot, reason: SessionReason): void {
    if (this.quitting) return;
    this.clearTimer(slot);
    this.setStatus(slot, 'auth_error', reason);
    this.deps.db().setListenerActive(slot.accountId, false);
    this.deps.broadcaster.listenerDead(slot.accountId, 'session_invalid');
  }

  private tryLater(slot: Slot, delayMs?: number): void {
    const waits = this.deps.retryMs ?? RETRY_MS;
    const wait = delayMs ?? waits[Math.min(slot.tries++, waits.length - 1)] * (0.8 + Math.random() * 0.4);
    this.clearTimer(slot);
    slot.timer = setTimeout(() => { slot.timer = null; void this.open(slot); }, wait);
    (slot.timer as any).unref?.();
  }

  private clearTimer(slot: Slot): void {
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;
  }

  /** Ends the line and every attempt of a Page, without a word to anybody. */
  private stop(slot: Slot): void {
    slot.turn++;
    slot.opening = null;
    this.clearTimer(slot);
    const line = slot.line;
    slot.line = null;
    this.stopWork(slot);
    line?.close();
  }

  /** Whatever goes on behind the scenes needs the line. */
  private stopWork(slot: Slot): void {
    this.deps.stopHistory(slot.accountId);
    this.deps.stopComments(slot.accountId);
  }

  // ─── The life of the app ──────────────────────────────────────────────────

  /** App start: every Page in use, one after the other. */
  async reconnectAll(): Promise<void> {
    const stagger = this.deps.staggerMs ?? 3_000;
    listFbpAccounts(this.deps.db()).forEach((account, i) => {
      const slot = this.slot(String(account.zalo_id));
      const timer = setTimeout(() => {
        this.starts.delete(timer);
        if (!slot.manualOff) void this.open(slot);
      }, stagger * (i + 1));
      (timer as any).unref?.();
      this.starts.add(timer);
    });
  }

  /** The computer woke up: lines that no longer answer end here, and nobody waits for a next try. */
  onResume(): void {
    for (const slot of this.slots.values()) {
      if (this.quitting || slot.manualOff) continue;
      if (slot.line?.isOpen) void slot.line.check(4_000);
      else if (slot.timer) { slot.tries = 0; this.tryLater(slot); }
    }
  }

  onQuit(): void {
    this.quitting = true;
    for (const timer of this.starts) clearTimeout(timer);
    this.starts.clear();
    for (const slot of this.slots.values()) this.stop(slot);
  }

  /** The person stops the Page: it stays off until connect(). */
  disconnect(accountId: string): void {
    const slot = this.slot(accountId);
    slot.manualOff = true;
    this.stop(slot);
    this.setStatus(slot, 'stopped', 'manual');
    this.deps.broadcaster.disconnected(accountId, 'manual');
  }

  /** The account leaves Deplao. The shared tables are the caller's; without `deleteData` everything here is kept too. */
  remove(accountId: string, { deleteData }: { deleteData: boolean }): void {
    const slot = this.slots.get(accountId);
    if (slot) this.stop(slot);
    this.slots.delete(accountId);
    if (deleteData) deleteFbpAccountRows(this.deps.db(), accountId);
  }

  /** Opens the line again with what is stored now (session, proxy). Throws when that fails. */
  async applyProxy(accountId: string): Promise<void> {
    const slot = this.slot(accountId);
    if (slot.manualOff) return;
    if (!(await this.restart(slot))) throw new Error(slot.status.message || tr('Mất kết nối Facebook, đang thử lại.'));
  }

  private restart(slot: Slot): Promise<boolean> {
    this.stop(slot);
    slot.suite = null;
    return this.connect(slot.accountId);
  }

  // ─── The Messenger account behind a Page ──────────────────────────────────

  private pagesOf(hostAccountId: string): Slot[] {
    const db = this.deps.db();
    const inUse = new Set(listFbpAccounts(db).map((a) => String(a.zalo_id)));
    if (!inUse.size) return []; // no Page in this Deplao: no tables to create either
    ensureFbpTables(db);
    return fbpBindingsOfHost(db, hostAccountId).filter((b) => inUse.has(b.accountId)).map((b) => this.slot(b.accountId));
  }

  /** It signed in again, or its proxy changed: its Pages go on with that. */
  hostChanged(hostAccountId: string): void {
    for (const slot of this.pagesOf(hostAccountId)) if (!slot.manualOff) void this.restart(slot);
  }

  /** The person got it connected again (verified it, for example): Pages that waited for that try once more. */
  hostReady(hostAccountId: string): void {
    for (const slot of this.pagesOf(hostAccountId)) if (slot.status.status === 'auth_error') void this.restart(slot);
  }

  /** It was signed out or removed: its Pages stop and say why. */
  hostSignedOut(hostAccountId: string): void {
    for (const slot of this.pagesOf(hostAccountId)) {
      if (slot.manualOff) continue;
      this.stop(slot);
      Object.assign(slot, { suite: null, host: null });
      this.needPerson(slot, 'signed_out');
    }
  }

  // ─── Adding Pages ─────────────────────────────────────────────────────────

  /** Runs a question to Facebook with the session of a Messenger account; its failures get a text the screen can show. */
  private async ask<T>(hostAccountId: string, question: (host: HostSession) => Promise<T>): Promise<T> {
    try {
      return await question(this.deps.openHostSession(this.deps.db(), hostAccountId));
    } catch (err) {
      fbpWarn(`question to Facebook failed: ${reasonOf(err)}`);
      if (err instanceof BridgeError) throw err;
      if (err instanceof SessionError) throw new BridgeError(err.reason === 'no_access' ? 'NOT_FOUND' : 'AUTH_EXPIRED', sessionText(err.reason));
      throw new BridgeError('NETWORK', tr('Không kết nối được Facebook, bạn thử lại nhé'));
    }
  }

  /** The Pages a Messenger account manages; `added`: already in Deplao. */
  async listPages(hostAccountId: string): Promise<{ pages: Array<FbpManagedPage & { added: boolean }>; more: boolean }> {
    const { pages, more } = await this.ask(hostAccountId, (host) => this.deps.loadManagedPages(host));
    const inUse = new Set(listFbpAccounts(this.deps.db()).map((a) => String(a.zalo_id)));
    return { more, pages: pages.map((p) => ({ ...p, added: inUse.has(fbpAccountId(p.pageId)) })) };
  }

  /** A Page by its id or its inbox link: opens its inbox once to see whether the account may. */
  async checkPage(hostAccountId: string, input: string): Promise<FbpManagedPage & { added: boolean }> {
    const pageId = pageIdFromInput(input);
    if (!pageId) throw new BridgeError('BAD_REQUEST', tr('Không thấy mã Page trong link này. Mở hộp thư của Page trên Meta Business Suite rồi chép link trên thanh địa chỉ.'));
    const suite = await this.ask(hostAccountId, (host) => this.deps.loadSuite(host, pageId));
    const added = listFbpAccounts(this.deps.db()).some((a) => a.zalo_id === fbpAccountId(pageId));
    return { pageId, profileId: '', name: suite.card?.name || pageId, avatarUrl: suite.card?.picture || '', unread: 0, added };
  }

  /** Adds Pages (or gives known ones another Messenger account) and connects them, one after the other. */
  addPages(hostAccountId: string, pages: Array<Pick<FbpManagedPage, 'pageId'> & Partial<FbpManagedPage>>, proxyId?: number | null): SavedFbpAccount[] {
    const db = this.deps.db();
    if (!db.getFBAccountByFacebookId(hostAccountId)) throw new BridgeError('BAD_REQUEST', sessionText('no_host'));
    const saved = pages.filter((p) => fbpAccountId(p?.pageId)).map((p) => saveFbpAccount(db, p, hostAccountId, { proxyId, now: this.now() }));
    if (!saved.length) throw new BridgeError('BAD_REQUEST', tr('Chưa chọn Page nào'));
    void (async () => {
      for (const { accountId } of saved) await this.restart(this.slot(accountId)).catch(() => false);
    })();
    return saved;
  }
}

// ─── The one the app uses ───────────────────────────────────────────────────

let instance: FacebookPageService | null = null;

export function getFacebookPageService(): FacebookPageService {
  if (instance) return instance;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const DatabaseService = (require('../database/DatabaseService') as typeof import('../database/DatabaseService')).default;
  const EventBroadcaster = (require('../event/EventBroadcaster') as typeof import('../event/EventBroadcaster')).default;
  const { loadPage, openHostSession } = require('./session/hostSession') as typeof import('./session/hostSession');
  const suite = require('./session/suiteSession') as typeof import('./session/suiteSession');
  const files = require('./session/suiteFiles') as typeof import('./session/suiteFiles');
  const graph = require('./session/suiteGraph') as typeof import('./session/suiteGraph');
  const history = require('./history/fbpHistory') as typeof import('./history/fbpHistory');
  const comments = require('./comments/commentSync') as typeof import('./comments/commentSync');
  const { ingestBatch } = require('./ingest/fbpStore') as typeof import('./ingest/fbpStore');
  const { emitFbpEvent } = require('./fbpEvents') as typeof import('./fbpEvents');
  /* eslint-enable @typescript-eslint/no-var-requires */
  instance = new FacebookPageService({
    db: () => DatabaseService.getInstance() as unknown as FbpAccountsDb,
    openHostSession, loadSuite: suite.loadSuite, loadManagedPages: suite.loadManagedPages, openSocket: suite.openSocket,
    uploadFile: files.uploadFile, downloadFile: files.downloadFile, askGraph: graph.askGraph, uploadCommentPhoto: graph.uploadCommentPhoto, loadPage,
    ingest: ingestBatch, startHistory: history.startFbpHistory, stopHistory: history.stopFbpHistory,
    startComments: comments.startFbpComments, stopComments: comments.stopFbpComments, onTopic: comments.takeFbpTopic,
    emit: emitFbpEvent,
    broadcaster: {
      connected: (id) => EventBroadcaster.broadcastConnected(id, { channel: 'facebook_page' }),
      disconnected: (id, reason) => EventBroadcaster.broadcastDisconnected(id, reason),
      listenerDead: (id, reason) => EventBroadcaster.broadcastListenerDead(id, reason),
      accountProfile: (id, profile) => EventBroadcaster.broadcastAccountProfile(id, profile),
    },
  });
  return instance;
}

/** The service if something already used it: hooks of the app must not start anything when there is no Page. */
export const peekFacebookPageService = (): FacebookPageService | null => instance;

/** Tests only. */
export function setFacebookPageServiceForTests(service: FacebookPageService | null): void {
  instance = service;
}
