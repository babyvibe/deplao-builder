/**
 * Small parts of an approval card: the picture of the person or group the message goes to, and the attached files.
 */
import React, { useState } from 'react';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { FileIcon, ImageIcon } from '@/components/common/icons';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import type { McpApprovalAttachmentView } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import { formatAttachmentSize, hasThumbnail } from './approvalModel';

/** Picture of the conversation; letters on a colour (same as the conversation list) when it has none or does not load. */
export function RecipientAvatar({ id, name, avatar }: { id: string; name: string; avatar: string | null }) {
  const [failedSrc, setFailedSrc] = useState('');
  if (avatar && avatar !== failedSrc) {
    return (
      <img
        src={toLocalMediaUrl(avatar)}
        alt=""
        draggable={false}
        className="size-10 shrink-0 rounded-full object-cover"
        onError={() => setFailedSrc(avatar)}
      />
    );
  }
  return <PeerInitials id={id} name={name} className="size-10 text-sm" />;
}

function AttachmentItem({ attachment }: { attachment: McpApprovalAttachmentView }) {
  const size = formatAttachmentSize(attachment.size);
  const title = size ? `${attachment.name} · ${size}` : attachment.name;
  if (hasThumbnail(attachment)) {
    return (
      <li className="shrink-0" title={title}>
        <img
          src={attachment.previewDataUrl}
          alt={attachment.name}
          draggable={false}
          className="size-14 rounded-lg border border-border object-cover"
        />
      </li>
    );
  }
  const Icon = attachment.mime.startsWith('image/') ? ImageIcon : FileIcon;
  return (
    <li className="flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-border bg-muted px-2.5 py-1.5 text-13 text-foreground" title={title}>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{attachment.name}</span>
      {size && <span className="shrink-0 tabular-nums text-muted-foreground">{size}</span>}
    </li>
  );
}

/** Thumbnails for images the main process could preview, name + size for everything else. */
export function AttachmentList({ attachments }: { attachments: McpApprovalAttachmentView[] }) {
  if (attachments.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label={tr('Tệp đính kèm')}>
      {attachments.map((attachment, index) => (
        <AttachmentItem key={`${index}:${attachment.name}`} attachment={attachment} />
      ))}
    </ul>
  );
}
