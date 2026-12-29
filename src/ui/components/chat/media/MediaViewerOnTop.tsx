/** The picture viewer for a picture that may have been opened from a dialog: always on top, and Escape closes nothing but the picture. */
import type { ComponentProps } from 'react';
import { OverDialog } from '@/components/common/OverDialog';
import MediaViewer from './MediaViewer';

export default function MediaViewerOnTop(props: ComponentProps<typeof MediaViewer>) {
  return <OverDialog onClose={props.onClose}><MediaViewer {...props} /></OverDialog>;
}
