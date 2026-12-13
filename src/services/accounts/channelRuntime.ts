/**
 * Main-process registry of channel runtimes: what each chat channel does at startup, OS wake / unlock, quit, and for
 * per-account actions (status, disconnect, remove, proxy). A new channel plugs in with one runtime object and one
 * registerChannelRuntime() line (see electron/app/channelRuntimes.ts); main.ts, loginIpc and proxyIpc only call this file.
 *
 * Pure TS (no electron import) so it can be unit-tested.
 */
import type { Channel } from '../../configs/channels/channelConfig';
import { setAccountProxySupport } from '../../shared/accounts/accountProxy';
import { tr } from '../../shared/i18n';

export type ResumeReason = 'resume' | 'unlock-screen';

export interface ChannelRuntime {
  /** Name used in logs. */
  name?: string;
  /** Channels served by this runtime. Empty = lifecycle-only service (no account actions, e.g. the shared bridges). */
  channels: Channel[];
  /** Reconnect every saved account of the channel (called once the renderer is visible). */
  reconnectAll?(): Promise<void>;
  /** Long-running health checks / wake watchers, started right after reconnectAll. */
  startWatchdogs?(): void;
  onResume?(reason: ResumeReason): void;
  onQuit?(): Promise<void> | void;
  isOnline?(accountId: string): boolean;
  /** Defaults to isOnline. */
  isConnected?(accountId: string): boolean;
  disconnect?(accountId: string): Promise<void>;
  remove?(accountId: string, opts: { deleteData: boolean }): Promise<void>;
  /** Present = the channel can use its own proxy (accounts.proxy_id); apply reconnects with it. */
  proxy?: { apply(accountId: string, proxyId: number | null): Promise<void> };
}

export interface RuntimeLog {
  warn(...args: any[]): void;
  error(...args: any[]): void;
}

export type ChannelOpResult = { success: true } | { success: false; error: string };

export const QUIT_BUDGET_MS = 6_000;

const runtimes: ChannelRuntime[] = [];
const byChannel = new Map<string, ChannelRuntime>();

const label = (rt: ChannelRuntime) => rt.name || rt.channels.join('+') || 'runtime';

/** Old accounts without a channel are Zalo. */
const channelKey = (channel?: string | null) => channel || 'zalo';

export function registerChannelRuntime(runtime: ChannelRuntime): void {
  for (const ch of runtime.channels) {
    if (byChannel.has(ch)) throw new Error(`Channel runtime already registered for "${ch}"`);
  }
  if (runtimes.includes(runtime)) throw new Error(`Channel runtime "${label(runtime)}" already registered`);
  runtimes.push(runtime);
  for (const ch of runtime.channels) byChannel.set(ch, runtime);
  // From the first registration on, proxy support (main process) follows the registry.
  setAccountProxySupport((ch) => !!byChannel.get(ch)?.proxy);
}

export function getChannelRuntime(channel?: string | null): ChannelRuntime | undefined {
  return byChannel.get(channelKey(channel));
}

export function listChannelRuntimes(): ChannelRuntime[] {
  return runtimes.slice();
}

/** Tests only. */
export function resetChannelRuntimes(): void {
  runtimes.length = 0;
  byChannel.clear();
  setAccountProxySupport(null);
}

// ─── Lifecycle ─────────────────────────────────────────────────────────────

/** Startup (renderer visible): reconnectAll then startWatchdogs, runtime by runtime in registration order. Never awaits. */
export function startChannelConnectors(log: RuntimeLog = console): void {
  for (const rt of runtimes) {
    if (rt.reconnectAll) {
      try {
        rt.reconnectAll().catch((err: any) => log.error(`[channels] ${label(rt)} reconnectAll error:`, err?.message || err));
      } catch (err: any) {
        log.error(`[channels] ${label(rt)} reconnectAll error:`, err?.message || err);
      }
    }
    if (rt.startWatchdogs) {
      try { rt.startWatchdogs(); } catch (err: any) {
        log.error(`[channels] ${label(rt)} watchdog error:`, err?.message || err);
      }
    }
  }
}

export function notifyChannelsResume(reason: ResumeReason, log: RuntimeLog = console): void {
  for (const rt of runtimes) {
    if (!rt.onResume) continue;
    try { rt.onResume(reason); } catch (err: any) {
      log.warn(`[channels] ${label(rt)} resume handling failed: ${err?.message || err}`);
    }
  }
}

/**
 * Quit: every onQuit starts right away (synchronous ones finish before this returns its promise), in parallel,
 * and the returned promise settles after all of them or after the budget, whichever comes first.
 */
export function quitChannelRuntimes(budgetMs = QUIT_BUDGET_MS, log: RuntimeLog = console): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  for (const rt of runtimes) {
    if (!rt.onQuit) continue;
    try {
      tasks.push(Promise.resolve(rt.onQuit()).catch((err: any) => log.warn(`[channels] ${label(rt)} quit error: ${err?.message || err}`)));
    } catch (err: any) {
      log.warn(`[channels] ${label(rt)} quit error: ${err?.message || err}`);
    }
  }
  if (tasks.length === 0) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
    (timer as any)?.unref?.();
  });
  return Promise.race([Promise.all(tasks).then(() => undefined), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// ─── Per-account dispatch ──────────────────────────────────────────────────

function unsupported(channel?: string | null): ChannelOpResult {
  return { success: false, error: tr('Kênh {{channel}} chưa hỗ trợ thao tác này', { channel: channelKey(channel) }) };
}

/** Online status of one account; a channel without a runtime is offline (never checked as Zalo). */
export function channelAccountStatus(channel: string | null | undefined, accountId: string): { isOnline: boolean; isConnected: boolean } {
  const rt = getChannelRuntime(channel);
  const isOnline = !!rt?.isOnline?.(accountId);
  const isConnected = rt?.isConnected ? !!rt.isConnected(accountId) : isOnline;
  return { isOnline, isConnected };
}

/** Errors thrown by the runtime propagate to the caller. */
export async function disconnectChannelAccount(channel: string | null | undefined, accountId: string): Promise<ChannelOpResult> {
  const rt = getChannelRuntime(channel);
  if (!rt?.disconnect) return unsupported(channel);
  await rt.disconnect(accountId);
  return { success: true };
}

/** Stops the account's connection before it is removed. Errors thrown by the runtime propagate to the caller. */
export async function removeChannelAccount(
  channel: string | null | undefined,
  accountId: string,
  opts: { deleteData: boolean },
): Promise<ChannelOpResult> {
  const rt = getChannelRuntime(channel);
  if (!rt?.remove) return unsupported(channel);
  await rt.remove(accountId, opts);
  return { success: true };
}

/** Reconnect with the account's new proxy; throws when the channel has no proxy support. */
export async function applyChannelProxy(channel: string | null | undefined, accountId: string, proxyId: number | null): Promise<void> {
  const rt = getChannelRuntime(channel);
  if (!rt?.proxy) throw new Error(tr('Kênh này chưa dùng được proxy'));
  await rt.proxy.apply(accountId, proxyId);
}
