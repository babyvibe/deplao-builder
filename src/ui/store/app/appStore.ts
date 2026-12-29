import { create } from 'zustand';
import { useAccountStore } from '../accounts/accountStore';
import { useEmployeeStore } from '../employee/employeeStore';
import DataAccessor, { isReadFailure } from '@/lib/data/DataAccessor';
import { isZalo } from '@/lib/channels/channelHelper';
import {
  NOTIF_OVERRIDES_STORAGE_KEY, effectiveNotifSettings, normalizeNotifOverrides, withAccountNotifSettings,
  type NotifSettingsOverride,
} from '@/lib/notifications/notifSettingsOverrides';
import {
  normalizeAiSuggestKinds, normalizeComposerSuggestionCount, type AiSuggestKind, type AiSuggestKinds,
} from '@/lib/chat/composer/aiReplySuggestions';
import { tr } from '../../../shared/i18n';
import {
  NHANH_SHIP_TYPE, SHIP_CREATE_ORDER_ACTION, SHIP_CUSTOMER_ORDERS_ACTION,
} from '../../../shared/integrations/nhanhship/constants';
import { isRetiredIntegrationType } from '../../../shared/integrations/retiredIntegrations';
import { normalizeFontName } from '@/lib/app/appFont';
import {
  switcherAccountAt, switcherAccounts, switcherItemCount, switcherStartIndex, switcherStep,
} from '@/lib/accounts/accountSwitcher';
import {
  applyRootFontPx, rootFontPxFor, snapFontScale, FONT_SCALE_MIN, FONT_SCALE_MAX, FONT_SCALE_STEP,
} from '@/lib/app/uiScale';

type AppView = 'chat' | 'friends' | 'settings' | 'dashboard' | 'crm' | 'workflow' | 'integration' | 'analytics' | 'erp' | 'plugin' | 'mcp';
/** The theme in use (what the CSS sees as html[data-theme]). */
export type AppTheme = 'dark' | 'light';
/** The theme chosen in Cài đặt → Giao diện: 'system' follows Windows / macOS (light or dark, live). */
export type AppThemeMode = AppTheme | 'system';

export interface GroupMember {
  userId: string;
  displayName: string;
  avatar: string;
  role: number; // 0 = member; owner / deputy depends on the channel (Zalo 2 / 1, Telegram 1 / 2), read via shared/chat/groupMemberRoles
  username?: string; // Telegram @username
  status?: string;
  statusText?: string;
  lastSeenAt?: number;
  onlineUntil?: number;
  /** Time the person left the group (ms). Undefined = still in the group. */
  leftAt?: number;
}

export interface CachedGroupInfo {
  groupId: string;
  name: string;
  avatar: string;
  memberCount: number;
  onlineCount?: number;
  peerType?: string;
  canSend?: boolean;
  canManageTopics?: boolean;
  sendReason?: string;
  membershipState?: string;
  joinAction?: string;
  members: GroupMember[];
  creatorId?: string;
  adminIds?: string[];
  settings?: Record<string, any>;
  fetchedAt: number;
}

export interface LabelData {
  id: number;
  text: string;
  color: string;
  emoji: string;
  conversations: string[];
  version?: number;
}

export interface NotifSettings {
  soundEnabled: boolean;
  desktopEnabled: boolean;
  volume: number; // 0–1
}

export interface QuickChatTarget {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  threadType: number; // 0=user, 1=group
  phone?: string;
}

export interface PinnedIntegrationShortcut {
  id: string;
  integrationId: string;
  integrationType: string;
  integrationName: string;
  action: string;
  actionLabel: string;
  icon: string; // emoji
}

interface AppStore {
  view: AppView;
  /** Plugin page that is open when view === 'plugin'. */
  activePluginPage: { pluginId: string; pageId: string } | null;
  openPluginPage: (pluginId: string, pageId: string) => void;
  /** The "Ứng dụng" (Apps) page: grid of installed apps (plugins). */
  openPluginHub: () => void;
  /** Tab open on the Apps page (installed | dev = App development). */
  pluginHubTab: 'installed' | 'dev';
  setPluginHubTab: (tab: 'installed' | 'dev') => void;
  /** Section open on the Apps page, API & Webhook (Tools → Apps, API & Webhook). */
  pluginHubSection: 'plugins' | 'api' | 'webhooks';
  setPluginHubSection: (section: 'plugins' | 'api' | 'webhooks') => void;
  /** Plugin panel on the right of the chat screen (closes the other right-side panels when opened). */
  activePluginPanel: { pluginId: string; panelId: string } | null;
  setActivePluginPanel: (panel: { pluginId: string; panelId: string } | null) => void;
  isLoading: boolean;
  notification: { message: string; type: 'success' | 'error' | 'info' | 'warning' } | null;
  erpPermissionDialog: { title: string; message: string; details?: string } | null;
  addAccountModalOpen: boolean;
  addAccountInitialChannel: string | null;  // Channel to pre-select when opening Add Account modal (e.g., re-login)
  addAccountInitialProxyId: number | null;  // Proxy to pre-select on re-login (keeps the account's current proxy)
  showConversationInfo: boolean;
  showGroupBoard: boolean;
  showIntegrationQuickPanel: boolean;
  showAIQuickPanel: boolean;
  /** Conversation notes panel on the right of the chat (docked; stays open while the chat is used). */
  showNotesPanel: boolean;
  openReminderPanel: boolean;
  searchOpen: boolean;
  // AI Suggestions
  aiSuggestionsEnabled: boolean;
  /** Conversation types to suggest (personal / group / topic / channel / bot): AI suggestions menu, for all accounts on this machine */
  aiSuggestKinds: AiSuggestKinds;
  /** Number of suggestions (1..5, default 3) */
  aiSuggestCount: number;
  aiAutoInjectZaloContext: boolean;
  aiQuickPanelContextCountOverride: number | null;
  /** Cache: threadKey → last used assistantId for AI Quick Panel */
  aiThreadAssistantMap: Record<string, string>;
  /** Threads where AI suggestion is disabled: Set of "zaloId_threadId" */
  aiSuggestDisabledThreads: Record<string, boolean>;
  /** Accounts where AI suggestion is disabled: Set of zaloId */
  aiSuggestDisabledAccounts: Record<string, boolean>;
  /** Active query string to highlight in chat messages when in-chat search is open */
  searchHighlightQuery: string;
  // Quick chat popup
  quickChatOpen: boolean;
  quickChatTarget: QuickChatTarget | null;
  quickChatZaloId: string | null;
  /** Conversation shown in the quick-message popup: its new messages count as viewed (no bell / card, marked as read) */
  quickChatThread: { zaloId: string; threadId: string; threadType: number } | null;
  setQuickChatThread: (thread: { zaloId: string; threadId: string; threadType: number } | null) => void;
  /** A conversation got a new id: its mute, "Khác" / hidden mark, AI choices and the small window follow. */
  moveThreadSettings: (zaloId: string, from: string, to: string) => void;
  openQuickChat: (opts?: { target?: QuickChatTarget; zaloId?: string }) => void;
  closeQuickChat: () => void;
  labels: Record<string, LabelData[]>;
  /** Per-account label version from Zalo API (needed for updateLabels) */
  labelsVersionMap: Record<string, number>;
  /** Per-account timestamp of last getLabels API call */
  labelsFetchedAt: Record<string, number>;
  setLabelsVersion: (zaloId: string, version: number) => void;
  /**
   * Fetch labels with 12-hour cache. Returns cached data if fresh enough.
   * Pass `force: true` to bypass cache (e.g. before updateLabels).
   */
  fetchLabelsWithCache: (zaloId: string, auth: any, force?: boolean) => Promise<{ labels: LabelData[]; version: number }>;
  /**
   * In-memory mute cache: zaloId -> contactId -> until (0=indefinite, ms=timed)
   * Source of truth is DB; this is just a fast read cache loaded on account switch.
   */
  mutedThreads: Record<string, Record<string, number>>;
  notifSettings: NotifSettings;
  /** Per-account settings: zaloId → the items that DIFFER from the default (lib/notifications/notifSettingsOverrides, saved on this machine) */
  notifSettingsOverrides: Record<string, NotifSettingsOverride>;
  /** In-memory others cache: zaloId -> Set<contactId> */
  othersConversations: Record<string, Set<string>>;
  /** Zalo conversations hidden with a PIN (ZL-03): zaloId → contact_id (contacts.zalo_hidden) */
  hiddenConversations: Record<string, Set<string>>;
  /** Accounts that have unlocked hidden conversations (correct PIN entered): zaloId → unlock time (ms), this machine only */
  hiddenUnlocked: Record<string, number>;

