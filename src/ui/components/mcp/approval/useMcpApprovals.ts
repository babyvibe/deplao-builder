/**
 * React side of the send-approval cards: one ApprovalsController per mounted stack, read with useSyncExternalStore.
 * The loading, events, re-sync on focus and the answers live in approvalsController.ts.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import ipc from '@/lib/ipc';
import type { McpApprovalDecision } from '../../../../shared/mcp/types';
import type { ApprovalEntry } from './approvalModel';
import { ApprovalsController, browserApprovalsEnv } from './approvalsController';

export interface McpApprovalsState {
  /** Oldest request first. Includes cards that are closing and cards that show why they closed. */
  entries: ApprovalEntry[];
  /** Gửi / Từ chối. */
  decide: (decision: McpApprovalDecision) => void;
  /** "Đóng" on a card that cannot be answered any more. */
  dismiss: (id: string) => void;
}

export function useMcpApprovals(): McpApprovalsState {
  const controller = useMemo(() => new ApprovalsController(browserApprovalsEnv(() => ipc.mcp)), []);
  useEffect(() => {
    controller.start();
    return () => controller.stop();
  }, [controller]);
  const entries = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { entries, decide: controller.decide, dismiss: controller.dismiss };
}
