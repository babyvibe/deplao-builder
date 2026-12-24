/**
 * documentWorker.ts: the process that opens one document of a customer. DocumentReader.ts starts it (utilityProcess in Electron,
 * child_process in tests), sends it one job and stops it: whatever a broken or hostile file does, it does here.
 *
 *   worker → host  { ready: true }
 *   host → worker  { op: 'text' | 'pictures', data: base64, numbers? }
 *   worker → host  { ok: true, result } | { ok: false, code }
 *
 * The folder is unpacked from app.asar (package.json, asarUnpack) together with unpdf and xlsx: it may import only Node, those
 * two and files next to it.
 */
import { readDocument, readPictures } from './readDocument';

const parentPort: any = (process as any).parentPort;

function send(message: unknown): void {
    if (parentPort) parentPort.postMessage(message);
    else process.send?.(message);
}

async function run(job: any): Promise<unknown> {
    const bytes = Buffer.from(String(job?.data ?? ''), 'base64');
    if (job?.op !== 'pictures') return readDocument(bytes);
    const pictures = await readPictures(bytes, Array.isArray(job.numbers) ? job.numbers.map(Number) : []);
    return pictures.map(picture => ({ ...picture, data: picture.data.toString('base64') }));
}

(parentPort ?? process).on('message', (raw: any) => {
    const job = parentPort ? raw?.data : raw;
    run(job).then(
        result => send({ ok: true, result }),
        (err: any) => send({ ok: false, code: typeof err?.code === 'string' && err?.name === 'DocumentError' ? err.code : 'BROKEN' }),
    );
});

send({ ready: true });
