/**
 * Worker thread for Telegram's AES-256-IGE (MTProto packet encryption). GramJS does it in plain JavaScript: about 20 ms per MB
 * on a fast laptop and several times that on slow ones, and on the Electron main thread that held up IPC (the UI) while files
 * downloaded. Started by TelegramCryptoWorker (./TelegramCryptoWorker.ts); this folder must stay in package.json asarUnpack
 * (the cipher is ./aesIge.ts, nothing is loaded from node_modules).
 */
import { parentPort } from 'worker_threads';
import { igeDecrypt, igeEncrypt } from './igeOps';

interface IgeJob {
  id: number;
  op: 'encrypt' | 'decrypt';
  key: Uint8Array;
  iv: Uint8Array;
  data: Uint8Array;
}

parentPort?.on('message', (job: IgeJob) => {
  try {
    const out = job.op === 'decrypt' ? igeDecrypt(job.key, job.iv, job.data) : igeEncrypt(job.key, job.iv, job.data);
    parentPort!.postMessage({ id: job.id, ok: true, data: out }, [out.buffer as ArrayBuffer]);
  } catch (err: any) {
    parentPort!.postMessage({ id: job.id, ok: false, error: String(err?.message || err) });
  }
});
