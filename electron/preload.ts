import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { TelegramForumTopicContext } from '../src/models/telegram/telegram';
// import type: the preload does not require other files at runtime (channel constants are type-checked with typeof below).
import type { CloudflareIpc, CLOUD_CHANGED_EVENT, CLOUD_CLEANUP_PROGRESS_EVENT, CLOUD_RESTORE_PROGRESS_EVENT } from '../src/shared/cloud/cloudContracts';
import type { MCP_EVENTS, MCP_IPC } from '../src/shared/mcp/types';
import type { MINI_APP_PAGE_FAILED_CHANNEL } from '../src/shared/telegram/telegramMiniApp';

// ─── Cloudflare (Internet & Cloud): 'cloudflare:*' channels, see electron/ipc/cloud/cloudflareIpc.ts ───────────
// Token / backup passwords only flow one way, renderer → main (connect, setPassphrase, restore…), and never come back.
const CLOUD_EVENT_CHANNELS: [typeof CLOUD_CHANGED_EVENT, typeof CLOUD_RESTORE_PROGRESS_EVENT, typeof CLOUD_CLEANUP_PROGRESS_EVENT] = ['cloudflare:changed', 'cloudflare:restoreProgress', 'cloudflare:cleanupProgress'];
// ─── AI agents (MCP): 'mcp:*' channels. Literals are checked against the contract (src/shared/mcp/types.ts) with `satisfies`,
// so a renamed channel fails to compile here instead of silently breaking the page.
const MCP_CH = {
  status: 'mcp:status',
  setEnabled: 'mcp:setEnabled',
  setSetting: 'mcp:settings:set',
  connectionsList: 'mcp:connections:list',
  connectionsCreate: 'mcp:connections:create',
  connectionsUpdate: 'mcp:connections:update',
  connectionsRevoke: 'mcp:connections:revoke',
  connectionsRotate: 'mcp:connections:rotate',
  connectionsRevokeAll: 'mcp:connections:revokeAll',
  logsList: 'mcp:logs:list',
  clientsList: 'mcp:clients:list',
  clientsSaveMcpb: 'mcp:clients:saveMcpb',
  clientsOpenLink: 'mcp:clients:openLink',
  clientsConfigure: 'mcp:clients:configure',
  clientsUnconfigure: 'mcp:clients:unconfigure',
  approvalsList: 'mcp:approvals:list',
  approvalsDecide: 'mcp:approvals:decide',
} as const satisfies typeof MCP_IPC;
const MCP_EV = {
  statusChanged: 'mcp:statusChanged',
  connectionSeen: 'mcp:connectionSeen',
  approvalRequested: 'mcp:approvalRequested',
  approvalResolved: 'mcp:approvalResolved',
} as const satisfies typeof MCP_EVENTS;
const MCP_EVENT_CHANNELS: readonly string[] = Object.values(MCP_EV);
// WhatsApp / Instagram / Facebook Page: one generic bridge per channel ('wa:*' / 'ig:*' / 'fbp:*' handlers, events on '<prefix>:event').
/** Method names a channel bridge may invoke: a letter, then letters / digits (no ':' or tricks reaching other channels). */
const CHANNEL_BRIDGE_METHOD = /^[A-Za-z][A-Za-z0-9]*$/;
function channelBridge(prefix: 'wa' | 'ig' | 'fbp') {
  return {
    invoke: (name: string, payload?: unknown): Promise<any> => {
      if (typeof name !== 'string' || !CHANNEL_BRIDGE_METHOD.test(name)) {
        return Promise.reject(new Error(`Invalid ${prefix} IPC method: ${String(name)}`));
      }
      return ipcRenderer.invoke(`${prefix}:${name}`, payload);
    },
    onEvent: (callback: (event: { type: string; accountId: string; data: any }) => void): (() => void) => {
      const channel = `${prefix}:event`;
      const subscription = (_event: any, payload: { type: string; accountId: string; data: any }) => callback(payload);
      ipcRenderer.on(channel, subscription);
      return () => { ipcRenderer.removeListener(channel, subscription); };
    },
  };
}

const cloudflareBridge: CloudflareIpc = {
  status:           () => ipcRenderer.invoke('cloudflare:status'),
  connect:          (input) => ipcRenderer.invoke('cloudflare:connect', input),
  disconnect:       () => ipcRenderer.invoke('cloudflare:disconnect'),
  recheck:          () => ipcRenderer.invoke('cloudflare:recheck'),
  tokenTemplateUrl: () => ipcRenderer.invoke('cloudflare:tokenTemplateUrl'),
  tunnel: {
    getConfig:         () => ipcRenderer.invoke('cloudflare:tunnel:getConfig'),
    setMode:           (mode) => ipcRenderer.invoke('cloudflare:tunnel:setMode', { mode }),
    configureAuto:     (input) => ipcRenderer.invoke('cloudflare:tunnel:configureAuto', input),
    setAutoStart:      (on) => ipcRenderer.invoke('cloudflare:tunnel:setAutoStart', { on }),
    setServiceEnabled: (service, enabled) => ipcRenderer.invoke('cloudflare:tunnel:setServiceEnabled', { service, enabled }),
    addresses:         () => ipcRenderer.invoke('cloudflare:tunnel:addresses'),
    health:            (opts) => ipcRenderer.invoke('cloudflare:tunnel:health', opts || {}),
    moveHere:          () => ipcRenderer.invoke('cloudflare:tunnel:moveHere'),
    disconnectForeign: () => ipcRenderer.invoke('cloudflare:tunnel:disconnectForeign'),
    teardown:          () => ipcRenderer.invoke('cloudflare:tunnel:teardown'),
  },
  media: {
    status:       () => ipcRenderer.invoke('cloudflare:media:status'),
    setEnabled:   (on) => ipcRenderer.invoke('cloudflare:media:setEnabled', { on }),
    pause:        () => ipcRenderer.invoke('cloudflare:media:pause'),
    resume:       () => ipcRenderer.invoke('cloudflare:media:resume'),
    setOptions:   (opts) => ipcRenderer.invoke('cloudflare:media:setOptions', opts),
    rehydrateAll: () => ipcRenderer.invoke('cloudflare:media:rehydrateAll'),
    cleanupPreview: (req) => ipcRenderer.invoke('cloudflare:media:cleanupPreview', req),
    cleanupRun:   (previewId) => ipcRenderer.invoke('cloudflare:media:cleanupRun', { previewId }),
  },
  storage: {
    status:      () => ipcRenderer.invoke('cloudflare:storage:status'),
    setProvider: (provider) => ipcRenderer.invoke('cloudflare:storage:setProvider', { provider }),
  },
  google: {
    connect:       (client) => ipcRenderer.invoke('cloudflare:google:connect', { client: client ?? null }),
    cancelConnect: () => ipcRenderer.invoke('cloudflare:google:cancelConnect'),
    disconnect:    () => ipcRenderer.invoke('cloudflare:google:disconnect'),
    refresh:       () => ipcRenderer.invoke('cloudflare:google:refresh'),
  },
  usage: {
    get: (opts) => ipcRenderer.invoke('cloudflare:usage:get', opts || {}),
  },
  sync: {
    get:   () => ipcRenderer.invoke('cloudflare:sync:get'),
    apply: (config) => ipcRenderer.invoke('cloudflare:sync:apply', config),
  },
  db: {
    status:            () => ipcRenderer.invoke('cloudflare:db:status'),
    setMode:           (mode) => ipcRenderer.invoke('cloudflare:db:setMode', { mode }),
    setScope:          (scope) => ipcRenderer.invoke('cloudflare:db:setScope', scope),
    setPassphrase:     (passphrase) => ipcRenderer.invoke('cloudflare:db:setPassphrase', { passphrase }),
    syncNow:           () => ipcRenderer.invoke('cloudflare:db:syncNow'),
    log:               (opts) => ipcRenderer.invoke('cloudflare:db:log', opts || {}),
    listRemote:        () => ipcRenderer.invoke('cloudflare:db:listRemote'),
    deleteRemote:      (workspaceId) => ipcRenderer.invoke('cloudflare:db:deleteRemote', { workspaceId }),
    restore:           (req) => ipcRenderer.invoke('cloudflare:db:restore', req),
    follow:            (req) => ipcRenderer.invoke('cloudflare:db:follow', req),
    restoreState:      () => ipcRenderer.invoke('cloudflare:db:restoreState'),
    resumeAutomations: () => ipcRenderer.invoke('cloudflare:db:resumeAutomations'),
  },
};

// Window hidden / minimized for 2+ minutes (main: utils/startup/memoryMonitor.ts): drop the image cache and resources no longer on screen.
ipcRenderer.on('app:trimMemory', () => {
  try { webFrame.clearCache(); } catch { /* ignore */ }
});

// The machine woke (main: electron/app/wakeRepaint.ts): answer two animation frames later, i.e. once the UI painted again
ipcRenderer.on('app:wakePaint', (_event, id) => {
  const raf = (globalThis as any).requestAnimationFrame;
  if (typeof raf !== 'function') return;
  raf(() => raf(() => ipcRenderer.send('app:wakePainted', id)));
});

// UI language: fetch the catalog once, synchronously, before page scripts run, so src/shared/i18n/runtime.ts
// (window.deplaoI18n) also translates module-level constants. Main side: electron/ipc/i18n/i18nIpc.ts.
let i18nBoot: { lang?: string; messages?: Record<string, unknown> | null; fallback?: Record<string, unknown> | null } | null = null;
try {
  i18nBoot = ipcRenderer.sendSync('i18n:boot');
  if (i18nBoot && typeof i18nBoot.lang === 'string') contextBridge.exposeInMainWorld('deplaoI18n', i18nBoot);
} catch {
  /* no i18n handler in main: the UI stays Vietnamese */
}

// Boot screen of index.html (#boot[data-deplao-boot], shown until React's first render replaces #root): the saved theme and
// the translated text are applied as soon as the HTML is parsed, before the app scripts load, so a reload after the laptop
// wakes (or a slow cold start) shows "loading" in the user's colors instead of an empty dark window. Plain lookups: the
// preload requires no other file at runtime. Named `tr` so scripts/i18n extracts these strings.
const tr = (source: string): string => {
  const pick = (catalog: Record<string, unknown> | null | undefined) => {
    const value = catalog?.[source];
    return typeof value === 'string' && value ? value : null;
  };
  return pick(i18nBoot?.messages) ?? pick(i18nBoot?.fallback) ?? source;
};
const BOOT_TEXT: Record<string, string> = {
  loading: tr('Đang tải giao diện…'),
  slow: tr('Tải lâu hơn thường lệ, vui lòng chờ…'),
  retry: tr('Tải lại'),
};
/**
 * Boot screen still up after this: the Tải lại button appears and one line goes to the log (page state, whether the app
 * module ran, network), so a start that hangs after the laptop wakes can be explained. Main also reloads a stalled page by
 * itself after 30 s (electron/app/bootWatchdog.ts).
 */
const BOOT_RETRY_AFTER_MS = 15_000;
// The electron tsconfig has no DOM lib: reach the page through globalThis
const pageDocument: any = (globalThis as any).document;
function prepareBootScreen(): void {
  const boot = pageDocument?.querySelector('#boot[data-deplao-boot]');
  if (!boot) return; // not the app page: never touch another document's theme
  try {
    // Same rule as appStore (loadThemeMode / systemTheme): dark unless light was chosen, or "Hệ thống" with a light OS
    const saved = (globalThis as any).localStorage?.getItem('app_theme');
    const osLight = saved === 'system' && !(globalThis as any).matchMedia?.('(prefers-color-scheme: dark)')?.matches;
    pageDocument.documentElement.dataset.theme = saved === 'light' || osLight ? 'light' : 'dark';
  } catch { /* storage unavailable: keep the dark pre-paint */ }
  boot.querySelectorAll('[data-boot]').forEach((el: any) => {
    const text = BOOT_TEXT[el.dataset?.boot || ''];
    if (text) el.textContent = text;
  });
  const startedAt = Date.now();
  const retry = boot.querySelector('[data-boot-retry]');
  retry?.addEventListener('click', () => {
    // Main reloads the page (and writes it to the log); if main does not answer, the page reloads itself
    try { ipcRenderer.send('app:bootRetry', { waitedMs: Date.now() - startedAt }); } catch { /* main gone */ }
    setTimeout(() => { if (boot.isConnected) (globalThis as any).location?.reload(); }, 3_000);
  });
  setTimeout(() => {
    if (!boot.isConnected) return; // React replaced the boot screen: the app started
    if (retry) retry.hidden = false;
    try {
      ipcRenderer.send('app:bootSlow', {
        waitedMs: Date.now() - startedAt,
        readyState: pageDocument.readyState,
        appStarted: !!pageDocument.documentElement?.dataset?.deplaoApp,
        online: (globalThis as any).navigator?.onLine !== false,
      });
    } catch { /* main gone */ }
  }, BOOT_RETRY_AFTER_MS);
}
if (pageDocument?.readyState === 'loading') {
  // "interactive" comes right after parsing, BEFORE the deferred app module runs (DOMContentLoaded waits for it)
  pageDocument.addEventListener('readystatechange', prepareBootScreen, { once: true });
} else if (pageDocument) {
  prepareBootScreen();
}

