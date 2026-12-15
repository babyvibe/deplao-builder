/**
 * AES-256-IGE for the IGE worker thread (./igeWorker.ts), byte for byte what GramJS computes (GramJS uses the same aesIge.ts
 * through gramjsCrypto.ts). The worker must not load GramJS: the telegram package stays inside app.asar, only this folder is
 * unpacked (package.json asarUnpack), so this file imports only ./aesIge and node built-ins.
 */
import { randomBytes } from 'crypto';
import { aesIgeDecrypt, aesIgeEncrypt } from './aesIge';

export function igeDecrypt(key: Uint8Array, iv: Uint8Array, cipherText: Uint8Array): Buffer {
  return aesIgeDecrypt(key, iv, cipherText);
}

/** Same padding rule as GramJS's encryptIge: random bytes up to a multiple of 16 (MTProto bodies arrive already padded). */
export function igeEncrypt(key: Uint8Array, iv: Uint8Array, plainText: Uint8Array): Buffer {
  const rest = plainText.length % 16;
  const padded = rest ? Buffer.concat([plainText, randomBytes(16 - rest)]) : plainText;
  return aesIgeEncrypt(key, iv, padded);
}
