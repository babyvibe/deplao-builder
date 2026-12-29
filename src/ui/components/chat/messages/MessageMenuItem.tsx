/** One row of the right-click menu of a message (MessageContextMenu and the parts a channel adds to it). */
import type { ReactNode } from 'react';

export function MessageMenuItem({ icon, label, onClick, danger, title }: {
  icon: ReactNode; label: string; onClick: () => void; danger?: boolean; title?: string;
}) {
  return (
    <button onClick={onClick} title={title}
      className={`w-full flex items-center gap-3 px-4 py-2.5 hover:bg-muted transition-colors text-left ${
        danger ? 'text-red-400' : 'text-foreground'
      }`}>
      <span className="w-4 h-4 flex items-center justify-center flex-shrink-0">{icon}</span>
      <span>{label}</span>
    </button>
  );
}
