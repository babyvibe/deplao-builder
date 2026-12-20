import React from 'react';
import {
  BarChartIcon, BellIcon, EditIcon, FileIcon, FileTextIcon, FilmIcon, ImageIcon, LandmarkIcon, LinkIcon, MapPinIcon,
  MegaphoneIcon, MicIcon, MusicIcon, PaperclipIcon, PhoneIcon, PhoneMissedIcon, StickerIcon, UserIcon, VideoIcon,
} from '@/components/common/icons';
import { cn } from '@/lib/cn';
import { splitPreviewEmoji, type PreviewIconKind } from '@/lib/chat/messages/previewEmoji';

type IconComponent = (props: { className?: string }) => React.ReactElement;

const KIND_ICON: Record<PreviewIconKind, IconComponent> = {
  image: ImageIcon,
  video: VideoIcon,
  film: FilmIcon,
  audio: MusicIcon,
  sticker: StickerIcon,
  voice: MicIcon,
  attachment: PaperclipIcon,
  file: FileIcon,
  link: LinkIcon,
  bell: BellIcon,
  news: FileTextIcon,
  megaphone: MegaphoneIcon,
  poll: BarChartIcon,
  location: MapPinIcon,
  note: EditIcon,
  missedCall: PhoneMissedIcon,
  call: PhoneIcon,
  bank: LandmarkIcon,
  contact: UserIcon,
};

/** Line icon for a preview kind, sized to the text around it. */
export function PreviewKindIcon({ kind, className }: { kind: PreviewIconKind; className?: string }) {
  const Icon = KIND_ICON[kind];
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 align-[-0.125em]">
      <Icon className={cn('size-[1em] opacity-80', className)} />
    </span>
  );
}

/**
 * A message preview with its kind mark ("🖼 Hình ảnh", "Lan: 🎨 Nhãn dán") drawn as a line icon. Inline content, so
 * it still truncates with an ellipsis inside a `truncate` parent. Text without a known mark renders unchanged.
 */
export function PreviewText({ text, iconClassName }: { text: string | null | undefined; iconClassName?: string }) {
  const { prefix, kind, text: rest } = splitPreviewEmoji(text);
  if (!kind) return <>{text ?? ''}</>;
  return (
    <>
      {prefix}
      <PreviewKindIcon kind={kind} className={iconClassName} />
      {rest ? <span className="ml-1">{rest}</span> : null}
    </>
  );
}
