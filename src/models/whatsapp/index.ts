/**
 * TypeScript shapes of the WhatsApp bridge contract (docs/bridges/whatsapp-rpc.md, Go side: src/bridge-whatsapp/internal/wajson).
 * Change both together. Times are unix milliseconds, JIDs carry no device part, `phone` = international digits without '+'.
 */

export type WaJidString = string;

export type WaChatType = 'user' | 'lid' | 'group' | 'newsletter' | 'status' | 'broadcast';

/** A person as events name them: `jid` is the identity the event used (phone JID or LID). */
export interface WaPerson {
  jid: WaJidString;
  lid?: WaJidString;
  phone?: string;
}

export interface WaAccount {
  jid: WaJidString;
  lid?: WaJidString;
  phone: string;
  pushName?: string;
  businessName?: string;
  platform?: string;
}

export type WaBridgeState =
  | 'closed' | 'loggedOut' | 'pairing' | 'connecting' | 'connected' | 'disconnected'
  | 'streamReplaced' | 'tempBanned' | 'clientOutdated';

export interface WaTempBan {
  code: number;
  reason: string;
  expireMs?: number;
  expiresAt: number;
}

export interface WaConnectFailure {
  code: number;
  reason: string;
  message?: string;
  errorCode?: string;
}

export interface WaBridgeStatus {
  state: WaBridgeState;
  opened: boolean;
  loggedIn: boolean;
  connected: boolean;
  pairing?: 'qr' | 'phone';
  account?: WaAccount;
  proxy: boolean;
  passive?: boolean;
  tempBan?: WaTempBan;
  lastError?: WaConnectFailure;
}

export interface WaMessageRef {
  chat: WaJidString;
  id: string;
  sender?: WaJidString;
  fromMe?: boolean;
  timestamp?: number;
}

export interface WaMediaRef {
  mediaType: 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'history' | 'appstate' | 'link-thumbnail' | 'sticker-pack' | 'newsletter';
  directPath: string;
  url?: string;
  mediaKey?: string;
  fileSha256?: string;
  fileEncSha256?: string;
  fileLength?: number;
  mimetype?: string;
}

export type WaAttachmentKind = 'image' | 'video' | 'gif' | 'audio' | 'voice' | 'document' | 'sticker';

export interface WaAttachment {
  kind: WaAttachmentKind;
  mimetype?: string;
  fileName?: string;
  size?: number;
  width?: number;
  height?: number;
  durationSec?: number;
  pageCount?: number;
  waveform?: string;
  thumbnail?: string;
  animated?: boolean;
  lottie?: boolean;
  mediaRef: WaMediaRef;
}

export interface WaLocation {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
  url?: string;
  live?: boolean;
  accuracyMeters?: number;
}

export interface WaVCard { displayName: string; vcard: string }
export interface WaPoll { name: string; options: string[]; selectableCount: number }
export interface WaLinkPreview { url: string; title?: string; description?: string; thumbnail?: string }
export interface WaQuote { id: string; sender?: WaJidString; chat?: WaJidString; type?: string; text?: string }
export interface WaNewsletterMeta { serverId: number; views?: number; reactions?: Record<string, number> }
export interface WaSystem { kind: 'call' | 'groupNotice' | 'identityChange' | 'ephemeralSetting' | 'e2eNotice' | string; data?: Record<string, any> }

/** Button of a business message (template, buttons, list, interactive). */
export interface WaTemplateButton {
  kind: 'url' | 'call' | 'reply' | 'copy' | 'list' | 'other' | string;
  text: string;
  url?: string;
  phone?: string;
  code?: string;
}

export interface WaTemplateRow { title: string; description?: string; section?: string }

/** Business message parts around the body (the body itself is Message.text). */
export interface WaTemplate {
  kind: 'template' | 'hsm' | 'buttons' | 'list' | 'interactive' | 'product' | 'order' | string;
  title?: string;
  footer?: string;
  buttons?: WaTemplateButton[];
  rows?: WaTemplateRow[];
}

export type WaMessageType =
  | 'text' | 'image' | 'video' | 'gif' | 'voice' | 'audio' | 'document' | 'sticker' | 'location' | 'contact'
  | 'poll' | 'event' | 'system' | 'unsupported' | 'unavailable';

export interface WaMessage {
  id: string;
  chat: WaJidString;
  chatType: WaChatType;
  sender: WaJidString;
  senderLid?: WaJidString;
  senderPhone?: string;
  pushName?: string;
  /** Verified business name of the sender (business accounts). */
  verifiedName?: string;
  fromMe: boolean;
  isGroup?: boolean;
  timestamp: number;
  type: WaMessageType;
  text?: string;
  attachments?: WaAttachment[];
  location?: WaLocation;
  contacts?: WaVCard[];
  poll?: WaPoll;
  linkPreview?: WaLinkPreview;
  quote?: WaQuote;
  mentions?: WaJidString[];
  mentionAll?: boolean;
  newsletter?: WaNewsletterMeta;
  system?: WaSystem;
  template?: WaTemplate;
  forwarded?: boolean;
  forwardingScore?: number;
  viewOnce?: boolean;
  ephemeral?: boolean;
  expirationSec?: number;
  history?: boolean;
  edited?: boolean;
}

export interface WaContact {
  jid: WaJidString;
  lid?: WaJidString;
  phone?: string;
  fullName?: string;
  firstName?: string;
  pushName?: string;
  businessName?: string;
  about?: string;
  pictureId?: string;
  isBusiness?: boolean;
  blocked?: boolean;
}

export interface WaParticipant {
  jid: WaJidString;
  lid?: WaJidString;
  phone?: string;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  displayName?: string;
  error?: number;
}

