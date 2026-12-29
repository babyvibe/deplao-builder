import { ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import AIAssistantService from '../../../src/services/ai/AIAssistantService';
import { AI_LOOP, AI_SHARED_USE_DISABLED, PluginAiError, getPluginAiBridge, requirePluginAiProvider } from '../../../src/services/ai/pluginAiBridge';
import DatabaseService from '../../../src/services/database/DatabaseService';
import WorkspaceManager from '../../../src/utils/app/WorkspaceManager';
import { proxyToBossWithResult, uploadEmployeeMedia } from '../network/proxyHelper';
import Logger from '../../../src/utils/Logger';
import { tr } from '../../../src/shared/i18n';
import { isPluginAiErrorCode, type AiOriginFeature, type AiRequestOrigin } from '../../../src/shared/ai/pluginAiProvider';
import { getMessageTranscript, transcribeMessage } from '../../../src/services/ai/messageTranscription';
import {
  AI_FILE_MAX_UPLOAD_BYTES,
  assistantFileProblemMessage,
  readAssistantFile,
} from '../../../src/services/ai/assistantFileText';


function isEmployeeMode(): boolean {
    try {
        const activeWs = WorkspaceManager.getInstance().getActiveWorkspace();
        if (activeWs?.type === 'remote') return true;
    } catch {}
    return false;
}

const ORIGIN_FEATURES = new Set<string>(['suggestions', 'chat', 'workflow', 'plugin', 'employee', 'api', 'test']);
/** Features the shared-use guard restricts: any caller may narrow itself to one of them. */
const RESTRICTED_FEATURES = new Set<string>(['employee', 'api']);

/**
 * Caller kind from the IPC event. Main-process code builds the event, so unlike the payload an API client or an
 * employee cannot forge it: event = null is Boss running an employee's command (HttpRelayService), `fromApi` is an
 * API key or a plugin (IpcInvoker). null = the app UI or an internal system call.
 */
function callerOrigin(event: any): { feature: AiOriginFeature; callerPluginId?: string } | null {
  if (!event) return { feature: 'employee' };
  if (!event.fromApi) return null;
  const principal = String(event.apiPrincipalId || '');
  if (principal.startsWith('plugin:')) return { feature: 'plugin', callerPluginId: principal.slice('plugin:'.length) };
  if (principal.startsWith('employee:')) return { feature: 'employee' };
  return principal === 'system:system' ? null : { feature: 'api' };
}

/**
 * Origin of an AI call made over IPC (undefined = the service default for the method). The payload `origin` may add
 * details; API, plugin and relayed employee calls keep their own feature unless they name a restricted one.
 */
function ipcOrigin(event: any, requested: any, defaultFeature: AiOriginFeature): AiRequestOrigin | undefined {
  const given = requested && typeof requested === 'object' ? requested : {};
  const details: Partial<AiRequestOrigin> = {};
  for (const key of ['workflowId', 'runId', 'accountId', 'threadId'] as const) {
    if (typeof given[key] === 'string' && given[key]) details[key] = given[key];
  }
  const named: AiOriginFeature | undefined = ORIGIN_FEATURES.has(given.feature) ? given.feature : undefined;
  const caller = callerOrigin(event);
  if (!caller) return named || Object.keys(details).length ? { ...details, feature: named || defaultFeature } : undefined;
  const feature = named && (named === caller.feature || RESTRICTED_FEATURES.has(named)) ? named : caller.feature;
  return { ...details, feature, ...(caller.callerPluginId ? { callerPluginId: caller.callerPluginId } : {}) };
}

/**
 * `code` of an AI refusal or plugin error, kept in the IPC result so API routes can map it
 * (AI_SHARED_USE_DISABLED → 403, AI_LOOP → 409).
 */
function aiErrorCode(e: any): { code?: string } {
  const code = e?.code;
  return code === AI_SHARED_USE_DISABLED || code === AI_LOOP || isPluginAiErrorCode(code) ? { code } : {};
}

/** Provider behind `plugin://<pluginId>/<providerId>` on this machine; an employee workspace has none (its AI runs on Boss). */
function localPluginProvider(ref: unknown) {
  if (isEmployeeMode()) throw new PluginAiError('AI_UNAVAILABLE', tr('Ứng dụng AI chỉ dùng được trên máy Boss'));
  return requirePluginAiProvider(typeof ref === 'string' ? ref : '');
}

/** Reading a PDF, Word or Excel file on Boss may take up to 25 s (READ_TIMEOUT_MS), so leave extra headroom. */
const AI_FILE_UPLOAD_TIMEOUT_MS = 60_000;

// Employee: every ai:* command runs on Boss via proxyToBossWithResult (proxyHelper) and returns Boss's REAL result.
// Write commands used to be sent fire-and-forget and return { success: true } at once → the UI reported success even when Boss refused
// (missing ai_assistant module permission, invalid file…), with no new assistant id.

export function registerAIAssistantIpc(): void {

  // ─── List all assistants ──────────────────────────────────────────────────
  ipcMain.handle('ai:listAssistants', async () => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:listAssistants', {});

      const assistants = AIAssistantService.getInstance().listAssistants();
      // Mask API keys for renderer
      const masked = assistants.map(a => ({ ...a, apiKey: a.apiKey ? '***' : '' }));
      return { success: true, assistants: masked };
    } catch (e: any) {
      Logger.error(`[AIAssistantIpc] listAssistants: ${e.message}`);
      return { success: false, error: e.message, assistants: [] };
    }
  });

  // ─── Get single assistant ──────────────────────────────────────────────────
  ipcMain.handle('ai:getAssistant', async (_e, { id }: { id: string }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:getAssistant', { id });

      const assistant = AIAssistantService.getInstance().getAssistant(id);
      if (!assistant) return { success: false, error: tr('Không tìm thấy trợ lý AI') };
      return { success: true, assistant: { ...assistant, apiKey: assistant.apiKey ? '***' : '' } };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  // ─── Get default assistant ────────────────────────────────────────────────
  ipcMain.handle('ai:getDefault', async () => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:getDefault', {});

      const assistant = AIAssistantService.getInstance().getDefaultAssistant();
      if (!assistant) return { success: true, assistant: null };
      return { success: true, assistant: { ...assistant, apiKey: '***' } };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  // ─── Save (create/update) ─────────────────────────────────────────────────
  ipcMain.handle('ai:saveAssistant', async (_e, { assistant }: { assistant: any }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:saveAssistant', { assistant });
      // If apiKey is '***', preserve existing key (handled in service via ON CONFLICT)
      const pinnedLen = assistant?.pinnedProductsJson?.length || 0;
      Logger.info(`[AIAssistantIpc] saveAssistant: id=${assistant?.id}, posIntegrationId=${assistant?.posIntegrationId}, pinnedProductsJson.length=${pinnedLen}`);
      const id = AIAssistantService.getInstance().saveAssistant(assistant);
      return { success: true, id };
    } catch (e: any) {
      Logger.error(`[AIAssistantIpc] saveAssistant: ${e.message}`);
      return { success: false, error: e.message };
    }
  });

  // ─── Delete ───────────────────────────────────────────────────────────────
  ipcMain.handle('ai:deleteAssistant', async (_e, { id }: { id: string }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:deleteAssistant', { id });
      AIAssistantService.getInstance().deleteAssistant(id);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  // ─── Test connection ──────────────────────────────────────────────────────
  ipcMain.handle('ai:testAssistant', async (_e, { id, origin }: { id: string; origin?: AiRequestOrigin }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:testAssistant', { id });
      return await AIAssistantService.getInstance().testConnection(id, ipcOrigin(_e, origin, 'test'));
    } catch (e: any) {
      return { success: false, message: e.message };
    }
  });

  // ─── Get files ────────────────────────────────────────────────────────────
  ipcMain.handle('ai:getFiles', async (_e, { assistantId }: { assistantId: string }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:getFiles', { assistantId });

      const files = AIAssistantService.getInstance().getFiles(assistantId);
      return { success: true, files };
    } catch (e: any) {
      return { success: false, error: e.message, files: [] };
    }
  });

  // ─── Upload file (read text content) ──────────────────────────────────────
  // Employee: the file is on the employee's machine → upload it to Boss's media folder first (uploadEmployeeMedia: path
  // valid under the proxy file policy), then Boss runs this same handler with the Boss path (reads the text content,
  // saves the record) and returns the real result. Before, it required a wrong path ('../services/…' does not exist) → it always fell through to
  // the proxy with the employee machine's path (Boss rejected it with PATH_FORBIDDEN) while the UI showed "Đã tải file lên" (file uploaded).
  // The copy on Boss (media/<account>/…) is kept: it is the record's file_path, just as a record created on Boss points to the original file;
  // it is not deleted automatically because it is in the same folder as the chat media.
  ipcMain.handle('ai:uploadFile', async (_e, { assistantId, filePath: fp, fileName: requestedName }: { assistantId: string; filePath: string; fileName?: string }) => {
    try {
      if (!fp) return { success: false, error: tr('File không tồn tại') };
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(fp);
      } catch {
        return { success: false, error: tr('File không tồn tại') };
      }

      if (stat.size > AI_FILE_MAX_UPLOAD_BYTES) {
        return { success: false, error: tr('File kiến thức tối đa {{v1}} MB', { v1: Math.round(AI_FILE_MAX_UPLOAD_BYTES / 1024 / 1024) }), code: 'TOO_LARGE' };
      }

      if (isEmployeeMode()) {
        let bossPath = '';
        try {
          [bossPath] = await uploadEmployeeMedia([fp]);
        } catch (err: any) {
          return { success: false, error: err?.message || tr('Không tải được file lên Boss') };
        }
        if (!bossPath || bossPath === fp) return { success: false, error: tr('Không tải được file lên Boss') };
        return await proxyToBossWithResult(
          'ai:uploadFile',
          { assistantId, filePath: bossPath, fileName: path.basename(fp) },
          { timeoutMs: AI_FILE_UPLOAD_TIMEOUT_MS },
        );
      }

      if (!assistantId || !AIAssistantService.getInstance().getAssistant(assistantId)) {
        return { success: false, error: tr('Không tìm thấy trợ lý AI') };
      }
      // Display name: the original name on the employee's machine (the upload on Boss may become "tên (1).txt")
      const fileName = (typeof requestedName === 'string' && path.basename(requestedName).trim()) || path.basename(fp);

      // Boss: read the local file (Boss's path: a file picked on Boss or the file an employee just uploaded)
      const read = await readAssistantFile(fp, fileName);
      if ('problem' in read) {
        return { success: false, error: assistantFileProblemMessage(read.problem), code: read.problem };
      }

      const id = AIAssistantService.getInstance().addFile(assistantId, fileName, fp, stat.size, read.text);
      return {
        success: true,
        id,
        fileName,
        fileSize: stat.size,
        hasContent: true,
        chars: read.chars,
        cut: read.cut,
        ...(read.unreadPages?.length ? { unreadPages: read.unreadPages } : {}),
        ...(read.hiddenLeftOut ? { hiddenLeftOut: true } : {}),
      };
    } catch (e: any) {
      Logger.error(`[AIAssistantIpc] uploadFile: ${e.message}`);
      return { success: false, error: e.message };
    }
  });

  // ─── Remove file ──────────────────────────────────────────────────────────
  ipcMain.handle('ai:removeFile', async (_e, { fileId }: { fileId: number }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:removeFile', { fileId });
      AIAssistantService.getInstance().removeFile(fileId);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  // ─── Get suggestions (for chat input) ─────────────────────────────────────
  // count: number of sentences (1..5), matches the compose box setting "Số câu gợi ý" (suggested sentence count); missing = 5 (API, old employee builds)
  ipcMain.handle('ai:suggest', async (_e, { assistantId, chatHistory, count, origin }: { assistantId: string; chatHistory: any[]; count?: number; origin?: AiRequestOrigin }) => {
    try {
      // Employee mode: proxy through the Boss REST API so that Boss calls the AI
      if (isEmployeeMode()) {
        try {
          const { default: WorkspaceManager } = require('../../../src/utils/app/WorkspaceManager');
          const ws = WorkspaceManager.getInstance().getActiveWorkspace();
          if (ws?.bossUrl && ws?.token) {
            const baseUrl = ws.bossUrl.replace(/\/+$/, '');
            const res = await fetch(`${baseUrl}/api/command/ai/suggest`, {
              method: 'POST',
              headers: { 'Authorization': `Bearer ${ws.token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ assistantId, chatHistory, count }),
              signal: AbortSignal.timeout(60000),
            });
            const json: any = await res.json();
            if (json?.success) return { success: true, suggestions: json.suggestions || [] };
            return { success: false, error: json?.error || tr('AI suggest thất bại'), suggestions: [] };
          }
        } catch {}
        return { success: false, error: tr('Không kết nối tới Boss'), suggestions: [] };
      }

      const suggestions = await AIAssistantService.getInstance().getSuggestions(assistantId, chatHistory, count, ipcOrigin(_e, origin, 'suggestions'));
      return { success: true, suggestions };
    } catch (e: any) {
      const status = e.response?.status;
      const errData = e.response?.data;
      Logger.error(`[AIAssistantIpc] suggest: status=${status}, message=${e.message}, responseData=${JSON.stringify(errData)?.substring(0, 500)}`);
      return { success: false, error: e.message, ...aiErrorCode(e), suggestions: [] };
    }
  });

  // ─── Direct chat ──────────────────────────────────────────────────────────
  ipcMain.handle('ai:chat', async (_e, { assistantId, messages, structured, maxTokens, rawSystem, temperature, origin }: { assistantId: string; messages: any[]; structured?: boolean; maxTokens?: number; rawSystem?: boolean; temperature?: number; origin?: AiRequestOrigin }) => {
    try {
      // Employee mode: proxy through the Boss REST API so that Boss calls the AI
      if (isEmployeeMode()) {
        try {
          const { default: WorkspaceManager } = require('../../../src/utils/app/WorkspaceManager');
          const ws = WorkspaceManager.getInstance().getActiveWorkspace();
          if (ws?.bossUrl && ws?.token) {
            const baseUrl = ws.bossUrl.replace(/\/+$/, '');
            const res = await fetch(`${baseUrl}/api/command/ai/chat`, {
              method: 'POST',
              headers: { 'Authorization': `Bearer ${ws.token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ assistantId, messages, structured, maxTokens, rawSystem, temperature }),
              signal: AbortSignal.timeout(120000),
            });
            const json: any = await res.json();
            if (json?.success) return { success: true, result: json.result, totalTokens: json.totalTokens, promptTokens: json.promptTokens, completionTokens: json.completionTokens };
            return { success: false, error: json?.error || tr('AI chat thất bại') };
          }
        } catch {}
        return { success: false, error: tr('Không kết nối tới Boss') };
      }

      Logger.info(`[AIAssistantIpc] chat: assistantId=${assistantId}, messagesCount=${messages?.length}, structured=${!!structured}, maxTokens=${maxTokens ?? 'default'}, rawSystem=${!!rawSystem}`);
      const requestOrigin = ipcOrigin(_e, origin, 'chat');
      const result = rawSystem
        ? await AIAssistantService.getInstance().chatRaw(assistantId, messages, { maxTokens, temperature }, requestOrigin)
        : await AIAssistantService.getInstance().chat(assistantId, messages, !!structured, maxTokens, requestOrigin);
      return { success: true, ...result };
    } catch (e: any) {
      const status = e.response?.status;
      const errData = e.response?.data;
      Logger.error(`[AIAssistantIpc] chat: status=${status}, message=${e.message}, responseData=${JSON.stringify(errData)?.substring(0, 500)}`);
      return { success: false, error: e.message, ...aiErrorCode(e) };
    }
  });

  // ─── Plugin AI providers (assistants on the "ứng dụng" platform) ────────────
  // Providers run on THIS machine's plugin platform. An employee workspace runs its assistants on Boss, so it lists none.
  ipcMain.handle('ai:pluginProviders', async () => {
    try {
      if (isEmployeeMode()) return { success: true, providers: [] };
      return { success: true, providers: getPluginAiBridge()?.providers() ?? [] };
    } catch (e: any) {
      return { success: false, error: e.message, providers: [] };
    }
  });

  ipcMain.handle('ai:pluginStatus', async (_e, params?: { ref?: string }) => {
    try {
      const { bridge, pluginId, providerId } = localPluginProvider(params?.ref);
      return { success: true, status: await bridge.status(pluginId, providerId) };
    } catch (e: any) {
      return { success: false, error: e.message, ...aiErrorCode(e) };
    }
  });

  ipcMain.handle('ai:pluginModels', async (_e, params?: { ref?: string }) => {
    try {
      const { bridge, pluginId, providerId } = localPluginProvider(params?.ref);
      return { success: true, models: await bridge.models(pluginId, providerId) };
    } catch (e: any) {
      return { success: false, error: e.message, ...aiErrorCode(e), models: [] };
    }
  });

  // ─── Per-account assistant assignment ──────────────────────────────────────
  ipcMain.handle('ai:getAccountAssistant', async (_e, { zaloId, role }: { zaloId: string; role: 'suggestion' | 'panel' }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:getAccountAssistant', { zaloId, role });
      const assistant = AIAssistantService.getInstance().getAssistantForAccount(zaloId, role);
      if (!assistant) return { success: true, assistant: null };
      return { success: true, assistant: { ...assistant, apiKey: '***' } };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('ai:setAccountAssistant', async (_e, { zaloId, role, assistantId }: { zaloId: string; role: 'suggestion' | 'panel'; assistantId: string | null }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:setAccountAssistant', { zaloId, role, assistantId });
      AIAssistantService.getInstance().setAccountAssistant(zaloId, role, assistantId);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('ai:getAccountAssistants', async (_e, { zaloId }: { zaloId: string }) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:getAccountAssistants', { zaloId });
      const assignments = AIAssistantService.getInstance().getAccountAssistants(zaloId);
      return { success: true, ...assignments };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  // ─── Usage logs & reporting ────────────────────────────────────────────────
  ipcMain.handle('ai:getUsageLogs', async (_e, opts: any) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:getUsageLogs', opts);
      const logs = await AIAssistantService.getInstance().getUsageLogs(opts);
      return { success: true, logs };
    } catch (e: any) {
      return { success: false, error: e.message, logs: [] };
    }
  });

  ipcMain.handle('ai:getUsageStats', async (_e, opts: any) => {
    try {
            if (isEmployeeMode()) return await proxyToBossWithResult('ai:getUsageStats', opts);
      const stats = await AIAssistantService.getInstance().getUsageStats(opts);
      return { success: true, stats };
    } catch (e: any) {
      return { success: false, error: e.message, stats: [] };
    }
  });

  // ─── Message transcription (voice messages and call recordings) ──────────
  ipcMain.handle('ai:getMessageTranscript', async (event, { zaloId, msgId }: { zaloId: string; msgId: string }) => {
    try {
      if (event && isEmployeeMode()) return await proxyToBossWithResult('ai:getMessageTranscript', { zaloId, msgId });
      return { success: true, transcript: getMessageTranscript(String(zaloId || ''), String(msgId || '')) };
    } catch (e: any) {
      return { success: false, transcript: null, error: e?.message || String(e) };
    }
  });

  ipcMain.handle('ai:transcribeMessage', async (event, { zaloId, threadId, msgId, force }: { zaloId: string; threadId: string; msgId: string; force?: boolean }) => {
    try {
      if (event && isEmployeeMode()) return await proxyToBossWithResult('ai:transcribeMessage', { zaloId, threadId, msgId, force });
      return await transcribeMessage(String(zaloId || ''), String(threadId || ''), String(msgId || ''), force === true);
    } catch (e: any) {
      return { success: false, error: e?.message || String(e) };
    }
  });

  // ─── AI Conversations (chat history persistence) ──────────────────────────
  ipcMain.handle('ai:getOrCreateConversation', async (_e, { zaloId, threadId, assistantId }: { zaloId: string; threadId: string; assistantId: string }) => {
    try {
      const conv = DatabaseService.getInstance().getOrCreateAIConversation(zaloId, threadId, assistantId);
      return { success: true, conversation: conv };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('ai:getConversationMessages', async (_e, { conversationId }: { conversationId: string }) => {
    try {
      const messages = await DatabaseService.getInstance().getAIConversationMessagesAsync(conversationId);
      return { success: true, messages };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('ai:addConversationMessage', async (_e, { conversationId, role, content, segmentsJson }: { conversationId: string; role: string; content: string; segmentsJson?: string }) => {
    try {
      DatabaseService.getInstance().addAIConversationMessage(conversationId, role, content, segmentsJson);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('ai:getConversations', async (_e, { zaloId, threadId }: { zaloId: string; threadId: string }) => {
    try {
      const conversations = DatabaseService.getInstance().getAIConversations(zaloId, threadId);
      return { success: true, conversations };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('ai:deleteConversation', async (_e, { conversationId }: { conversationId: string }) => {
    try {
      DatabaseService.getInstance().deleteAIConversation(conversationId);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });
}

