import { ArrowLeftIcon } from '@/components/common/icons';
import { tr } from '../../../shared/i18n';

/** Visible way back from an action screen (a bare chevron was easy to miss, especially above a long form). */
export default function PanelBackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={tr('Quay lại')}
      aria-label={tr('Quay lại')}
      className="inline-flex flex-shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground hover:bg-muted transition-colors press"
    >
      <ArrowLeftIcon className="w-4 h-4" />
      {tr('Quay lại')}
    </button>
  );
}
