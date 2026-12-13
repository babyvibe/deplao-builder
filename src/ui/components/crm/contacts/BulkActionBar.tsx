import React, { useState, useRef, useEffect } from 'react';
import { getCapability, type Channel } from '../../../../configs/channels/channelConfig';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

interface BulkActionBarProps {
  channel: string;
  selectedCount: number;
  hasGroupSelected?: boolean;
  onClearSelection: () => void;
  onAddToCampaign: () => void;
  onBulkTagLocal: () => void;
  onBulkTagZalo: () => void;
  onBulkLeaveGroup?: () => void;
}

export default function BulkActionBar({
  channel,
  selectedCount,
  hasGroupSelected,
  onClearSelection,
  onAddToCampaign,
  onBulkTagLocal,
  onBulkTagZalo,
  onBulkLeaveGroup,
}: BulkActionBarProps) {
  const [showMore, setShowMore] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const channelCap = getCapability((channel || CHANNEL.ZALO) as Channel);

  useEffect(() => {
    if (!showMore) return;
    const handler = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setShowMore(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showMore]);

  if (selectedCount === 0) return null;

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 bg-card border border-input rounded-2xl px-5 py-2.5 shadow-2xl">
      {/* Count */}
      <span className="text-sm font-semibold text-blue-400 whitespace-nowrap">{trx('{{selectedCount}} đã chọn', { selectedCount })}</span>
      <div className="w-px h-5 bg-accent flex-shrink-0" />

      {/* Add to campaign */}
      {channelCap.supportsCampaigns && (
        <button onClick={onAddToCampaign}
          className="flex items-center gap-1.5 text-xs text-foreground/80 hover:text-foreground px-2 py-1.5 rounded-lg hover:bg-muted transition-colors whitespace-nowrap press">
          <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>
          </svg>
          {tr('Thêm vào chiến dịch')}
        </button>
      )}

      {/* Local label */}
      <button onClick={onBulkTagLocal}
        className="flex items-center gap-1.5 text-xs text-foreground/80 hover:text-foreground px-2 py-1.5 rounded-lg hover:bg-muted transition-colors whitespace-nowrap press">
        <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/>
          <line x1="7" y1="7" x2="7.01" y2="7"/>
        </svg>
        {tr('Nhãn Local')}
      </button>

      {/* ⋯ More actions dropdown */}
      <div ref={moreRef} className="relative flex-shrink-0">
        <button
          onClick={() => setShowMore(v => !v)}
          title={tr('Thêm hành động')}
          className={`flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border transition-colors ${
            showMore
              ? 'bg-accent border-border-strong text-foreground'
              : 'bg-muted border-input text-foreground/80 hover:bg-accent hover:text-foreground'
          } press`}>
          <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/>
          </svg>
          <span>{tr('Khác')}</span>
          <svg width="0.625rem" height="0.625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={`transition-transform ${showMore ? 'rotate-180' : ''}`}>
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </button>

        {showMore && (
          <div className="absolute bottom-full mb-2 right-0 bg-card border border-input rounded-xl shadow-2xl py-1 w-48 z-50">
            {/* Zalo label */}
            {channelCap.supportsLabel && (
              <button
                onClick={() => { setShowMore(false); onBulkTagZalo(); }}
                className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs text-foreground/80 hover:bg-muted hover:text-foreground transition-colors text-left">
                <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/>
                  <line x1="7" y1="7" x2="7.01" y2="7"/>
                </svg>
                {tr('Nhãn Zalo')}
              </button>
            )}

            {/* Leave group: only shown when groups are selected */}
            {hasGroupSelected && onBulkLeaveGroup && channelCap.supportsLeaveGroup && (
              <>
                <div className="my-1 h-px bg-muted mx-3" />
                <button
                  onClick={() => { setShowMore(false); onBulkLeaveGroup(); }}
                  className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs text-red-400 hover:bg-red-500/10 hover:text-red-300 transition-colors text-left">
                  <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
                    <polyline points="16 17 21 12 16 7"/>
                    <line x1="21" y1="12" x2="9" y2="12"/>
                  </svg>
                  {tr('Rời nhóm đã chọn')}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="w-px h-5 bg-accent flex-shrink-0" />
      <button onClick={onClearSelection} className="text-muted-foreground hover:text-foreground text-xs px-1 transition-colors" title={tr('Bỏ chọn')}>✕</button>
    </div>
  );
}
