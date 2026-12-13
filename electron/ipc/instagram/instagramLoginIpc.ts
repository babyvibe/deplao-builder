/**
 * instagramLoginIpc.ts: Instagram login, session and account status handlers ('ig:<name>').
 *
 * Login wizard (same answer shape as the Messenger wizard, see InstagramLoginManager):
 *   ig:loginStart {proxyId?, username?, password?}  → credentials step, or the first bridge step when credentials are given
 *   ig:loginSubmit {sessionId, input}               → next step / complete
 *   ig:loginWait {sessionId}                        → display_and_wait approval (`waiting: true` while pending)
 *   ig:loginBack {sessionId}                        → "Thử cách khác"
 *   ig:loginRunWebStep {sessionId}                  → opens the verification window for a `cookies` step and submits it
 *   ig:loginCancel {sessionId}
 * Account status: ig:getStatus {accountId?}, ig:connect {accountId}, ig:disconnect {accountId}.
 *
 * Employee mode: handlers MUST be registered through `ipcMain` below, the same employeeRoutedIpcMain wrapper the Facebook /
 * Telegram user IPC files use. Each 'ig:*' handler must be classified in src/services/http/employeeRoutes/instagram.ts
 * (proxy / boss_only / local); proxyActionPolicy.test.ts scans this folder and fails on an unclassified handler.
 */
import { BrowserWindow, ipcMain as electronIpcMain } from 'electron';
import { employeeRoutedIpcMain } from '../network/proxyHelper';
import DatabaseService from '../../../src/services/database/DatabaseService';
import Logger from '../../../src/utils/Logger';
import { tr } from '../../../src/shared/i18n';
import { BridgeProcess } from '../../../src/services/bridges/BridgeProcess';
import { findInstagramBridge, instagramProcessOptions } from '../../../src/services/instagram/bridge/instagramBridge';
import { InstagramLoginManager } from '../../../src/services/instagram/login/InstagramLoginManager';
import { buildIgProxyUrl, getInstagramService } from '../../../src/services/instagram/InstagramService';
import { runInstagramLoginWebStep } from '../../app/login/instagramLoginWebStep';

const ipcMain = employeeRoutedIpcMain(electronIpcMain);

let manager: InstagramLoginManager | null = null;

function loginManager(): InstagramLoginManager {
  if (!manager) {
    manager = new InstagramLoginManager({
      createProcess: () => new BridgeProcess(instagramProcessOptions('login')),
      proxyUrlFor: (proxyId) => {
        const proxy = DatabaseService.getInstance().getProxyById(proxyId);
        return proxy ? buildIgProxyUrl(proxy) : null;
      },
      onComplete: async (info) => {
        const saved = await getInstagramService().adoptLogin(info);
        return { accountId: saved.accountId, name: saved.name, username: saved.username, avatarUrl: saved.avatarUrl };
      },
    });
  }
  return manager;
}

const safe = <T>(label: string, fn: () => Promise<T>) => fn().catch((err: any) => {
  Logger.warn(`[instagramLoginIpc] ${label} failed: ${err?.message || err}`);
  return { success: false, error: err?.message || tr('Đã có lỗi, hãy thử lại.') } as any;
});

/** Registers the login / status handlers. */
export function registerInstagramLoginIpc(): void {
  ipcMain.handle('ig:loginStart', (_event, params: { proxyId?: number | null; username?: string; password?: string } = {}) =>
    safe('loginStart', () => loginManager().start(params || {})));

  ipcMain.handle('ig:loginSubmit', (_event, params: { sessionId?: string; input?: Record<string, string> } = {}) =>
    safe('loginSubmit', () => loginManager().submit(params || {})));

  ipcMain.handle('ig:loginWait', (_event, params: { sessionId?: string } = {}) =>
    safe('loginWait', () => loginManager().wait(params || {})));

  ipcMain.handle('ig:loginBack', (_event, params: { sessionId?: string } = {}) =>
    safe('loginBack', () => loginManager().back(params || {})));

  ipcMain.handle('ig:loginRunWebStep', (event, params: { sessionId?: string } = {}) =>
    safe('loginRunWebStep', () => loginManager().runWebStep(params || {}, (step, proxyUrl) => runInstagramLoginWebStep(step, {
      proxyUrl: proxyUrl || undefined,
      parent: BrowserWindow.fromWebContents(event.sender),
    }))));

  ipcMain.handle('ig:loginCancel', (_event, params: { sessionId?: string } = {}) =>
    safe('loginCancel', () => loginManager().cancel(params || {})));

  /** One account ({accountId}) or every Instagram account; `bridgeAvailable` tells the login UI the bridge is installed. */
  ipcMain.handle('ig:getStatus', async (_event, params: { accountId?: string } = {}) => {
    try {
      const bridgeAvailable = !!findInstagramBridge();
      const service = getInstagramService();
      if (params?.accountId) {
        const id = String(params.accountId);
        return { success: true, bridgeAvailable, status: { ...service.getStatus(id), online: service.isOnline(id) } };
      }
      const statuses = service.listStatuses().map((s) => ({ ...s, online: service.isOnline(s.accountId) }));
      return { success: true, bridgeAvailable, statuses };
    } catch (err: any) {
      return { success: false, error: err?.message || tr('Đã có lỗi, hãy thử lại.') };
    }
  });

  /** Reconnect with the saved session (after a manual disconnect, a checkpoint verified in the app, a crash). */
  ipcMain.handle('ig:connect', async (_event, params: { accountId?: string } = {}) => {
    try {
      const id = String(params?.accountId || '');
      if (!id) return { success: false, error: tr('Thiếu tài khoản.') };
      const ok = await getInstagramService().connect(id);
      return ok ? { success: true } : { success: false, needsRelogin: true, error: tr('Phiên Instagram đã hết hạn, cần đăng nhập lại. Dữ liệu vẫn được giữ.') };
    } catch (err: any) {
      return { success: false, error: err?.message || tr('Không kết nối lại được.') };
    }
  });

  ipcMain.handle('ig:disconnect', async (_event, params: { accountId?: string } = {}) => {
    try {
      const id = String(params?.accountId || '');
      if (!id) return { success: false, error: tr('Thiếu tài khoản.') };
      await getInstagramService().disconnect(id);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || tr('Đã có lỗi, hãy thử lại.') };
    }
  });
}
