import { useCallback, useEffect, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import DataAccessor from '@/lib/data/DataAccessor';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import type { ErpTask } from '../../../../models/erp';

const RELOAD_EVERY_MS = 60_000;
const RELOAD_DEBOUNCE_MS = 600;
const TASK_EVENTS = ['erp:event:taskCreated', 'erp:event:taskUpdated', 'erp:event:taskDeleted', 'erp:event:commentAdded'];

/**
 * All non-archived tasks for the overview. Reads through DataAccessor into local state on purpose: erpTaskStore.loadTasks
 * overwrites the board's filter and collections, and the Task board must keep its own state.
 * A failed read keeps the numbers currently shown.
 */
export function useOverviewTasks(): { tasks: ErpTask[]; loading: boolean; reload: () => void } {
  const [tasks, setTasks] = useState<ErpTask[]>([]);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const res: any = await DataAccessor.erpTasks({ archived: false });
      if (alive.current && res?.success && Array.isArray(res.tasks)) setTasks(res.tasks as ErpTask[]);
    } catch { /* keep the current list */ }
    if (alive.current) setLoading(false);
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    let debounce: number | null = null;
    const schedule = () => {
      if (debounce) window.clearTimeout(debounce);
      debounce = window.setTimeout(() => { debounce = null; void load(); }, RELOAD_DEBOUNCE_MS);
    };
    const unsubs = TASK_EVENTS.map(channel => ipc.on?.(channel, schedule));
    const interval = window.setInterval(() => { void load(); }, RELOAD_EVERY_MS);
    return () => {
      alive.current = false;
      if (debounce) window.clearTimeout(debounce);
      window.clearInterval(interval);
      unsubs.forEach(unsub => unsub?.());
    };
  }, [load]);

  useEmployeeResync(() => { void load(); });

  return { tasks, loading, reload: () => { void load(); } };
}
