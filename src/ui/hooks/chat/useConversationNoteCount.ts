/**
 * Number of notes saved in Deplao for the open conversation (crm notes of that contact / group), shown on the composer's note button
 * so a conversation with notes is noticed on opening it. Read when the conversation opens, again when a note is saved or deleted
 * anywhere (crm:noteChanged, Boss and employees) and when the note window closes (`refresh`).
 */
import React from 'react';
import DataAccessor, { isReadFailure } from '@/lib/data/DataAccessor';

/**
 * Whether a crm:noteChanged event (window event ui:noteChanged) can change this conversation's count: same account, and a saved
 * note of this conversation; a deleted note carries no conversation, so it always counts.
 */
export function noteChangeTouches(detail: any, accountId: string, threadId: string): boolean {
  const owner = String(detail?.ownerZaloId || detail?.zaloId || '');
  if (owner && owner !== accountId) return false;
  const contactId = detail?.note?.contact_id;
  return !contactId || String(contactId) === threadId;
}

export function useConversationNoteCount(accountId: string | null | undefined, threadId: string | null | undefined): {
  count: number;
  refresh: () => void;
} {
  const [count, setCount] = React.useState(0);
  const requestRef = React.useRef(0);

  const refresh = React.useCallback(() => {
    if (!accountId || !threadId) return;
    const request = ++requestRef.current;
    DataAccessor.getCRMNotes({ zaloId: accountId, contactId: threadId })
      .then((res: any) => {
        // A failed read keeps what is shown; an answer for another conversation (opened meanwhile) is dropped
        if (request !== requestRef.current || isReadFailure(res)) return;
        setCount(Array.isArray(res?.notes) ? res.notes.length : 0);
      })
      .catch(() => {});
  }, [accountId, threadId]);

  React.useEffect(() => {
    setCount(0);
    refresh();
  }, [refresh]);

  React.useEffect(() => {
    if (!accountId || !threadId) return;
    const onChanged = (event: Event) => {
      if (noteChangeTouches((event as CustomEvent).detail, accountId, threadId)) refresh();
    };
    window.addEventListener('ui:noteChanged', onChanged);
    return () => window.removeEventListener('ui:noteChanged', onChanged);
  }, [accountId, threadId, refresh]);

  return { count, refresh };
}
