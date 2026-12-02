/**
 * Video frames for plugins (deplao.media.extractFrames): JPEG stills cut with the bundled ffmpeg, so a plugin can show a
 * video to a vision model. ffmpeg runs as a child process without a shell and only ever receives a path this module
 * resolved itself plus numbers it validated; the plugin never supplies an argument.
 *
 * Only two kinds of folder may hold the source video: Deplao's media folder and the calling plugin's own data folder.
 * The check runs on the real path (symlinks and junctions followed), the same way the media download route does it.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ApiError } from '../api/types';
import { isPathInside } from '../http/bossFileAccess';
import { ffmpegBinary } from './voiceNotes';
import { tr } from '../../shared/i18n';

export const FRAME_LIMITS = {
  minEverySec: 1,
  maxEverySec: 86_400,
  defaultEverySec: 5,
  maxFrames: 24,
  defaultFrames: 12,
};

const PROBE_TIMEOUT_MS = 20_000;
const FRAME_TIMEOUT_MS = 30_000;
const FRAMES_KEEP_MS = 24 * 60 * 60 * 1000;

/** Where a source video may live: `media` = Deplao's media folder, `plugin` = the plugin's data folder. */
export interface FrameRoot {
  kind: 'media' | 'plugin';
  dir: string;
}

export interface FrameSource {
  /** Real path (symlinks resolved): the only path ffmpeg opens. */
  file: string;
  kind: FrameRoot['kind'];
  /** Path of the file relative to the root it was found in. */
  rel: string;
}

export interface FfmpegResult {
  ok: boolean;
  /** ffmpeg's stderr. */
  log: string;
  /** Spawn error code such as ENOENT (binary missing). */
  error?: string;
}

export type FfmpegRunner = (binary: string, args: string[], timeoutMs: number) => Promise<FfmpegResult>;

export interface FrameDeps {
  /** Runs ffmpeg (default: execFile, no shell). */
  run?: FfmpegRunner;
  /** ffmpeg executable (default: the copy bundled with the app, else `ffmpeg` on the machine). */
  binary?: () => string;
  now?: () => number;
}

export interface ExtractedFrames {
  frames: Array<{ path: string; atSec: number }>;
  durationSec: number;
}

/** everySec >= 1 (default 5), max 1..24 (default 12); anything else is refused, never clamped. */
export function normalizeFrameOptions(input: { everySec?: unknown; max?: unknown }): { everySec: number; max: number } {
  const everySec = input.everySec ?? FRAME_LIMITS.defaultEverySec;
  const max = input.max ?? FRAME_LIMITS.defaultFrames;
  if (typeof everySec !== 'number' || !Number.isFinite(everySec) || everySec < FRAME_LIMITS.minEverySec || everySec > FRAME_LIMITS.maxEverySec) {
    throw new ApiError(400, 'VALIDATION_ERROR', tr('everySec phải là số từ {{min}} trở lên', { min: FRAME_LIMITS.minEverySec }));
  }
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > FRAME_LIMITS.maxFrames) {
    throw new ApiError(400, 'VALIDATION_ERROR', tr('max phải là số nguyên từ 1 đến {{max}}', { max: FRAME_LIMITS.maxFrames }));
  }
  return { everySec, max };
}

const REALPATH_FNS: Array<(p: string) => string> = [(p) => fs.realpathSync.native(p), (p) => fs.realpathSync(p)];

/** realpath of the root and of the file by the same method (native first), so their spelling is comparable. */
function realPair(root: string, file: string): { root: string; file: string } | null {
  for (const real of REALPATH_FNS) {
    try {
      return { root: real(path.resolve(root)), file: real(file) };
    } catch { /* try the next method */ }
  }
  return null;
}

/**
 * Validates the path a plugin gave and finds which root holds it. The input must be absolute (no UNC or device paths) and
 * an existing file; anything whose real path is outside every root is refused (403), whatever symlinks lead there.
 */
export function resolveFrameSource(rawPath: unknown, roots: FrameRoot[]): FrameSource {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 1024 || rawPath.includes('\0') || /^[\\/]{2}/.test(rawPath) || !path.isAbsolute(rawPath)) {
    throw new ApiError(400, 'VALIDATION_ERROR', tr('path phải là đường dẫn tuyệt đối của một file video'));
  }
  const file = path.resolve(rawPath);
  if (!fs.existsSync(file)) throw new ApiError(404, 'NOT_FOUND', tr('Không thấy file video'));
  for (const root of roots) {
    const real = realPair(root.dir, file);
    if (!real || !isPathInside(real.root, real.file)) continue;
    if (!fs.statSync(real.file).isFile()) throw new ApiError(400, 'VALIDATION_ERROR', tr('path phải là file, không phải thư mục'));
    return { file: real.file, kind: root.kind, rel: path.relative(real.root, real.file) };
  }
  throw new ApiError(403, 'PATH_FORBIDDEN', tr('Chỉ đọc được video trong thư mục media của Deplao hoặc thư mục dữ liệu của ứng dụng'));
}

