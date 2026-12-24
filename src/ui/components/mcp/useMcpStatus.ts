/**
 * Data hooks of the AI agents (MCP) page: server status, connections, call log, agents found on this machine.
 * Each one talks to ipc.mcp (contract in src/shared/mcp/types.ts), refreshes on a slow poll that sleeps while the
 * window is hidden, and on the push events of the main process.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { onClientsChanged } from './clientsChanged';
import { isMcpFail } from './mcpResult';
import {
  MCP_EVENTS,
  type McpClientDetect,
  type McpConnectionView,
  type McpLastClient,
  type McpStatus,
  type McpToolCallLog,
} from '../../../shared/mcp/types';

export interface McpLoadError {
  message: string;
  code?: string;
}

/** Runs `callback` every `intervalMs` while the window is visible, and once when it becomes visible again. */
export function usePolling(callback: () => void, intervalMs: number, enabled = true): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  useEffect(() => {
    if (!enabled) return undefined;
    const run = () => {
      if (typeof document === 'undefined' || !document.hidden) callbackRef.current();
    };
    const timer = window.setInterval(run, intervalMs);
    document.addEventListener('visibilitychange', run);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
    };
  }, [intervalMs, enabled]);
}

/** Current time in ms, refreshed every `intervalMs`: keeps "2 phút trước" labels honest. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** True until the component unmounts: guards state updates after an awaited IPC call. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  return alive;
}

/** Keeps the old object when a poll brings the same data, so nothing below repaints for nothing. */
function keepIfSame<T>(prev: T, next: T): T {
  try {
    return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
  } catch {
    return next;
  }
}

function failure(e: unknown): McpLoadError {
  return { message: (e as { message?: string } | null)?.message || String(e) };
}

export function useMcpStatus() {
  const alive = useAlive();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [error, setError] = useState<McpLoadError | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const mcp = ipc.mcp;
    if (!mcp) return;
    try {
      const res = await mcp.status();
      if (!alive.current) return;
      if (isMcpFail(res)) {
        setError({ message: res.error, code: res.code });
      } else {
        setStatus((prev) => (prev ? keepIfSame(prev, res.status) : res.status));
        setError(null);
      }
    } catch (e) {
      if (alive.current) setError(failure(e));
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [alive]);

  useEffect(() => { refresh(); }, [refresh]);
  usePolling(refresh, 10_000);
  useEffect(() => ipc.mcp?.on(MCP_EVENTS.statusChanged, (next) => {
    if (alive.current) setStatus((prev) => (prev ? keepIfSame(prev, next) : next));
  }), [alive]);

  return { status, error, loading, refresh, applyStatus: setStatus };
}

export function useMcpConnections(enabled: boolean) {
  const alive = useAlive();
  const [connections, setConnections] = useState<McpConnectionView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<McpLoadError | null>(null);

  const refresh = useCallback(async () => {
    const mcp = ipc.mcp;
    if (!mcp) return;
    try {
      const res = await mcp.connectionsList(false);
      if (!alive.current) return;
      if (isMcpFail(res)) {
        setError({ message: res.error, code: res.code });
      } else {
        setConnections((prev) => keepIfSame(prev, res.connections));
        setError(null);
      }
    } catch (e) {
      if (alive.current) setError(failure(e));
    } finally {
      if (alive.current) setLoaded(true);
    }
  }, [alive]);

  useEffect(() => { if (enabled) refresh(); }, [enabled, refresh]);
  usePolling(refresh, 15_000, enabled);
  // A connection answers its first call (or a new agent name / version): the card should show it at once.
  useEffect(() => ipc.mcp?.on(MCP_EVENTS.connectionSeen, () => { refresh(); }), [refresh]);

  return { connections, loaded, error, refresh };
}

/** 'today' = since local midnight; a number = that many days back. */
export type McpLogRange = 'today' | number;

