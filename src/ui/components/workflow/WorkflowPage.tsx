import React, { useEffect, useState } from 'react';
import WorkflowList from './WorkflowList';
import WorkflowEditor from './editor/WorkflowEditor';
import WorkflowTemplateStore from './templates/WorkflowTemplateStore';
import { clearPendingWorkflow, peekPendingWorkflow, WORKFLOW_NAV_EVENT } from '@/lib/workflow/openWorkflow';

type View = 'list' | 'editor' | 'store';

export default function WorkflowPage() {
  // A workflow asked for before this lazily loaded page mounted (lib/workflow/openWorkflow) opens straight in the editor.
  const [view, setView] = useState<View>(() => (peekPendingWorkflow() ? 'editor' : 'list'));
  const [editingId, setEditingId] = useState<string | null>(() => peekPendingWorkflow());

  useEffect(() => { clearPendingWorkflow(); }, []);

  // The feature launcher opens the list or the template store; an approval card opens one workflow in the editor.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as { subview?: View; workflowId?: unknown } | undefined;
      const subview = detail?.subview;
      if (subview === 'list' || subview === 'store') {
        setEditingId(null);
        setView(subview);
      } else if (subview === 'editor' && typeof detail?.workflowId === 'string' && detail.workflowId) {
        clearPendingWorkflow();
        setEditingId(detail.workflowId);
        setView('editor');
      }
    };
    window.addEventListener(WORKFLOW_NAV_EVENT, handler);
    return () => window.removeEventListener(WORKFLOW_NAV_EVENT, handler);
  }, []);

  if (view === 'editor' && editingId) {
    return (
      <WorkflowEditor
        workflowId={editingId}
        onBack={() => { setEditingId(null); setView('list'); }}
      />
    );
  }

  if (view === 'store') {
    return (
      <WorkflowTemplateStore
        onBack={() => setView('list')}
        onEdit={(id) => {
          if (id) {
            setEditingId(id);
            setView('editor');
          } else {
            setView('list');
          }
        }}
      />
    );
  }

  return (
    <WorkflowList
      onEdit={id => { setEditingId(id); setView('editor'); }}
      onOpenStore={() => setView('store')}
    />
  );
}
