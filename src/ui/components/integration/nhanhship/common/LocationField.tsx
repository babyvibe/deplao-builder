/**
 * Map location of a receiver or a warehouse, for same-day (hoả tốc) delivery. Filled: where it came from, the place /
 * coordinates, "Sửa…" (in-app Google Maps picker) and "Bỏ". Empty: paste a Google Maps link or coordinates, pick on
 * the in-app map, or (shop turned it on) let Google find the typed address.
 */
import React, { useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import {
  canPickOnMap, pickLocationOnMap, resolveMapsLinkLocal, type ResolvedMapsLink,
} from '@/lib/maps/pickLocation';
import { formatPoint, inVietnam, readMapsText, samePoint, type GeoPoint } from '../../../../../shared/maps/googleMapsLink';
import { tr } from '../../../../../shared/i18n';
import { Button, Input } from '@/components/ui';
import { AlertIcon, LinkIcon, MapPinIcon, SearchIcon } from '@/components/common/icons';
import { BrandLogo } from '@/components/common/brand/BrandLogo';

/** Where a location came from (shown under it; 'google' ones are never kept on this machine). */
export type LocationSource = 'chat' | 'order' | 'link' | 'map' | 'google' | 'saved';

export interface LocationValue {
  point: GeoPoint;
  source: LocationSource;
  /** Place name or address of the pin, when there is one. */
  label?: string | null;
  /** Only a map center (a link without a pin, a rough Google match): worth a look on the map. */
  approximate?: boolean;
}

export type GeocodeOutcome = { ok: true; value: LocationValue } | { ok: false; message: string };

export interface LocationFieldProps {
  id?: string;
  value: LocationValue | null;
  onChange: (next: LocationValue | null) => void;
  /** What the picker searches when nothing is set yet (the typed address). */
  query?: string;
  /** Title of the picker window. */
  pickerTitle?: string;
  /** Google is turned on in the Ship Nhanh settings: "Tìm theo địa chỉ". */
  onGeocode?: () => Promise<GeocodeOutcome>;
  /** An automatic lookup the parent runs (chat, Google): shown instead of the empty-state actions. */
  busyText?: string | null;
  /** Extra line under the empty state (chat: ask the customer, look again). */
  footer?: React.ReactNode;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}

function sourceLabel(source: LocationSource): string {
  switch (source) {
    case 'chat': return tr('Khách gửi trong chat');
    case 'order': return tr('Từ đơn trước');
    case 'link': return tr('Từ link đã dán');
    case 'map': return tr('Chọn trên bản đồ');
    case 'google': return tr('Google tìm theo địa chỉ');
    default: return tr('Vị trí đã lưu');
  }
}

/** Small spinner in the text colour (inside the paste field while a short link is followed). */
function InlineSpinner({ className }: { className?: string }) {
  return (
    <svg
      className={cn('size-4 shrink-0 animate-[spin_650ms_linear_infinite] motion-reduce:animate-none', className)}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
    </svg>
  );
}

export default function LocationField({
  id, value, onChange, query, pickerTitle, onGeocode, busyText, footer, invalid, disabled, className,
}: LocationFieldProps) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<null | 'link' | 'map' | 'google'>(null);
  const [error, setError] = useState<string | null>(null);
  /** A map link without coordinates: the picker can open it so the shop drops the pin there. */
  const [openableUrl, setOpenableUrl] = useState<string | null>(null);
  /** Last text read (blur after Enter must not read it twice). */
  const lastReadRef = useRef('');
  const mapAvailable = canPickOnMap();

  const fail = (message: string, url: string | null = null) => {
    setError(message);
    setOpenableUrl(url);
  };

  const accept = (next: LocationValue) => {
    if (!inVietnam(next.point)) {
      fail(tr('Vị trí này nằm ngoài Việt Nam.'));
      return;
    }
    setText('');
    setError(null);
    setOpenableUrl(null);
    lastReadRef.current = '';
    onChange(next);
  };

  const readText = async (raw: string) => {
    const input = String(raw || '').trim();
    if (!input || input === lastReadRef.current || busy) return;
    lastReadRef.current = input;
    const found = readMapsText(input);
    if (found.kind === 'point') {
      accept({ point: found.point, source: 'link', label: found.name ?? null, approximate: !!found.approximate });
      return;
    }
    if (found.kind === 'none') {
      fail(tr('Chưa đọc được vị trí. Dán link Google Maps hoặc toạ độ, vd: 21.0285, 105.8542'));
      return;
    }
    setBusy('link');
    setError(null);
    const res = await resolveMapsLinkLocal(found.url);
    setBusy(null);
    // The shop typed something else meanwhile.
    if (lastReadRef.current !== input) return;
    if (res.ok) {
      accept({ point: res.point, source: 'link', label: found.name || res.name || null, approximate: res.approximate });
      return;
    }
    const failure = res as Extract<ResolvedMapsLink, { ok: false }>;
    if (failure.code === 'NETWORK') {
      lastReadRef.current = '';
      fail(tr('Không mở được link. Kiểm tra mạng rồi thử lại.'));
    } else if (failure.code === 'UNAVAILABLE') {
      fail(tr('Mở link trên Google Maps, chép toạ độ rồi dán vào đây.'));
    } else {
      fail(tr('Link này chưa có toạ độ. Mở trên bản đồ để ghim đúng chỗ.'), failure.url || found.url);
    }
  };

  const openPicker = async (url?: string | null) => {
    if (busy) return;
    setBusy('map');
    setError(null);
    try {
      const picked = await pickLocationOnMap({
        query: value || url ? undefined : query,
        point: url ? null : value?.point ?? null,
        url: url ?? null,
        title: pickerTitle,
      });
      if (!picked) return;
      // "Dùng vị trí này" on the same pin keeps where it came from.
      if (!url && value && samePoint(picked.point, value.point)) return;
      accept({ point: picked.point, source: 'map', label: picked.name ?? null, approximate: false });
    } catch {
      fail(tr('Không mở được bản đồ'));
    } finally {
      setBusy(null);
    }
  };

  const runGeocode = async () => {
    if (!onGeocode || busy) return;
    setBusy('google');
    setError(null);
    try {
      const res = await onGeocode();
      if (res.ok) accept(res.value);
      else fail((res as { ok: false; message: string }).message);
    } finally {
      setBusy(null);
    }
  };

  if (value) {
    const coordinates = formatPoint(value.point, 6);
    return (
      <div className={cn('flex flex-col gap-2', className)}>
        <div className="flex min-h-10 min-w-0 items-center gap-3 rounded-lg border border-input bg-field py-1.5 pl-4 pr-1.5">
          <MapPinIcon className="size-4 shrink-0 text-primary" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm text-foreground" title={value.label || coordinates}>
              {value.label || <span className="tabular-nums">{coordinates}</span>}
            </span>
            <span className="truncate text-13 text-muted-foreground">
              {sourceLabel(value.source)}
              {value.label ? <span className="tabular-nums"> · {formatPoint(value.point, 5)}</span> : null}
            </span>
          </span>
          {mapAvailable ? (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0 px-3"
              loading={busy === 'map'}
              disabled={disabled}
              onClick={() => void openPicker()}
            >
              {tr('Sửa…')}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 px-3"
            disabled={disabled || !!busy}
            onClick={() => {
              setError(null);
              onChange(null);
            }}
          >
            {tr('Bỏ')}
          </Button>
        </div>
        {value.approximate ? (
          <p className="flex items-start gap-1.5 text-13 text-warning">
            <AlertIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0">
              {mapAvailable
                ? tr('Vị trí gần đúng. Bấm Sửa… để ghim đúng chỗ giao.')
                : tr('Vị trí gần đúng. Kiểm tra lại trước khi gửi hãng.')}
            </span>
          </p>
        ) : null}
        {error ? <p className="text-13 text-destructive" role="alert">{error}</p> : null}
      </div>
    );
  }

  if (busyText) {
    return (
      <div className={cn('flex min-h-10 items-center gap-2 rounded-lg border border-dashed border-border-strong px-4', className)}>
        <InlineSpinner className="text-muted-foreground" />
        <span className="min-w-0 truncate text-13 text-muted-foreground" role="status">{busyText}</span>
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <Input
        id={id}
        value={text}
        invalid={invalid || !!error}
        disabled={disabled}
        leftIcon={<LinkIcon className="size-4" />}
        rightSlot={busy === 'link' ? <InlineSpinner className="text-muted-foreground" /> : undefined}
        placeholder={tr('Dán link Google Maps hoặc toạ độ')}
        onChange={(event) => {
          setText(event.target.value);
          if (error) {
            setError(null);
            setOpenableUrl(null);
          }
        }}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData('text');
          if (!pasted.trim()) return;
          // The pasted text is read right away; the field shows it while a short link is followed.
          event.preventDefault();
          setText(pasted.trim());
          void readText(pasted);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          void readText(text);
        }}
        onBlur={() => void readText(text)}
        autoComplete="off"
        spellCheck={false}
      />
      {mapAvailable || onGeocode ? (
        <div className="flex flex-wrap items-center gap-2">
          {mapAvailable ? (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<BrandLogo brand="google-maps" size={16} className="rounded" />}
              loading={busy === 'map'}
              disabled={disabled || (!!busy && busy !== 'map')}
              onClick={() => void openPicker(openableUrl)}
            >
              {openableUrl ? tr('Mở trên bản đồ…') : tr('Chọn trên bản đồ…')}
            </Button>
          ) : null}
          {onGeocode ? (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<SearchIcon className="size-4" />}
              loading={busy === 'google'}
              disabled={disabled || (!!busy && busy !== 'google')}
              onClick={() => void runGeocode()}
            >
              {tr('Tìm theo địa chỉ')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {error ? <p className="text-13 text-destructive" role="alert">{error}</p> : null}
      {footer}
    </div>
  );
}
