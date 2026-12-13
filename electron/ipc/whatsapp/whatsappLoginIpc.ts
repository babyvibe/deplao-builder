/**
 * whatsappLoginIpc.ts: WhatsApp login, pairing, session and account status handlers ('wa:<name>').
 *
 * Employee mode: handlers MUST be registered through `ipcMain` below, the same employeeRoutedIpcMain wrapper the Facebook /
 * Telegram user IPC files use. Each 'wa:*' handler must be classified in src/services/http/employeeRoutes/whatsapp.ts
 * (proxy / boss_only / local); proxyActionPolicy.test.ts scans this folder and fails on an unclassified handler.
 *
 * Login events reach the renderer on 'wa:event' with accountId = loginId: 'qr', 'paired', 'passkeyRequest',
 * 'passkeyConfirmation', 'pairError', 'loginSuccess' (WaLoginSuccess), 'loginFailed'. Account events: 'status'
 * (WaAccountStatus), 'notice' (in-app notice), 'caughtUp'.
 */
import { ipcMain as electronIpcMain } from 'electron';
import { employeeRoutedIpcMain } from '../network/proxyHelper';
import Logger from '../../../src/utils/Logger';
import { getWhatsAppService } from '../../../src/services/whatsapp/WhatsAppService';

const ipcMain = employeeRoutedIpcMain(electronIpcMain);

type Result<T = {}> = ({ success: true } & T) | { success: false; error: string; code?: string };

async function run<T extends object>(name: string, fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { success: true, ...(await fn()) };
  } catch (err: any) {
    Logger.warn(`[wa:${name}] ${err?.code || ''} ${err?.message || err}`);
    return { success: false, error: err?.message || String(err), ...(err?.code ? { code: String(err.code) } : {}) };
  }
}

export function registerWhatsAppLoginIpc(): void {
  // payload: { proxyId?, accountId? (re-login), historyDays?, fullHistory? } -> { loginId }
  ipcMain.handle('wa:loginQR', (_e: unknown, payload: any = {}) =>
    run('loginQR', () => getWhatsAppService().loginQR(payload || {})));

  // payload: { phone (international), proxyId?, accountId?, historyDays?, fullHistory? } -> { loginId, code }
  ipcMain.handle('wa:loginPhone', (_e: unknown, payload: any = {}) =>
    run('loginPhone', () => getWhatsAppService().loginPhone(payload || {})));

  // payload: { loginId, response? (WebAuthn assertion) | confirm?: true }
  ipcMain.handle('wa:loginPasskey', (_e: unknown, payload: any = {}) =>
    run('loginPasskey', async () => { await getWhatsAppService().loginPasskey(payload || {}); return {}; }));

  // payload: { loginId? } (none = every running login)
  ipcMain.handle('wa:loginCancel', (_e: unknown, payload: any = {}) =>
    run('loginCancel', async () => { await getWhatsAppService().loginCancel(payload?.loginId); return {}; }));

  // payload: { accountId? } -> { status } for one account, { statuses } for all
  ipcMain.handle('wa:getStatus', (_e: unknown, payload: any = {}) =>
    run('getStatus', async () => {
      const svc = getWhatsAppService();
      return payload?.accountId ? { status: svc.getStatus(String(payload.accountId)) } : { statuses: svc.listStatuses() };
    }));

  // Reconnect after a manual disconnect or a session opened elsewhere. payload: { accountId }
  ipcMain.handle('wa:connect', (_e: unknown, payload: any = {}) =>
    run('connect', async () => { await getWhatsAppService().connect(String(payload?.accountId || '')); return {}; }));
}
