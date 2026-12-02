/**
 * Telegram basic group upgraded to a supergroup: the supergroup is a new chat (new id), and its chat window also shows the old group's
 * messages, which keep the old group's thread id (main: DatabaseService.getMessagesPlan). That group takes no more actions (reactions,
 * replies, votes), so its messages are read-only in the window.
 */
export function isFromUpgradedGroup(msg: any, activeThreadId: string | null | undefined): boolean {
  if (!msg?.thread_id || !activeThreadId) return false;
  return /^-100\d+$/.test(String(activeThreadId)) && String(msg.thread_id) !== String(activeThreadId);
}
