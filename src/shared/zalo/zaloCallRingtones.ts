/**
 * Built-in ringtones for incoming Zalo calls. These are original Web Audio synthesizer renditions of famous
 * public-domain melodies (all composers died more than a century ago; traditional tunes are anonymous works):
 *   - Beethoven (d. 1827): Ode to Joy, Für Elise, Moonlight Sonata
 *   - Grieg (d. 1907): Morning Mood, In the Hall of the Mountain King
 *   - Pachelbel (d. 1706): Canon in D
 *   - Petzold (d. 1733): Minuet in G
 *   - Mozart (d. 1791): Turkish March
 *   - Tchaikovsky (d. 1893): Swan Lake
 *   - Pierpont (d. 1893): Jingle Bells
 *   - Greensleeves: traditional English folk melody
 * No third-party recording is bundled: the call window synthesizes every note itself. The melodies are short
 * recognizable excerpts; users can still pick their own audio file (the `custom` ringtone).
 */

export type ZaloCallRingtoneId =
    | 'default'
    | 'morning'
    | 'breeze'
    | 'chime'
    | 'night'
    | 'classic'
    | 'furElise'
    | 'mountainKing'
    | 'swanLake'
    | 'jingleBells'
    | 'greensleeves'
    | 'custom';

/** A built-in tone (everything except `custom`). */
export type ZaloCallBuiltinRingtoneId = Exclude<ZaloCallRingtoneId, 'custom'>;

export interface ZaloCallRingtoneNote {
    /** Frequency in Hz. */
    freq: number;
    /** Seconds from the start of the loop. */
    at: number;
    /** Seconds. */
    dur: number;
    /** Peak gain (0-1). */
    volume: number;
    type?: 'sine' | 'triangle' | 'square';
}

export interface ZaloCallRingtonePattern {
    id: ZaloCallBuiltinRingtoneId;
    periodMs: number;
    notes: ZaloCallRingtoneNote[];
}

type NoteType = NonNullable<ZaloCallRingtoneNote['type']>;
/** [note name (C4, F#5, Bb3; use '-' for a rest), beats, optional volume]. */
type Step = readonly [name: string, beats: number, volume?: number];

const SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** MIDI number of a note name; 69 (A4) for an invalid name (keeps the type safe at runtime). */
function midiOf(name: string): number {
    const m = /^([A-G])([#b]?)(-?\d)$/i.exec(name);
    if (!m) return 69;
    const accidental = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
    return (Number(m[3]) + 1) * 12 + (SEMITONE[m[1].toUpperCase()] ?? 0) + accidental;
}

function freqOf(name: string): number {
    return 440 * Math.pow(2, (midiOf(name) - 69) / 12);
}

/** Builds a voice from note steps; `unit` is the duration of one beat in seconds. */
function phrase(unit: number, steps: readonly Step[], opts: { type?: NoteType; volume?: number; startAt?: number } = {}): ZaloCallRingtoneNote[] {
    let at = opts.startAt ?? 0;
    const type = opts.type ?? 'sine';
    const volume = opts.volume ?? 0.14;
    const out: ZaloCallRingtoneNote[] = [];
    for (const [name, beats, noteVolume] of steps) {
        if (name === '-') {
            at += beats * unit;
            continue;
        }
        out.push({
            freq: freqOf(name),
            at,
            dur: Math.max(0.03, beats * unit * 0.92),
            volume: noteVolume ?? volume,
            type,
        });
        at += beats * unit;
    }
    return out;
}

/** Combines voices (melody, bass…) and keeps the notes sorted so the last note is the loop's tail. */
function voices(...parts: ZaloCallRingtoneNote[][]): ZaloCallRingtoneNote[] {
    return parts.flat().sort((a, b) => a.at - b.at);
}

export const ZALO_CALL_RINGTONE_PATTERNS: readonly ZaloCallRingtonePattern[] = [
    // Beethoven — Ode to Joy (Symphony No. 9). C major, 16 beats.
    {
        id: 'default',
        periodMs: 4700,
        notes: voices(phrase(0.28, [
            ['E4', 1], ['E4', 1], ['F4', 1], ['G4', 1],
            ['G4', 1], ['F4', 1], ['E4', 1], ['D4', 1],
            ['C4', 1], ['C4', 1], ['D4', 1], ['E4', 1],
            ['E4', 1.5], ['D4', 0.5], ['D4', 2],
        ], { type: 'triangle', volume: 0.12 })),
    },
    // Grieg — Morning Mood (Peer Gynt). E major, the familiar rising/falling figure.
    {
        id: 'morning',
        periodMs: 3600,
        notes: voices(phrase(0.28, [
            ['B4', 2], ['G#4', 0.5], ['F#4', 0.5], ['E4', 1], ['F#4', 0.5], ['G#4', 0.5],
            ['B4', 2], ['G#4', 0.5], ['F#4', 0.5], ['E4', 1], ['F#4', 0.5], ['G#4', 0.5],
            ['B4', 2],
        ], { type: 'triangle', volume: 0.11 })),
    },
    // Pachelbel — Canon in D. The first violin melody over the repeating ground bass.
    {
        id: 'breeze',
        periodMs: 5000,
        notes: voices(
            phrase(0.3, [
                ['F#5', 1], ['E5', 1], ['D5', 1], ['C#5', 1],
                ['B4', 1], ['A4', 1], ['B4', 1], ['C#5', 1],
                ['D5', 1], ['C#5', 1], ['B4', 1], ['A4', 1],
                ['G4', 1], ['F#4', 1], ['G4', 1], ['E4', 1],
            ], { type: 'sine', volume: 0.1 }),
            phrase(0.3, [
                ['D3', 1], ['A2', 1], ['B2', 1], ['F#2', 1], ['G2', 1], ['D2', 1], ['G2', 1], ['A2', 1],
                ['D3', 1], ['A2', 1], ['B2', 1], ['F#2', 1], ['G2', 1], ['D2', 1], ['G2', 1], ['A2', 1],
            ], { type: 'sine', volume: 0.045 }),
        ),
    },
    // Petzold — Minuet in G major (BWV Anh. 114), opening phrases.
    {
        id: 'chime',
        periodMs: 3400,
        notes: voices(phrase(0.2, [
            ['D5', 1], ['G4', 1], ['A4', 1], ['B4', 1], ['C5', 1], ['D5', 1], ['G4', 1], ['G4', 1],
            ['E5', 1], ['C5', 1], ['D5', 1], ['E5', 1], ['F#5', 1], ['G5', 1], ['G4', 1], ['G4', 1],
        ], { type: 'triangle', volume: 0.115 })),
    },
    // Beethoven — Moonlight Sonata (first movement), the familiar C# minor arpeggios.
    {
        id: 'night',
        periodMs: 5000,
        notes: voices(phrase(0.3, [
            ['C#4', 1], ['G#4', 1], ['C#5', 1], ['E5', 1],
            ['C#4', 1], ['G#4', 1], ['C#5', 1], ['E5', 1],
            ['B3', 1], ['F#4', 1], ['B4', 1], ['D#5', 1],
            ['A3', 1], ['E4', 1], ['A4', 1], ['C#5', 1],
        ], { type: 'sine', volume: 0.1 })),
    },
    // Mozart — Turkish March (Rondo Alla Turca), the opening theme (A minor, 2/4).
    {
        id: 'classic',
        periodMs: 4000,
        notes: voices(phrase(0.24, [
            ['B4', 0.5], ['A4', 0.5], ['G#4', 0.5], ['A4', 0.5],
            ['C5', 1], ['-', 0.5], ['D5', 0.5], ['C5', 0.5], ['B4', 0.5], ['C5', 0.5],
            ['E5', 1], ['-', 0.5], ['F5', 0.5], ['E5', 0.5], ['D#5', 0.5], ['E5', 0.5],
            ['B5', 0.5], ['A5', 0.5], ['G#5', 0.5], ['A5', 0.5], ['B5', 0.5], ['A5', 0.5], ['G#5', 0.5], ['A5', 0.5],
            ['C6', 1], ['A5', 0.5], ['C6', 1.5],
        ], { type: 'triangle', volume: 0.09 })),
    },
    // Beethoven — Für Elise, the opening phrase.
    {
        id: 'furElise',
        periodMs: 2900,
        notes: voices(phrase(0.24, [
            ['E5', 0.5], ['D#5', 0.5], ['E5', 0.5], ['D#5', 0.5], ['E5', 0.5], ['B4', 0.5], ['D5', 0.5], ['C5', 0.5], ['A4', 1.5],
            ['C4', 0.5], ['E4', 0.5], ['A4', 0.5], ['B4', 0.5],
            ['E4', 0.5], ['G#4', 0.5], ['B4', 0.5], ['C5', 0.5], ['A4', 1.5],
        ], { type: 'triangle', volume: 0.105 })),
    },
    // Grieg — In the Hall of the Mountain King, the first phrase of the theme.
    {
        id: 'mountainKing',
        periodMs: 4500,
        notes: voices(phrase(0.17, [
            ['B3', 1], ['C#4', 1], ['D4', 1], ['E4', 1], ['F#4', 1], ['D4', 1], ['F#4', 1],
            ['E#4', 1], ['C#4', 1], ['E#4', 1], ['E4', 1], ['C4', 1], ['E4', 1],
            ['B3', 1], ['C#4', 1], ['D4', 1], ['E4', 1], ['F#4', 1], ['D4', 1], ['F#4', 1], ['B4', 1],
            ['A4', 1], ['F#4', 1], ['D4', 1], ['F#4', 1], ['A4', 1],
        ], { type: 'triangle', volume: 0.09 })),
    },
    // Tchaikovsky — Swan Lake, the first phrase of the oboe theme (B minor).
    {
        id: 'swanLake',
        periodMs: 4300,
        notes: voices(phrase(0.26, [
            ['F#5', 2], ['B4', 0.5], ['C#5', 0.5], ['D5', 0.5], ['E5', 0.5],
            ['F#5', 1], ['D5', 1], ['F#5', 1], ['D5', 1],
            ['F#5', 1], ['B4', 0.5], ['D5', 0.5], ['B4', 0.5], ['G4', 0.5], ['D5', 1],
            ['B4', 2], ['E5', 0.5], ['D5', 0.5], ['C#5', 1],
        ], { type: 'triangle', volume: 0.095 })),
    },
    // Pierpont — Jingle Bells, the chorus opening.
    {
        id: 'jingleBells',
        periodMs: 3300,
        notes: voices(phrase(0.2, [
            ['E5', 1], ['E5', 1], ['E5', 2],
            ['E5', 1], ['E5', 1], ['E5', 2],
            ['E5', 1], ['G5', 1], ['C5', 1], ['D5', 1], ['E5', 4],
        ], { type: 'triangle', volume: 0.1 })),
    },
    // Greensleeves, traditional English melody (G minor edition).
    {
        id: 'greensleeves',
        periodMs: 4300,
        notes: voices(phrase(0.2, [
            ['G4', 1], ['Bb4', 1], ['C5', 1], ['D5', 1], ['E5', 1], ['D5', 1],
            ['C5', 1], ['A4', 1], ['F4', 1], ['G4', 1], ['A4', 1],
            ['Bb4', 1], ['G4', 1], ['G4', 1], ['F#4', 1], ['G4', 1],
            ['A4', 1], ['F#4', 1], ['D4', 1], ['G4', 2],
        ], { type: 'sine', volume: 0.1 })),
    },
];

export function builtinRingtonePattern(id: string): ZaloCallRingtonePattern | null {
    return ZALO_CALL_RINGTONE_PATTERNS.find((p) => p.id === id) ?? null;
}