export interface McpLogQuery {
  /** Only this connection; omit for every connection. */
  connectionId?: string;
  limit: number;
  /** How far back to look (sent as an epoch-ms lower bound). */
  range: McpLogRange;
  /** Only the messages that went out. */
  sent?: boolean;
}

/** Epoch-ms lower bound of a log range. */
export function logRangeSince(range: McpLogRange, now = Date.now()): number {
  if (range === 'today') {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return midnight.getTime();
  }
  return now - range * 86_400_000;
}

export function useMcpLogs(query: McpLogQuery, enabled: boolean) {
  const alive = useAlive();
  const [logs, setLogs] = useState<McpToolCallLog[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<McpLoadError | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  // Only the newest request may write: a slow answer for an old filter must not replace a newer one.
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const mcp = ipc.mcp;
    if (!mcp) return;
    const id = ++sequence.current;
    const q = queryRef.current;
    try {
      const res = await mcp.logsList({
        connectionId: q.connectionId,
        limit: q.limit,
        sinceMs: logRangeSince(q.range),
        ...(q.sent ? { sent: true } : {}),
      });
      if (!alive.current || id !== sequence.current) return;
      if (isMcpFail(res)) {
        setError({ message: res.error, code: res.code });
      } else {
        setLogs((prev) => keepIfSame(prev, res.logs));
        setError(null);
      }
    } catch (e) {
      if (alive.current && id === sequence.current) setError(failure(e));
    } finally {
      if (alive.current && id === sequence.current) setLoaded(true);
    }
  }, [alive]);

  useEffect(() => { if (enabled) refresh(); }, [enabled, query.connectionId, query.limit, query.range, query.sent, refresh]);
  usePolling(refresh, 10_000, enabled);

  return { logs, loaded, error, refresh };
}

/**
 * The agents Deplao can write the config of (found on this machine or not: `installed` says which), each with whether its config
 * already has the "deplao" entry. Loads when `enabled` turns true, when an entry was written or removed
 * (notifyClientsChanged) and when the window gets the focus back (the person may have installed an agent meanwhile).
 */
export function useMcpClients(enabled: boolean): McpClientDetect[] {
  const alive = useAlive();
  const [clients, setClients] = useState<McpClientDetect[]>([]);
  const load = useCallback(() => {
    const mcp = ipc.mcp;
    if (!mcp) return;
    mcp.clientsList().then((res) => {
      if (alive.current && res.success) setClients((prev) => keepIfSame(prev, res.clients));
    }).catch(() => { /* detection is a nicety: ignore */ });
  }, [alive]);

  useEffect(() => {
    if (!enabled) return undefined;
    load();
    const stop = onClientsChanged(load);
    window.addEventListener('focus', load);
    return () => {
      stop();
      window.removeEventListener('focus', load);
    };
  }, [enabled, load]);
  return clients;
}

/**
 * The agent of a connection answered its first call after `since` (epoch ms): returns what it said about itself.
 * Listens to the push event and also polls the list, because a re-install may not fire the event.
 */
export function useConnectionSeen(connectionId: string | null | undefined, since: number): McpLastClient | null {
  const alive = useAlive();
  const [seen, setSeen] = useState<McpLastClient | null>(null);

  useEffect(() => {
    if (!connectionId) return undefined;
    return ipc.mcp?.on(MCP_EVENTS.connectionSeen, (payload) => {
      if (alive.current && payload.connectionId === connectionId) setSeen(payload.lastClient);
    });
  }, [connectionId, alive]);

  const poll = useCallback(async () => {
    const mcp = ipc.mcp;
    if (!connectionId || !mcp) return;
    try {
      const res = await mcp.connectionsList(false);
      if (!alive.current || !res.success) return;
      const found = res.connections.find((c) => c.id === connectionId);
      if (found && found.lastUsedAt && found.lastUsedAt >= since) setSeen(found.lastClient || { at: found.lastUsedAt });
    } catch {
      /* the next tick tries again */
    }
  }, [connectionId, since, alive]);
  usePolling(poll, 5_000, !!connectionId && !seen);

  return seen;
}
