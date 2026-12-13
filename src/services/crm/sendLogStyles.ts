// Pure helpers: send-log message text + the style ranges of that exact text (Zalo markup).
import { parseMarkup, type MarkupStyle } from './message-markup';

export interface StyledText {
    text: string;
    styles: MarkupStyle[];
}

/** Parses markup (Zalo only) into clean text + style ranges; other channels keep the text as is. */
export function styledFromMarkup(raw: string, formatting: boolean): StyledText {
    return formatting ? parseMarkup(raw) : { text: raw, styles: [] };
}

/** Same as String.trim(), with the style ranges clipped and shifted to the trimmed text. */
export function trimStyled(value: StyledText): StyledText {
    const lead = value.text.length - value.text.trimStart().length;
    const text = value.text.trim();
    const styles: MarkupStyle[] = [];
    for (const s of value.styles) {
        const start = Math.max(s.start - lead, 0);
        const end = Math.min(s.start + s.len - lead, text.length);
        if (end > start) styles.push({ start, len: end - start, st: s.st });
    }
    return { text, styles };
}

/** Appends plain text (no style) after a styled text. */
export function appendPlain(value: StyledText, suffix: string): StyledText {
    return { text: value.text + suffix, styles: value.styles };
}

/** Joins styled texts with a plain separator; each part's ranges move to its position in the result. */
export function joinStyled(parts: StyledText[], separator: string): StyledText {
    let text = '';
    const styles: MarkupStyle[] = [];
    parts.forEach((part, index) => {
        if (index > 0) text += separator;
        for (const s of part.styles) styles.push({ start: s.start + text.length, len: s.len, st: s.st });
        text += part.text;
    });
    return { text, styles };
}

/** Puts `body` where `marker` stands in an already rendered line (prefix / suffix stay plain). */
export function embedStyled(template: string, marker: string, body: StyledText): StyledText {
    const at = template.indexOf(marker);
    if (at < 0) return { text: template, styles: [] };
    return {
        text: template.slice(0, at) + body.text + template.slice(at + marker.length),
        styles: body.styles.map((s) => ({ start: s.start + at, len: s.len, st: s.st })),
    };
}

/** Extra data_request fields: `styles` only when there is something to show. */
export function stylesField(value: StyledText): { styles?: MarkupStyle[] } {
    return value.styles.length > 0 ? { styles: value.styles } : {};
}
