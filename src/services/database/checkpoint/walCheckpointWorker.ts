/**
 * walCheckpointWorker: the thread that copies the WAL back into the DB file (walCheckpointOps.ts). After `tsc -p tsconfig.electron.json`
 * it sits next to walCheckpointOps.js; main creates it with `new Worker(.../walCheckpointWorker.js, { workerData: { nativeBinding } })`
 * (WalCheckpointClient.ts).
 *
 * Imports only Node + better-sqlite3 (the .node path comes in workerData.nativeBinding), so it runs from the folder unpacked from app.asar.
 */
import * as fs from 'fs';
import { parentPort, workerData } from 'worker_threads';
import { CheckpointConn, WAL_CHECK_INTERVAL_MS, createCheckpointOps } from './walCheckpointOps';

const port = parentPort;
if (port) {
    const nativeBinding: string | null = workerData && typeof workerData.nativeBinding === 'string' ? workerData.nativeBinding : null;
    const open = (dbPath: string): CheckpointConn => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Database = require('better-sqlite3');
        // Read-write (a read-only connection cannot checkpoint). No journal_mode pragma and no writes: the main connection owns the
        // DB; this one only runs PASSIVE checkpoints. The busy timeout only covers reading the schema once.
        const options: Record<string, unknown> = { fileMustExist: true, timeout: 1000 };
        if (nativeBinding) options.nativeBinding = nativeBinding;
        const db = new Database(dbPath, options);
        try {
            const stmt = db.prepare('PRAGMA wal_checkpoint(PASSIVE)');
            return {
                checkpoint: () => {
                    const row = stmt.get() as { busy?: unknown; log?: unknown; checkpointed?: unknown } | undefined;
                    return { busy: Number(row?.busy) || 0, log: Number(row?.log) || 0, checkpointed: Number(row?.checkpointed) || 0 };
                },
                close: () => { try { db.close(); } catch { /* closed */ } },
            };
        } catch (err) {
            try { db.close(); } catch { /* closed */ }
            throw err;
        }
    };
    const stat = (walPath: string) => {
        const st = fs.statSync(walPath, { throwIfNoEntry: false });
        return st ? { size: st.size, mtimeMs: st.mtimeMs } : null;
    };
    const ops = createCheckpointOps(open, stat);

    // Main waits synchronously (Atomics.wait) for unwatch / pause before it closes / copies the DB file
    const signal = (flag: unknown) => {
        if (!(flag instanceof SharedArrayBuffer)) return;
        const view = new Int32Array(flag);
        Atomics.store(view, 0, 1);
        Atomics.notify(view, 0);
    };

    const timer = setInterval(() => {
        try {
            const { reports, failed } = ops.tick();
            for (const r of reports) port.postMessage({ type: 'checkpoint', ...r });
            for (const f of failed) port.postMessage({ type: 'failed', ...f });
        } catch (err: any) {
            port.postMessage({ type: 'error', error: String(err?.message || err) });
        }
    }, WAL_CHECK_INTERVAL_MS);

    port.on('message', (msg: any) => {
        if (!msg || typeof msg.id !== 'number') return;
        let ok = true;
        try {
            switch (msg.op) {
                case 'watch':
                    ops.watch(String(msg.dbPath || ''));
                    break;
                case 'unwatch':
                    ops.unwatch(String(msg.dbPath || ''));
                    break;
                case 'unwatchAll':
                    ops.unwatchAll();
                    break;
                case 'checkpoint':
                    ok = ops.checkpointNow(String(msg.dbPath || ''));
                    break;
                case 'pause':
                    ops.setPaused(true);
                    break;
                case 'resume':
                    ops.setPaused(false);
                    break;
                default:
                    break;
            }
            signal(msg.flag);
            port.postMessage({ id: msg.id, ok });
        } catch (err: any) {
            signal(msg.flag);
            port.postMessage({ id: msg.id, ok: false, error: String(err?.message || err) });
        }
    });
    port.on('close', () => {
        clearInterval(timer);
        ops.unwatchAll();
    });
}
