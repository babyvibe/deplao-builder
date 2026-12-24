/**
 * One-time background pass to re-read AI assistant knowledge files that were
 * saved with empty content_text by older versions (before PDF/Word/Excel reading).
 *
 * Runs once after the app settles (never on an employee machine), one file at a
 * time, and records a done flag in app_settings so unreadable files are not
 * retried on every start.
 */
import * as fs from 'fs';
import * as path from 'path';
import DatabaseService from '../database/DatabaseService';
import Logger from '../../utils/Logger';
import { whenStartupSettled } from '../../utils/startup/startupSettle';
import { readAssistantFile, type AssistantFileReadResult } from './assistantFileText';

export const ASSISTANT_FILE_REPAIR_FLAG = 'ai_assistant_file_repair_v1';
const START_DELAY_MS = 35_000;

export interface EmptyFileRow {
  id: number;
  file_name: string;
  file_path: string;
}

export type AssistantFileRepairDb = Pick<DatabaseService, 'query' | 'run' | 'getSetting' | 'setSetting'>;

export interface AssistantFileRepairDeps {
  db?: AssistantFileRepairDb;
  readFile?: (filePath: string, fileName: string) => Promise<AssistantFileReadResult>;
  exists?: (filePath: string) => boolean;
}

const yieldToMain = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function repairEmptyAssistantFiles(
  deps: AssistantFileRepairDeps = {},
): Promise<{ checked: number; fixed: number; skipped: boolean }> {
  const db = deps.db ?? DatabaseService.getInstance();
  if (db.getSetting(ASSISTANT_FILE_REPAIR_FLAG)) {
    return { checked: 0, fixed: 0, skipped: true };
  }

  const exists = deps.exists ?? fs.existsSync;
  const readFn = deps.readFile ?? ((fp, name) => readAssistantFile(fp, name));

  const rows = db.query<EmptyFileRow>(
    `SELECT id, file_name, file_path FROM ai_assistant_files WHERE content_text IS NULL OR TRIM(content_text) = ''`,
  );

  let checked = 0;
  let fixed = 0;

  for (const row of rows) {
    if (!row.file_path || !exists(row.file_path)) continue;
    checked++;
    try {
      const name = row.file_name || path.basename(row.file_path);
      const res = await readFn(row.file_path, name);
      if (res.ok && res.text.trim()) {
        db.run('UPDATE ai_assistant_files SET content_text = ? WHERE id = ?', [res.text, row.id]);
        fixed++;
      }
    } catch (err: any) {
      Logger.warn(`[AIAssistant] Không đọc lại được file kiến thức #${row.id}: ${err?.message || err}`);
    }
    await yieldToMain();
  }

  db.setSetting(ASSISTANT_FILE_REPAIR_FLAG, String(Date.now()));
  if (checked > 0) {
    Logger.log(`[AIAssistant] Đã đọc lại ${fixed}/${checked} file kiến thức bị rỗng`);
  }
  return { checked, fixed, skipped: false };
}

export function scheduleAssistantFileRepair(): void {
  whenStartupSettled(() => {
    setTimeout(() => {
      repairEmptyAssistantFiles().catch((err) => {
        Logger.warn(`[AIAssistant] Đọc lại file kiến thức bị rỗng lỗi: ${err?.message || err}`);
      });
    }, START_DELAY_MS);
  });
}
