/**
 * Volume of the video player: mute button + slider, always in view. Drag or click the slider, or turn the wheel over it
 * (↑ ↓ and M are keys of the player). The bar lies on the dark video in both themes, so its colours are white, not tokens.
 */
import React, { useRef } from 'react';
import { toggledMute, wheeled, withLevel, type VideoVolume } from '@/lib/chat/media/videoVolume';
import { cn } from '@/lib/cn';
import { tr } from '../../../../shared/i18n';

const SLIDER = cn(
  'h-5 w-20 cursor-pointer appearance-none bg-transparent focus:outline-none',
  '[&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full',
  '[&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,white_var(--level),rgb(255_255_255/0.3)_var(--level))]',
  '[&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none',
  '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
  '[&:focus-visible::-webkit-slider-thumb]:shadow-[0_0_0_3px_rgb(255_255_255/0.4)]',
);

export function VideoVolumeControl({ volume, onChange }: {
  volume: VideoVolume;
  /** Takes a function of the current volume: several wheel or drag events can arrive before the next render. */
  onChange: (update: (current: VideoVolume) => VideoVolume) => void;
}) {
  const draggingRef = useRef(false);
  const percent = Math.round(volume.level * 100);
  const muted = volume.level === 0;
  const muteLabel = muted ? tr('Bật tiếng (M)') : tr('Tắt tiếng (M)');

  const endDrag = (event: React.PointerEvent<HTMLInputElement>) => {
    draggingRef.current = false;
    onChange((current) => withLevel(current, current.level));
    // ← → seek again after a click on the slider; reached with Tab, the slider keeps them
    event.currentTarget.blur();
  };

  return (
    <div className="flex items-center gap-1.5" onWheel={(e) => { const { deltaY } = e; if (deltaY) onChange((current) => wheeled(current, deltaY)); }}>
      <button
        type="button"
        onClick={() => onChange(toggledMute)}
        className="flex size-8 items-center justify-center text-white/80 transition-colors hover:text-white"
        title={muteLabel}
        aria-label={muteLabel}
      >
        <svg className="size-[1.125rem]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
          {muted ? <path d="M23 9l-6 6M17 9l6 6" /> : <path d="M15.54 8.46a5 5 0 010 7.07" />}
          {volume.level >= 0.5 && <path d="M19.07 4.93a10 10 0 010 14.14" />}
        </svg>
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        aria-label={tr('Âm lượng')}
        aria-valuetext={`${percent}%`}
        title={tr('Âm lượng {{v1}}%', { v1: percent })}
        onPointerDown={() => { draggingRef.current = true; }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onChange={(e) => { const value = Number(e.target.value) / 100; onChange((current) => withLevel(current, value, !draggingRef.current)); }}
        className={SLIDER}
        style={{ '--level': `${percent}%` } as React.CSSProperties}
      />
    </div>
  );
}
