/**
 * WaQrImage: draws a WhatsApp pairing string as an inline SVG QR code (white card, quiet zone included).
 */
import { useMemo } from 'react';
import { cn } from '@/lib/cn';
import { tr } from '../../../../../shared/i18n';
import { encodeQr } from './qrEncoder';

const QUIET = 2;

export default function WaQrImage({ code, className }: { code: string; className?: string }) {
  const matrix = useMemo(() => {
    try { return encodeQr(code, 'M'); } catch { return null; }
  }, [code]);
  if (!matrix) return null;
  const size = matrix.length + QUIET * 2;
  let d = '';
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) { x++; continue; }
      let end = x;
      while (end < row.length && row[end]) end++;
      d += `M${x + QUIET} ${y + QUIET}h${end - x}v1h-${end - x}z`;
      x = end;
    }
  });
  return (
    <svg
      className={cn('size-64 rounded-xl bg-white', className)}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={tr('Mã QR đăng nhập WhatsApp')}
    >
      <path d={d} fill="#000" />
    </svg>
  );
}
