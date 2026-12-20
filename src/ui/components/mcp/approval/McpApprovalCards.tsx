/**
 * Approvals of AI agents (MCP): a message to send ("Hỏi trước khi gửi") or a workflow to run. Cards at the top right of
 * every page, like the new message cards, not a dialog that blocks the app (docs/mcp/design.md 6.4). Mounted once in
 * App.tsx. The workflow card is loaded only when one arrives (it pulls in the workflow editor's node icons).
 *
 * At most 3 cards (oldest request first); more waiting shows "Còn N yêu cầu". No sound, no system notification, nothing
 * takes focus: the person may be typing in a chat. A window in the background is flashed by the main process.
 *
 * Layer `z-[9991]`: above the message cards (9990), below the friend request card (9998), the kit layers (9999) and the
 * app toast (10000), so a dialog that is open keeps the screen, like for any card. Short windows and big font sizes: the
 * stack scrolls instead of pushing the buttons off screen.
 */
import React, { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { cn } from '@/lib/cn';
import { openWorkflowEditor } from '@/lib/workflow/openWorkflow';
import type { McpApprovalView } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import { useNow } from '../useMcpStatus';
import ApprovalCard from './ApprovalCard';
import { useSlideIntoGaps } from './approvalMotion';
import { approvalAnnouncement, expiryHint, kindOf, splitVisible, type ApprovalEntry } from './approvalModel';
import { openApprovalThread } from './openApprovalThread';
import { useMcpApprovals } from './useMcpApprovals';

const WorkflowApprovalCard = React.lazy(() => import('./WorkflowApprovalCard'));

/** Screen readers hear a new request once (the live region only changes when a new request arrives). */
function useNewRequestAnnouncement(entries: ApprovalEntry[]): string {
  const [text, setText] = useState('');
  const seen = useRef<Set<string>>(new Set());
  useEffect(() => {
    let latest: McpApprovalView | null = null;
    for (const { view } of entries) {
      if (seen.current.has(view.id)) continue;
      seen.current.add(view.id);
      latest = view;
    }
    if (latest) setText(approvalAnnouncement(latest));
  }, [entries]);
  return text;
}

/** CSS variable read by InAppMessageToasts: the message cards sit under the stack instead of hiding behind it. */
const STACK_HEIGHT_VAR = '--mcp-approvals-h';

/** Publishes the stack's measured height (0 / removed while no card is shown). */
function usePublishStackHeight(ref: React.RefObject<HTMLDivElement>, visible: boolean): void {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = ref.current;
    if (!visible || !el) {
      root.style.removeProperty(STACK_HEIGHT_VAR);
      return undefined;
    }
    // A measured DOM height, so it follows the font size like the cards do.
    const publish = () => root.style.setProperty(STACK_HEIGHT_VAR, `${el.offsetHeight}px`);
    publish();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(publish) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(STACK_HEIGHT_VAR);
    };
  }, [ref, visible]);
}

function ApprovalStack({ belowFriendRequest }: { belowFriendRequest: boolean }) {
  const { entries, decide, dismiss } = useMcpApprovals();
  const now = useNow(30_000);
  const containerRef = useRef<HTMLDivElement>(null);
  const { shown, hidden } = splitVisible(entries);
  useSlideIntoGaps(containerRef, shown.map((entry) => entry.view.id).join('|'));
  usePublishStackHeight(containerRef, shown.length > 0);
  const announcement = useNewRequestAnnouncement(entries);

  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      {shown.length > 0 && (
        <div
          ref={containerRef}
          role="region"
          aria-label={tr('Yêu cầu duyệt của AI agent')}
          className={cn(
            'pointer-events-none fixed right-0 z-[9991] flex w-[27rem] max-w-full flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pb-4 pt-1',
            // Same offsets as the message cards: under the title bar, or under the friend request card.
            belowFriendRequest ? 'top-[16.5rem] max-h-[calc(100vh-17.25rem)]' : 'top-11 max-h-[calc(100vh-3.5rem)]',
          )}
        >
          {shown.map((entry) => (kindOf(entry.view) === 'workflow' ? (
            <Suspense key={entry.view.id} fallback={null}>
              <WorkflowApprovalCard
                entry={entry}
                expiryText={expiryHint(entry.view.expiresAt, now)}
                onDecide={decide}
                onClose={dismiss}
                onOpenWorkflow={openWorkflowEditor}
              />
            </Suspense>
          ) : (
            <ApprovalCard
              key={entry.view.id}
              entry={entry}
              expiryText={expiryHint(entry.view.expiresAt, now)}
              onDecide={decide}
              onClose={dismiss}
              onOpenThread={openApprovalThread}
            />
          )))}
          {hidden > 0 && (
            <p className="self-end rounded-full border border-border bg-card px-3 py-1 text-13 text-muted-foreground shadow-lg">
              {tr('Còn {{count}} yêu cầu', { count: hidden })}
            </p>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Gate: nothing on an old build without ipc.mcp, and nothing on an employee machine (MCP belongs to the shop owner's
 * machine). The stack below only starts loading and listening once it passes.
 */
export default function McpApprovalCards({ belowFriendRequest = false }: {
  /** A friend request card is on screen: sit under it, like the message cards do. */
  belowFriendRequest?: boolean;
}) {
  const employeeMode = useEmployeeStore((s) => s.mode) === 'employee';
  if (!ipc.mcp || employeeMode) return null;
  return <ApprovalStack belowFriendRequest={belowFriendRequest} />;
}