  /** Light or dark in use; with themeMode 'system' it follows the OS (App listens to prefers-color-scheme). */
  theme: AppTheme;
  themeMode: AppThemeMode;
  setTheme: (theme: AppThemeMode) => void;
  /** Re-reads the OS theme while themeMode is 'system'. */
  syncSystemTheme: () => void;
  fontSizeScale: number;
  setFontSizeScale: (scale: number) => void;
  /** Font size follows the screen width (lib/app/uiScale); off once a manual size is picked. */
  fontSizeAuto: boolean;
  setFontSizeAuto: (on: boolean) => void;
  /** App font family ('' = the system font), lib/app/appFont loads it. */
  fontFamily: string;
  setFontFamily: (name: string) => void;

  setView: (view: AppView) => void;
  setLoading: (loading: boolean) => void;
  showNotification: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
  hideNotification: () => void;
  showErpPermissionDialog: (payload?: { title?: string; message?: string; details?: string }) => void;
  hideErpPermissionDialog: () => void;
  setAddAccountModalOpen: (open: boolean, initialChannel?: string, initialProxyId?: number | null) => void;
  toggleConversationInfo: () => void;
  setShowGroupBoard: (open: boolean) => void;
  toggleIntegrationQuickPanel: () => void;
  toggleAIQuickPanel: () => void;
  toggleNotesPanel: () => void;
  setShowNotesPanel: (open: boolean) => void;
  setAiSuggestionsEnabled: (enabled: boolean) => void;
  setAiSuggestKind: (kind: AiSuggestKind, enabled: boolean) => void;
  setAiSuggestCount: (count: number) => void;
  setAiAutoInjectZaloContext: (enabled: boolean) => void;
  setAiQuickPanelContextCountOverride: (count: number | null) => void;
  setAiThreadAssistant: (threadKey: string, assistantId: string) => void;
  toggleAiDisableForThread: (zaloId: string, threadId: string) => void;
  toggleAiDisableForAccount: (zaloId: string) => void;
  isAiSuggestDisabled: (zaloId: string, threadId: string) => boolean;
  setOpenReminderPanel: (open: boolean) => void;
  toggleSearch: () => void;
  setSearchOpen: (open: boolean) => void;
  setSearchHighlightQuery: (query: string) => void;
  setLabels: (zaloId: string, labels: LabelData[]) => void;

  /**
   * Bulk-load mute + others flags from DB into in-memory cache.
   * Call this whenever the active account changes.
   * A failed read keeps the cached flags (never replaced with an empty set).
   */
  loadFlags: (zaloId: string) => Promise<void>;

  /**
   * Employee mode: reload the flags (muted / "Khác") + labels of the viewed accounts after the connection to the owner's machine
   * is restored (useEmployeeResync). Without `zaloIds` → the open account / the accounts in the merged inbox.
   * Owner / standalone mode: does nothing.
   */
  reloadEmployeeData: (zaloIds?: string[]) => Promise<void>;

  /** Mute a contact. Persists to DB + updates in-memory cache. */
  setMuted: (zaloId: string, contactId: string, until: number) => void;
  /** Unmute a contact. Persists to DB + updates in-memory cache. */
  clearMuted: (zaloId: string, contactId: string) => void;
  /** Returns true if contact is actively muted (checks expiry). Fast in-memory read. */
  isMuted: (zaloId: string, contactId: string) => boolean;
  getMuteUntil: (zaloId: string, contactId: string) => number | undefined;

  setNotifSettings: (settings: Partial<NotifSettings>) => void;

  /** Get notification settings for a specific account (override + fallback to global) */
  getNotifSettingsForAccount: (zaloId: string) => NotifSettings;
  /** Change the settings of one account (saves only the parts that differ from the default, in this machine's localStorage) */
  setNotifSettingsForAccount: (zaloId: string, settings: Partial<NotifSettings>) => Promise<void>;
  /** Remove the account's own settings: the account goes back to the default settings */
  resetNotifSettingsForAccount: (zaloId: string) => void;

  /** Move a contact to Others folder. Persists to DB + updates in-memory cache. */
  addToOthers: (zaloId: string, contactId: string) => void;
  /** Remove a contact from Others folder. Persists to DB + updates in-memory cache. */
  removeFromOthers: (zaloId: string, contactId: string) => void;
  /** Fast in-memory check. */
  isInOthers: (zaloId: string, contactId: string) => boolean;
  /** Hidden conversations on Zalo (even if unlocked): no sound / notifications / unread count. */
  isZaloHidden: (zaloId: string, contactId: string) => boolean;
  /** Hidden and the account is locked → not shown in the list / search. */
  isHiddenLocked: (zaloId: string, contactId: string) => boolean;
  setHiddenUnlocked: (zaloId: string, unlocked: boolean) => void;
  /** Hide again all unlocked accounts (app locked, account switched, 5 minutes of inactivity). */
  lockAllHidden: () => void;
  /** Replace the hidden conversation list of one account (after unlocking / hiding / unhiding). */
  setHiddenThreads: (zaloId: string, contactIds: string[]) => void;
  /**
   * Apply the muted / "Khác" flags changed somewhere else (db:contactFlagsChanged, from the owner's machine or another employee, or the echo of one's own change)
   * to the cache. Does NOT write to the DB. A value that is already the same → state unchanged (no re-render).
   */
  applyContactFlags: (zaloId: string, contactId: string, flags: { is_muted?: number; mute_until?: number; is_in_others?: number; zalo_hidden?: number }) => void;

  // Group info cache
  groupInfoCache: Record<string, Record<string, CachedGroupInfo>>;
  setGroupInfo: (zaloId: string, groupId: string, info: CachedGroupInfo) => void;
  /** setGroupInfo for many groups of one account in ONE update: each update wakes every subscriber of the store. */
  setGroupInfos: (zaloId: string, infos: CachedGroupInfo[]) => void;
  getGroupInfo: (zaloId: string, groupId: string) => CachedGroupInfo | undefined;
  clearGroupInfo: (zaloId: string, groupId: string) => void;

  // ── Merged inbox (merge accounts) ─────────────────────────────────────────────
  mergedInboxMode: boolean;
  /** zaloIds merged into the shared inbox */
  mergedInboxAccounts: string[];
  /** null = show all; zaloId = filter by this account */
  mergedInboxFilterAccount: string | null;
  enterMergedInbox: (accountIds: string[]) => void;
  exitMergedInbox: () => void;
  setMergedInboxFilter: (zaloId: string | null) => void;

  // ── Mobile responsive: Telegram-style single panel ────────────────────────
  /** When true on small screens, show chat detail instead of conversation list */
  mobileShowChat: boolean;
  setMobileShowChat: (show: boolean) => void;

  // ── Pinned integration shortcuts ──────────────────────────────────────────
  pinnedIntegrationShortcuts: PinnedIntegrationShortcut[];
  /** When set, the panel auto-navigates to this integration + action on next open */
  integrationPanelTarget: { integrationId: string; action: string } | null;
  pinIntegrationShortcut: (shortcut: Omit<PinnedIntegrationShortcut, 'id'>) => void;
  unpinIntegrationShortcut: (id: string) => void;
  editPinnedShortcutIcon: (id: string, icon: string) => void;
  setIntegrationPanelTarget: (target: { integrationId: string; action: string } | null) => void;
  /** Open integration panel and navigate directly to a specific integration + action */
  openIntegrationPanelTo: (integrationId: string, action: string) => void;

  /** Initial tab for Analytics page when navigating from other modules */
  analyticsInitialTab: string | null;
  /** Per-account red-dot marker for CRM friend requests tab */
  crmRequestUnseenByAccount: Record<string, boolean>;
  setAnalyticsInitialTab: (tab: string | null) => void;
  /** Navigate to Analytics page with a specific tab */
  navigateToAnalytics: (tab?: string) => void;
  markCRMRequestUnseen: (zaloId: string) => void;
  clearCRMRequestUnseen: (zaloId: string) => void;
  hasCRMRequestUnseen: (zaloId: string) => boolean;
  hasAnyCRMRequestUnseen: () => boolean;

