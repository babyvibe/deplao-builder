/**
 * What a Page writes (messages, comments, reactions) goes out one after the other with a short rest between two: a burst
 * never leaves in the same instant.
 */
import { fbpDeps } from '../fbpDeps';

const pacing = { gapMs: 700, jitterMs: 500 };
const chains = new Map<string, Promise<unknown>>();
const lastStart = new Map<string, number>();

export function paced<T>(accountId: string, send: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const { now, pause } = fbpDeps();
    const wait = (lastStart.get(accountId) ?? 0) + pacing.gapMs + Math.random() * pacing.jitterMs - now();
    if (wait > 0) await pause(wait);
    lastStart.set(accountId, now());
    return send();
  };
  const turn = (chains.get(accountId) ?? Promise.resolve()).then(run, run);
  chains.set(accountId, turn.catch(() => undefined));
  return turn;
}

export function setFbpPacingForTests(gapMs = 700, jitterMs = 500): void {
  Object.assign(pacing, { gapMs, jitterMs });
  chains.clear();
  lastStart.clear();
}
