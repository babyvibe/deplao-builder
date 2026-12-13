/**
 * How the composer tools look: the toolbar glyphs (same drawings on the row, in the ⋯ menu and in the settings) and
 * the label / icon of each built-in tool. What a tool does stays in MessageInput.
 */
import React from 'react';
import { BotIcon, ChartIcon, ClockIcon, FileTextIcon, PluginIcon } from '@/components/common/icons';
import { rem } from '@/lib/app/uiScale';
import { tr } from '../../../../../shared/i18n';

type GlyphProps = { size?: number; className?: string };

function Glyph({ size = 18, className, fill = 'none', children }: GlyphProps & { fill?: string; children: React.ReactNode }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24" fill={fill} stroke={fill === 'none' ? 'currentColor' : 'none'}
      strokeWidth="2" className={className} aria-hidden="true">
      {children}
    </svg>
  );
}

export const StickerGlyph = (p: GlyphProps) => (
  <Glyph {...p}><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="10" r="1.5"/><circle cx="15" cy="10" r="1.5"/><path d="M9 15s1.5 2 3 2 3-2 3-2"/></Glyph>
);
export const ImageGlyph = (p: GlyphProps) => (
  <Glyph {...p}><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></Glyph>
);
export const FileGlyph = (p: GlyphProps) => (
  <Glyph {...p}><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></Glyph>
);
export const VideoGlyph = (p: GlyphProps) => (
  <Glyph {...p}><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></Glyph>
);
export const MicGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z"/><path d="M19 10v2a7 7 0 01-14 0v-2"/>
    <line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>
  </Glyph>
);
export const FormatGlyph = (p: GlyphProps) => (
  <Glyph {...p}><path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/></Glyph>
);
export const ContactCardGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/>
    <circle cx="8" cy="15" r="1.5"/><line x1="11" y1="15" x2="16" y2="15"/>
  </Glyph>
);
export const BankCardGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/>
    <line x1="5" y1="15" x2="7" y2="15"/><line x1="9" y1="15" x2="13" y2="15"/>
  </Glyph>
);
export const CatalogGlyph = (p: GlyphProps) => (
  <Glyph {...p}>
    <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/>
    <path d="M16 10a4 4 0 0 1-8 0"/>
  </Glyph>
);
export const QuickMessageGlyph = (p: GlyphProps) => (
  <Glyph {...p}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></Glyph>
);
export const LabelGlyph = (p: GlyphProps) => (
  <Glyph {...p}><path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></Glyph>
);
export const LabelOffGlyph = (p: GlyphProps) => (
  <Glyph {...p}><path d="M2 12V2h10l8.59 8.59a2 2 0 010 2.82l-7.17 7.17a2 2 0 01-2.83 0L6 13"/><line x1="3" y1="3" x2="21" y2="21"/></Glyph>
);
export const MoreGlyph = (p: GlyphProps) => (
  <Glyph {...p} fill="currentColor"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></Glyph>
);
/** Drag handle of a settings row. */
export const GripGlyph = (p: GlyphProps) => (
  <Glyph {...p} fill="currentColor">
    <circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/>
    <circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/>
  </Glyph>
);

export interface ComposerToolLook {
  label: string;
  sublabel?: string;
  icon: React.ReactNode;
  /** Icon colour in the ⋯ menu. */
  color?: string;
}

export interface ComposerToolLookContext {
  telegramUser?: boolean;
  isGroup?: boolean;
  notesCount?: number;
}

/** Label and icon of a built-in tool (settings rows and ⋯ menu items), null for an unknown id. */
export function builtinComposerToolLook(id: string, ctx: ComposerToolLookContext = {}, size = 16): ComposerToolLook | null {
  const iconClass = size <= 16 ? 'w-4 h-4' : 'w-[1.125rem] h-[1.125rem]';
  switch (id) {
    case 'sticker': return { label: ctx.telegramUser ? tr('Sticker · GIF') : tr('Sticker'), icon: <StickerGlyph size={size} /> };
    case 'image': return { label: tr('Gửi ảnh'), icon: <ImageGlyph size={size} /> };
    case 'file': return { label: tr('Gửi file'), icon: <FileGlyph size={size} /> };
    case 'video': return { label: tr('Gửi video'), icon: <VideoGlyph size={size} /> };
    case 'voice': return { label: tr('Ghi âm giọng nói'), icon: <MicGlyph size={size} /> };
    case 'format': return { label: tr('Định dạng'), icon: <FormatGlyph size={size} /> };
    case 'contactCard': return { label: tr('Gửi danh thiếp'), icon: <ContactCardGlyph size={size} /> };
    case 'bankCard': return { label: tr('Gửi thẻ ngân hàng'), icon: <BankCardGlyph size={size} /> };
    case 'catalog': return { label: tr('Gửi sản phẩm (Zalo Business)'), icon: <CatalogGlyph size={size} /> };
    case 'quickMessages': return { label: tr('Tin nhắn nhanh'), icon: <QuickMessageGlyph size={size} /> };
    case 'notes': return {
      label: tr('Ghi chú hội thoại'),
      icon: <FileTextIcon className={iconClass} />,
      // Orange while the conversation has notes: a state hint, not decoration.
      color: ctx.notesCount ? 'text-orange-400' : undefined,
    };
    case 'labels': return { label: tr('Nhãn local'), icon: <LabelGlyph size={size} /> };
    case 'ai': return { label: tr('Gợi ý AI'), icon: <BotIcon className={iconClass} /> };
    case 'poll': return { label: tr('Tạo bình chọn'), icon: <ChartIcon className={iconClass} /> };
    case 'reminder': return { label: tr('Tạo nhắc hẹn'), icon: <ClockIcon className={iconClass} /> };
    case 'integrations': return { label: tr('Tích hợp nhanh'), icon: <PluginIcon className={iconClass} /> };
    default: return null;
  }
}