  // ── Account switcher (Ctrl+Tab) ──────────────────────────────────────────
  // ── Sidebar expanded ────────────────────────────────────────────
  /** Full view: the main menu as a horizontal tab bar above the page, and in Chat the account list instead of the narrow rail.
   *  On by default; the user's choice is saved on this machine (kept across restarts and updates). */
  sidebarExpanded: boolean;
  toggleSidebarExpanded: () => void;
  /** With more than 5 accounts, the account that just received a new message moves to the top of the list (Cài đặt → Hội thoại → Danh sách tài khoản). On by default. */
  accountAutoBump: boolean;
  setAccountAutoBump: (enabled: boolean) => void;
  /** Full view: the account list shows avatars only (collapse button in its header). Collapsed by default, saved on this machine. */
  accountPanelCompact: boolean;
  setAccountPanelCompact: (compact: boolean) => void;

  accountSwitcherOpen: boolean;
  accountSwitcherIndex: number;
  openAccountSwitcher: () => void;
  closeAccountSwitcher: (select?: boolean) => void;
  nextAccountSwitcher: () => void;
  prevAccountSwitcher: () => void;
}

// ─── fontSizeScale persists in localStorage ─────────────────────────────────
// Scale range: 0.75 (12px) → 2 (32px), step 0.05 (5%), default 1 (16px). The constants live in lib/app/uiScale.
export { FONT_SCALE_MIN, FONT_SCALE_MAX, FONT_SCALE_STEP };
const FONT_SCALE_KEY = 'app_fontSizeScale';
const loadFontSizeScale = (): number => {
  try {
    const stored = localStorage.getItem(FONT_SCALE_KEY);
    if (stored !== null) {
      const parsed = Number(stored);
      if (parsed >= FONT_SCALE_MIN && parsed <= FONT_SCALE_MAX) return snapFontScale(parsed);
    }
  } catch {}
  return 1;
};

const FONT_AUTO_KEY = 'app_fontSizeAuto';
// Automatic by default. Someone who already picked a size (the scale key exists) keeps that size.
const loadFontSizeAuto = (): boolean => {
  try {
    const stored = localStorage.getItem(FONT_AUTO_KEY);
    if (stored !== null) return stored === '1';
    return localStorage.getItem(FONT_SCALE_KEY) === null;
  } catch {}
  return true;
};
const applyFontSize = (auto: boolean, scale: number) => {
  applyRootFontPx(rootFontPxFor({ auto, scale, screenWidth: window.screen.width, screenHeight: window.screen.height }));
};

