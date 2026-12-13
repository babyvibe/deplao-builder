/**
 * Notes of the open conversation for the notes panel: read when the conversation opens, again when a note of this conversation
 * is saved or deleted anywhere (crm:noteChanged, Boss and employees) and when an employee machine reconnects to the Boss.
 * A failed read keeps the list on screen.
 */
import React from 'react';
import DataAccessor, { isReadFailure } from '@/lib/data/DataAccessor';
import type { CRMNote } from '@/store/crm/crmStore';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import { noteChangeTouches } from './useConversationNoteCount';

export function useConversationNotes(accountId: string | null | undefined, threadId: string | null | undefined): {
  notes: CRMNote[];
  /** The first read of this conversation has finished (an empty list means "no notes"). */
  loaded: boolean;
  reload: () => void;
  /** Shows a saved / deleted note right away, before the reload confirms it. */
  applySaved: (note: CRMNote) => void;
  applyDeleted: (noteId: number) => void;
} {
  const [state, setState] = React.useState<{ key: string; notes: CRMNote[]; loaded: boolean }>({ key: '', notes: [], loaded: false });
  const key = accountId && threadId ? `${accountId}\u0000${threadId}` : '';
  const requestRef = React.useRef(0);

  const reload = React.useCallback(() => {
    if (!accountId || !threadId) return;
    const request = ++requestRef.current;
    const forKey = `${accountId}\u0000${threadId}`;
    DataAccessor.getCRMNotes({ zaloId: accountId, contactId: threadId })
      .then((res: any) => {
        if (request !== requestRef.current) return;
        if (isReadFailure(res)) {
          setState(prev => (prev.key === forKey ? { ...prev, loaded: true } : { key: forKey, notes: [], loaded: true }));
          return;
        }
        setState({ key: forKey, notes: Array.isArray(res?.notes) ? res.notes : [], loaded: true });
      })
      .catch(() => {
        if (request === requestRef.current) setState(prev => ({ ...prev, key: forKey, loaded: true }));
      });
  }, [accountId, threadId]);

  React.useEffect(() => {
    reload();
  }, [reload]);

  React.useEffect(() => {
    if (!accountId || !threadId) return;
    const onChanged = (event: Event) => {
      if (noteChangeTouches((event as CustomEvent).detail, accountId, threadId)) reload();
    };
    window.addEventListener('ui:noteChanged', onChanged);
    return () => window.removeEventListener('ui:noteChanged', onChanged);
  }, [accountId, threadId, reload]);

  useEmployeeResync(reload);

  const applySaved = React.useCallback((note: CRMNote) => {
    if (!note?.id) return;
    setState((prev) => {
      if (prev.key !== key) return prev;
      const index = prev.notes.findIndex(item => Number(item.id) === Number(note.id));
      const notes = index >= 0 ? prev.notes.map((item, i) => (i === index ? note : item)) : [...prev.notes, note];
      return { ...prev, notes };
    });
  }, [key]);

  const applyDeleted = React.useCallback((noteId: number) => {
    setState(prev => (prev.key === key ? { ...prev, notes: prev.notes.filter(item => Number(item.id) !== Number(noteId)) } : prev));
  }, [key]);

  const current = state.key === key;
  return { notes: current ? state.notes : [], loaded: current && state.loaded, reload, applySaved, applyDeleted };
}
