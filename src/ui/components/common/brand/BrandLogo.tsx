import React from 'react';
import { cn } from '@/lib/cn';
import { rem } from '@/lib/app/uiScale';
import { BRAND_LOGOS, type BrandKey } from './brandLogos';

interface BrandLogoProps {
  brand?: BrandKey | null;
  /** Tile size in px at the 16 px root (rendered in rem). */
  size?: number;
  className?: string;
  title?: string;
  /** Shown on the old coloured tile when there is no brand. */
  fallback?: React.ReactNode;
  fallbackClassName?: string;
  /** Single-colour mark: only the logo shape filled with currentColor, no tile (ignored when the brand is unknown). */
  mono?: boolean;
}

/** Real logo of an external service on a tile; without a brand it draws the old coloured tile with `fallback`. */
export function BrandLogo({ brand, size = 40, className, title, fallback, fallbackClassName, mono }: BrandLogoProps) {
  const style = { width: rem(size), height: rem(size) };
  const logo = brand ? BRAND_LOGOS[brand] : undefined;
  if (!logo) {
    if (fallback === undefined || fallback === null) return null;
    return (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center rounded-lg text-white-important', fallbackClassName, className)}
        style={style}
        title={title}
      >
        {fallback}
      </span>
    );
  }
  if (mono) {
    // Quote the URL: inlined SVG data URIs contain single quotes, which an unquoted url() rejects.
    const mask = `url(${JSON.stringify(logo.src)})`;
    return (
      <span
        aria-hidden
        className={cn('inline-block shrink-0 bg-current', className)}
        style={{
          ...style,
          maskImage: mask,
          WebkitMaskImage: mask,
          maskSize: 'contain',
          WebkitMaskSize: 'contain',
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
          maskPosition: 'center',
          WebkitMaskPosition: 'center',
        }}
      />
    );
  }
  return (
    <span
      className={cn('inline-flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white ring-1 ring-black/5', className)}
      style={style}
      title={title}
      aria-hidden={title ? undefined : true}
    >
      <img
        src={logo.src}
        alt={title ?? ''}
        draggable={false}
        className={logo.full ? 'size-full object-cover' : 'size-[72%] object-contain'}
      />
    </span>
  );
}

export default BrandLogo;