export interface WaGroup {
  jid: WaJidString;
  name: string;
  nameSetAt?: number;
  nameSetBy?: WaJidString;
  topic?: string;
  topicId?: string;
  topicSetAt?: number;
  topicSetBy?: WaJidString;
  owner?: WaPerson;
  createdAt?: number;
  isAnnounce?: boolean;
  isLocked?: boolean;
  isEphemeral?: boolean;
  ephemeralSec?: number;
  isParent?: boolean;
  parentJid?: WaJidString;
  isDefaultSubGroup?: boolean;
  isJoinApprovalRequired?: boolean;
  memberAddMode?: 'admin_add' | 'all_member_add';
  addressingMode?: 'pn' | 'lid';
  size?: number;
  participants?: WaParticipant[];
}

export type WaReceiptType = 'delivered' | 'read' | 'read-self' | 'played' | 'played-self' | 'sender' | 'retry' | 'other';

export interface WaReceipt {
  chat: WaJidString;
  sender: WaPerson;
  isGroup?: boolean;
  fromMe?: boolean;
  ids: string[];
  type: WaReceiptType;
  timestamp: number;
}

export interface WaChatState {
  chat: WaJidString;
  action: 'pin' | 'archive' | 'mute' | 'read' | 'star' | 'delete' | 'deleteForMe' | 'label' | 'labelEdit';
  timestamp: number;
  fromFullSync?: boolean;
  pinned?: boolean;
  archived?: boolean;
  mutedUntil?: number;
  read?: boolean;
  starred?: boolean;
  messageId?: string;
  sender?: WaJidString;
  fromMe?: boolean;
  labelId?: string;
  labeled?: boolean;
  labelName?: string;
  labelColor?: number;
  deleted?: boolean;
}

export interface WaChat {
  jid: WaJidString;
  type: WaChatType;
  name?: string;
  pinned?: boolean;
  archived?: boolean;
  mutedUntil?: number;
  unreadCount?: number;
  markedUnread?: boolean;
  ephemeralSec?: number;
  lastMessageAt?: number;
}

export interface WaNewsletter {
  jid: WaJidString;
  name: string;
  description?: string;
  subscribers?: number;
  pictureId?: string;
  role?: 'owner' | 'admin' | 'subscriber' | 'guest';
  muted?: boolean;
  verified?: boolean;
  state?: string;
  inviteCode?: string;
}

// ─── Session events (7.1) ─────────────────────────────────────────────────

export interface WaQrEvent { code: string; timeoutMs: number }
export interface WaPairErrorEvent {
  reason: 'timeout' | 'pair-failed' | 'passkey' | 'client-outdated' | 'scanned-without-multidevice' | 'unexpected-state' | string;
  message?: string;
  fatal: boolean;
  continuation?: boolean;
}
export interface WaPasskeyRequestEvent { publicKey: Record<string, any> }
export interface WaPasskeyConfirmationEvent { code: string; skipHandoffUx?: boolean }
export interface WaDisconnectedEvent { reason: 'server' | 'manual'; willReconnect: boolean }
export interface WaKeepAliveEvent { ok: boolean; errorCount?: number; lastSuccess?: number }
export interface WaLoggedOutEvent { reason: string; code: number; onConnect: boolean; errorCode: 'AUTH_EXPIRED' }
export interface WaTemporaryBanEvent { code: number; reason: string; expireMs: number; expiresAt: number; errorCode: 'TEMP_BANNED' }
export interface WaConnectFailureEvent { code: number; reason: string; message?: string; errorCode: string }
export interface WaOfflineSyncPreviewEvent { total: number; messages: number; notifications: number; receipts: number; appDataChanges: number }
export interface WaOfflineSyncCompletedEvent { count: number }
export interface WaReachoutTimelockEvent { active: boolean; enforcementType?: string; endsAt?: number }

/** Session event types handled by the lifecycle service (WhatsAppService) before ingest. */
export const WA_SESSION_EVENT_TYPES = [
  'qr', 'pairSuccess', 'pairError', 'passkeyRequest', 'passkeyConfirmation', 'connected', 'disconnected', 'keepAlive',
  'loggedOut', 'streamReplaced', 'temporaryBan', 'connectFailure', 'clientOutdated', 'streamError',
  'offlineSyncPreview', 'offlineSyncCompleted', 'reachoutTimelock',
] as const;

// ─── Deplao side: account status as the lifecycle service reports it ─────

export type WaAccountState =
  | 'stopped' | 'starting' | 'connecting' | 'connected' | 'disconnected' | 'loggedOut'
  | 'streamReplaced' | 'tempBanned' | 'clientOutdated' | 'failed';

export interface WaAccountStatus {
  accountId: string;
  state: WaAccountState;
  /** Socket up (connected, or connected while a temporary ban is active). */
  online: boolean;
  /** The user disconnected on purpose: no auto reconnect until they reconnect. */
  manual?: boolean;
  /** Offline catch-up finished since the last (re)connect / resume. */
  caughtUp: boolean;
  /** Keep-alive failing: "unstable network" hint. */
  unstable?: boolean;
  tempBan?: { code: number; reason: string; expiresAt: number };
  reachoutTimelock?: { active: boolean; endsAt?: number };
  /** Contract error code of the last failure (AUTH_EXPIRED, TEMP_BANNED, UNSUPPORTED, NETWORK, INTERNAL...). */
  errorCode?: string;
  /** Short user-facing reason (already translated). */
  message?: string;
  updatedAt: number;
}

/** Payload of the 'loginSuccess' wa:event. */
export interface WaLoginSuccess {
  loginId: string;
  accountId: string;
  phone: string;
  name: string;
  isNew: boolean;
}
