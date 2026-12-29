/**
 * Reads the calls ("insertMessage", "deleteThenInsertThread"...) out of a Lightspeed answer of Facebook. Nothing from
 * Facebook is executed: this only walks the instruction tree and notes the named calls with their columns.
 *
 * Ids come as [19, "digits"] and stay strings: they do not fit in a JS number.
 * Protocol notes: docs/facebook-page/02-giao-thuc-mqtt.md section 8.
 */

/** Plain value of one column. Nested instructions end up as undefined / 1, never as a tree. */
export type LineValue = string | number | boolean | null | undefined | any;

export interface LineCall {
  name: string;
  args: LineValue[];
}

/**
 * Questions about the client's own store. Deplao keeps none here, so nothing is stored yet: a new message sits in the
 * "not found" branch. The message store removes the repeats.
 */
const NOT_STORED = new Set(['checkAuthoritativeMessageExists', 'hasPollAttachmentNewerThan']);

const isOn = (v: LineValue): boolean => v !== undefined && v !== null && v !== false && v !== 0 && v !== '0' && v !== '';

export function readCalls(payload: unknown): LineCall[] {
  const root: any = typeof payload === 'string' ? JSON.parse(payload) : payload;
  const saved = new Map<unknown, LineValue>();
  const calls: LineCall[] = [];
  const run = (node: any): LineValue => {
    if (!Array.isArray(node)) return node;
    const [op, ...rest] = node;
    switch (op) {
      case 1: {
        let last: LineValue;
        for (const step of rest) last = run(step);
        return last;
      }
      case 2: return saved.get(rest[0]);
      case 3: {
        const v = run(rest[1]);
        saved.set(rest[0], v);
        return v;
      }
      // The answer of a stored procedure is unknown here. Everything else counts as "found".
      case 4: {
        run(rest[2]);
        saved.set(rest[0], NOT_STORED.has(rest[2]?.[1]) ? 0 : rest[1]);
        return undefined;
      }
      case 5: {
        calls.push({ name: String(rest[0]), args: rest.slice(1).map(run) });
        return 1;
      }
      case 9: return undefined;
      case 19: return String(rest[0]);
      case 23: return isOn(run(rest[0])) ? run(rest[1]) : run(rest[2]);
      case 26: return !isOn(run(rest[0]));
      case 27: {
        const v = run(rest[0]);
        return v === undefined || v === null;
      }
      default:
        rest.forEach(run);
        return undefined;
    }
  };
  run(root?.step);
  return calls;
}
