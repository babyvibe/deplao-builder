/**
 * Per-machine local state of the Ship Nhanh realtime stream.
 * Kept in its own file under userData (NOT app_settings: that table is synced to the other machines).
 */
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import Logger from '../../../utils/Logger';

const STATE_FILE = 'nhanhship-state.json';

export interface NhanhShipLocalState {
  lastSeq: number;
}

const EMPTY: NhanhShipLocalState = { lastSeq: 0 };

let cache: NhanhShipLocalState | null = null;

function statePath(): string {
  try {
    return path.join(app.getPath('userData'), STATE_FILE);
  } catch {
    return '';
  }
}

export function readLocalState(): NhanhShipLocalState {
  if (cache) return cache;
  const file = statePath();
  if (!file) {
    cache = { ...EMPTY };
    return cache;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const lastSeq = Math.max(0, Math.floor(Number(raw?.lastSeq) || 0));
    cache = { lastSeq };
  } catch {
    cache = { ...EMPTY };
  }
  return cache;
}

export function getLastSeq(): number {
  return readLocalState().lastSeq;
}

export function setLastSeq(seq: number): void {
  const lastSeq = Math.max(0, Math.floor(Number(seq) || 0));
  cache = { ...readLocalState(), lastSeq };
  const file = statePath();
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify(cache), 'utf8');
  } catch (err: any) {
    Logger.warn(`[NhanhShip] Không ghi được trạng thái máy: ${err?.message || err}`);
  }
}

/** Disconnect: the next connect starts from scratch (no replay of old events). */
export function resetLocalState(): void {
  setLastSeq(0);
}
