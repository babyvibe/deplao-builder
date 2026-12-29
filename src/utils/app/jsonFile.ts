/**
 * jsonFile: the small settings files next to the DB (workspaces.json, deplao-config.json). Written in place, a power cut or a full disk in the middle left
 * half a file, and Deplao started as if nothing had ever been set up.
 */
import * as fs from 'fs';

/** Writes the whole new text to a file next to it first, then swaps the names: the old text or the new one, never a part of it. */
export function writeJsonFile(file: string, data: unknown): void {
    const text = JSON.stringify(data, null, 2);
    const temporary = `${file}.new`;
    const fd = fs.openSync(temporary, 'w');
    try {
        fs.writeFileSync(fd, text, 'utf-8');
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    try {
        fs.renameSync(temporary, file);
    } catch {
        // Windows: another program (antivirus) has the file open and lets nobody replace it, but writing into it works
        fs.writeFileSync(file, text, 'utf-8');
        try { fs.unlinkSync(temporary); } catch { /* replaced by the next write */ }
    }
}

const READ_TRIES = 6;
const READ_WAIT_MS = 50;

/** Reads the file, a few times when another program holds it for a moment. Throws when it cannot be read or is not JSON. */
export function readJsonFile<T>(file: string): T {
    for (let tries = 1; ; tries++) {
        try {
            return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
        } catch (err: any) {
            if (!/^(EBUSY|EPERM|EACCES|EAGAIN|EIO)$/.test(String(err?.code || '')) || tries >= READ_TRIES) throw err;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, READ_WAIT_MS);
        }
    }
}
