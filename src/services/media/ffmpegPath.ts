/**
 * Path of the ffmpeg program that ships with Deplao. The binary comes from the ffmpeg-static package (GPL-3.0): Deplao only runs
 * it as a separate program and never loads that package's JavaScript, so no GPL code runs inside the app (LICENSE,
 * THIRD_PARTY_NOTICES.md). Same lookup as ffmpeg-static: FFMPEG_BIN wins, else the binary next to its package.json; packaged
 * builds keep it outside the asar (app.asar.unpacked). Without it, the ffmpeg on PATH.
 */
import fs from 'fs';
import path from 'path';

export interface FfmpegLookup {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    /** Folder of the ffmpeg-static package (default: found in node_modules without running its code). */
    packageDir?: () => string | null;
    exists?: (file: string) => boolean;
}

function ffmpegStaticDir(): string | null {
    try {
        return path.dirname(require.resolve('ffmpeg-static/package.json'));
    } catch {
        return null;
    }
}

/** The bundled ffmpeg, or 'ffmpeg' (the one on PATH) when it is missing. */
export function ffmpegBinary(opts: FfmpegLookup = {}): string {
    const env = opts.env || process.env;
    if (env.FFMPEG_BIN) return env.FFMPEG_BIN;
    const dir = (opts.packageDir || ffmpegStaticDir)();
    if (dir) {
        let bin = path.join(dir, (opts.platform || process.platform) === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
        if (bin.includes('app.asar') && !bin.includes('app.asar.unpacked')) bin = bin.replace('app.asar', 'app.asar.unpacked');
        if ((opts.exists || fs.existsSync)(bin)) return bin;
    }
    return 'ffmpeg';
}
