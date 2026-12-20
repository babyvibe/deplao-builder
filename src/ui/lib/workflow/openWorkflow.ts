/**
 * Opens one workflow in the editor from anywhere in the app (the "Mở workflow" link of an approval card): switches to the
 * workflow page and asks it for the editor. The page is loaded lazily and may not be mounted yet, so the request is also
 * kept here until the page takes it when it mounts.
 */

/** Event the workflow page listens to; detail `{ subview: 'list' | 'store' | 'editor', workflowId? }`. */
export const WORKFLOW_NAV_EVENT = 'nav:workflow';

let pendingId: string | null = null;

export function openWorkflowEditor(workflowId: string): void {
  if (!workflowId || typeof window === 'undefined') return;
  pendingId = workflowId;
  window.dispatchEvent(new CustomEvent('nav:view', { detail: { view: 'workflow' } }));
  // A page that is already mounted hears this; one that mounts later reads the pending id instead.
  window.dispatchEvent(new CustomEvent(WORKFLOW_NAV_EVENT, { detail: { subview: 'editor', workflowId } }));
}

/** The workflow a page that is mounting should open, without taking it (state initialisers must stay pure). */
export function peekPendingWorkflow(): string | null {
  return pendingId;
}

/** Called once the page has opened (or dropped) the request, so the next visit starts on the list again. */
export function clearPendingWorkflow(): void {
  pendingId = null;
}