// ─── theme persists in localStorage ─────────────────────────────────────────
// electron/preload.ts (boot screen) reads the same key before the app loads: keep both in step.
const loadThemeMode = (): AppThemeMode => {
  try {
    const stored = localStorage.getItem('app_theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  } catch {}
  // Nothing chosen yet (new install, or never changed): dark, like the window and the boot screen
  return 'dark';
};

/** Light / dark of Windows / macOS (Electron follows the OS: nativeTheme.themeSource is left at 'system'). */
export const systemTheme = (): AppTheme => {
  try {
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
};

const resolveTheme = (mode: AppThemeMode): AppTheme => (mode === 'system' ? systemTheme() : mode);

const FONT_FAMILY_KEY = 'app_fontFamily';
const loadFontFamily = (): string => {
  try {
    return normalizeFontName(localStorage.getItem(FONT_FAMILY_KEY) || '');
  } catch {
    return '';
  }
};

// ─── notifSettings persists in localStorage (not account-specific) ──────────
const loadNotifSettings = (): NotifSettings => {
  try {
    const stored = JSON.parse(localStorage.getItem('app_notifSettings') || '{}');
    return { soundEnabled: true, desktopEnabled: true, volume: 0.6, ...stored };
  } catch {
    return { soundEnabled: true, desktopEnabled: true, volume: 0.6 };
  }
};

// ─── Per-account notification settings: this machine's localStorage (like notifSettings) ──────────────
const loadNotifOverrides = (): Record<string, NotifSettingsOverride> => {
  try {
    return normalizeNotifOverrides(JSON.parse(localStorage.getItem(NOTIF_OVERRIDES_STORAGE_KEY) || '{}'));
  } catch {
    return {};
  }
};

const saveNotifOverrides = (overrides: Record<string, NotifSettingsOverride>) => {
  try { localStorage.setItem(NOTIF_OVERRIDES_STORAGE_KEY, JSON.stringify(overrides)); } catch {}
};

// ─── Pinned shortcuts persist in localStorage ────────────────────────────────
/** The "Tạo vận đơn" pin seeded next to "Gợi ý AI" the first time (contract §6). Removed = never seeded again. */
export const NHANH_SHIP_PIN_FLAG = 'nhanhship_pin_seeded';
export const NHANH_SHIP_CREATE_ORDER_PIN: PinnedIntegrationShortcut = {
  id: 'pin_nhanhship_createOrder',
  integrationId: 'nhanhship',
  integrationType: 'nhanhship',
  integrationName: 'Ship Nhanh',
  action: 'createOrder',
  actionLabel: 'Tạo vận đơn',
  icon: 'truck-plus',
};

/**
 * Adds the Ship Nhanh pin once. `seeded` = the flag is already set (first run happened, even if the shop removed the pin).
 * A pin seeded before the truck got its "+" (icon 'truck') is moved to the new icon.
 */
export function seedNhanhShipPin(
  shortcuts: PinnedIntegrationShortcut[],
  options: { seeded: boolean; markSeeded: () => void },
): PinnedIntegrationShortcut[] {
  const upgraded = shortcuts.some(shortcut => shortcut.id === NHANH_SHIP_CREATE_ORDER_PIN.id && shortcut.icon === 'truck')
    ? shortcuts.map(shortcut => (shortcut.id === NHANH_SHIP_CREATE_ORDER_PIN.id && shortcut.icon === 'truck'
      ? { ...shortcut, icon: NHANH_SHIP_CREATE_ORDER_PIN.icon }
      : shortcut))
    : shortcuts;
  if (options.seeded) return upgraded;
  options.markSeeded();
  if (upgraded.some(shortcut => shortcut.id === NHANH_SHIP_CREATE_ORDER_PIN.id)) return upgraded;
  return [...upgraded, NHANH_SHIP_CREATE_ORDER_PIN];
}

/** "Đơn của khách", seeded once by its own flag, so shops that already got "Tạo vận đơn" get it too. Removed = never seeded again. */
export const NHANH_SHIP_ORDERS_PIN_FLAG = 'nhanhship_orders_pin_seeded';
export const NHANH_SHIP_CUSTOMER_ORDERS_PIN: PinnedIntegrationShortcut = {
  id: 'pin_nhanhship_customerOrders',
  integrationId: NHANH_SHIP_TYPE,
  integrationType: NHANH_SHIP_TYPE,
  integrationName: 'Ship Nhanh',
  action: SHIP_CUSTOMER_ORDERS_ACTION,
  actionLabel: 'Đơn của khách',
  icon: 'truck',
};

const isShipPinOf = (shortcut: PinnedIntegrationShortcut, action: string): boolean =>
  shortcut.integrationType === NHANH_SHIP_TYPE && shortcut.action === action;

/**
 * Adds the "Đơn của khách" pin once, right after "Tạo vận đơn" (at the end when that pin is gone).
 * A pin of the same action the user made by hand (any id) counts as present.
 */
export function seedNhanhShipOrdersPin(
  shortcuts: PinnedIntegrationShortcut[],
  options: { seeded: boolean; markSeeded: () => void },
): PinnedIntegrationShortcut[] {
  if (options.seeded) return shortcuts;
  options.markSeeded();
  if (shortcuts.some(shortcut => isShipPinOf(shortcut, SHIP_CUSTOMER_ORDERS_ACTION))) return shortcuts;
  const createAt = shortcuts.findIndex(shortcut => isShipPinOf(shortcut, SHIP_CREATE_ORDER_ACTION));
  if (createAt < 0) return [...shortcuts, NHANH_SHIP_CUSTOMER_ORDERS_PIN];
  return [...shortcuts.slice(0, createAt + 1), NHANH_SHIP_CUSTOMER_ORDERS_PIN, ...shortcuts.slice(createAt + 1)];
}

/** Drops pins of removed integrations (direct GHN / GHTK, retiredIntegrations.ts): their panel no longer exists. Same array when none. */
export function dropRetiredPins(shortcuts: PinnedIntegrationShortcut[]): PinnedIntegrationShortcut[] {
  const kept = shortcuts.filter(shortcut => !isRetiredIntegrationType(shortcut?.integrationType));
  return kept.length === shortcuts.length ? shortcuts : kept;
}

const seedFlag = (key: string) => ({
  seeded: (() => { try { return !!localStorage.getItem(key); } catch { return false; } })(),
  markSeeded: () => { try { localStorage.setItem(key, '1'); } catch {} },
});

function loadPinnedShortcuts(): PinnedIntegrationShortcut[] {
  let list: PinnedIntegrationShortcut[] = [];
  try {
    const s = localStorage.getItem('integration_pinned_shortcuts');
    if (s) list = JSON.parse(s);
  } catch {}
  const withCreate = seedNhanhShipPin(dropRetiredPins(Array.isArray(list) ? list : []), seedFlag(NHANH_SHIP_PIN_FLAG));
  const next = seedNhanhShipOrdersPin(withCreate, seedFlag(NHANH_SHIP_ORDERS_PIN_FLAG));
  if (next !== list) savePinnedShortcuts(next);
  return next;
}
function savePinnedShortcuts(shortcuts: PinnedIntegrationShortcut[]) {
  try { localStorage.setItem('integration_pinned_shortcuts', JSON.stringify(shortcuts)); } catch {}
}

function loadCRMRequestUnseen(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem('crm_request_unseen_accounts');
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveCRMRequestUnseen(map: Record<string, boolean>) {
  try { localStorage.setItem('crm_request_unseen_accounts', JSON.stringify(map)); } catch {}
}

// ─── AI disabled threads/accounts persist in localStorage ────────────────────
function loadAiDisabledThreads(): Record<string, boolean> {
  try { const s = localStorage.getItem('ai_disabled_threads'); if (s) return JSON.parse(s); } catch {}
  return {};
}
function loadAiDisabledAccounts(): Record<string, boolean> {
  try { const s = localStorage.getItem('ai_disabled_accounts'); if (s) return JSON.parse(s); } catch {}
  return {};
}
function loadAiSuggestionsEnabled(): boolean {
  try { return localStorage.getItem('ai_suggestions_enabled') === 'true'; } catch {}
  return false;
}
function loadAiSuggestKinds(): AiSuggestKinds {
  try { const s = localStorage.getItem('ai_suggest_kinds'); if (s) return normalizeAiSuggestKinds(JSON.parse(s)); } catch {}
  return normalizeAiSuggestKinds(null);
}
function loadAiSuggestCount(): number {
  try { return normalizeComposerSuggestionCount(localStorage.getItem('ai_suggest_count')); } catch {}
  return normalizeComposerSuggestionCount(null);
}
function loadAiAutoInjectZaloContext(): boolean {
  try {
    const stored = localStorage.getItem('ai_auto_inject_zalo_context');
    return stored === null ? true : stored === 'true';
  } catch {}
  return true;
}
function loadAiQuickPanelContextCountOverride(): number | null {
  try {
    const stored = localStorage.getItem('ai_quick_panel_context_count_override');
    if (!stored) return null;
    const parsed = Number(stored);
    if (!Number.isFinite(parsed)) return null;
    return Math.min(100, Math.max(1, Math.round(parsed)));
  } catch {}
  return null;
}
function loadAiThreadAssistantMap(): Record<string, string> {
  try {
    const stored = localStorage.getItem('ai_thread_assistant_map');
    return stored ? JSON.parse(stored) : {};
  } catch {}
  return {};
}

// ─── Account list jumps to the top on a new message: on by default, saved on this machine ───
const ACCOUNT_AUTO_BUMP_KEY = 'app_accountAutoBump';
function loadAccountAutoBump(): boolean {
  try {
    const stored = localStorage.getItem(ACCOUNT_AUTO_BUMP_KEY);
    return stored === null ? true : stored === 'true';
  } catch {}
  return true;
}

// ─── Full view (horizontal main menu): on by default, saved on this machine ───
const SIDEBAR_EXPANDED_KEY = 'app_sidebarExpanded';
function loadSidebarExpanded(): boolean {
  try {
    const stored = localStorage.getItem(SIDEBAR_EXPANDED_KEY);
    return stored === null ? true : stored === 'true';
  } catch {}
  return true;
}

// ─── Full view account list collapsed to avatars: on by default, saved on this machine ───
const ACCOUNT_PANEL_COMPACT_KEY = 'app_accountPanelCompact';
function loadAccountPanelCompact(): boolean {
  try {
    const stored = localStorage.getItem(ACCOUNT_PANEL_COMPACT_KEY);
    return stored === null ? true : stored === 'true';
  } catch {}
  return true;
}

// ─── Helper: write flag to DB via IPC (fire-and-forget) ─────────────────────
/**
 * Save the mute / "Khác" flags. The UI changes first (optimistic); if the write fails (employee lost connection to the owner's machine, no permission…)
 * → `revert()` restores the old state + shows an error. Previously the error was ignored: the UI showed notifications as muted but the owner's machine did not save it.
 */
function persistFlag(
  zaloId: string,
  contactId: string,
  flags: { is_muted?: number; mute_until?: number; is_in_others?: number },
  revert: () => void,
) {
  const fail = (error?: string) => {
    revert();
    useAppStore.getState().showNotification(tr('Không lưu được thay đổi{{v1}}', { v1: error ? `: ${error}` : '' }), 'error');
  };
  DataAccessor.setContactFlags({ zaloId, contactId, flags })
    .then((res: any) => { if (res && res.success === false) fail(res.error); })
    .catch((err: any) => fail(err?.message));
}

export const useAppStore = create<AppStore>((set, get) => ({
  view: 'dashboard',
  activePluginPage: null,
  openPluginPage: (pluginId, pageId) => set({ view: 'plugin', activePluginPage: { pluginId, pageId } }),
  openPluginHub: () => set({ view: 'plugin', activePluginPage: null }),
  pluginHubTab: 'installed',
  setPluginHubTab: (tab) => set({ pluginHubTab: tab }),
  pluginHubSection: 'plugins',
  setPluginHubSection: (section) => set({ pluginHubSection: section }),
  activePluginPanel: null,
  setActivePluginPanel: (panel) => set(panel
    ? { activePluginPanel: panel, showConversationInfo: false, showGroupBoard: false, showIntegrationQuickPanel: false, showAIQuickPanel: false, showNotesPanel: false }
    : { activePluginPanel: null }),
  isLoading: false,
  notification: null,
  erpPermissionDialog: null,
  addAccountModalOpen: false,
  addAccountInitialChannel: null,
  addAccountInitialProxyId: null,
  showConversationInfo: false,
  showGroupBoard: false,
  showIntegrationQuickPanel: false,
  showAIQuickPanel: false,
  showNotesPanel: false,
  openReminderPanel: false,
  searchOpen: false,
  searchHighlightQuery: '',
  aiSuggestionsEnabled: loadAiSuggestionsEnabled(),
  aiSuggestKinds: loadAiSuggestKinds(),
  aiSuggestCount: loadAiSuggestCount(),
  aiAutoInjectZaloContext: loadAiAutoInjectZaloContext(),
  aiQuickPanelContextCountOverride: loadAiQuickPanelContextCountOverride(),
  aiThreadAssistantMap: loadAiThreadAssistantMap(),
  aiSuggestDisabledThreads: loadAiDisabledThreads(),
  aiSuggestDisabledAccounts: loadAiDisabledAccounts(),
  quickChatOpen: false,
  quickChatTarget: null,
  quickChatZaloId: null,
  quickChatThread: null,
  labels: {},
  labelsVersionMap: {},
  labelsFetchedAt: {},
  mutedThreads: {},
  notifSettings: loadNotifSettings(),
  notifSettingsOverrides: loadNotifOverrides(),
  themeMode: loadThemeMode(),
  theme: resolveTheme(loadThemeMode()),
  fontFamily: loadFontFamily(),
  fontSizeScale: loadFontSizeScale(),
  fontSizeAuto: loadFontSizeAuto(),
  groupInfoCache: {},
  othersConversations: {},
  hiddenConversations: {},
  hiddenUnlocked: {},
  mergedInboxMode: false,
  mergedInboxAccounts: [],
  mergedInboxFilterAccount: null,
  pinnedIntegrationShortcuts: loadPinnedShortcuts(),
  integrationPanelTarget: null,
  analyticsInitialTab: null as string | null,
  crmRequestUnseenByAccount: loadCRMRequestUnseen(),
  sidebarExpanded: loadSidebarExpanded(),
  accountAutoBump: loadAccountAutoBump(),
  accountPanelCompact: loadAccountPanelCompact(),
  accountSwitcherOpen: false,
  accountSwitcherIndex: 0,

  toggleSidebarExpanded: () => {
    const next = !get().sidebarExpanded;
    try { localStorage.setItem(SIDEBAR_EXPANDED_KEY, String(next)); } catch {}
    set({ sidebarExpanded: next });
  },

  setAccountAutoBump: (enabled) => {
    try { localStorage.setItem(ACCOUNT_AUTO_BUMP_KEY, String(enabled)); } catch {}
    set({ accountAutoBump: enabled });
  },

  setAccountPanelCompact: (compact) => {
    try { localStorage.setItem(ACCOUNT_PANEL_COMPACT_KEY, String(compact)); } catch {}
    set({ accountPanelCompact: compact });
  },

  openQuickChat: (opts) => set({
    quickChatOpen: true,
    quickChatTarget: opts?.target ?? null,
    quickChatZaloId: opts?.zaloId ?? null,
  }),
  closeQuickChat: () => set({ quickChatOpen: false, quickChatTarget: null, quickChatZaloId: null, quickChatThread: null }),
  setQuickChatThread: (thread) => set((state) => {
    const current = state.quickChatThread;
    if (current?.zaloId === thread?.zaloId && current?.threadId === thread?.threadId && current?.threadType === thread?.threadType) return state;
    return { quickChatThread: thread };
  }),

  moveThreadSettings: (zaloId, from, to) => set((s) => {
    const patch: Record<string, any> = {};
    const quick = s.quickChatThread;
    if (quick?.zaloId === zaloId && quick.threadId === from) patch.quickChatThread = { ...quick, threadId: to };

    const muted = s.mutedThreads[zaloId];
    if (muted && from in muted) {
      const { [from]: until, ...rest } = muted;
      patch.mutedThreads = { ...s.mutedThreads, [zaloId]: to in rest ? rest : { ...rest, [to]: until } };
    }
    for (const name of ['othersConversations', 'hiddenConversations'] as const) {
      if (!s[name][zaloId]?.has(from)) continue;
      const ids = new Set(s[name][zaloId]);
      ids.delete(from);
      ids.add(to);
      patch[name] = { ...s[name], [zaloId]: ids };
    }
    for (const [name, storageKey] of [
      ['aiThreadAssistantMap', 'ai_thread_assistant_map'], ['aiSuggestDisabledThreads', 'ai_disabled_threads'],
    ] as const) {
      const oldKey = `${zaloId}_${from}`;
      if (!(oldKey in s[name])) continue;
      const { [oldKey]: value, ...rest } = s[name] as Record<string, any>;
      const next = { [`${zaloId}_${to}`]: value, ...rest };
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch {}
      patch[name] = next;
    }
    return Object.keys(patch).length ? patch : s;
  }),

  setView: (view) => set({ view }),
  setLoading: (isLoading) => set({ isLoading }),
  showNotification: (message, type = 'info') => {
    set({ notification: { message, type } });
    setTimeout(() => set({ notification: null }), 4000);
  },
  hideNotification: () => set({ notification: null }),
  showErpPermissionDialog: (payload) => set({
    erpPermissionDialog: {
      title: payload?.title || tr('Không có quyền thực hiện'),
      message: payload?.message || tr('Tài khoản hiện tại không có quyền thực hiện thao tác ERP này. Vui lòng liên hệ quản trị viên để được cấp quyền phù hợp.'),
      details: payload?.details,
    },
  }),
  hideErpPermissionDialog: () => set({ erpPermissionDialog: null }),
  setAddAccountModalOpen: (addAccountModalOpen, initialChannel, initialProxyId) => set({
    addAccountModalOpen,
    addAccountInitialChannel: initialChannel || null,
    addAccountInitialProxyId: initialProxyId ?? null,
  }),
  toggleConversationInfo: () => set((s) => ({
    showConversationInfo: !s.showConversationInfo,
    showGroupBoard: !s.showConversationInfo ? false : s.showGroupBoard,
    showIntegrationQuickPanel: !s.showConversationInfo ? false : s.showIntegrationQuickPanel,
    showAIQuickPanel: !s.showConversationInfo ? false : s.showAIQuickPanel,
    showNotesPanel: !s.showConversationInfo ? false : s.showNotesPanel,
  })),
  setShowGroupBoard: (open) => set((s) => ({
    showGroupBoard: open,
    showConversationInfo: open ? false : s.showConversationInfo,
    showIntegrationQuickPanel: open ? false : s.showIntegrationQuickPanel,
    showAIQuickPanel: open ? false : s.showAIQuickPanel,
    showNotesPanel: open ? false : s.showNotesPanel,
  })),
  toggleIntegrationQuickPanel: () => set((s) => ({
    showIntegrationQuickPanel: !s.showIntegrationQuickPanel,
    showConversationInfo: !s.showIntegrationQuickPanel ? false : s.showConversationInfo,
    showGroupBoard: !s.showIntegrationQuickPanel ? false : s.showGroupBoard,
    showAIQuickPanel: !s.showIntegrationQuickPanel ? false : s.showAIQuickPanel,
    showNotesPanel: !s.showIntegrationQuickPanel ? false : s.showNotesPanel,
  })),
  toggleAIQuickPanel: () => set((s) => ({
    showAIQuickPanel: !s.showAIQuickPanel,
    showConversationInfo: !s.showAIQuickPanel ? false : s.showConversationInfo,
    showGroupBoard: !s.showAIQuickPanel ? false : s.showGroupBoard,
    showIntegrationQuickPanel: !s.showAIQuickPanel ? false : s.showIntegrationQuickPanel,
    showNotesPanel: !s.showAIQuickPanel ? false : s.showNotesPanel,
  })),
  toggleNotesPanel: () => get().setShowNotesPanel(!get().showNotesPanel),
  setShowNotesPanel: (open) => set(open
    ? { showNotesPanel: true, showConversationInfo: false, showGroupBoard: false, showIntegrationQuickPanel: false, showAIQuickPanel: false, activePluginPanel: null }
    : { showNotesPanel: false }),
  setAiSuggestionsEnabled: (enabled) => {
    try { localStorage.setItem('ai_suggestions_enabled', String(enabled)); } catch {}
    // Suggestions currently shown in the composer: hooks/chat/useAiReplySuggestions drops them itself when turned off
    set({ aiSuggestionsEnabled: enabled });
  },
  setAiSuggestKind: (kind, enabled) => set((s) => {
    const next = { ...s.aiSuggestKinds, [kind]: enabled };
    try { localStorage.setItem('ai_suggest_kinds', JSON.stringify(next)); } catch {}
    return { aiSuggestKinds: next };
  }),
  setAiSuggestCount: (count) => {
    const next = normalizeComposerSuggestionCount(count);
    try { localStorage.setItem('ai_suggest_count', String(next)); } catch {}
    set({ aiSuggestCount: next });
  },
  setAiAutoInjectZaloContext: (enabled) => {
    try { localStorage.setItem('ai_auto_inject_zalo_context', String(enabled)); } catch {}
    set({ aiAutoInjectZaloContext: enabled });
  },
  setAiQuickPanelContextCountOverride: (count) => {
    const normalized = count === null
      ? null
      : Math.min(100, Math.max(1, Math.round(Number(count) || 30)));
    try {
      if (normalized === null) localStorage.removeItem('ai_quick_panel_context_count_override');
      else localStorage.setItem('ai_quick_panel_context_count_override', String(normalized));
    } catch {}
    set({ aiQuickPanelContextCountOverride: normalized });
  },
  setAiThreadAssistant: (threadKey, assistantId) => {
    set((s) => {
      const next = { ...s.aiThreadAssistantMap, [threadKey]: assistantId };
      try { localStorage.setItem('ai_thread_assistant_map', JSON.stringify(next)); } catch {}
      return { aiThreadAssistantMap: next };
    });
  },
  toggleAiDisableForThread: (zaloId, threadId) => set((s) => {
    const key = `${zaloId}_${threadId}`;
    const next = { ...s.aiSuggestDisabledThreads };
    if (next[key]) { delete next[key]; } else { next[key] = true; }
    try { localStorage.setItem('ai_disabled_threads', JSON.stringify(next)); } catch {}
    return { aiSuggestDisabledThreads: next };
  }),
  toggleAiDisableForAccount: (zaloId) => set((s) => {
    const next = { ...s.aiSuggestDisabledAccounts };
    if (next[zaloId]) { delete next[zaloId]; } else { next[zaloId] = true; }
    try { localStorage.setItem('ai_disabled_accounts', JSON.stringify(next)); } catch {}
    return { aiSuggestDisabledAccounts: next };
  }),
  isAiSuggestDisabled: (zaloId, threadId) => {
    const s = get();
    if (!s.aiSuggestionsEnabled) return true;
    if (s.aiSuggestDisabledAccounts[zaloId]) return true;
    if (s.aiSuggestDisabledThreads[`${zaloId}_${threadId}`]) return true;
    return false;
  },
  setOpenReminderPanel: (open) => set({ openReminderPanel: open }),
  toggleSearch: () => set((s) => ({ searchOpen: !s.searchOpen })),
  setSearchOpen: (open) => set((s) => ({ searchOpen: open, searchHighlightQuery: open ? s.searchHighlightQuery : '' })),
  setSearchHighlightQuery: (query) => set({ searchHighlightQuery: query }),
  setLabels: (zaloId, ls) => set((s) => ({ labels: { ...s.labels, [zaloId]: ls } })),
  setLabelsVersion: (zaloId, version) => set((s) => ({ labelsVersionMap: { ...s.labelsVersionMap, [zaloId]: version } })),

  // ─── Labels cache (12h TTL, errors cached for 5 mins) ──────────────────
  fetchLabelsWithCache: async (zaloId, auth, force) => {
    const CACHE_TTL = 12 * 60 * 60 * 1000; // 12 hours for success
    const ERROR_CACHE_TTL = 5 * 60 * 1000; // 5 minutes for errors (don't retry too fast)
    
    const state = get();
    const lastFetched = state.labelsFetchedAt[zaloId] || 0;
    const cached = state.labels[zaloId];
    const cachedVersion = state.labelsVersionMap[zaloId] || 0;

    // Return cache if fresh enough and not forced
    if (!force && cached && (Date.now() - lastFetched) < CACHE_TTL) {
      return { labels: cached, version: cachedVersion };
    }

    // If we recently fetched (within error TTL), return cache to prevent spam
    if (!force && (Date.now() - lastFetched) < ERROR_CACHE_TTL) {
      return { labels: cached || [], version: cachedVersion };
    }

    // Employee mode: labels from Boss REST API
    if (useEmployeeStore.getState().mode === 'employee') {
      try {
        const res = await DataAccessor.getLocalLabels({ zaloId });
        // Error: do NOT cache (previously an error meant empty labels for 12 h) and keep the current labels. Do not stamp
        // labelsFetchedAt → the next account switch / reconnect asks the owner's machine again.
        if (isReadFailure(res)) return { labels: cached || [], version: cachedVersion };
        const labels = (res?.labels || []).map((l: any) => ({
          id: l.id,
          text: l.name || '',
          color: l.color || '#6b7280',
          emoji: l.emoji || '',
          conversations: [],
          textKey: `label_${l.id}`,
          offset: 0,
          createTime: Date.now(),
        }));
        set((s) => ({
          labels: { ...s.labels, [zaloId]: labels },
          labelsVersionMap: { ...s.labelsVersionMap, [zaloId]: 0 },
          labelsFetchedAt: { ...s.labelsFetchedAt, [zaloId]: Date.now() },
        }));
        return { labels, version: 0 };
      } catch {
        // Employee machines have no Zalo session: do not fall through to calling the Zalo API (that error would then be cached for 5 minutes)
        return { labels: cached || [], version: cachedVersion };
      }
    }

    // Fetch from Zalo API
    try {
      const ipc = (window as any).electronAPI;
      const res = await ipc?.zalo?.getLabels({ auth });

      if (res?.success === false) {
        // Cache the error
        set((s) => ({
          labelsFetchedAt: { ...s.labelsFetchedAt, [zaloId]: Date.now() },
        }));
        return { labels: cached || [], version: cachedVersion };
      }
      
      if (res?.response?.labelData) {
        const labels = res.response.labelData;
        const version = res.response.version || 0;
        set((s) => ({
          labels: { ...s.labels, [zaloId]: labels },
          labelsVersionMap: { ...s.labelsVersionMap, [zaloId]: version },
          labelsFetchedAt: { ...s.labelsFetchedAt, [zaloId]: Date.now() },
        }));
        return { labels, version };
      }
      
      // No labelData in response - cache empty result
      set((s) => ({
        labels: { ...s.labels, [zaloId]: [] },
        labelsFetchedAt: { ...s.labelsFetchedAt, [zaloId]: Date.now() },
      }));
      return { labels: [], version: cachedVersion };
      
    } catch (err) {
      // Cache the error timestamp to prevent retry spam
      set((s) => ({
        labelsFetchedAt: { ...s.labelsFetchedAt, [zaloId]: Date.now() },
      }));
      
      // Return whatever cache we have
      return { labels: cached || [], version: cachedVersion };
    }
  },

  // ─── Bulk load flags from DB ─────────────────────────────────────────
  loadFlags: async (zaloId) => {
    try {
      const res = await DataAccessor.getContactsWithFlags(zaloId);
      // Error (employee: lost connection to the owner's machine) → keep the current flags: replacing them with empty would leave "Khác" empty and make a
      // muted conversation ring again. reloadEmployeeData reloads when the connection is restored.
      if (!res?.success) return;

      const newMuted: Record<string, number> = {};
      const othersSet = new Set<string>();
      const hiddenSet = new Set<string>();

      for (const row of (res.rows || [])) {
        // Mute: is_muted=1 (indefinite) OR mute_until > now (timed)
        if (row.is_muted === 1) {
          newMuted[row.contact_id] = 0; // indefinite
        } else if (row.mute_until > 0 && row.mute_until > Date.now()) {
          newMuted[row.contact_id] = row.mute_until;
        }
        // "Khác" folder: is_in_others=1 or telegram_archived=1
        if (row.is_in_others === 1 || row.telegram_archived === 1) {
          othersSet.add(row.contact_id);
        }
        // Zalo conversations hidden with a PIN (ZL-03)
        if (Number(row.zalo_hidden) === 1) hiddenSet.add(row.contact_id);
      }

      set((s) => ({
        mutedThreads: { ...s.mutedThreads, [zaloId]: newMuted },
        othersConversations: { ...s.othersConversations, [zaloId]: othersSet },
        hiddenConversations: { ...s.hiddenConversations, [zaloId]: hiddenSet },
      }));
    } catch {}
  },

  reloadEmployeeData: async (zaloIds) => {
    if (useEmployeeStore.getState().mode !== 'employee') return;
    const s = get();
    const activeId = useAccountStore.getState().activeAccountId;
    const ids = (zaloIds && zaloIds.length > 0)
      ? zaloIds
      : (s.mergedInboxMode && s.mergedInboxAccounts.length > 0 ? s.mergedInboxAccounts : (activeId ? [activeId] : []));
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return;
    const accounts = useAccountStore.getState().accounts;
    await Promise.allSettled(unique.flatMap((zaloId) => {
      const tasks: Promise<unknown>[] = [get().loadFlags(zaloId)];
      // Labels are only loaded for Zalo accounts (like ConversationList). `force`: labels cached before the connection was lost may
      // have changed on the owner's machine; the employee branch does not use auth.
      if (isZalo(accounts.find((a) => a.zalo_id === zaloId)?.channel)) {
        tasks.push(get().fetchLabelsWithCache(zaloId, null, true));
      }
      return tasks;
    }));
  },

  // ─── Mute ────────────────────────────────────────────────────────────
  setMuted: (zaloId, contactId, until) => {
    const previous = get().mutedThreads[zaloId]?.[contactId];
    // until=0 → indefinite, until>0 → epoch ms expiry
    set((s) => ({
      mutedThreads: { ...s.mutedThreads, [zaloId]: { ...(s.mutedThreads[zaloId] || {}), [contactId]: until } },
    }));
    // Save error → return the previous value (if nobody has changed it since)
    const revert = () => set((s) => {
      if (s.mutedThreads[zaloId]?.[contactId] !== until) return {};
      const next = { ...(s.mutedThreads[zaloId] || {}) };
      if (previous === undefined) delete next[contactId]; else next[contactId] = previous;
      return { mutedThreads: { ...s.mutedThreads, [zaloId]: next } };
    });
    // Persist: is_muted=1 for indefinite, mute_until=epoch for timed
    if (until === 0) {
      persistFlag(zaloId, contactId, { is_muted: 1, mute_until: 0 }, revert);
    } else {
      persistFlag(zaloId, contactId, { is_muted: 0, mute_until: until }, revert);
    }
  },

  clearMuted: (zaloId, contactId) => {
    const previous = get().mutedThreads[zaloId]?.[contactId];
    set((s) => {
      const prev = { ...(s.mutedThreads[zaloId] || {}) };
      delete prev[contactId];
      return { mutedThreads: { ...s.mutedThreads, [zaloId]: prev } };
    });
    persistFlag(zaloId, contactId, { is_muted: 0, mute_until: 0 }, () => set((s) => {
      if (previous === undefined || s.mutedThreads[zaloId]?.[contactId] !== undefined) return {};
      return { mutedThreads: { ...s.mutedThreads, [zaloId]: { ...(s.mutedThreads[zaloId] || {}), [contactId]: previous } } };
    }));
  },

  isMuted: (zaloId, contactId) => {
    const until = (get().mutedThreads[zaloId] || {})[contactId];
    if (until === undefined) return false;
    if (until === 0) return true;          // indefinite
    return Date.now() < until;             // timed
  },

  getMuteUntil: (zaloId, contactId) => (get().mutedThreads[zaloId] || {})[contactId],

  setNotifSettings: (settings) => set((s) => {
    const updated = { ...s.notifSettings, ...settings };
    try { localStorage.setItem('app_notifSettings', JSON.stringify(updated)); } catch {}
    return { notifSettings: updated };
  }),

  getNotifSettingsForAccount: (zaloId) => {
    const state = get();
    return effectiveNotifSettings(state.notifSettings, state.notifSettingsOverrides[zaloId]);
  },

  setNotifSettingsForAccount: async (zaloId, settings) => {
    if (!zaloId) return;
    const state = get();
    const overrides = withAccountNotifSettings(state.notifSettings, state.notifSettingsOverrides, zaloId, settings);
    saveNotifOverrides(overrides);
    set({ notifSettingsOverrides: overrides });
  },

  resetNotifSettingsForAccount: (zaloId) => {
    const current = get().notifSettingsOverrides;
    if (!current[zaloId]) return;
    const overrides = { ...current };
    delete overrides[zaloId];
    saveNotifOverrides(overrides);
    set({ notifSettingsOverrides: overrides });
  },

  setTheme: (mode) => {
    try { localStorage.setItem('app_theme', mode); } catch {}
    set({ themeMode: mode, theme: resolveTheme(mode) });
  },

  syncSystemTheme: () => {
    if (get().themeMode !== 'system') return;
    const theme = systemTheme();
    if (theme !== get().theme) set({ theme });
  },

  setFontFamily: (name) => {
    const fontFamily = normalizeFontName(name);
    try {
      if (fontFamily) localStorage.setItem(FONT_FAMILY_KEY, fontFamily);
      else localStorage.removeItem(FONT_FAMILY_KEY);
    } catch {}
    set({ fontFamily });
  },

  setFontSizeScale: (scale) => {
    try {
      localStorage.setItem(FONT_SCALE_KEY, String(scale));
      localStorage.setItem(FONT_AUTO_KEY, '0');
    } catch {}
    set({ fontSizeScale: scale, fontSizeAuto: false });
    applyFontSize(false, scale);
  },

  setFontSizeAuto: (on) => {
    try { localStorage.setItem(FONT_AUTO_KEY, on ? '1' : '0'); } catch {}
    set({ fontSizeAuto: on });
    applyFontSize(on, get().fontSizeScale);
  },

  // ─── Others folder ───────────────────────────────────────────────────
  addToOthers: (zaloId, contactId) => {
    const wasIn = (get().othersConversations[zaloId] || new Set()).has(contactId);
    set((s) => {
      const prev = new Set(s.othersConversations[zaloId] || []);
      prev.add(contactId);
      return { othersConversations: { ...s.othersConversations, [zaloId]: prev } };
    });
    persistFlag(zaloId, contactId, { is_in_others: 1 }, () => {
      if (wasIn) return;
      set((s) => {
        const prev = new Set(s.othersConversations[zaloId] || []);
        prev.delete(contactId);
        return { othersConversations: { ...s.othersConversations, [zaloId]: prev } };
      });
    });
  },

  removeFromOthers: (zaloId, contactId) => {
    const wasIn = (get().othersConversations[zaloId] || new Set()).has(contactId);
    set((s) => {
      const prev = new Set(s.othersConversations[zaloId] || []);
      prev.delete(contactId);
      return { othersConversations: { ...s.othersConversations, [zaloId]: prev } };
    });
    persistFlag(zaloId, contactId, { is_in_others: 0 }, () => {
      if (!wasIn) return;
      set((s) => {
        const prev = new Set(s.othersConversations[zaloId] || []);
        prev.add(contactId);
        return { othersConversations: { ...s.othersConversations, [zaloId]: prev } };
      });
    });
  },

  isInOthers: (zaloId, contactId) => {
    return (get().othersConversations[zaloId] || new Set()).has(contactId);
  },

  isZaloHidden: (zaloId, contactId) => !!get().hiddenConversations[zaloId]?.has(contactId),

  isHiddenLocked: (zaloId, contactId) => !!get().hiddenConversations[zaloId]?.has(contactId) && !get().hiddenUnlocked[zaloId],

  setHiddenUnlocked: (zaloId, unlocked) => set((s) => {
    if (!zaloId || !!s.hiddenUnlocked[zaloId] === unlocked) return s;
    const next = { ...s.hiddenUnlocked };
    if (unlocked) next[zaloId] = Date.now();
    else delete next[zaloId];
    return { hiddenUnlocked: next };
  }),

  lockAllHidden: () => set((s) => (Object.keys(s.hiddenUnlocked).length === 0 ? s : { hiddenUnlocked: {} })),

  setHiddenThreads: (zaloId, contactIds) => set((s) => ({
    hiddenConversations: { ...s.hiddenConversations, [zaloId]: new Set(contactIds.map(String)) },
  })),

  applyContactFlags: (zaloId, contactId, flags) => {
    if (!zaloId || !contactId || !flags) return;
    set((s) => {
      const patch: Partial<AppStore> = {};
      // Mute: is_muted=1 → forever (0); mute_until > now → until that time; otherwise → unmute.
      // Half missing (only is_muted / only mute_until) → the other half uses the current value.
      if (flags.is_muted !== undefined || flags.mute_until !== undefined) {
        const accountMuted = s.mutedThreads[zaloId] || {};
        const current = accountMuted[contactId];
        const isMuted = flags.is_muted !== undefined ? Number(flags.is_muted) === 1 : current === 0;
        const until = flags.mute_until !== undefined ? Number(flags.mute_until) || 0 : (current && current > 0 ? current : 0);
        const next = isMuted ? 0 : (until > Date.now() ? until : undefined);
        if (next !== current) {
          const updated = { ...accountMuted };
          if (next === undefined) delete updated[contactId];
          else updated[contactId] = next;
          patch.mutedThreads = { ...s.mutedThreads, [zaloId]: updated };
        }
      }
      if (flags.is_in_others !== undefined) {
        const others = s.othersConversations[zaloId];
        const inOthers = Number(flags.is_in_others) === 1;
        if (!!others?.has(contactId) !== inOthers) {
          const updated = new Set(others || []);
          if (inOthers) updated.add(contactId);
          else updated.delete(contactId);
          patch.othersConversations = { ...s.othersConversations, [zaloId]: updated };
        }
      }
      if (flags.zalo_hidden !== undefined) {
        const current = s.hiddenConversations[zaloId];
        const isHidden = Number(flags.zalo_hidden) === 1;
        if (!!current?.has(contactId) !== isHidden) {
          const updated = new Set(current || []);
          if (isHidden) updated.add(contactId);
          else updated.delete(contactId);
          patch.hiddenConversations = { ...s.hiddenConversations, [zaloId]: updated };
        }
      }
      return Object.keys(patch).length > 0 ? patch : s;
    });
  },

  // ─── Merged inbox ────────────────────────────────────────────────────
  enterMergedInbox: (accountIds) => set({ mergedInboxMode: true, mergedInboxAccounts: accountIds, mergedInboxFilterAccount: null, view: 'chat' }),
  exitMergedInbox: () => set({ mergedInboxMode: false, mergedInboxAccounts: [], mergedInboxFilterAccount: null }),
  setMergedInboxFilter: (zaloId) => set({ mergedInboxFilterAccount: zaloId }),

  // ─── Group info cache ─────────────────────────────────────────────────
  setGroupInfo: (zaloId, groupId, info) => set((s) => ({
    groupInfoCache: {
      ...s.groupInfoCache,
      [zaloId]: { ...(s.groupInfoCache[zaloId] || {}), [groupId]: info },
    },
  })),

  setGroupInfos: (zaloId, infos) => {
    if (infos.length === 0) return;
    set((s) => {
      const accountCache = { ...(s.groupInfoCache[zaloId] || {}) };
      for (const info of infos) accountCache[info.groupId] = info;
      return { groupInfoCache: { ...s.groupInfoCache, [zaloId]: accountCache } };
    });
  },

  getGroupInfo: (zaloId, groupId) => {
    return (get().groupInfoCache[zaloId] || {})[groupId];
  },

  clearGroupInfo: (zaloId, groupId) => set((s) => {
    const accountCache = { ...(s.groupInfoCache[zaloId] || {}) };
    delete accountCache[groupId];
    return { groupInfoCache: { ...s.groupInfoCache, [zaloId]: accountCache } };
  }),

  // ─── Mobile responsive ──────────────────────────────────────────────
  mobileShowChat: false,
  setMobileShowChat: (show) => set({ mobileShowChat: show }),

  // ─── Pinned integration shortcuts ──────────────────────────────────────────
  pinIntegrationShortcut: (shortcut) => set((s) => {
    // Prevent duplicates for same integration+action
    const existing = s.pinnedIntegrationShortcuts.find(
      p => p.integrationId === shortcut.integrationId && p.action === shortcut.action
    );
    if (existing) return {};
    const newShortcut: PinnedIntegrationShortcut = {
      ...shortcut,
      id: `pin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    };
    const updated = [...s.pinnedIntegrationShortcuts, newShortcut];
    savePinnedShortcuts(updated);
    return { pinnedIntegrationShortcuts: updated };
  }),

  unpinIntegrationShortcut: (id) => set((s) => {
    const updated = s.pinnedIntegrationShortcuts.filter(p => p.id !== id);
    savePinnedShortcuts(updated);
    return { pinnedIntegrationShortcuts: updated };
  }),

  editPinnedShortcutIcon: (id, icon) => set((s) => {
    const updated = s.pinnedIntegrationShortcuts.map(p => p.id === id ? { ...p, icon } : p);
    savePinnedShortcuts(updated);
    return { pinnedIntegrationShortcuts: updated };
  }),

  setIntegrationPanelTarget: (target) => set({ integrationPanelTarget: target }),

  openIntegrationPanelTo: (integrationId, action) => set({
    integrationPanelTarget: { integrationId, action },
    showIntegrationQuickPanel: true,
    showConversationInfo: false,
    showGroupBoard: false,
  }),

  // ─── Analytics navigation ──────────────────────────────────────────
  setAnalyticsInitialTab: (tab) => set({ analyticsInitialTab: tab }),
  navigateToAnalytics: (tab) => set({ view: 'analytics', analyticsInitialTab: tab || null }),

  markCRMRequestUnseen: (zaloId) => set((s) => {
    if (!zaloId || s.crmRequestUnseenByAccount[zaloId]) return {};
    const next = { ...s.crmRequestUnseenByAccount, [zaloId]: true };
    saveCRMRequestUnseen(next);
    return { crmRequestUnseenByAccount: next };
  }),

  clearCRMRequestUnseen: (zaloId) => set((s) => {
    if (!zaloId || !s.crmRequestUnseenByAccount[zaloId]) return {};
    const next = { ...s.crmRequestUnseenByAccount };
    delete next[zaloId];
    saveCRMRequestUnseen(next);
    return { crmRequestUnseenByAccount: next };
  }),

  hasCRMRequestUnseen: (zaloId) => !!get().crmRequestUnseenByAccount[zaloId],
  hasAnyCRMRequestUnseen: () => Object.values(get().crmRequestUnseenByAccount).some(Boolean),

  // ── Account switcher (Ctrl+Tab) ──────────────────────────────────────────
  // Cards: merged mode → "Tất cả tài khoản" (index 0) + the merged accounts; normal → every account (lib/accounts/accountSwitcher)
  openAccountSwitcher: () => set((s) => {
    const accounts = useAccountStore.getState();
    const list = switcherAccounts(accounts.accounts, s);
    if (s.accountSwitcherOpen) {
      // Ctrl still held + Tab again → advance
      return { accountSwitcherIndex: switcherStep(s.accountSwitcherIndex, switcherItemCount(list.length, s.mergedInboxMode), 1) };
    }
    // Start on what is shown now: the filtered page in merged mode, else the active account
    const startIdx = switcherStartIndex(list, {
      mergedInboxMode: s.mergedInboxMode, mergedInboxAccounts: s.mergedInboxAccounts,
      mergedInboxFilterAccount: s.mergedInboxFilterAccount, activeAccountId: accounts.activeAccountId,
    });
    return { accountSwitcherOpen: true, accountSwitcherIndex: startIdx };
  }),
  closeAccountSwitcher: (select) => set((s) => {
    if (!s.accountSwitcherOpen) return {};
    if (select) {
      const idx = s.accountSwitcherIndex;
      const acc = switcherAccountAt(switcherAccounts(useAccountStore.getState().accounts, s), s.mergedInboxMode, idx);
      // Merged mode: "Tất cả tài khoản" shows every merged page, a page filters the conversations to it
      if (s.mergedInboxMode) {
        if (idx === 0) {
          return { accountSwitcherOpen: false, accountSwitcherIndex: 0, mergedInboxFilterAccount: null };
        }
        if (acc) {
          return { accountSwitcherOpen: false, accountSwitcherIndex: 0, mergedInboxFilterAccount: acc.zalo_id };
        }
      } else {
        const activeId = useAccountStore.getState().activeAccountId;
        if (acc && acc.zalo_id !== activeId) {
          useAccountStore.getState().setActiveAccount(acc.zalo_id);
        }
      }
    }
    return { accountSwitcherOpen: false, accountSwitcherIndex: 0 };
  }),
  nextAccountSwitcher: () => set((s) => {
    const count = switcherItemCount(switcherAccounts(useAccountStore.getState().accounts, s).length, s.mergedInboxMode);
    return { accountSwitcherIndex: switcherStep(s.accountSwitcherIndex, count, 1) };
  }),
  prevAccountSwitcher: () => set((s) => {
    const count = switcherItemCount(switcherAccounts(useAccountStore.getState().accounts, s).length, s.mergedInboxMode);
    return { accountSwitcherIndex: switcherStep(s.accountSwitcherIndex, count, -1) };
  }),
}));
