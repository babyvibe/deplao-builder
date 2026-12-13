/**
 * Redaction for bridge stderr lines before they reach Logger.
 *
 * Builds on the shared Logger rules (cookies, tokens, passwords, JWT, Bearer) and adds rules
 * for what chat bridges print: message text fields, long hex / base64 keys, phone numbers and
 * WhatsApp JIDs (kept to the last 3 digits).
 */
import { sanitizeLogText } from '../../utils/Logger';

const MAX_LINE = 500;

/** Mask a phone-like digit run, keeping the last 3 digits. */
export function maskPhone(digits: string): string {
  const plain = digits.replace(/\D/g, '');
  if (plain.length <= 3) return '***';
  return `***${plain.slice(-3)}`;
}

const EXTRA_RULES: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  // Message content fields: "text":"...", body=..., caption: ...
  [/\b(text|body|caption|message|msg|content|plaintext)(["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;&}\]]+)/gi, '$1$2***'],
  // Secret-ish keys not covered by the Logger rules
  [/\b(key|private[_-]?key|identity[_-]?key|noise[_-]?key|adv[_-]?secret|otp|code|2fa|twofactor|cookie[_-]?value|sessionid|csrftoken|ds_user_id|mid|rur)(["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;&}\]]+)/gi, '$1$2***'],
  // Long hex blobs (keys, hashes)
  [/\b[0-9a-fA-F]{32,}\b/g, '***'],
  // Long base64 blobs
  [/[A-Za-z0-9+/_-]{40,}={0,2}/g, '***'],
  // WhatsApp / Messenger JIDs: 84912345678@s.whatsapp.net, 123:4@lid
  [/\+?\d{6,}(?::\d+)?@([a-z.]+)/gi, (m: string, server: string) => `${maskPhone(m.split('@')[0].split(':')[0])}@${server}`],
  // Phone numbers: +84 912 345 678, 0912345678, 84912345678
  // (dates and clock times stay readable: '-' and ':' are not separators here)
  [/(?<![\w.:\-+])\+?\d(?:[ .]?\d){7,14}(?![\w:\-])/g, (m: string) => maskPhone(m)],
];

/** Redact one stderr line for logging. Returns an empty string for blank input. */
export function redactBridgeLog(text: string, maxLen: number = MAX_LINE): string {
  let out = String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  out = sanitizeLogText(out, Number.MAX_SAFE_INTEGER);
  for (const [re, replacement] of EXTRA_RULES) out = out.replace(re, replacement as any);
  out = out.replace(/\s+/g, ' ').trim();
  if (out.length > maxLen) out = `${out.slice(0, maxLen)}… (+${out.length - maxLen})`;
  return out;
}