/** Seconds from the "Duration: hh:mm:ss.xx" line of ffmpeg's banner (fractions kept); 0 when missing or N/A. */
export function parseDurationSec(log: string): number {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

/**
 * Timestamps (seconds) to cut: every `everySec` from the start. A video that would give more than `max` frames is sampled
 * evenly instead, so the count never exceeds `max`. An unknown duration gives only the first frame.
 */
export function planFrameTimes(durationSec: number, everySec: number, max: number): number[] {
  if (!(durationSec > 0)) return [0];
  const natural = Math.ceil(durationSec / everySec);
  const count = Math.max(1, Math.min(max, natural));
  const step = natural <= max ? everySec : durationSec / count;
  return Array.from({ length: count }, (_, i) => Math.round(i * step * 100) / 100);
}

function defaultRun(binary: string, args: string[], timeoutMs: number): Promise<FfmpegResult> {
  const { execFile } = require('child_process') as typeof import('child_process');
  return new Promise((resolve) => {
    execFile(binary, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, _stdout, stderr) => {
      resolve({ ok: !err, log: String(stderr || ''), error: err ? String((err as any).code || err.message) : undefined });
    });
  });
}

function frameArgs(file: string, atSec: number, out: string): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...(atSec > 0 ? ['-ss', String(atSec)] : []),
    '-i', file,
    '-an', '-sn', '-frames:v', '1',
    '-vf', "scale='min(1280,iw)':-2",
    '-q:v', '4',
    out,
  ];
}

/** Frame folders of earlier calls go after a day, so a plugin that forgets to clean up cannot fill the disk. */
function pruneOldFrames(outputRoot: string, now: number): void {
  try {
    for (const entry of fs.readdirSync(outputRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[0-9a-f]{16}$/.test(entry.name)) continue;
      const dir = path.join(outputRoot, entry.name);
      if (now - fs.statSync(dir).mtimeMs > FRAMES_KEEP_MS) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch { /* nothing to prune yet */ }
}

let queue: Promise<unknown> = Promise.resolve();

/** One extraction at a time: ffmpeg is CPU heavy and this runs on the owner's laptop next to the app. */
function inQueue<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job);
  queue = run.catch(() => undefined);
  return run;
}

async function extractNow(
  input: { file: string; everySec: number; max: number; outputRoot: string },
  deps: FrameDeps,
): Promise<ExtractedFrames> {
  const run = deps.run || defaultRun;
  const binary = (deps.binary || ffmpegBinary)();
  // Without an output file ffmpeg stops with an error after printing the stream info, which is all the probe needs.
  const probe = await run(binary, ['-hide_banner', '-i', input.file], PROBE_TIMEOUT_MS);
  if (probe.error === 'ENOENT') throw new ApiError(500, 'INTERNAL_ERROR', tr('Không tìm thấy ffmpeg trên máy'));
  const durationSec = parseDurationSec(probe.log);
  const times = planFrameTimes(durationSec, input.everySec, input.max);

  pruneOldFrames(input.outputRoot, (deps.now || Date.now)());
  const dir = path.join(input.outputRoot, crypto.randomBytes(8).toString('hex'));
  fs.mkdirSync(dir, { recursive: true });
  const frames: ExtractedFrames['frames'] = [];
  for (let i = 0; i < times.length; i++) {
    const out = path.join(dir, `frame-${String(i + 1).padStart(2, '0')}.jpg`);
    const res = await run(binary, frameArgs(input.file, times[i], out), FRAME_TIMEOUT_MS);
    if (res.ok && fs.existsSync(out) && fs.statSync(out).size > 0) frames.push({ path: out, atSec: times[i] });
  }
  if (!frames.length) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new ApiError(400, 'VALIDATION_ERROR', tr('Không tách được khung hình nào (file có thể không phải video)'));
  }
  return { frames, durationSec: Math.round(durationSec * 100) / 100 };
}

/**
 * Cuts the frames of an already validated video (see resolveFrameSource) into `<outputRoot>/<random id>/frame-NN.jpg`.
 * A frame ffmpeg fails on is skipped; no frame at all is an error.
 */
export function extractVideoFrames(
  input: { file: string; everySec: number; max: number; outputRoot: string },
  deps: FrameDeps = {},
): Promise<ExtractedFrames> {
  return inQueue(() => extractNow(input, deps));
}
