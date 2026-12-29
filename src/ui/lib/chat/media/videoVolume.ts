/**
 * Volume of the video player (components/chat/media/VideoPlayer). One number, 0 = muted, next to the last level that could be
 * heard: unmuting goes back to it, and it is kept on this machine for the next video, so a video never opens silent.
 */
const STORAGE_KEY = 'deplao:video-volume';

/** ↑ and ↓ keys. */
export const VOLUME_KEY_STEP = 0.1;
/** One notch of the mouse wheel over the volume control. */
export const VOLUME_WHEEL_STEP = 0.05;
/** Wheel distance of one mouse notch (px); a touchpad sends many small ones, each moves the level by its share. */
const WHEEL_NOTCH = 100;

export interface VideoVolume {
  /** 0 to 1: what is heard now. */
  level: number;
  /** The last level above 0. */
  audible: number;
}

/** Thousandths: steps of 0.1 add up exactly, a touchpad still moves in small steps. */
const clamp = (value: number): number => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));

export function savedVideoVolume(): VideoVolume {
  let level = 1;
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    if (saved > 0 && saved <= 1) level = saved;
  } catch { /* storage not available: full volume */ }
  return { level, audible: level };
}

export function saveVideoVolume(volume: VideoVolume): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(volume.audible));
  } catch { /* storage not available: only this video */ }
}

/** `settled`: false while the slider is being dragged. Dragged down to 0, unmuting goes back to the level before the drag. */
export function withLevel(current: VideoVolume, value: number, settled = true): VideoVolume {
  const level = clamp(value);
  return { level, audible: settled && level > 0 ? level : current.audible };
}

export function toggledMute(current: VideoVolume): VideoVolume {
  return current.level > 0 ? { level: 0, audible: current.level } : { level: current.audible, audible: current.audible };
}

/** Wheel up = louder. */
export function wheeled(current: VideoVolume, deltaY: number): VideoVolume {
  const notches = Math.min(1, Math.max(-1, -deltaY / WHEEL_NOTCH));
  return withLevel(current, current.level + notches * VOLUME_WHEEL_STEP);
}
