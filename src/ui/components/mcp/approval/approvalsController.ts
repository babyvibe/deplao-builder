/**
 * The side effects of the send-approval cards, without React: loads the waiting requests, follows the push events of the
 * main process, lists again when the window wakes up, carries out the person's answer, and times the exit animation and
 * the reason of a card that closed by itself. State changes go through approvalModel's reducer.
 *
 * It is a plain class (not a hook) so the whole flow can be tested in Node with a fake `ipc.mcp`; useMcpApprovals.ts is the
 * thin React wrapper (useSyncExternalStore).
 */
import {
  MCP_EVENTS,
  type McpApprovalDecision,
} from '../../../../shared/mcp/types';
import type { McpIpc } from '@/lib/ipc';
import { isMcpFail } from '../mcpResult';
import {
  approvalsReducer,
  CLOSED_LINGER_MS,
  EXIT_MS,
  kindOf,
  sendDecision,
  type ApprovalAction,
  type ApprovalEntry,
  type ApprovalKind,
} from './approvalModel';

/** The part of ipc.mcp the cards use. */
export type ApprovalsApi = Pick<McpIpc, 'approvalsList' | 'approvalsDecide' | 'on'>;

/** Everything outside this file the controller touches, so a test can replace it. */
export interface ApprovalsEnv {
  /** ipc.mcp; undefined in an old build. */
  api(): ApprovalsApi | undefined;
  /** Calls back when the window gets focus or becomes visible again. Returns the function that stops listening. */
  onWake(callback: () => void): () => void;
}

/** The browser side: ipc.mcp and the window focus / visibility events. */
export function browserApprovalsEnv(getApi: () => ApprovalsApi | undefined): ApprovalsEnv {
  return {
    api: getApi,
    onWake(callback) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
      const onVisible = () => { if (!document.hidden) callback(); };
      window.addEventListener('focus', callback);
      document.addEventListener('visibilitychange', onVisible);
      return () => {
        window.removeEventListener('focus', callback);
        document.removeEventListener('visibilitychange', onVisible);
      };
    },
  };
}

/** Small margin after the exit animation, so the card is not removed on its last frame. */
const EXIT_MARGIN_MS = 30;

export class ApprovalsController {
  private state: ApprovalEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Requests whose answer is on its way (a second click is ignored). */
  private readonly answering = new Set<string>();
  private stops: Array<() => void> = [];
  private running = false;
  private listing = false;
  private listAgain = false;

  constructor(private readonly env: ApprovalsEnv) {}

  // ── useSyncExternalStore ──
  getSnapshot = (): ApprovalEntry[] => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  // ── Life cycle ──
  /** Loads the waiting requests, then follows the events. Calling it again while running does nothing. */
  start(): void {
    if (this.running) return;
    const api = this.env.api();
    if (!api) return;
    this.running = true;
    this.stops = [
      api.on(MCP_EVENTS.approvalRequested, (approval) => this.apply({ type: 'requested', approval })),
      api.on(MCP_EVENTS.approvalResolved, (payload) => this.apply({ type: 'resolved', id: payload.id, status: payload.status })),
      // The window was in the background or hidden: list again in case an event was missed.
      this.env.onWake(() => { void this.refresh(); }),
    ];
    this.schedule();
    void this.refresh();
  }

  stop(): void {
    this.running = false;
    for (const stop of this.stops) stop();
    this.stops = [];
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  // ── Actions of the cards ──
  /** Gửi / Chạy / Từ chối. The card shows its spinner at once; the answer decides what happens next. */
  decide = (decision: McpApprovalDecision): void => {
    const id = decision.id;
    if (this.answering.has(id)) return;
    const entry = this.state.find((item) => item.view.id === id);
    if (!entry || entry.closed || entry.leaving) return;
    this.answering.add(id);
    this.apply({ type: 'deciding', id, mode: decision.approve ? 'approve' : 'decline' });
    void this.answer(decision, kindOf(entry.view));
  };

  /** "Đóng" on a card that cannot be answered any more. */
  dismiss = (id: string): void => {
    this.apply({ type: 'close', id });
  };

  /** Asks the main process for the requests that wait; the reducer merges them into the cards. */
  async refresh(): Promise<void> {
    if (this.listing) {
      this.listAgain = true;
      return;
    }
    this.listing = true;
    try {
      do {
        this.listAgain = false;
        await this.listOnce();
      } while (this.listAgain && this.running);
    } finally {
      this.listing = false;
    }
  }

  // ── Inside ──
  private async listOnce(): Promise<void> {
    const api = this.env.api();
    if (!api) return;
    try {
      const res = await api.approvalsList();
      if (!this.running || isMcpFail(res)) return;
      this.apply({ type: 'sync', approvals: res.approvals });
    } catch {
      /* the events keep the cards current; the next wake-up lists again */
    }
  }

  private async answer(decision: McpApprovalDecision, kind: ApprovalKind): Promise<void> {
    const outcome = await sendDecision(this.env.api(), decision, kind);
    this.answering.delete(decision.id);
    this.apply({ type: 'answered', id: decision.id, outcome });
    // The call failed but the request may still wait (or may be gone): the list tells which.
    if (outcome.kind === 'rejected' && !outcome.closed) void this.refresh();
  }

  private apply(action: ApprovalAction): void {
    const next = approvalsReducer(this.state, action);
    if (next === this.state) return;
    this.state = next;
    this.schedule();
    for (const listener of [...this.listeners]) listener();
  }

  /** One timer per card that is leaving (remove it) or shows a reason (start leaving). */
  private schedule(): void {
    for (const entry of this.state) {
      const id = entry.view.id;
      if (entry.leaving) this.arm(`out:${id}`, EXIT_MS + EXIT_MARGIN_MS, () => this.apply({ type: 'remove', id }));
      else if (entry.closed && entry.closed.kind === 'notice') this.arm(`note:${id}`, CLOSED_LINGER_MS, () => this.apply({ type: 'close', id }));
    }
  }

  private arm(key: string, ms: number, run: () => void): void {
    if (!this.running || this.timers.has(key)) return;
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      run();
    }, ms));
  }
}
