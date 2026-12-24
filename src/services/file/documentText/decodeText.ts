/**
 * decodeText.ts: the characters of a text file. Office writes UTF-16 at times, and older Vietnamese programs windows-1258.
 * Also used by the main process: it only turns bytes into characters.
 */
export function decodeText(bytes: Buffer): string {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le', 2);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2, 2 + ((bytes.length - 2) & ~1))).swap16().toString('utf16le');
    const text = new TextDecoder('utf-8').decode(bytes);
    const wrong = text.match(/\ufffd/g)?.length ?? 0;
    // A few damaged letters in a long file are still UTF-8; when most letters with accents are wrong it never was
    if (wrong === 0 || wrong * 4 < (text.match(/[^\u0000-\u007f]/g)?.length ?? 0)) return text;
    return new TextDecoder('windows-1258').decode(bytes).normalize('NFC');
}