// Expose typed API to renderer
contextBridge.exposeInMainWorld('electronAPI', {
  // ─── Platform info ──────────────────────────────────────────────
  platform: process.platform,  // 'darwin' | 'win32' | 'linux'

  // ─── Window Controls ─────────────────────────────────────────────
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    quit: () => ipcRenderer.send('window:quit'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  },

  // ─── Shell ───────────────────────────────────────────────────────
  shell: {
    openExternal: (url: string) => ipcRenderer.send('shell:openExternal', url),
    openPath: (filePath: string) => ipcRenderer.invoke('shell:openPath', filePath),
    openInApp: (url: string) => ipcRenderer.invoke('shell:openInApp', url),
  },

  // ─── Util ───────────────────────────────────────────────────────
  util: {
    fetchUrl: (args: { url: string }) => ipcRenderer.invoke('util:fetchUrl', args),
  },

  // ─── Login / Account ─────────────────────────────────────────────
  login: {
    loginQR: (tempId: string, proxyId?: number | null) => ipcRenderer.invoke('login:qr', { tempId, proxyId }),
    loginQRAbort: (tempId: string) => ipcRenderer.invoke('login:qr:abort', { tempId }),
    loginCookies: (imei: string, cookies: string, userAgent: string) =>
      ipcRenderer.invoke('login:cookies', { imei, cookies, userAgent }),
    loginAuth: (authJson: string, proxyId?: number | null) => ipcRenderer.invoke('login:auth', { authJson, proxyId }),
    connectAccount: (auth: any) => ipcRenderer.invoke('login:connect', { auth }),
    disconnectAccount: (zaloId: string) => ipcRenderer.invoke('login:disconnect', { zaloId }),
    disconnectAll: () => ipcRenderer.invoke('login:disconnectAll'),
    getAccounts: () => ipcRenderer.invoke('login:getAccounts'),
    removeAccount: (zaloId: string, deleteData?: boolean) => ipcRenderer.invoke('login:removeAccount', { zaloId, deleteData }),
    getMediaAutoDelete: (zaloId: string) => ipcRenderer.invoke('login:getMediaAutoDelete', { zaloId }),
    setMediaAutoDelete: (zaloId: string, enabled: boolean, days: number) => ipcRenderer.invoke('login:setMediaAutoDelete', { zaloId, enabled, days }),
    runAllMediaCleanup: () => ipcRenderer.invoke('login:runAllMediaCleanup'),
    checkHealth: (zaloIds: string | string[]) => ipcRenderer.invoke('login:checkHealth', { zaloIds }),
    checkAndRefreshAvatar: (zaloId: string) => ipcRenderer.invoke('login:checkAndRefreshAvatar', { zaloId }),
  },

  // ─── Sync messages from the phone (Zalo mobile → computer) ─────
  mobileSync: {
    start: (zaloId: string, range?: { fromTs?: number | null; toTs?: number | null; method?: 'v2' | 'backup' }) =>
      ipcRenderer.invoke('zalo:mobileSync:start', { zaloId, fromTs: range?.fromTs ?? null, toTs: range?.toTs ?? null, method: range?.method ?? 'v2' }),
    cancel: (zaloId: string) => ipcRenderer.invoke('zalo:mobileSync:cancel', { zaloId }),
    getStatus: (zaloId: string) => ipcRenderer.invoke('zalo:mobileSync:status', { zaloId }),
    getOfflineGaps: () => ipcRenderer.invoke('zalo:mobileSync:offlineGaps'),
    dismissOfflineGap: (zaloId: string) => ipcRenderer.invoke('zalo:mobileSync:dismissOfflineGap', { zaloId }),
  },

  // ─── Zalo calls: start a 1-1 voice call (the call window does the rest), step-0 probe, the last call events ─────
  zaloCall: {
    start: (params: { zaloId: string; peerId: string; peerName?: string; peerAvatar?: string; video?: boolean }) => ipcRenderer.invoke('zaloCall:start', params),
    probe: (params: { zaloId: string; peerId: string; video?: boolean; ring?: boolean; holdMs?: number }) => ipcRenderer.invoke('zaloCall:probe', params),
    recentEvents: (zaloId?: string) => ipcRenderer.invoke('zaloCall:recentEvents', { zaloId }),
    deleteRecording: (params: { zaloId: string; threadId: string; msgId: string }) => ipcRenderer.invoke('zaloCall:deleteRecording', params),
    /** Cài đặt → Cuộc gọi: all call settings (employee machines read the Boss's settings through the proxy). */
    getSettings: () => ipcRenderer.invoke('zaloCall:getSettings'),
    setSettings: (patch: any) => ipcRenderer.invoke('zaloCall:setSettings', patch),
    /** Pick a custom ringtone audio file; main copies it into the app data folder. */
    pickRingtone: () => ipcRenderer.invoke('zaloCall:pickRingtone'),
  },

  // ─── Zalo API ────────────────────────────────────────────────────
  zalo: {
    sendMessage: (params: any) => ipcRenderer.invoke('zalo:sendMessage', params),
    sendImage: (params: any) => ipcRenderer.invoke('zalo:sendImage', params),
    sendImages: (params: any) => ipcRenderer.invoke('zalo:sendImages', params),
    sendFile: (params: any) => ipcRenderer.invoke('zalo:sendFile', params),
    sendSticker: (params: any) => ipcRenderer.invoke('zalo:sendSticker', params),
    sendVoice: (params: any) => ipcRenderer.invoke('zalo:sendVoice', params),
    sendVideo: (params: any) => ipcRenderer.invoke('zalo:sendVideo', params),
    sendLink: (params: any) => ipcRenderer.invoke('zalo:sendLink', params),
    sendCard: (params: any) => ipcRenderer.invoke('zalo:sendCard', params),
    undoMessage: (params: any) => ipcRenderer.invoke('zalo:undoMessage', params),
    deleteMessage: (params: any) => ipcRenderer.invoke('zalo:deleteMessage', params),
    deleteChat: (params: any) => ipcRenderer.invoke('zalo:deleteChat', params),
    addReaction: (params: any) => ipcRenderer.invoke('zalo:addReaction', params),
    forwardMessage: (params: any) => ipcRenderer.invoke('zalo:forwardMessage', params),
    getFriends: (auth: any) => ipcRenderer.invoke('zalo:getFriends', { auth }),
    getGroups: (auth: any) => ipcRenderer.invoke('zalo:getGroups', { auth }),
    getUserInfo: (params: any) => ipcRenderer.invoke('zalo:getUserInfo', params),
    refreshContactsInfo: (params: any) => ipcRenderer.invoke('zalo:refreshContactsInfo', params),
    getContext: (params: any) => ipcRenderer.invoke('zalo:getContext', params),
    findUser: (params: any) => ipcRenderer.invoke('zalo:findUser', params),
    sendFriendRequest: (params: any) => ipcRenderer.invoke('zalo:sendFriendRequest', params),
    acceptFriendRequest: (params: any) => ipcRenderer.invoke('zalo:acceptFriendRequest', params),
    rejectFriendRequest: (params: any) => ipcRenderer.invoke('zalo:rejectFriendRequest', params),
    undoFriendRequest: (params: any) => ipcRenderer.invoke('zalo:undoFriendRequest', params),
    removeFriend: (params: any) => ipcRenderer.invoke('zalo:removeFriend', params),
    getSentFriendRequests: (auth: any) => ipcRenderer.invoke('zalo:getSentFriendRequests', { auth }),
    getFriendRequestStatus: (params: any) => ipcRenderer.invoke('zalo:getFriendRequestStatus', params),
    getFriendRecommendations: (auth: any) => ipcRenderer.invoke('zalo:getFriendRecommendations', { auth }),
    getAliasList: (params: any) => ipcRenderer.invoke('zalo:getAliasList', params),
    blockUser: (params: any) => ipcRenderer.invoke('zalo:blockUser', params),
    unblockUser: (params: any) => ipcRenderer.invoke('zalo:unblockUser', params),
    getRelatedFriendGroup: (params: any) => ipcRenderer.invoke('zalo:getRelatedFriendGroup', params),
    createGroup: (params: any) => ipcRenderer.invoke('zalo:createGroup', params),
    getGroupInfo: (params: any) => ipcRenderer.invoke('zalo:getGroupInfo', params),
    addUserToGroup: (params: any) => ipcRenderer.invoke('zalo:addUserToGroup', params),
    removeUserFromGroup: (params: any) => ipcRenderer.invoke('zalo:removeUserFromGroup', params),
    leaveGroup: (params: any) => ipcRenderer.invoke('zalo:leaveGroup', params),
    changeGroupName: (params: any) => ipcRenderer.invoke('zalo:changeGroupName', params),
    changeGroupAvatar: (params: any) => ipcRenderer.invoke('zalo:changeGroupAvatar', params),
    changeGroupOwner: (params: any) => ipcRenderer.invoke('zalo:changeGroupOwner', params),
    disperseGroup: (params: any) => ipcRenderer.invoke('zalo:disperseGroup', params),
    addGroupDeputy: (params: any) => ipcRenderer.invoke('zalo:addGroupDeputy', params),
    removeGroupDeputy: (params: any) => ipcRenderer.invoke('zalo:removeGroupDeputy', params),
    getGroupMembersInfo: (params: any) => ipcRenderer.invoke('zalo:getGroupMembersInfo', params),
    addGroupBlockedMember: (params: any) => ipcRenderer.invoke('zalo:addGroupBlockedMember', params),
    removeGroupBlockedMember: (params: any) => ipcRenderer.invoke('zalo:removeGroupBlockedMember', params),
    getGroupBlockedMember: (params: any) => ipcRenderer.invoke('zalo:getGroupBlockedMember', params),
    inviteUserToGroups: (params: any) => ipcRenderer.invoke('zalo:inviteUserToGroups', params),
    updateGroupSettings: (params: any) => ipcRenderer.invoke('zalo:updateGroupSettings', params),
    getGroupLinkDetail: (params: any) => ipcRenderer.invoke('zalo:getGroupLinkDetail', params),
    getGroupLinkInfo: (params: any) => ipcRenderer.invoke('zalo:getGroupLinkInfo', params),
    joinGroupLink: (params: any) => ipcRenderer.invoke('zalo:joinGroupLink', params),
    enableGroupLink: (params: any) => ipcRenderer.invoke('zalo:enableGroupLink', params),
    disableGroupLink: (params: any) => ipcRenderer.invoke('zalo:disableGroupLink', params),
    getPendingGroupMembers: (params: any) => ipcRenderer.invoke('zalo:getPendingGroupMembers', params),
    reviewPendingMemberRequest: (params: any) => ipcRenderer.invoke('zalo:reviewPendingMemberRequest', params),
    getMessageHistory: (params: any) => ipcRenderer.invoke('zalo:getMessageHistory', params),
    getGroupChatHistory: (params: any) => ipcRenderer.invoke('zalo:getGroupChatHistory', params),
    getPinConversations: (auth: any) => ipcRenderer.invoke('zalo:getPinConversations', { auth }),
    setPinConversation: (params: any) => ipcRenderer.invoke('zalo:setPinConversation', params),
    setMute: (params: any) => ipcRenderer.invoke('zalo:setMute', params),
    updateArchivedChatList: (params: any) => ipcRenderer.invoke('zalo:updateArchivedChatList', params),
    keepAlive: (auth: any) => ipcRenderer.invoke('zalo:keepAlive', { auth }),
    getLabels: (params: any) => ipcRenderer.invoke('zalo:getLabels', params),
    updateLabels: (params: any) => ipcRenderer.invoke('zalo:updateLabels', params),
    changeFriendAlias: (params: any) => ipcRenderer.invoke('zalo:changeFriendAlias', params),
    getStickers: (params: any) => ipcRenderer.invoke('zalo:getStickers', params),
    getStickersDetail: (params: any) => ipcRenderer.invoke('zalo:getStickersDetail', params),
    getStickerCategoryDetail: (params: any) => ipcRenderer.invoke('zalo:getStickerCategoryDetail', params),
    getGifCategories: (params: any) => ipcRenderer.invoke('zalo:getGifCategories', params),
    getGifs: (params: any) => ipcRenderer.invoke('zalo:getGifs', params),
    sendGif: (params: any) => ipcRenderer.invoke('zalo:sendGif', params),
    addUnreadMark: (params: any) => ipcRenderer.invoke('zalo:addUnreadMark', params),
    removeUnreadMark: (params: any) => ipcRenderer.invoke('zalo:removeUnreadMark', params),
    createPoll: (params: any) => ipcRenderer.invoke('zalo:createPoll', params),
    getPollDetail: (params: any) => ipcRenderer.invoke('zalo:getPollDetail', params),
    lockPoll: (params: any) => ipcRenderer.invoke('zalo:lockPoll', params),
    doVotePoll: (params: any) => ipcRenderer.invoke('zalo:doVotePoll', params),
    addPollOption: (params: any) => ipcRenderer.invoke('zalo:addPollOption', params),
    uploadVideoThumb: (params: any) => ipcRenderer.invoke('zalo:uploadVideoThumb', params),
    uploadVideoFile: (params: any) => ipcRenderer.invoke('zalo:uploadVideoFile', params),
    uploadVoiceFile: (params: any) => ipcRenderer.invoke('zalo:uploadVoiceFile', params),
    getQuickMessageList: (params: any) => ipcRenderer.invoke('zalo:getQuickMessageList', params),
    addQuickMessage: (params: any) => ipcRenderer.invoke('zalo:addQuickMessage', params),
    updateQuickMessage: (params: any) => ipcRenderer.invoke('zalo:updateQuickMessage', params),
    removeQuickMessage: (params: any) => ipcRenderer.invoke('zalo:removeQuickMessage', params),
    createNote: (params: any) => ipcRenderer.invoke('zalo:createNote', params),
    editNote: (params: any) => ipcRenderer.invoke('zalo:editNote', params),
    createReminder: (params: any) => ipcRenderer.invoke('zalo:createReminder', params),
    editReminder: (params: any) => ipcRenderer.invoke('zalo:editReminder', params),
    removeReminder: (params: any) => ipcRenderer.invoke('zalo:removeReminder', params),
    getListReminder: (params: any) => ipcRenderer.invoke('zalo:getListReminder', params),
    getReminder: (params: any) => ipcRenderer.invoke('zalo:getReminder', params),
    resolveReminderTitle: (params: any) => ipcRenderer.invoke('zalo:resolveReminderTitle', params),
    sendSeenEvent: (params: any) => ipcRenderer.invoke('zalo:sendSeenEvent', params),
    sendTyping: (params: any) => ipcRenderer.invoke('zalo:sendTyping', params),
    sendBankCard: (params: any) => ipcRenderer.invoke('zalo:sendBankCard', params),
    getPresence: (params: any) => ipcRenderer.invoke('zalo:getPresence', params),
    getFriendOnlines: (params: any) => ipcRenderer.invoke('zalo:getFriendOnlines', params),
    getAutoDeleteChats: (params: any) => ipcRenderer.invoke('zalo:getAutoDeleteChats', params),
    setAutoDeleteChat: (params: any) => ipcRenderer.invoke('zalo:setAutoDeleteChat', params),
    getAccountSettings: (params: any) => ipcRenderer.invoke('zalo:getAccountSettings', params),
    updateAccountSetting: (params: any) => ipcRenderer.invoke('zalo:updateAccountSetting', params),
    hiddenStatus: (params: any) => ipcRenderer.invoke('zalo:hiddenStatus', params),
    hiddenUnlock: (params: any) => ipcRenderer.invoke('zalo:hiddenUnlock', params),
    setConversationHidden: (params: any) => ipcRenderer.invoke('zalo:setConversationHidden', params),
    hiddenSetPin: (params: any) => ipcRenderer.invoke('zalo:hiddenSetPin', params),
    hiddenResetPin: (params: any) => ipcRenderer.invoke('zalo:hiddenResetPin', params),
    getCatalogs: (params: any) => ipcRenderer.invoke('zalo:getCatalogs', params),
    createCatalog: (params: any) => ipcRenderer.invoke('zalo:createCatalog', params),
    updateCatalog: (params: any) => ipcRenderer.invoke('zalo:updateCatalog', params),
    deleteCatalog: (params: any) => ipcRenderer.invoke('zalo:deleteCatalog', params),
    getCatalogProducts: (params: any) => ipcRenderer.invoke('zalo:getCatalogProducts', params),
    createCatalogProduct: (params: any) => ipcRenderer.invoke('zalo:createCatalogProduct', params),
    updateCatalogProduct: (params: any) => ipcRenderer.invoke('zalo:updateCatalogProduct', params),
    deleteCatalogProducts: (params: any) => ipcRenderer.invoke('zalo:deleteCatalogProducts', params),
    uploadProductPhoto: (params: any) => ipcRenderer.invoke('zalo:uploadProductPhoto', params),
  },

    db: {
    getMessages: (params: any) => ipcRenderer.invoke('db:getMessages', params),
    getMessagesAround: (params: any) => ipcRenderer.invoke('db:getMessagesAround', params),
    getUnreadWindow: (params: any) => ipcRenderer.invoke('db:getUnreadWindow', params),
    getMessagesAfter: (params: any) => ipcRenderer.invoke('db:getMessagesAfter', params),
    getContacts: (zaloId: string) => ipcRenderer.invoke('db:getContacts', { zaloId }),
    getContactById: (params: { zaloId: string; contactId: string }) => ipcRenderer.invoke('db:getContactById', params),
    getContactsFiltered: (params: any) => ipcRenderer.invoke('db:getContactsFiltered', params),
    searchContactsForPicker: (params: any) => ipcRenderer.invoke('db:searchContactsForPicker', params),
    saveAccount: (account: any) => ipcRenderer.invoke('db:saveAccount', account),
    searchContactByPhone: (params: { zaloId: string; phone: string }) => ipcRenderer.invoke('db:searchContactByPhone', params),
    searchMessages: (params: any) => ipcRenderer.invoke('db:searchMessages', params),
    getMediaMessages: (params: any) => ipcRenderer.invoke('db:getMediaMessages', params),
    getFileMessages: (params: any) => ipcRenderer.invoke('db:getFileMessages', params),
    getUnreadCount: (zaloId: string) => ipcRenderer.invoke('db:getUnreadCount', { zaloId }),
    markAsRead: (params: any) => ipcRenderer.invoke('db:markAsRead', params),
    markReadUpTo: (params: any) => ipcRenderer.invoke('db:markReadUpTo', params),
    setMarkedUnread: (params: any) => ipcRenderer.invoke('db:setMarkedUnread', params),
    markConversationsReplied: (params: any) => ipcRenderer.invoke('db:markConversationsReplied', params),
    markMessageRecalled: (params: any) => ipcRenderer.invoke('db:markMessageRecalled', params),
    deleteMessages: (params: any) => ipcRenderer.invoke('db:deleteMessages', params),
    updateContactProfile: (params: any) => ipcRenderer.invoke('db:updateContactProfile', params),
    updateAccountPhone: (params: any) => ipcRenderer.invoke('db:updateAccountPhone', params),
    updateReaction: (params: any) => ipcRenderer.invoke('db:updateReaction', params),
    updateLocalPaths: (params: any) => ipcRenderer.invoke('db:updateLocalPaths', params),
    getMessageById: (params: any) => ipcRenderer.invoke('db:getMessageById', params),
    getMessagesByIds: (params: any) => ipcRenderer.invoke('db:getMessagesByIds', params),
    getStoragePath: () => ipcRenderer.invoke('db:getStoragePath'),
    setStoragePath: (params: any) => ipcRenderer.invoke('db:setStoragePath', params),
    selectStorageFolder: () => ipcRenderer.invoke('db:selectStorageFolder'),
    getFriends: (params: any) => ipcRenderer.invoke('db:getFriends', params),
    saveFriends: (params: any) => ipcRenderer.invoke('db:saveFriends', params),
    isFriend: (params: any) => ipcRenderer.invoke('db:isFriend', params),
    getFriendRequests: (params: any) => ipcRenderer.invoke('db:getFriendRequests', params),
    saveFriendRequests: (params: any) => ipcRenderer.invoke('db:saveFriendRequests', params),
    upsertFriendRequest: (params: any) => ipcRenderer.invoke('db:upsertFriendRequest', params),
    removeFriendRequest: (params: any) => ipcRenderer.invoke('db:removeFriendRequest', params),
    addFriend: (params: any) => ipcRenderer.invoke('db:addFriend', params),
    removeFriend: (params: any) => ipcRenderer.invoke('db:removeFriend', params),
    deleteConversation: (params: any) => ipcRenderer.invoke('db:deleteConversation', params),
    getLinks: (params: any) => ipcRenderer.invoke('db:getLinks', params),
    saveLink: (params: any) => ipcRenderer.invoke('db:saveLink', params),
    getGroupMembers: (params: any) => ipcRenderer.invoke('db:getGroupMembers', params),
    getGroupMembersPage: (params: any) => ipcRenderer.invoke('db:getGroupMembersPage', params),
    getAllGroupMembers: (params: any) => ipcRenderer.invoke('db:getAllGroupMembers', params),
    saveGroupMembers: (params: any) => ipcRenderer.invoke('db:saveGroupMembers', params),
    upsertGroupMember: (params: any) => ipcRenderer.invoke('db:upsertGroupMember', params),
    removeGroupMember: (params: any) => ipcRenderer.invoke('db:removeGroupMember', params),
    saveStickers: (params: any) => ipcRenderer.invoke('db:saveStickers', params),
    getStickerById: (params: any) => ipcRenderer.invoke('db:getStickerById', params),
    getRecentStickers: (params?: any) => ipcRenderer.invoke('db:getRecentStickers', params || {}),
    addRecentSticker: (params: any) => ipcRenderer.invoke('db:addRecentSticker', params),
    markStickerUnsupported: (params: any) => ipcRenderer.invoke('db:markStickerUnsupported', params),
    saveStickerPacks: (params: any) => ipcRenderer.invoke('db:saveStickerPacks', params),
    getStickerPacks: (params?: any) => ipcRenderer.invoke('db:getStickerPacks', params || {}),
    getStickersByPackId: (params: any) => ipcRenderer.invoke('db:getStickersByPackId', params),
    saveKeywordStickers: (params: any) => ipcRenderer.invoke('db:saveKeywordStickers', params),
    getKeywordStickers: (params: any) => ipcRenderer.invoke('db:getKeywordStickers', params),
    getStickersByIds: (params: any) => ipcRenderer.invoke('db:getStickersByIds', params),
    getAllCachedPackSummaries: (params?: any) => ipcRenderer.invoke('db:getAllCachedPackSummaries', params || {}),
    getPinnedMessages: (params: any) => ipcRenderer.invoke('db:getPinnedMessages', params),
    getMessagesByType: (params: any) => ipcRenderer.invoke('db:getMessagesByType', params),
    pinMessage: (params: any) => ipcRenderer.invoke('db:pinMessage', params),
    unpinMessage: (params: any) => ipcRenderer.invoke('db:unpinMessage', params),
    bringPinnedToTop: (params: any) => ipcRenderer.invoke('db:bringPinnedToTop', params),
    getLocalQuickMessages: (params: any) => ipcRenderer.invoke('db:getLocalQuickMessages', params),
    upsertLocalQuickMessage: (params: any) => ipcRenderer.invoke('db:upsertLocalQuickMessage', params),
    deleteLocalQuickMessage: (params: any) => ipcRenderer.invoke('db:deleteLocalQuickMessage', params),
    bulkReplaceLocalQuickMessages: (params: any) => ipcRenderer.invoke('db:bulkReplaceLocalQuickMessages', params),
    getAllLocalQuickMessages: () => ipcRenderer.invoke('db:getAllLocalQuickMessages'),
    cloneLocalQuickMessages: (params: any) => ipcRenderer.invoke('db:cloneLocalQuickMessages', params),
    setLocalQMActive: (params: any) => ipcRenderer.invoke('db:setLocalQMActive', params),
    setLocalQMOrder: (params: any) => ipcRenderer.invoke('db:setLocalQMOrder', params),

    // Local Labels
    getLocalLabels: (params: any) => ipcRenderer.invoke('db:getLocalLabels', params),
    upsertLocalLabel: (params: any) => ipcRenderer.invoke('db:upsertLocalLabel', params),
    deleteLocalLabel: (params: any) => ipcRenderer.invoke('db:deleteLocalLabel', params),
    cloneLocalLabels: (params: any) => ipcRenderer.invoke('db:cloneLocalLabels', params),
    getLocalLabelThreads: (params: any) => ipcRenderer.invoke('db:getLocalLabelThreads', params),
    assignLocalLabelToThread: (params: any) => ipcRenderer.invoke('db:assignLocalLabelToThread', params),
    bulkAssignLocalLabelToThread: (params: any) => ipcRenderer.invoke('db:bulkAssignLocalLabelToThread', params),
    removeLocalLabelFromThread: (params: any) => ipcRenderer.invoke('db:removeLocalLabelFromThread', params),
    getThreadLocalLabels: (params: any) => ipcRenderer.invoke('db:getThreadLocalLabels', params),
    setLocalLabelActive: (params: any) => ipcRenderer.invoke('db:setLocalLabelActive', params),
    setLocalLabelOrder: (params: any) => ipcRenderer.invoke('db:setLocalLabelOrder', params),

    setContactFlags: (params: any) => ipcRenderer.invoke('db:setContactFlags', params),
    getContactsWithFlags: (params: any) => ipcRenderer.invoke('db:getContactsWithFlags', params),
    setContactAlias: (params: any) => ipcRenderer.invoke('db:setContactAlias', params),

    // Message Drafts
    upsertDraft: (params: any) => ipcRenderer.invoke('db:upsertDraft', params),
    deleteDraft: (params: any) => ipcRenderer.invoke('db:deleteDraft', params),
    getDraft: (params: any) => ipcRenderer.invoke('db:getDraft', params),
    getDrafts: (params: any) => ipcRenderer.invoke('db:getDrafts', params),
    deleteOldDrafts: (params?: any) => ipcRenderer.invoke('db:deleteOldDrafts', params || {}),

    // Bank Cards
    getBankCards: (params: any) => ipcRenderer.invoke('db:getBankCards', params),
    upsertBankCard: (params: any) => ipcRenderer.invoke('db:upsertBankCard', params),
    deleteBankCard: (params: any) => ipcRenderer.invoke('db:deleteBankCard', params),

    // Local Pinned Conversations
    getLocalPinnedConversations: (params: any) => ipcRenderer.invoke('db:getLocalPinnedConversations', params),
    setLocalPinnedConversation: (params: any) => ipcRenderer.invoke('db:setLocalPinnedConversation', params),
    // Auto mark as read
    getUnreadConversations: (params: any) => ipcRenderer.invoke('db:getUnreadConversations', params),
    // Starred messages ("Tin đánh dấu")
    getStarredMessageKeys: (params: any) => ipcRenderer.invoke('db:getStarredMessageKeys', params),
    getStarredMessages: (params: any) => ipcRenderer.invoke('db:getStarredMessages', params),
    setMessageStarred: (params: any) => ipcRenderer.invoke('db:setMessageStarred', params),
  },

  // ─── CRM ─────────────────────────────────────────────────────────
  crm: {
    getNotes: (params: any) => ipcRenderer.invoke('crm:getNotes', params),
    saveNote: (params: any) => ipcRenderer.invoke('crm:saveNote', params),
    deleteNote: (params: any) => ipcRenderer.invoke('crm:deleteNote', params),
    saveNoteImage: (params: any) => ipcRenderer.invoke('crm:saveNoteImage', params),
    getContacts: (params: any) => ipcRenderer.invoke('crm:getContacts', params),
    getContactStats: (params: any) => ipcRenderer.invoke('crm:getContactStats', params),
    getCampaigns: (params: any) => ipcRenderer.invoke('crm:getCampaigns', params),
    saveCampaign: (params: any) => ipcRenderer.invoke('crm:saveCampaign', params),
    deleteCampaign: (params: any) => ipcRenderer.invoke('crm:deleteCampaign', params),
    cloneCampaign: (params: any) => ipcRenderer.invoke('crm:cloneCampaign', params),
    updateCampaignStatus: (params: any) => ipcRenderer.invoke('crm:updateCampaignStatus', params),
    addCampaignContacts: (params: any) => ipcRenderer.invoke('crm:addCampaignContacts', params),
    getCampaignContacts: (params: any) => ipcRenderer.invoke('crm:getCampaignContacts', params),
    getCampaignEngagement: (params: any) => ipcRenderer.invoke('crm:getCampaignEngagement', params),
    deleteCampaignContacts: (params: any) => ipcRenderer.invoke('crm:deleteCampaignContacts', params),
    deleteAllCampaignContacts: (params: any) => ipcRenderer.invoke('crm:deleteAllCampaignContacts', params),
    getSendLog: (params: any) => ipcRenderer.invoke('crm:getSendLog', params),
    getQueueStatus: (params: any) => ipcRenderer.invoke('crm:getQueueStatus', params),
    getCampaignStats: (params: any) => ipcRenderer.invoke('crm:getCampaignStats', params),
    getActivityStats: (params: any) => ipcRenderer.invoke('crm:getActivityStats', params),
  },

  // ─── Analytics / Reporting ──────────────────────────────────────────
  analytics: {
    dashboardOverview:   (params: any) => ipcRenderer.invoke('analytics:dashboardOverview', params),
    messageVolume:       (params: any) => ipcRenderer.invoke('analytics:messageVolume', params),
    peakHours:           (params: any) => ipcRenderer.invoke('analytics:peakHours', params),
    contactGrowth:       (params: any) => ipcRenderer.invoke('analytics:contactGrowth', params),
    contactSegmentation: (params: any) => ipcRenderer.invoke('analytics:contactSegmentation', params),
    campaignComparison:  (params: any) => ipcRenderer.invoke('analytics:campaignComparison', params),
    outreach:            (params: any) => ipcRenderer.invoke('analytics:outreach', params),
    friendRequests:      (params: any) => ipcRenderer.invoke('analytics:friendRequests', params),
    workflowAnalytics:   (params: any) => ipcRenderer.invoke('analytics:workflowAnalytics', params),
    aiAnalytics:         (params: any) => ipcRenderer.invoke('analytics:aiAnalytics', params),
    responseTime:        (params: any) => ipcRenderer.invoke('analytics:responseTime', params),
    labelUsage:          (params: any) => ipcRenderer.invoke('analytics:labelUsage', params),
  },

  // ─── File ────────────────────────────────────────────────────────
  file: {
    openDialog: (options: any) => ipcRenderer.invoke('file:openDialog', options),
    /**
     * Path on disk of a File the page got from <input type="file"> or a drop; '' when it has none. Electron no longer
     * has File.path: webUtils works only here, in the preload.
     */
    pathForFile: (file: File): string => {
      try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
    },
    saveImage: (params: any) => ipcRenderer.invoke('file:saveImage', params),
    getAppDataPath: () => ipcRenderer.invoke('file:getAppDataPath'),
    openPath: (filePath: string) => ipcRenderer.invoke('file:openPath', filePath),
    showItemInFolder: (filePath: string) => ipcRenderer.invoke('file:showItemInFolder', filePath),
    saveAs: (params: any) => ipcRenderer.invoke('file:saveAs', params),
    saveTempBlob: (params: any) => ipcRenderer.invoke('file:saveTempBlob', params),
    getVideoMeta: (params: any) => ipcRenderer.invoke('file:getVideoMeta', params),
    readImageAsBase64: (params: { localPath?: string; remoteUrl?: string }) => ipcRenderer.invoke('file:readImageAsBase64', params),
    repairImage: (params: any) => ipcRenderer.invoke('file:repairImage', params),
    ensureMessageImage: (params: { zaloId: string; msgId: string; threadId?: string; force?: boolean }) => ipcRenderer.invoke('file:ensureMessageImage', params),
    checkMediaExpired: (params: { zaloId: string; msgId: string; urls: string[]; force?: boolean }) => ipcRenderer.invoke('file:checkMediaExpired', params),
    downloadMessageMedia: (params: { zaloId: string; msgId: string; threadId?: string; kind: 'image' | 'gif' | 'file' | 'voice' | 'video' }) => ipcRenderer.invoke('file:downloadMessageMedia', params),
    ensureFaststart: (params: { filePath: string }) => ipcRenderer.invoke('file:ensureFaststart', params),
    validateLocalImages: (items: any) => ipcRenderer.invoke('file:validateLocalImages', items),
    captureScreenshot: () => ipcRenderer.invoke('file:captureScreenshot'),
    resolveMediaUrl: (bossUrl: string, mediaType?: string) => ipcRenderer.invoke('media:resolveUrl', { bossUrl, mediaType }),
    hasMediaCache: (bossUrl: string) => ipcRenderer.invoke('media:hasCache', { bossUrl }),
    preloadMediaBatch: (urls: string[]) => ipcRenderer.invoke('media:preloadBatch', { urls }),
    ensureMediaLocal: (bossUrl: string, mediaType?: string) => ipcRenderer.invoke('file:employeeEnsureMediaLocal', { bossUrl, mediaType }),
  },


  // ─── Workflow Engine ─────────────────────────────────────────────
    workflow: {
      list: () => ipcRenderer.invoke('workflow:list'),
      get: (id: string) => ipcRenderer.invoke('workflow:get', { id }),
      save: (workflow: any) => ipcRenderer.invoke('workflow:save', { workflow }),
      delete: (id: string) => ipcRenderer.invoke('workflow:delete', { id }),
      toggle: (id: string, enabled: boolean) => ipcRenderer.invoke('workflow:toggle', { id, enabled }),
      runManual: (id: string, triggerData?: any) => ipcRenderer.invoke('workflow:runManual', { id, triggerData }),
      simulate: (id: string, triggerData?: any, triggeredBy?: string) => ipcRenderer.invoke('workflow:simulate', { id, triggerData, triggeredBy }),
      getLogs: (id: string, limit?: number) => ipcRenderer.invoke('workflow:getLogs', { id, limit }),
      deleteLogs: (id: string) => ipcRenderer.invoke('workflow:deleteLogs', { id }),
      clone: (id: string, targetZaloId: string) => ipcRenderer.invoke('workflow:clone', { id, targetZaloId }),
      cloneAll: (sourceZaloId: string, targetZaloId: string) => ipcRenderer.invoke('workflow:cloneAll', { sourceZaloId, targetZaloId }),
      getWebhookUrl: (id: string) => ipcRenderer.invoke('workflow:getWebhookUrl', { id }),
      regenerateWebhookToken: (id: string) => ipcRenderer.invoke('workflow:regenerateWebhookToken', { id }),
      startTunnel: () => ipcRenderer.invoke('workflow:startTunnel'),
      stopTunnel: () => ipcRenderer.invoke('workflow:stopTunnel'),
      getTunnelStatus: () => ipcRenderer.invoke('workflow:getTunnelStatus'),
      getPortConfig: () => ipcRenderer.invoke('workflow:getPortConfig'),
      setPortConfig: (key: string, port: number) => ipcRenderer.invoke('workflow:setPortConfig', { key, port }),
  },

  // ─── App-level (badge, open thread) ─────────────────────────────
  app: {
    setBadge: (count: number) => ipcRenderer.send('app:setBadge', count),
    rendererReady: () => ipcRenderer.send('app:rendererReady'),
    uiSettled: () => ipcRenderer.send('app:uiSettled'),
    openThread: (params: { zaloId: string; threadId: string; threadType: number }) =>
      ipcRenderer.send('app:openThread', params),
    sendBadgeImage: (params: { dataUrl: string; count: number }) =>
      ipcRenderer.send('app:badgeImage', params),
    flashFrame: (active: boolean) => ipcRenderer.send('app:flashFrame', { active }),
    /** Windows: the app runs with administrator rights (dragging from File Explorer is blocked) */
    isElevated: (): Promise<boolean> => ipcRenderer.invoke('app:isElevated'),
    /** Open Deplao automatically when the machine starts (saved per machine) */
    getAutoLaunch: () => ipcRenderer.invoke('app:getAutoLaunch'),
    setAutoLaunch: (patch: { enabled?: boolean; hidden?: boolean }) => ipcRenderer.invoke('app:setAutoLaunch', patch),
  },

  // ─── UI language (main: electron/ipc/i18n/i18nIpc.ts) ───────────
  i18n: { getLanguages: () => ipcRenderer.invoke('i18n:getLanguages'), setLanguage: (lang: string) => ipcRenderer.invoke('i18n:setLanguage', { lang }) },

  // ─── Chat settings kept in main (electron/ipc/chat/chatIpc.ts) ───
  chat: {
    getPrefs: () => ipcRenderer.invoke('chat:getPrefs'),
    setPrefs: (patch: any) => ipcRenderer.invoke('chat:setPrefs', patch),
    pickWallpaper: () => ipcRenderer.invoke('chat:pickWallpaper'),
    clearWallpaper: () => ipcRenderer.invoke('chat:clearWallpaper'),
    translate: (params: { text: string; to: string; manual?: boolean }) => ipcRenderer.invoke('chat:translate', params),
  },

  // ─── Auto-update ─────────────────────────────────────────────────
  update: {
    check:         () => ipcRenderer.send('update:check'),
    download:      () => ipcRenderer.send('update:download'),
    install:       () => ipcRenderer.send('update:install'),
    rendererReady: () => ipcRenderer.send('update:renderer-ready'),
  },

  // ─── Log (Logger) ─────────────────────────────────────────────────
  logs: {
    getBuffer: () => ipcRenderer.invoke('log:getBuffer'),
    clear:     () => ipcRenderer.invoke('log:clear'),
    // Renderer → Log (main Logger, prefix [renderer]). Fire-and-forget; main masks secrets itself + limits the rate.
    append:    (level: string, msg: string) => ipcRenderer.send('log:append', { level, msg }),
  },

  // ─── Integration Hub ──────────────────────────────────────────────
  integration: {
    list:            () => ipcRenderer.invoke('integration:list'),
    get:             (id: string) => ipcRenderer.invoke('integration:get', { id }),
    save:            (integration: any) => ipcRenderer.invoke('integration:save', { integration }),
    delete:          (id: string) => ipcRenderer.invoke('integration:delete', { id }),
    toggle:          (id: string, enabled: boolean) => ipcRenderer.invoke('integration:toggle', { id, enabled }),
    test:            (id: string) => ipcRenderer.invoke('integration:test', { id }),
    execute:         (id: string, action: string, params?: any) => ipcRenderer.invoke('integration:execute', { id, action, params }),
    executeByType:   (type: string, action: string, params?: any) => ipcRenderer.invoke('integration:executeByType', { type, action, params }),
    getWebhookPort:  () => ipcRenderer.invoke('integration:getWebhookPort'),
    // Automatic webhook registration (KiotViet / Sapo) - runs on Boss
    listWebhooks:    (id: string) => ipcRenderer.invoke('integration:listWebhooks', { id }),
    registerWebhooks:(id: string, events: string[]) => ipcRenderer.invoke('integration:registerWebhooks', { id, events }),
    removeWebhook:   (id: string, webhookId: string) => ipcRenderer.invoke('integration:removeWebhook', { id, webhookId }),
  },

  // ─── Ship Nhanh connection ───────────────────────────────────────────────
  nhanhship: {
    getState:      () => ipcRenderer.invoke('nhanhship:getState'),
    connectStart:  () => ipcRenderer.invoke('nhanhship:connectStart'),
    connectReopen: () => ipcRenderer.invoke('nhanhship:connectReopen'),
    connectCancel: () => ipcRenderer.invoke('nhanhship:connectCancel'),
    disconnect:    () => ipcRenderer.invoke('nhanhship:disconnect'),
    refresh:       () => ipcRenderer.invoke('nhanhship:refresh'),
  },

  // ─── Maps (in-app Google Maps picker, map link resolution) ──────────
  maps: {
    pickLocation: (opts: any) => ipcRenderer.invoke('maps:pickLocation', opts),
    resolveLink:  (url: string) => ipcRenderer.invoke('maps:resolveLink', { url }),
  },

  // ─── AI Assistants ────────────────────────────────────────────────
  ai: {
    listAssistants:  () => ipcRenderer.invoke('ai:listAssistants'),
    getAssistant:    (id: string) => ipcRenderer.invoke('ai:getAssistant', { id }),
    getDefault:      () => ipcRenderer.invoke('ai:getDefault'),
    saveAssistant:   (assistant: any) => ipcRenderer.invoke('ai:saveAssistant', { assistant }),
    deleteAssistant: (id: string) => ipcRenderer.invoke('ai:deleteAssistant', { id }),
    testAssistant:   (id: string) => ipcRenderer.invoke('ai:testAssistant', { id }),
    // Providers offered by installed apps (plugins) to assistants with platform = 'plugin'; `ref` = plugin://<pluginId>/<providerId>
    pluginProviders: () => ipcRenderer.invoke('ai:pluginProviders'),
    pluginStatus:    (ref: string) => ipcRenderer.invoke('ai:pluginStatus', { ref }),
    pluginModels:    (ref: string) => ipcRenderer.invoke('ai:pluginModels', { ref }),
    getFiles:        (assistantId: string) => ipcRenderer.invoke('ai:getFiles', { assistantId }),
    uploadFile:      (assistantId: string, filePath: string) => ipcRenderer.invoke('ai:uploadFile', { assistantId, filePath }),
    removeFile:      (fileId: number) => ipcRenderer.invoke('ai:removeFile', { fileId }),
    suggest:         (assistantId: string, chatHistory: any[], count?: number) => ipcRenderer.invoke('ai:suggest', { assistantId, chatHistory, count }),
    chat:            (assistantId: string, messages: any[], structured?: boolean, maxTokens?: number) => ipcRenderer.invoke('ai:chat', { assistantId, messages, structured, maxTokens }),
    chatRaw:         (params: { assistantId: string; messages: any[]; maxTokens?: number; temperature?: number }) => ipcRenderer.invoke('ai:chat', { ...params, rawSystem: true }),
    getAccountAssistant:  (zaloId: string, role: string) => ipcRenderer.invoke('ai:getAccountAssistant', { zaloId, role }),
    setAccountAssistant:  (zaloId: string, role: string, assistantId: string | null) => ipcRenderer.invoke('ai:setAccountAssistant', { zaloId, role, assistantId }),
    getAccountAssistants: (zaloId: string) => ipcRenderer.invoke('ai:getAccountAssistants', { zaloId }),
    getUsageLogs:  (opts?: any) => ipcRenderer.invoke('ai:getUsageLogs', opts || {}),
    getUsageStats: (opts?: any) => ipcRenderer.invoke('ai:getUsageStats', opts || {}),
    getMessageTranscript: (params: { zaloId: string; msgId: string }) => ipcRenderer.invoke('ai:getMessageTranscript', params),
    transcribeMessage: (params: { zaloId: string; threadId: string; msgId: string; force?: boolean }) => ipcRenderer.invoke('ai:transcribeMessage', params),
    // AI Conversations
    getOrCreateConversation: (params: any) => ipcRenderer.invoke('ai:getOrCreateConversation', params),
    getConversationMessages: (params: any) => ipcRenderer.invoke('ai:getConversationMessages', params),
    addConversationMessage:  (params: any) => ipcRenderer.invoke('ai:addConversationMessage', params),
    getConversations:        (params: any) => ipcRenderer.invoke('ai:getConversations', params),
    deleteConversation:      (params: any) => ipcRenderer.invoke('ai:deleteConversation', params),
  },

  // ─── Tunnel ───────────────────────────────────────────────────────
  tunnel: {
    start:  () => ipcRenderer.invoke('tunnel:start'),
    stop:   () => ipcRenderer.invoke('tunnel:stop'),
    status: () => ipcRenderer.invoke('tunnel:status'),
    getAll: () => ipcRenderer.invoke('tunnel:getAll'),
  },

  // ─── Employee Management ───────────────────────────────────────────
  employee: {
    list:               () => ipcRenderer.invoke('employee:list'),
    getById:            (employeeId: string) => ipcRenderer.invoke('employee:getById', { employeeId }),
    create:             (params: any) => ipcRenderer.invoke('employee:create', params),
    update:             (employeeId: string, updates: any) => ipcRenderer.invoke('employee:update', { employeeId, updates }),
    delete:             (employeeId: string) => ipcRenderer.invoke('employee:delete', { employeeId }),
    logoutAll:          () => ipcRenderer.invoke('employee:logoutAll'),
    setPermissions:     (employeeId: string, permissions: any[]) => ipcRenderer.invoke('employee:setPermissions', { employeeId, permissions }),
    getPermissions:     (employeeId: string) => ipcRenderer.invoke('employee:getPermissions', { employeeId }),
    assignAccounts:     (employeeId: string, zaloIds: string[]) => ipcRenderer.invoke('employee:assignAccounts', { employeeId, zaloIds }),
    getAssignedAccounts:(employeeId: string) => ipcRenderer.invoke('employee:getAssignedAccounts', { employeeId }),
    getStats:           (employeeId: string, sinceTs?: number, untilTs?: number) => ipcRenderer.invoke('employee:getStats', { employeeId, sinceTs, untilTs }),
    getSessions:        (employeeId: string, limit?: number) => ipcRenderer.invoke('employee:getSessions', { employeeId, limit }),
    login:              (username: string, password: string) => ipcRenderer.invoke('employee:login', { username, password }),
    validateToken:      (token: string) => ipcRenderer.invoke('employee:validateToken', { token }),
    setMode:            (mode: string) => ipcRenderer.invoke('employee:setMode', { mode }),
    getMode:            () => ipcRenderer.invoke('employee:getMode'),
    getConnectionStatus:() => ipcRenderer.invoke('employee:getConnectionStatus'),
    proxyAction:        (channel: string, params: any) => ipcRenderer.invoke('employee:proxyAction', { channel, params }),
    // Groups
    listGroups:         () => ipcRenderer.invoke('employee:listGroups'),
    createGroup:        (name: string, color?: string) => ipcRenderer.invoke('employee:createGroup', { name, color }),
    updateGroup:        (groupId: string, updates: any) => ipcRenderer.invoke('employee:updateGroup', { groupId, updates }),
    deleteGroup:        (groupId: string) => ipcRenderer.invoke('employee:deleteGroup', { groupId }),
    // Analytics (zaloIds: only activity on these accounts; omitted = every account)
    analyticsComparison:     (sinceTs: number, untilTs: number, zaloIds?: string[]) => ipcRenderer.invoke('employee:analytics:comparison', { sinceTs, untilTs, zaloIds }),
    analyticsMessageTimeline:(sinceTs: number, untilTs: number, zaloIds?: string[]) => ipcRenderer.invoke('employee:analytics:messageTimeline', { sinceTs, untilTs, zaloIds }),
    analyticsOnlineTimeline: (sinceTs: number, untilTs: number) => ipcRenderer.invoke('employee:analytics:onlineTimeline', { sinceTs, untilTs }),
    analyticsResponseDist:   (sinceTs: number, untilTs: number, zaloIds?: string[]) => ipcRenderer.invoke('employee:analytics:responseDistribution', { sinceTs, untilTs, zaloIds }),
    analyticsHourlyActivity: (sinceTs: number, untilTs: number, zaloIds?: string[]) => ipcRenderer.invoke('employee:analytics:hourlyActivity', { sinceTs, untilTs, zaloIds }),
  },

  // ─── Workspace Management ────────────────────────────────────────
  workspace: {
    list:                 () => ipcRenderer.invoke('workspace:list'),
    getActive:            () => ipcRenderer.invoke('workspace:getActive'),
    create:               (params: any) => ipcRenderer.invoke('workspace:create', params),
    update:               (id: string, updates: any) => ipcRenderer.invoke('workspace:update', { id, updates }),
    delete:               (id: string) => ipcRenderer.invoke('workspace:delete', { id }),
    switch:               (id: string) => ipcRenderer.invoke('workspace:switch', { id }),
    isMulti:              () => ipcRenderer.invoke('workspace:isMulti'),
    getDbPath:            (id: string) => ipcRenderer.invoke('workspace:getDbPath', { id }),
    connectRemote:        (id: string, bossUrl: string, token: string) =>
                            ipcRenderer.invoke('workspace:connectRemote', { id, bossUrl, token }),
    disconnectRemote:     (id: string) => ipcRenderer.invoke('workspace:disconnectRemote', { id }),
    getConnectionStatus:  (id: string) => ipcRenderer.invoke('workspace:getConnectionStatus', { id }),
    getAllStatuses:        () => ipcRenderer.invoke('workspace:getAllStatuses'),
    loginRemote:          (bossUrl: string, username: string, password: string) =>
                            ipcRenderer.invoke('workspace:loginRemote', { bossUrl, username, password }),
    // Saved employee password: main keeps it (safeStorage encryption), the renderer only knows whether one exists
    rememberPassword:     (id: string, password: string) => ipcRenderer.invoke('workspace:rememberPassword', { id, password }),
    hasSavedPassword:     (id: string) => ipcRenderer.invoke('workspace:hasSavedPassword', { id }),
    loginRemoteSaved:     (id: string, bossUrl: string, username: string) =>
                            ipcRenderer.invoke('workspace:loginRemoteSaved', { id, bossUrl, username }),
    forgetPassword:       (id: string) => ipcRenderer.invoke('workspace:forgetPassword', { id }),
    networkOnline:        () => ipcRenderer.invoke('workspace:networkOnline'),
    refreshSnapshot:      (id: string, reason?: string) => ipcRenderer.invoke('workspace:refreshSnapshot', { id, reason }),
  },

  // ─── Relay Server (Boss) ──────────────────────────────────────────
  relay: {
    startServer:         (port?: number) => ipcRenderer.invoke('relay:startServer', { port }),
    stopServer:          () => ipcRenderer.invoke('relay:stopServer'),
    getServerStatus:     () => ipcRenderer.invoke('relay:getServerStatus'),
    kickEmployee:        (employeeId: string) => ipcRenderer.invoke('relay:kickEmployee', { employeeId }),
    startTunnel:         () => ipcRenderer.invoke('relay:startTunnel'),
    stopTunnel:          () => ipcRenderer.invoke('relay:stopTunnel'),
    restartTunnel:       () => ipcRenderer.invoke('relay:restartTunnel'),
    getTunnelStatus:     () => ipcRenderer.invoke('relay:getTunnelStatus'),
    getTunnelConfig:     () => ipcRenderer.invoke('relay:getTunnelConfig'),
    setTunnelConfig:     (cfg: { provider?: string; authtoken?: string; domain?: string; cfToken?: string; cfPublicUrl?: string; autoStart?: boolean }) => ipcRenderer.invoke('relay:setTunnelConfig', cfg),
    probeBossAddress:    (params: { url?: string; workspaceId?: string }) => ipcRenderer.invoke('relay:probeBossAddress', params || {}),
  },

  // ─── Public API & Plugins (Tools → Apps, API & Webhook) ───────────────
  api: {
    status:            () => ipcRenderer.invoke('api:status'),
    startServer:       (port?: number) => ipcRenderer.invoke('api:server:start', { port }),
    stopServer:        () => ipcRenderer.invoke('api:server:stop'),
    setSetting:        (key: string, value: string) => ipcRenderer.invoke('api:settings:set', { key, value }),
    listKeys:          (includeRevoked?: boolean) => ipcRenderer.invoke('api:keys:list', { includeRevoked }),
    createKey:         (input: any) => ipcRenderer.invoke('api:keys:create', input),
    updateKey:         (id: string, patch: any) => ipcRenderer.invoke('api:keys:update', { id, patch }),
    revokeKey:         (id: string) => ipcRenderer.invoke('api:keys:revoke', { id }),
    revokeAllKeys:     () => ipcRenderer.invoke('api:keys:revokeAll'),
    purgeKey:          (id: string) => ipcRenderer.invoke('api:keys:purge', { id }),
    keyUsage:          (id: string, hours?: number) => ipcRenderer.invoke('api:keys:usage', { id, hours }),
    listLogs:          (limit?: number, principalId?: string) => ipcRenderer.invoke('api:logs:list', { limit, principalId }),
    openDocs:          (hash?: string) => ipcRenderer.invoke('api:docs:open', hash ? { hash } : undefined),
    listWebhooks:      () => ipcRenderer.invoke('api:webhooks:list'),
    createWebhook:     (input: any) => ipcRenderer.invoke('api:webhooks:create', input),
    updateWebhook:     (id: string, patch: any) => ipcRenderer.invoke('api:webhooks:update', { id, patch }),
    deleteWebhook:     (id: string) => ipcRenderer.invoke('api:webhooks:delete', { id }),
    testWebhook:       (id: string) => ipcRenderer.invoke('api:webhooks:test', { id }),
    webhookDeliveries: (id: string, status?: string, limit?: number) => ipcRenderer.invoke('api:webhooks:deliveries', { id, status, limit }),
    retryDelivery:     (deliveryId: string) => ipcRenderer.invoke('api:webhooks:retry', { deliveryId }),
    eventTypes:        () => ipcRenderer.invoke('api:events:types'),
  },
  // ─── AI agents (MCP) (Tools → Kết nối AI Agent): see src/shared/mcp/types.ts ─────────────
  mcp: {
    status:               () => ipcRenderer.invoke(MCP_CH.status),
    setEnabled:           (enabled: boolean) => ipcRenderer.invoke(MCP_CH.setEnabled, { enabled }),
    setSetting:           (key: string, value: string) => ipcRenderer.invoke(MCP_CH.setSetting, { key, value }),
    connectionsList:      (includeRevoked?: boolean) => ipcRenderer.invoke(MCP_CH.connectionsList, { includeRevoked }),
    connectionsCreate:    (input: any) => ipcRenderer.invoke(MCP_CH.connectionsCreate, input),
    connectionsUpdate:    (id: string, patch: any) => ipcRenderer.invoke(MCP_CH.connectionsUpdate, { id, patch }),
    connectionsRevoke:    (id: string) => ipcRenderer.invoke(MCP_CH.connectionsRevoke, { id }),
    connectionsRotate:    (id: string) => ipcRenderer.invoke(MCP_CH.connectionsRotate, { id }),
    connectionsRevokeAll: () => ipcRenderer.invoke(MCP_CH.connectionsRevokeAll),
    logsList:             (query?: { connectionId?: string; limit?: number; sinceMs?: number; sent?: boolean }) => ipcRenderer.invoke(MCP_CH.logsList, query || {}),
    clientsList:          () => ipcRenderer.invoke(MCP_CH.clientsList),
    clientsSaveMcpb:      () => ipcRenderer.invoke(MCP_CH.clientsSaveMcpb),
    clientsOpenLink:      (agentId: string, link: string) => ipcRenderer.invoke(MCP_CH.clientsOpenLink, { agentId, link }),
    clientsConfigure:     (agentId: string, token: string) => ipcRenderer.invoke(MCP_CH.clientsConfigure, { agentId, token }),
    clientsUnconfigure:   (agentId: string) => ipcRenderer.invoke(MCP_CH.clientsUnconfigure, { agentId }),
    approvalsList:        () => ipcRenderer.invoke(MCP_CH.approvalsList),
    approvalsDecide:      (decision: any) => ipcRenderer.invoke(MCP_CH.approvalsDecide, decision),
    /** Push events (MCP_EVENTS). Returns the unsubscribe function. */
    on: (channel: string, callback: (payload: any) => void): (() => void) => {
      if (!MCP_EVENT_CHANNELS.includes(channel)) return () => {};
      const subscription = (_event: any, payload: any) => callback(payload);
      ipcRenderer.on(channel, subscription);
      return () => { ipcRenderer.removeListener(channel, subscription); };
    },
  },
  // ─── Plugin ───────────────────────────────────────────────────────
  plugins: {
    list:              () => ipcRenderer.invoke('plugins:list'),
    contributions:     () => ipcRenderer.invoke('plugins:contributions'),
    pickZip:           () => ipcRenderer.invoke('plugins:pickZip'),
    inspectZip:        (path: string) => ipcRenderer.invoke('plugins:inspectZip', { path }),
    pickDevFolder:     () => ipcRenderer.invoke('plugins:pickDevFolder'),
    storeList:         (refresh?: boolean) => ipcRenderer.invoke('plugins:storeList', { refresh }),
    storeInstall:      (id: string) => ipcRenderer.invoke('plugins:storeInstall', { id }),
    storeInstallRepo:  (repo: string) => ipcRenderer.invoke('plugins:storeInstallRepo', { repo }),
    confirmInstall:    (token: string, accountIds?: string[] | null) => ipcRenderer.invoke('plugins:confirmInstall', { token, accountIds }),
    cancelInstall:     (token: string) => ipcRenderer.invoke('plugins:cancelInstall', { token }),
    enable:            (id: string) => ipcRenderer.invoke('plugins:enable', { id }),
    disable:           (id: string) => ipcRenderer.invoke('plugins:disable', { id }),
    reload:            (id: string) => ipcRenderer.invoke('plugins:reload', { id }),
    uninstall:         (id: string, deleteData?: boolean) => ipcRenderer.invoke('plugins:uninstall', { id, deleteData }),
    getSettings:       (id: string) => ipcRenderer.invoke('plugins:getSettings', { id }),
    setSettings:       (id: string, values: Record<string, any>) => ipcRenderer.invoke('plugins:setSettings', { id, values }),
    logs:              (id: string, limit?: number) => ipcRenderer.invoke('plugins:logs', { id, limit }),
    openFolder:        (id: string, kind?: 'code' | 'data') => ipcRenderer.invoke('plugins:openFolder', { id, kind }),
    nodeTypes:         () => ipcRenderer.invoke('plugins:nodeTypes'),
    invoke:            (pluginId: string, method: string, params?: any) => ipcRenderer.invoke('plugins:invoke', { pluginId, method, params }),
    subscribeEvents:   (pluginId: string, types: string[]) => ipcRenderer.invoke('plugins:events:subscribe', { pluginId, types }),
    unsubscribeEvents: (pluginId?: string) => ipcRenderer.invoke('plugins:events:unsubscribe', { pluginId }),
    command:           (pluginId: string, buttonId: string, context?: any) => ipcRenderer.invoke('plugins:command', { pluginId, buttonId, context }),
  },
  // ─── Cloudflare (Internet & Cloud) ──────────────────────────────
  cloudflare: cloudflareBridge,

  // ─── Facebook ─────────────────────────────────────────────────────
  fb: {
    startMessengerLiteLogin: (params: { proxyId?: number | null }) => ipcRenderer.invoke('fb:startMessengerLiteLogin', params),
    submitMessengerLiteLogin: (params: { sessionId: string; input: Record<string, string>; proxyId?: number | null }) => ipcRenderer.invoke('fb:submitMessengerLiteLogin', params),
    waitMessengerLiteLogin: (params: { sessionId: string }) => ipcRenderer.invoke('fb:waitMessengerLiteLogin', params),
    backMessengerLiteLogin: (params: { sessionId: string }) => ipcRenderer.invoke('fb:backMessengerLiteLogin', params),
    runMessengerLiteWebStep: (params: { sessionId: string }) => ipcRenderer.invoke('fb:runMessengerLiteWebStep', params),
    cancelMessengerLiteLogin: (params: { sessionId: string }) => ipcRenderer.invoke('fb:cancelMessengerLiteLogin', params),
    removeAccount:       (params: { accountId: string }) => ipcRenderer.invoke('fb:removeAccount', params),
    refreshProfile:      (params: { accountId: string }) => ipcRenderer.invoke('fb:refreshProfile', params),
    getAccounts:         () => ipcRenderer.invoke('fb:getAccounts'),
    connect:             (params: { accountId: string }) => ipcRenderer.invoke('fb:connect', params),
    disconnect:          (params: { accountId: string }) => ipcRenderer.invoke('fb:disconnect', params),
    checkHealth:         (params: { accountId: string }) => ipcRenderer.invoke('fb:checkHealth', params),
    sendMessage:         (params: any) => ipcRenderer.invoke('fb:sendMessage', params),
    sendAttachment:      (params: any) => ipcRenderer.invoke('fb:sendAttachment', params),
    sendAttachments:     (params: any) => ipcRenderer.invoke('fb:sendAttachments', params),
    unsendMessage:       (params: any) => ipcRenderer.invoke('fb:unsendMessage', params),
    addReaction:         (params: any) => ipcRenderer.invoke('fb:addReaction', params),
    getThreads:          (params: any) => ipcRenderer.invoke('fb:getThreads', params),
    getMessages:         (params: any) => ipcRenderer.invoke('fb:getMessages', params),
    markAsRead:          (params: any) => ipcRenderer.invoke('fb:markAsRead', params),
    changeThreadName:    (params: any) => ipcRenderer.invoke('fb:changeThreadName', params),
    changeThreadEmoji:   (params: any) => ipcRenderer.invoke('fb:changeThreadEmoji', params),
    changeNickname:      (params: any) => ipcRenderer.invoke('fb:changeNickname', params),
    fetchThreadMessages:   (params: any) => ipcRenderer.invoke('fb:fetchThreadMessages', params),
    fetchOlderMessages:    (params: any) => ipcRenderer.invoke('fb:fetchOlderMessages', params),
    startHistorySync:      (params: any) => ipcRenderer.invoke('fb:startHistorySync', params),
    cancelHistorySync:     (params: any) => ipcRenderer.invoke('fb:cancelHistorySync', params),
    getHistorySyncStatus:  (params: any) => ipcRenderer.invoke('fb:getHistorySyncStatus', params),
    refreshContactAvatar:  (params: any) => ipcRenderer.invoke('fb:refreshContactAvatar', params),
    refreshAccountAvatar:  (params: { accountId: string; force?: boolean }) => ipcRenderer.invoke('fb:refreshAccountAvatar', params),
    sendTyping:            (params: any) => ipcRenderer.invoke('fb:sendTyping', params),
    setViewingChat:        (params: any) => ipcRenderer.invoke('fb:setViewingChat', params),
    blockUser:             (params: any) => ipcRenderer.invoke('fb:blockUser', params),
    unblockUser:           (params: any) => ipcRenderer.invoke('fb:unblockUser', params),
    forwardMessage:        (params: any) => ipcRenderer.invoke('fb:forwardMessage', params),
    editMessage:           (params: any) => ipcRenderer.invoke('fb:editMessage', params),
    createPoll:            (params: any) => ipcRenderer.invoke('fb:createPoll', params),
    votePoll:              (params: any) => ipcRenderer.invoke('fb:votePoll', params),
    pinMessage:            (params: any) => ipcRenderer.invoke('fb:pinMessage', params),
    unpinMessage:          (params: any) => ipcRenderer.invoke('fb:unpinMessage', params),
    sendE2EEMessage:       (params: any) => ipcRenderer.invoke('fb:sendE2EEMessage', params),
    getE2EEStatus:         (params: any) => ipcRenderer.invoke('fb:getE2EEStatus', params),
    toggleE2EE:            (params: any) => ipcRenderer.invoke('fb:toggleE2EE', params),
    sendSeen:              (params: any) => ipcRenderer.invoke('fb:sendSeen', params),
    changeThreadTheme:     (params: any) => ipcRenderer.invoke('fb:changeThreadTheme', params),
    createNote:            (params: any) => ipcRenderer.invoke('fb:createNote', params),
    addGroupAdmin:         (params: any) => ipcRenderer.invoke('fb:addGroupAdmin', params),
    createGroup:           (params: any) => ipcRenderer.invoke('fb:createGroup', params),
    removeGroupAdmin:      (params: any) => ipcRenderer.invoke('fb:removeGroupAdmin', params),
    changeApprovalMode:    (params: any) => ipcRenderer.invoke('fb:changeApprovalMode', params),
    approvePendingMember:  (params: any) => ipcRenderer.invoke('fb:approvePendingMember', params),
    getGroupLink:          (params: any) => ipcRenderer.invoke('fb:getGroupLink', params),
    setGroupLink:          (params: any) => ipcRenderer.invoke('fb:setGroupLink', params),
    searchPeople:          (params: any) => ipcRenderer.invoke('fb:searchPeople', params),
    startChat:             (params: any) => ipcRenderer.invoke('fb:startChat', params),
    setThreadMute:         (params: any) => ipcRenderer.invoke('fb:setThreadMute', params),
    deleteThread:          (params: any) => ipcRenderer.invoke('fb:deleteThread', params),
    acceptMessageRequest:  (params: any) => ipcRenderer.invoke('fb:acceptMessageRequest', params),
    deleteMessageForMe:    (params: any) => ipcRenderer.invoke('fb:deleteMessageForMe', params),
    addGroupMembers:       (params: any) => ipcRenderer.invoke('fb:addGroupMembers', params),
    refreshGroupInfo:      (params: any) => ipcRenderer.invoke('fb:refreshGroupInfo', params),
    removeGroupMember:     (params: any) => ipcRenderer.invoke('fb:removeGroupMember', params),
    leaveGroup:            (params: any) => ipcRenderer.invoke('fb:leaveGroup', params),
    setGroupPhoto:         (params: any) => ipcRenderer.invoke('fb:setGroupPhoto', params),
    votePollInThread:      (params: any) => ipcRenderer.invoke('fb:votePollInThread', params),
    repairMessageMedia:    (params: any) => ipcRenderer.invoke('fb:repairMessageMedia', params),
    resolveSharedVideo:    (params: any) => ipcRenderer.invoke('fb:resolveSharedVideo', params),
    sendSticker:           (params: any) => ipcRenderer.invoke('fb:sendSticker', params),
    getRecentStickers:     (params: any) => ipcRenderer.invoke('fb:getRecentStickers', params),
    unlockEncryptedHistory: (params: any) => ipcRenderer.invoke('fb:unlockEncryptedHistory', params),
    getEncryptedHistoryStatus: (params: any) => ipcRenderer.invoke('fb:getEncryptedHistoryStatus', params),
    getUserInfoFacebook: (params: { accountId: string; userId: string }) => ipcRenderer.invoke('fb:getUserInfoFacebook', params),
    // Backward-compatible preload API for renderer bundles that have not yet reloaded.
    getUserInfoFacebookHtml: (params: { accountId: string; userId: string }) => ipcRenderer.invoke('fb:getUserInfoFacebook', params),
  },

  // ─── Telegram Bot ───────────────────────────────────────────────────────
  telegram: {
    validateBot:    (botToken: string) => ipcRenderer.invoke('telegram:validateBot', botToken),
    startBot:       (account: any) => ipcRenderer.invoke('telegram:startBot', account),
    stopBot:        (accountId: string) => ipcRenderer.invoke('telegram:stopBot', accountId),
    isBotPolling:   (params: any) => ipcRenderer.invoke('telegram:isBotPolling', params),
    sendMessage:    (params: any) => ipcRenderer.invoke('telegram:sendMessage', params),
    sendPhoto:      (params: any) => ipcRenderer.invoke('telegram:sendPhoto', params),
    sendPhotoAlbum: (params: { accountId: string; chatId: string; photoPaths: string[]; caption?: string; replyToMessageId?: string }) => ipcRenderer.invoke('telegram:sendPhotoAlbum', params),
    sendVideo:      (params: any) => ipcRenderer.invoke('telegram:sendVideo', params),
    sendDocument:   (params: any) => ipcRenderer.invoke('telegram:sendDocument', params),
    sendAudio:      (params: any) => ipcRenderer.invoke('telegram:sendAudio', params),
    sendSticker:    (params: any) => ipcRenderer.invoke('telegram:sendSticker', params),
    sendVoice:      (params: any) => ipcRenderer.invoke('telegram:sendVoice', params),
    sendAnimation:  (params: any) => ipcRenderer.invoke('telegram:sendAnimation', params),
    sendVideoNote:  (params: any) => ipcRenderer.invoke('telegram:sendVideoNote', params),
    forwardMessage: (params: any) => ipcRenderer.invoke('telegram:forwardMessage', params),
    deleteMessage:  (params: any) => ipcRenderer.invoke('telegram:deleteMessage', params),
    addReaction:    (params: any) => ipcRenderer.invoke('telegram:addReaction', params),
    pinMessage:     (params: any) => ipcRenderer.invoke('telegram:pinMessage', params),
    unpinChatMessage:(params: any) => ipcRenderer.invoke('telegram:unpinChatMessage', params),
    sendPoll:       (params: any) => ipcRenderer.invoke('telegram:sendPoll', params),
    editMessage:    (params: any) => ipcRenderer.invoke('telegram:editMessage', params),
    getActiveBots:  () => ipcRenderer.invoke('telegram:getActiveBots'),
    getBotMenu:     (params: { accountId: string; cached?: boolean }) => ipcRenderer.invoke('telegram:getBotMenu', params),
    saveBotMenu:    (params: any) => ipcRenderer.invoke('telegram:saveBotMenu', params),
    // Groups and channels: same names as telegramUser below
    getGroupInfo:      (params: any) => ipcRenderer.invoke('telegram:getGroupInfo', params),
    getGroupMembers:   (params: any) => ipcRenderer.invoke('telegram:getGroupMembers', params),
    getChatSettings:   (params: any) => ipcRenderer.invoke('telegram:getChatSettings', params),
    getGroupAdminDetails:(params: any) => ipcRenderer.invoke('telegram:getGroupAdminDetails', params),
    getGroupMemberStatus:(params: any) => ipcRenderer.invoke('telegram:getGroupMemberStatus', params),
    editChatTitle:     (params: any) => ipcRenderer.invoke('telegram:editChatTitle', params),
    editChatAbout:     (params: any) => ipcRenderer.invoke('telegram:editChatAbout', params),
    editChatPhoto:     (params: any) => ipcRenderer.invoke('telegram:editChatPhoto', params),
    exportChatInvite:  (params: any) => ipcRenderer.invoke('telegram:exportChatInvite', params),
    revokeInviteLink:  (params: any) => ipcRenderer.invoke('telegram:revokeInviteLink', params),
    updateChatSetting: (params: any) => ipcRenderer.invoke('telegram:updateChatSetting', params),
    setAdminRights:    (params: any) => ipcRenderer.invoke('telegram:setAdminRights', params),
    setMemberRank:     (params: any) => ipcRenderer.invoke('telegram:setMemberRank', params),
    restrictMember:    (params: any) => ipcRenderer.invoke('telegram:restrictMember', params),
    deleteChatUser:    (params: any) => ipcRenderer.invoke('telegram:deleteChatUser', params),
    unblockGroupMember:(params: any) => ipcRenderer.invoke('telegram:unblockGroupMember', params),
    leaveChat:         (params: any) => ipcRenderer.invoke('telegram:leaveChat', params),
  },

  // ─── Telegram User (MTProto) ────────────────────────────────────────────
  telegramUser: {
    sendCode:       (phoneNumber: string) => ipcRenderer.invoke('telegramUser:sendCode', phoneNumber),
    signIn:         (params: any) => ipcRenderer.invoke('telegramUser:signIn', params),
    signIn2FA:      (password: string) => ipcRenderer.invoke('telegramUser:signIn2FA', password),
    startListener:  (account: any) => ipcRenderer.invoke('telegramUser:startListener', account),
    stopListener:   (accountId: string) => ipcRenderer.invoke('telegramUser:stopListener', accountId),
    networkOnline:  () => ipcRenderer.invoke('telegramUser:networkOnline'),
    sendMessage:    (params: any) => ipcRenderer.invoke('telegramUser:sendMessage', params),
    editMessage:    (params: any) => ipcRenderer.invoke('telegramUser:editMessage', params),
    deleteMessages: (params: any) => ipcRenderer.invoke('telegramUser:deleteMessages', params),
    forwardMessages:(params: any) => ipcRenderer.invoke('telegramUser:forwardMessages', params),
    pinMessage:     (params: any) => ipcRenderer.invoke('telegramUser:pinMessage', params),
    syncPinnedMessages: (params: any) => ipcRenderer.invoke('telegramUser:syncPinnedMessages', params),
    ensureMessageAvailable: (params: any) => ipcRenderer.invoke('telegramUser:ensureMessageAvailable', params),
    sendFile:       (params: any) => ipcRenderer.invoke('telegramUser:sendFile', params),
    sendAlbum:      (params: { accountId: string; chatId: string; filePaths: string[]; caption?: string; topicRootMessageId?: string; replyToMsgId?: string }) => ipcRenderer.invoke('telegramUser:sendAlbum', params),
    sendTopicFile:  (params: TelegramForumTopicContext & { filePath: string; caption?: string; fileType?: string; replyToMsgId?: string }) => ipcRenderer.invoke('telegramUser:sendTopicFile', params),
    sendTyping:     (params: any) => ipcRenderer.invoke('telegramUser:sendTyping', params),
    sendReaction:   (params: any) => ipcRenderer.invoke('telegramUser:sendReaction', params),
    getAvailableReactions: (params: { accountId: string; chatId: string }) => ipcRenderer.invoke('telegramUser:getAvailableReactions', params),
    getQuickReaction: (params: { accountId: string }) => ipcRenderer.invoke('telegramUser:getQuickReaction', params),
    refreshReactions: (params: { accountId: string; chatId: string; messageIds: string[] }) => ipcRenderer.invoke('telegramUser:refreshReactions', params),
    refreshInlineButtons: (params: { accountId: string; chatId: string; messageIds: string[] }) => ipcRenderer.invoke('telegramUser:refreshInlineButtons', params),
    isConnected:    (accountId: string) => ipcRenderer.invoke('telegramUser:isConnected', accountId),
    getActive:      () => ipcRenderer.invoke('telegramUser:getActive'),
    refreshMessages:(params: { accountId: string }) => ipcRenderer.invoke('telegramUser:refreshMessages', params),
    startHistorySync:     (params: any) => ipcRenderer.invoke('telegramUser:startHistorySync', params),
    cancelHistorySync:    (params: any) => ipcRenderer.invoke('telegramUser:cancelHistorySync', params),
    getHistorySyncStatus: (params: any) => ipcRenderer.invoke('telegramUser:getHistorySyncStatus', params),
    fetchSelfAvatar:(accountId: string) => ipcRenderer.invoke('telegramUser:fetchSelfAvatar', accountId),
    refreshContactAvatar:(params: { accountId: string; chatId: string }) => ipcRenderer.invoke('telegramUser:refreshContactAvatar', params),
    hydrateAvatars:     (params: { accountId: string; chatIds: string[] }) => ipcRenderer.invoke('telegramUser:hydrateAvatars', params),
    getContactCardPeer:(params: { accountId: string; userId: string }) => ipcRenderer.invoke('telegramUser:getContactCardPeer', params),
    getBotCommands:(params: { accountId: string; botId: string }) => ipcRenderer.invoke('telegramUser:getBotCommands', params),
    requestWebView:(params: { accountId: string; botId: string; url: string; fromBotMenu?: boolean; peerId?: string; themeParams?: Record<string, string> }) => ipcRenderer.invoke('telegramUser:requestWebView', params),
    requestMainWebView:(params: { accountId: string; botId: string; startParam?: string; peerId?: string; themeParams?: Record<string, string> }) => ipcRenderer.invoke('telegramUser:requestMainWebView', params),
    prolongWebView:(params: { accountId: string; botId: string; queryId: string; peerId?: string }) => ipcRenderer.invoke('telegramUser:prolongWebView', params),
    miniAppCustomMethod:(params: { accountId: string; botId: string; method: string; params?: unknown }) => ipcRenderer.invoke('telegramUser:miniAppCustomMethod', params),
    miniAppWriteAccess:(params: { accountId: string; botId: string; action: 'check' | 'allow' }) => ipcRenderer.invoke('telegramUser:miniAppWriteAccess', params),
    miniAppSharePhone:(params: { accountId: string; botId: string }) => ipcRenderer.invoke('telegramUser:miniAppSharePhone', params),
    requestUrlAuth:(params: { accountId: string; peerId: string; msgId: number; buttonId: number }) => ipcRenderer.invoke('telegramUser:requestUrlAuth', params),
    acceptUrlAuth:(params: { accountId: string; peerId: string; msgId: number; buttonId: number; writeAllowed?: boolean; sharePhone?: boolean }) => ipcRenderer.invoke('telegramUser:acceptUrlAuth', params),
    resolvePhone:(params: { accountId: string; phone: string }) => ipcRenderer.invoke('telegramUser:resolvePhone', params),
    getBotApp:(params: { accountId: string; botId: string; shortName: string }) => ipcRenderer.invoke('telegramUser:getBotApp', params),
    requestAppWebView:(params: { accountId: string; botId: string; appId: string; accessHash: string; startParam?: string; writeAllowed?: boolean; peerId?: string; themeParams?: Record<string, string> }) => ipcRenderer.invoke('telegramUser:requestAppWebView', params),
    startBot:(params: { accountId: string; botId: string; startParam: string }) => ipcRenderer.invoke('telegramUser:startBot', params),
    pressInlineButton:(params: { accountId: string; chatId: string; msgId: number; row: number; col: number; text?: string; key?: string }) => ipcRenderer.invoke('telegramUser:pressInlineButton', params),
    // Group management
    getGroupInfo:      (params: any) => ipcRenderer.invoke('telegramUser:getGroupInfo', params),
    joinGroup:         (params: any) => ipcRenderer.invoke('telegramUser:joinGroup', params),
    createGroup:       (params: any) => ipcRenderer.invoke('telegramUser:createGroup', params),
    previewJoinLink:   (params: any) => ipcRenderer.invoke('telegramUser:previewJoinLink', params),
    joinByLink:        (params: any) => ipcRenderer.invoke('telegramUser:joinByLink', params),
    addContact:        (params: any) => ipcRenderer.invoke('telegramUser:addContact', params),
    createChannel:     (params: any) => ipcRenderer.invoke('telegramUser:createChannel', params),
    checkChatUsername: (params: any) => ipcRenderer.invoke('telegramUser:checkChatUsername', params),
    setChatUsername:   (params: any) => ipcRenderer.invoke('telegramUser:setChatUsername', params),
    getChatSettings:   (params: any) => ipcRenderer.invoke('telegramUser:getChatSettings', params),
    editChatAbout:     (params: any) => ipcRenderer.invoke('telegramUser:editChatAbout', params),
    revokeInviteLink:  (params: any) => ipcRenderer.invoke('telegramUser:revokeInviteLink', params),
    toggleSignatures:  (params: any) => ipcRenderer.invoke('telegramUser:toggleSignatures', params),
    getDiscussionGroups: (params: any) => ipcRenderer.invoke('telegramUser:getDiscussionGroups', params),
    setDiscussionGroup: (params: any) => ipcRenderer.invoke('telegramUser:setDiscussionGroup', params),
    setHistoryTtl:     (params: any) => ipcRenderer.invoke('telegramUser:setHistoryTtl', params),
    deleteChat:        (params: any) => ipcRenderer.invoke('telegramUser:deleteChat', params),
    inviteUsers:       (params: any) => ipcRenderer.invoke('telegramUser:inviteUsers', params),
    // Group management: settings, links, requests, admins, restricted members, recent actions (shared/telegram/groupManageApi.ts)
    updateChatSetting: (params: any) => ipcRenderer.invoke('telegramUser:updateChatSetting', params),
    getReactionCatalog:(params: any) => ipcRenderer.invoke('telegramUser:getReactionCatalog', params),
    upgradeGroup:      (params: any) => ipcRenderer.invoke('telegramUser:upgradeGroup', params),
    getInviteLinks:    (params: any) => ipcRenderer.invoke('telegramUser:getInviteLinks', params),
    getInviteLinkAdmins:(params: any) => ipcRenderer.invoke('telegramUser:getInviteLinkAdmins', params),
    saveInviteLink:    (params: any) => ipcRenderer.invoke('telegramUser:saveInviteLink', params),
    stopInviteLink:    (params: any) => ipcRenderer.invoke('telegramUser:stopInviteLink', params),
    deleteInviteLink:  (params: any) => ipcRenderer.invoke('telegramUser:deleteInviteLink', params),
    getInviteLinkMembers:(params: any) => ipcRenderer.invoke('telegramUser:getInviteLinkMembers', params),
    getJoinRequests:   (params: any) => ipcRenderer.invoke('telegramUser:getJoinRequests', params),
    reviewJoinRequests:(params: any) => ipcRenderer.invoke('telegramUser:reviewJoinRequests', params),
    getGroupAdminDetails:(params: any) => ipcRenderer.invoke('telegramUser:getGroupAdminDetails', params),
    getGroupMemberStatus:(params: any) => ipcRenderer.invoke('telegramUser:getGroupMemberStatus', params),
    setAdminRights:    (params: any) => ipcRenderer.invoke('telegramUser:setAdminRights', params),
    setMemberRank:     (params: any) => ipcRenderer.invoke('telegramUser:setMemberRank', params),
    getRestrictedMembers:(params: any) => ipcRenderer.invoke('telegramUser:getRestrictedMembers', params),
    restrictMember:    (params: any) => ipcRenderer.invoke('telegramUser:restrictMember', params),
    unblockGroupMember:(params: any) => ipcRenderer.invoke('telegramUser:unblockGroupMember', params),
    deleteMemberMessages:(params: any) => ipcRenderer.invoke('telegramUser:deleteMemberMessages', params),
    transferOwnership: (params: any) => ipcRenderer.invoke('telegramUser:transferOwnership', params),
    getAdminLog:       (params: any) => ipcRenderer.invoke('telegramUser:getAdminLog', params),
    getContacts:       (params: any) => ipcRenderer.invoke('telegramUser:getContacts', params),
    deleteContacts:    (params: any) => ipcRenderer.invoke('telegramUser:deleteContacts', params),
    getCallHistory:    (params: any) => ipcRenderer.invoke('telegramUser:getCallHistory', params),
    declineCall:       (params: any) => ipcRenderer.invoke('telegramUser:declineCall', params),
    getGroupMembers:   (params: any) => ipcRenderer.invoke('telegramUser:getGroupMembers', params),
    getGroupAdmins:    (params: any) => ipcRenderer.invoke('telegramUser:getGroupAdmins', params),
    searchGroupMembers: (params: any) => ipcRenderer.invoke('telegramUser:searchGroupMembers', params),
    hydrateMessageSenders: (params: any) => ipcRenderer.invoke('telegramUser:hydrateMessageSenders', params),
    setDialogMute:     (params: any) => ipcRenderer.invoke('telegramUser:setDialogMute', params),
    setDialogArchived: (params: any) => ipcRenderer.invoke('telegramUser:setDialogArchived', params),
    setDialogPin:      (params: any) => ipcRenderer.invoke('telegramUser:setDialogPin', params),
    getPinnedDialogs:  (params: any) => ipcRenderer.invoke('telegramUser:getPinnedDialogs', params),
    getMessageReactions:(params: any) => ipcRenderer.invoke('telegramUser:getMessageReactions', params),
    getMessageReadParticipants: (params: { accountId: string; chatId: string; messageId: string }) => ipcRenderer.invoke('telegramUser:getMessageReadParticipants', params),
    addChatUser:       (params: any) => ipcRenderer.invoke('telegramUser:addChatUser', params),
    deleteChatUser:    (params: any) => ipcRenderer.invoke('telegramUser:deleteChatUser', params),
    editChatTitle:     (params: any) => ipcRenderer.invoke('telegramUser:editChatTitle', params),
    editChatPhoto:     (params: any) => ipcRenderer.invoke('telegramUser:editChatPhoto', params),
    editChatAdmin:     (params: any) => ipcRenderer.invoke('telegramUser:editChatAdmin', params),
    leaveChat:         (params: any) => ipcRenderer.invoke('telegramUser:leaveChat', params),
    blockUser:         (params: any) => ipcRenderer.invoke('telegramUser:blockUser', params),
    unblockUser:       (params: any) => ipcRenderer.invoke('telegramUser:unblockUser', params),
    exportChatInvite:  (params: any) => ipcRenderer.invoke('telegramUser:exportChatInvite', params),
    readChatHistory:   (params: any) => ipcRenderer.invoke('telegramUser:readChatHistory', params),
    readForumTopic:    (params: any) => ipcRenderer.invoke('telegramUser:readForumTopic', params),
    getMessages:       (params: any) => ipcRenderer.invoke('telegramUser:getMessages', params),
    repairMessageMedia:(params: { accountId: string; chatId: string; messageId: string; urgent?: boolean }) => ipcRenderer.invoke('telegramUser:repairMessageMedia', params),
    setDownloadFocus:  (params: { accountId: string | null; threadId: string | null }) => ipcRenderer.invoke('telegramUser:setDownloadFocus', params),
    getPostDiscussion: (params: { accountId: string; channelId: string; postId: string; mode?: 'initial' | 'older' | 'newer' | 'latest'; offsetId?: number; limit?: number }) => ipcRenderer.invoke('telegramUser:getPostDiscussion', params),
    readPostDiscussion: (params: { accountId: string; chatId: string; rootId: string; readMaxId: number; channelId?: string; postId?: string }) => ipcRenderer.invoke('telegramUser:readPostDiscussion', params),
    refreshPostStats:  (params: { accountId: string; chatId: string; messageIds: string[]; increment?: boolean }) => ipcRenderer.invoke('telegramUser:refreshPostStats', params),
    refreshPollResults: (params: { accountId: string; chatId: string; messageIds: string[] }) => ipcRenderer.invoke('telegramUser:refreshPollResults', params),
    votePoll:          (params: { accountId: string; chatId: string; messageId: string; options: string[] }) => ipcRenderer.invoke('telegramUser:votePoll', params),
    getPollVoters:     (params: { accountId: string; chatId: string; messageId: string; option?: string; offset?: string; limit?: number }) => ipcRenderer.invoke('telegramUser:getPollVoters', params),
    linkUpgradedGroup: (params: { accountId: string; chatId: string }) => ipcRenderer.invoke('telegramUser:linkUpgradedGroup', params),
    downloadRichMedia: (params: { accountId: string; chatId: string; messageId: string; mediaId?: string }) => ipcRenderer.invoke('telegramUser:downloadRichMedia', params),
    refreshMessageAttachments: (params: { accountId: string; chatId: string; messageIds: string[] }) => ipcRenderer.invoke('telegramUser:refreshMessageAttachments', params),
    repairEmptyMessages:(params: { accountId: string; chatId: string; messageIds: string[] }) => ipcRenderer.invoke('telegramUser:repairEmptyMessages', params),
    repairMessageQuotes:(params: { accountId: string; chatId: string; items: Array<{ messageId: string; replyToId: string }> }) => ipcRenderer.invoke('telegramUser:repairMessageQuotes', params),
    getFullChat:       (params: any) => ipcRenderer.invoke('telegramUser:getFullChat', params),
    getUserProfile:    (params: any) => ipcRenderer.invoke('telegramUser:getUserProfile', params),
    resolveUsername:   (params: any) => ipcRenderer.invoke('telegramUser:resolveUsername', params),
    searchContacts:    (params: any) => ipcRenderer.invoke('telegramUser:searchContacts', params),
    getPeers:          (params: any) => ipcRenderer.invoke('telegramUser:getPeers', params),
    // Forum / Topics
    isForum:              (params: any) => ipcRenderer.invoke('telegramUser:isForum', params),
    checkForumForNewGroups:(params: any) => ipcRenderer.invoke('telegramUser:checkForumForNewGroups', params),
    getForumTopics:       (params: any) => ipcRenderer.invoke('telegramUser:getForumTopics', params),
    getForumTopicMessages:(params: TelegramForumTopicContext & { limit?: number }) => ipcRenderer.invoke('telegramUser:getForumTopicMessages', params),
    createForumTopic:     (params: any) => ipcRenderer.invoke('telegramUser:createForumTopic', params),
    editForumTopic:       (params: TelegramForumTopicContext & { title?: string; iconEmojiId?: string; closed?: boolean; pinned?: boolean }) => ipcRenderer.invoke('telegramUser:editForumTopic', params),
    sendTopicMessage:     (params: TelegramForumTopicContext & { text: string; replyToMsgId?: string; mentions?: Array<{ uid: string; pos: number; len: number }> }) => ipcRenderer.invoke('telegramUser:sendTopicMessage', params),
    // Sticker / GIF
    getStickerSets:       (params: any) => ipcRenderer.invoke('telegramUser:getStickerSets', params),
    getStickerSetStickers:(params: any) => ipcRenderer.invoke('telegramUser:getStickerSetStickers', params),
    getRecentStickers:    (params: any) => ipcRenderer.invoke('telegramUser:getRecentStickers', params),
    getGifs:              (params: any) => ipcRenderer.invoke('telegramUser:getGifs', params),
    searchGifs:           (params: any) => ipcRenderer.invoke('telegramUser:searchGifs', params),
    sendSticker:          (params: any) => ipcRenderer.invoke('telegramUser:sendSticker', params),
    sendGif:              (params: any) => ipcRenderer.invoke('telegramUser:sendGif', params),
    downloadSticker:      (params: any) => ipcRenderer.invoke('telegramUser:downloadSticker', params),
    getStickerPanel:      (params: any) => ipcRenderer.invoke('telegramUser:getStickerPanel', params),
    getStickerSet:        (params: any) => ipcRenderer.invoke('telegramUser:getStickerSet', params),
    getStickerSetOfMessage:(params: any) => ipcRenderer.invoke('telegramUser:getStickerSetOfMessage', params),
    setStickerSetInstalled:(params: any) => ipcRenderer.invoke('telegramUser:setStickerSetInstalled', params),
    getStickerFile:       (params: any) => ipcRenderer.invoke('telegramUser:getStickerFile', params),
    saveGif:              (params: any) => ipcRenderer.invoke('telegramUser:saveGif', params),
    searchStickerSets:    (params: any) => ipcRenderer.invoke('telegramUser:searchStickerSets', params),
  },

  // WhatsApp / Instagram / Facebook Page: generic bridges (channelBridge above)
  whatsapp: channelBridge('wa'),
  instagram: channelBridge('ig'),
  facebookPage: channelBridge('fbp'),

  // ─── ERP ─────────────────────────────────────────────────────────
  erp: {
    // Projects
    projectList:        (params?: any) => ipcRenderer.invoke('erp:project:list', params),
    projectCreate:      (params: any) => ipcRenderer.invoke('erp:project:create', params),
    projectUpdate:      (params: any) => ipcRenderer.invoke('erp:project:update', params),
    projectDelete:      (params: any) => ipcRenderer.invoke('erp:project:delete', params),
    // Tasks
    taskList:           (params?: any) => ipcRenderer.invoke('erp:task:list', params),
    taskGet:            (params: any) => ipcRenderer.invoke('erp:task:get', params),
    taskCreate:         (params: any) => ipcRenderer.invoke('erp:task:create', params),
    taskUpdate:         (params: any) => ipcRenderer.invoke('erp:task:update', params),
    taskUpdateStatus:   (params: any) => ipcRenderer.invoke('erp:task:updateStatus', params),
    taskAssign:         (params: any) => ipcRenderer.invoke('erp:task:assign', params),
    taskDelete:         (params: any) => ipcRenderer.invoke('erp:task:delete', params),
    taskAddChecklist:   (params: any) => ipcRenderer.invoke('erp:task:addChecklist', params),
    taskToggleChecklist:(params: any) => ipcRenderer.invoke('erp:task:toggleChecklist', params),
    taskAddComment:     (params: any) => ipcRenderer.invoke('erp:task:addComment', params),
    taskEditComment:    (params: any) => ipcRenderer.invoke('erp:task:editComment', params),
    taskDeleteComment:  (params: any) => ipcRenderer.invoke('erp:task:deleteComment', params),
    taskListMyInbox:    (params: any) => ipcRenderer.invoke('erp:task:listMyInbox', params),
    // Calendar
    calendarListEvents: (params: any) => ipcRenderer.invoke('erp:calendar:listEvents', params),
    calendarCreate:     (params: any) => ipcRenderer.invoke('erp:calendar:createEvent', params),
    calendarUpdate:     (params: any) => ipcRenderer.invoke('erp:calendar:updateEvent', params),
    calendarDelete:     (params: any) => ipcRenderer.invoke('erp:calendar:deleteEvent', params),
    calendarCheckConflict:(params: any) => ipcRenderer.invoke('erp:calendar:checkConflict', params),
    // Notes
    noteListFolders:    (params: any) => ipcRenderer.invoke('erp:note:listFolders', params),
    noteCreateFolder:   (params: any) => ipcRenderer.invoke('erp:note:createFolder', params),
    noteRenameFolder:   (params: any) => ipcRenderer.invoke('erp:note:renameFolder', params),
    noteDeleteFolder:   (params: any) => ipcRenderer.invoke('erp:note:deleteFolder', params),
    noteList:           (params?: any) => ipcRenderer.invoke('erp:note:list', params),
    noteGet:            (params: any) => ipcRenderer.invoke('erp:note:get', params),
    noteCreate:         (params: any) => ipcRenderer.invoke('erp:note:create', params),
    noteUpdate:         (params: any) => ipcRenderer.invoke('erp:note:update', params),
    noteDelete:         (params: any) => ipcRenderer.invoke('erp:note:delete', params),
    notePin:            (params: any) => ipcRenderer.invoke('erp:note:pin', params),
    noteListTags:       () => ipcRenderer.invoke('erp:note:listTags'),
    noteCreateTag:      (params: any) => ipcRenderer.invoke('erp:note:createTag', params),
    noteAddTag:         (params: any) => ipcRenderer.invoke('erp:note:addTag', params),
    noteRemoveTag:      (params: any) => ipcRenderer.invoke('erp:note:removeTag', params),
    noteVersions:       (params: any) => ipcRenderer.invoke('erp:note:versions', params),
    noteRestoreVersion: (params: any) => ipcRenderer.invoke('erp:note:restoreVersion', params),
    noteShare:          (params: any) => ipcRenderer.invoke('erp:note:share', params),
    noteListShares:     (params: any) => ipcRenderer.invoke('erp:note:listShares', params),
    // Task watchers/dependencies (Phase 2)
    taskAddWatcher:     (params: any) => ipcRenderer.invoke('erp:task:addWatcher', params),
    taskRemoveWatcher:  (params: any) => ipcRenderer.invoke('erp:task:removeWatcher', params),
    taskAddDependency:  (params: any) => ipcRenderer.invoke('erp:task:addDependency', params),
    taskRemoveDependency:(params: any) => ipcRenderer.invoke('erp:task:removeDependency', params),
    // Calendar respond (Phase 2)
    calendarRespond:    (params: any) => ipcRenderer.invoke('erp:calendar:respond', params),
    // HRM (Phase 2)
    departmentList:     () => ipcRenderer.invoke('erp:department:list'),
    departmentCreate:   (params: any) => ipcRenderer.invoke('erp:department:create', params),
    departmentUpdate:   (params: any) => ipcRenderer.invoke('erp:department:update', params),
    departmentDelete:   (params: any) => ipcRenderer.invoke('erp:department:delete', params),
    positionList:       () => ipcRenderer.invoke('erp:position:list'),
    positionCreate:     (params: any) => ipcRenderer.invoke('erp:position:create', params),
    positionUpdate:     (params: any) => ipcRenderer.invoke('erp:position:update', params),
    positionDelete:     (params: any) => ipcRenderer.invoke('erp:position:delete', params),
    employeeGetProfile: (params: any) => ipcRenderer.invoke('erp:employee:getProfile', params),
    employeeUpdateProfile:(params: any) => ipcRenderer.invoke('erp:employee:updateProfile', params),
    employeeListByDepartment:(params: any) => ipcRenderer.invoke('erp:employee:listByDepartment', params),
    employeeDeleteProfile:(params: any) => ipcRenderer.invoke('erp:employee:deleteProfile', params),
    attendanceCheckIn:  (params: any) => ipcRenderer.invoke('erp:attendance:checkIn', params),
    attendanceCheckOut: (params: any) => ipcRenderer.invoke('erp:attendance:checkOut', params),
    attendanceToday:    () => ipcRenderer.invoke('erp:attendance:today'),
    attendanceList:     (params: any) => ipcRenderer.invoke('erp:attendance:list', params),
    leaveCreate:        (params: any) => ipcRenderer.invoke('erp:leave:create', params),
    leaveListMy:        () => ipcRenderer.invoke('erp:leave:listMy'),
    leaveListPending:   () => ipcRenderer.invoke('erp:leave:listPending'),
    leaveDecide:        (params: any) => ipcRenderer.invoke('erp:leave:decide', params),
    leaveCancel:        (params: any) => ipcRenderer.invoke('erp:leave:cancel', params),
    licenseSeatStatus:  () => ipcRenderer.invoke('erp:license:seatStatus'),
    // Notifications
    notifyListInbox:    (params: any) => ipcRenderer.invoke('erp:notify:listInbox', params),
    notifyMarkRead:     (params: any) => ipcRenderer.invoke('erp:notify:markRead', params),
    notifyMarkAllRead:  (params: any) => ipcRenderer.invoke('erp:notify:markAllRead', params),
    notifyUnreadCount:  (params: any) => ipcRenderer.invoke('erp:notify:unreadCount', params),
    notifyDelete:       (params: any) => ipcRenderer.invoke('erp:notify:delete', params),
    notifyDeleteAll:    (params: any) => ipcRenderer.invoke('erp:notify:deleteAll', params),
    // Notifications via Zalo (Settings)
    notifyZaloStatus:   (params: any) => ipcRenderer.invoke('erp:notify:zaloStatus', params),
    notifySetZaloSettings: (params: any) => ipcRenderer.invoke('erp:notify:setZaloSettings', params),
    notifyTestZalo:     (params: any) => ipcRenderer.invoke('erp:notify:testZalo', params),
  },
  lockScreen: {
    status:           () => ipcRenderer.invoke('lockScreen:status'),
    setup:            (params: { password: string }) => ipcRenderer.invoke('lockScreen:setup', params),
    verify:           (params: { password: string }) => ipcRenderer.invoke('lockScreen:verify', params),
    verifyRecovery:   (params: { recoveryKey: string }) => ipcRenderer.invoke('lockScreen:verifyRecovery', params),
    changePassword:   (params: { oldPassword: string; newPassword: string }) => ipcRenderer.invoke('lockScreen:changePassword', params),
    resetPassword:    (params: { recoveryKey: string; newPassword: string }) => ipcRenderer.invoke('lockScreen:resetPassword', params),
    disable:          (params: { password: string }) => ipcRenderer.invoke('lockScreen:disable', params),
    getRecoveryKey:   (params: { password: string }) => ipcRenderer.invoke('lockScreen:getRecoveryKey', params),
    setBiometric:     (params: { enabled: boolean }) => ipcRenderer.invoke('lockScreen:setBiometric', params),
    biometricUnlock:  () => ipcRenderer.invoke('lockScreen:biometricUnlock'),
  },

  // ─── Media Library ───────────────────────────────────────────────
  library: {
    getItems:    (params: any) => ipcRenderer.invoke('library:getItems', params),
    getItem:     (uuid: string) => ipcRenderer.invoke('library:getItem', { uuid }),
    getSendPath: (uuid: string) => ipcRenderer.invoke('library:getSendPath', { uuid }),
    upload:      (params: any) => ipcRenderer.invoke('library:upload', params),
    deleteItem:  (uuid: string) => ipcRenderer.invoke('library:deleteItem', uuid),
    getFolders:  (params: { zaloId: string; ownerZaloIds?: string[]; type?: string }) => ipcRenderer.invoke('library:getFolders', params),
    createFolder:(params: any) => ipcRenderer.invoke('library:createFolder', params),
    updateItem:  (uuid: string, params: any) => ipcRenderer.invoke('library:updateItem', { uuid, ...params }),
    renameFolder:(id: number, name: string) => ipcRenderer.invoke('library:renameFolder', { id, name }),
    deleteFolder:(id: number) => ipcRenderer.invoke('library:deleteFolder', id),
  },
  on: (channel: string, callback: (...args: any[]) => void) => {
    const validChannels = [
      'event:message',
      'event:comment',
      'event:callRecording',
      'event:messageTranscript',
      'event:zaloCall',
      'event:connected',
      'event:disconnected',
      'event:accountProfile',
      'event:reaction',
      'event:telegramReaction',
      'event:telegramCall',
      'event:telegramSync',
      'event:mobileSync',
      'event:zaloOfflineGap',
      'event:fbHistorySync',
      'event:historySync',
      'event:messageEdited',
      'event:messagesRepaired',
      'event:contactPreview',
      'event:messagesSynced',
      'event:messagesDeleted',
      'event:userPresence',
      'event:telegramEntityHydrated',
      'event:forumTopicsChanged',
      'event:telegramJoinRequests',
      'event:groupMemberAvatar',
      'event:friendRequest',
      'event:friendAccepted',
      'event:groupEvent',
      'event:groupInfoUpdate',
      'event:undo',
      'event:delete',
      'event:reminder',
      'event:localPath',
      'event:listenerDead',
      'event:pinsUpdated',
      'event:typing',
      'event:seen',
      'event:receipt',
      'event:messageSentByAgent',
      'event:mediaProgress',
      'qr:update',
      'update:available',
      'update:progress',
      'update:downloaded',
      'update:error',
      'app:openThread',
      'app:openChatLink',
      'app:miniAppPageFailed' satisfies typeof MINI_APP_PAGE_FAILED_CHANNEL,
      'app:windowFocus',
      'app:drawBadge',
      'log:entry',
      'crm:queueUpdate',
      'crm:queueStatus',
      'crm:campaignDone',
      'crm:campaignAutoStopped',
      'workflow:executed',
      'workflow:changed',
      'db:copyProgress',
      'db:trouble',
      'account:deleteProgress',
      'integration:webhook',
      'integration:payment',
      'nhanhship:state',
      'nhanhship:changed',
      'nhanhship:cardAdded',
      'nhanhship:resync',
      'tunnel:changed',
      'tunnel:onChange',
      'workflow:webhookRegistered',
      'relay:employeeListUpdate',
      'relay:messageSentByEmployee',
      'relay:tunnelStatusUpdate',
      'workspace:switched',
      'workspace:connectionStatus',
      'workspace:initialState',
      'workspace:accountAccessUpdate',
      'workspace:permissionUpdate',
      'workspace:syncComplete',
      'employee:modeChanged',
      'employee:credentials',
      'employee:resync',
      'employee:bossUrlChanged',
      // ─── Facebook events ─────────────────────────────────────────────
      'fb:onMessage',
      'fb:onReaction',
      'fb:onEdit',
      'fb:onUnsend',
      'fb:onDisconnect',
      'fb:onReconnect',
      'fb:onConnectionStatus',
      // useChatEvents already listens to the channels below but they were missing here → it never ran (even on Boss)
      'fb:onTyping',
      'fb:onSeen',
      'fb:onThreadInfoUpdate',
      'fb:onGroupEvent',
      'fb:onContactUpdate',
      'fb:onThreadsSynced',
      'fb:onMessagePatch',
      'fb:onE2EEStatus',
      // ─── ERP events ──────────────────────────────────────────────────
      'erp:event:taskCreated',
      'erp:event:taskUpdated',
      'erp:event:taskDeleted',
      'erp:event:commentAdded',
      'erp:event:projectCreated',
      'erp:event:projectUpdated',
      'erp:event:projectDeleted',
      'erp:event:calendarEventCreated',
      'erp:event:calendarEventUpdated',
      'erp:event:calendarEventDeleted',
      'erp:event:noteCreated',
      'erp:event:noteUpdated',
      'erp:event:noteDeleted',
      'erp:event:notification',
      'erp:event:reminder',
      'erp:event:leaveCreated',
      'erp:event:leaveDecided',
      'erp:event:attendanceUpdated',
      // ─── CRM / Settings real-time sync ──────────────────────────────
      'db:localLabelChanged',
      'db:localLabelThreadChanged',
      'db:pinnedMessageChanged',
      'db:localQuickMessageChanged',
      'crm:campaignChanged',
      'crm:noteChanged',
      'db:pinnedConversationChanged',
      'db:starredMessageChanged',
      'db:contactFlagsChanged',
      'db:contactAliasChanged',
      'db:draftChanged',
      'db:unreadChanged',
      'db:replyStateChanged',
      'db:conversationDeleted',
      'db:contactProfileUpdated',
      'crm:tagChanged',
      'event:friendRequestSent',
      'event:friendRequestRemoved',
      'event:friendRemoved',
      'event:pollVote',
      'erp:event:noteShared',
      'erp:event:departmentUpdated',
      'erp:event:employeeProfileUpdated',
      'erp:event:employeeProfileDeleted',
      // ─── Library events ──────────────────────────────────────────
      'library:itemAdded',
      'library:itemUpdated',
      'library:itemDeleted',
      // ─── Plugin ──────────────────────────────────────────────────
      'plugins:changed',
      'plugins:storeProgress',
      'plugins:event',
      // ─── WhatsApp / Instagram / Facebook Page (also via whatsapp.onEvent / instagram.onEvent / facebookPage.onEvent) ───
      'wa:event',
      'ig:event',
      'fbp:event',
      'plugins:notify',
      // ─── Cloudflare ──────────────────────────────────────────────
      ...CLOUD_EVENT_CHANNELS,
    ];
    if (validChannels.includes(channel)) {
      const subscription = (_event: any, ...args: any[]) => callback(...args);
      ipcRenderer.on(channel, subscription);
      return () => ipcRenderer.removeListener(channel, subscription);
    }
    return () => {};
  },

  removeAllListeners: (channel: string) => {
    ipcRenderer.removeAllListeners(channel);
  },

  // ─── Proxy ───────────────────────────────────────────────────────────────
  proxy: {
    list:          ()                              => ipcRenderer.invoke('proxy:list'),
    save:          (proxy: any)                    => ipcRenderer.invoke('proxy:save', { proxy }),
    update:        (id: number, proxy: any)        => ipcRenderer.invoke('proxy:update', { id, proxy }),
    delete:        (id: number)                    => ipcRenderer.invoke('proxy:delete', { id }),
    setAccount:    (zaloId: string, proxyId: number | null) => ipcRenderer.invoke('proxy:setAccount', { zaloId, proxyId }),
    /** Add / change / remove the proxy of a Zalo or Facebook account and reconnect right away (force: reconnect even if the proxy did not change) */
    applyToAccount: (accountId: string, proxyId: number | null, opts?: { force?: boolean }) =>
      ipcRenderer.invoke('proxy:applyToAccount', { accountId, proxyId, force: !!opts?.force }),
    getForAccount: (zaloId: string)                => ipcRenderer.invoke('proxy:getForAccount', { zaloId }),
    test:          (proxy: any)                    => ipcRenderer.invoke('proxy:test', { proxy }),
  },
});
