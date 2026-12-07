/**
 * AES-256-IGE exactly as GramJS computes it (telegram/crypto/IGE.js: @cryptography/aes, then each 32-bit word written as 4
 * big-endian bytes, i.e. Helpers.convertToLittle). Used by the IGE worker thread (./igeWorker.ts), which must not load GramJS:
 * the telegram package stays inside app.asar, only this folder and @cryptography/aes are unpacked (package.json asarUnpack).
 */
import { randomBytes } from 'crypto';
import { IGE } from '@cryptography/aes';

/** The library returns 32-bit words; GramJS turns each word into 4 big-endian bytes. Own ArrayBuffer, so it can be transferred. */
function wordsToBytes(words: Uint32Array): Buffer {
  const out = Buffer.allocUnsafeSlow(words.length * 4);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < words.length; i++) view.setUint32(i * 4, words[i]);
  return out;
}

export function igeDecrypt(key: Uint8Array, iv: Uint8Array, cipherText: Uint8Array): Buffer {
  return wordsToBytes(new IGE(key, iv).decrypt(cipherText));
}

/** Same padding rule as GramJS's encryptIge: random bytes up to a multiple of 16 (MTProto bodies arrive already padded). */
export function igeEncrypt(key: Uint8Array, iv: Uint8Array, plainText: Uint8Array): Buffer {
  const rest = plainText.length % 16;
  const padded = rest ? Buffer.concat([plainText, randomBytes(16 - rest)]) : plainText;
  return wordsToBytes(new IGE(key, iv).encrypt(padded));
}
