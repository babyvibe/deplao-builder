/**
 * TypeScript shapes of the Instagram bridge contract (docs/bridges/instagram-rpc.md).
 * Ids are always strings: thread / user ids are large numbers, message ids look like `mid.$...`.
 * Times are unix ms. Login steps keep the snake_case of the Messenger wizard.
 */

// ─── Login ──────────────────────────────────────────────────────────────────

export type IgLoginStepType = 'user_input' | 'display_and_wait' | 'cookies' | 'complete';

export interface IgLoginField {
  id: string;
  name: string;
  description?: string;
  type: 'username' | 'password' | '2fa_code' | 'email' | 'phone_number' | 'select' | string;
  default_value?: string;
  placeholder?: string;
  optional?: boolean;
  pattern?: string;
  min_length?: number;
  max_length?: number;
  options?: string[];
}

export interface IgLoginCookieSource {
  type: 'cookie' | 'local_storage' | 'request_header' | 'request_body' | 'special' | string;
  name: string;
  cookie_domain?: string;
  request_url_regex?: string;
}

export interface IgLoginCookieField {
  id: string;
  required?: boolean;
  sources?: IgLoginCookieSource[];
}

export type IgCookiesKind = 'web_challenge' | 'web_login' | 'captcha';

export interface IgLoginStep {
  type: IgLoginStepType | string;
  step_id: string;
  /** English text from the bridge; the UI translates by `reason`. */
  instructions: string;
  reason?: string;
  user_input?: {
    fields: IgLoginField[];
    attachments?: Array<{ type?: string; filename?: string; content?: string; info?: { mimetype?: string; w?: number; h?: number } }>;
    can_cancel?: boolean;
  };
  display_and_wait?: { type?: 'qr' | 'emoji' | 'code' | 'nothing' | string; data?: string; image_url?: string; can_cancel?: boolean };
  cookies?: {
    kind?: IgCookiesKind | string;
    url: string;
    user_agent?: string;
    fields?: IgLoginCookieField[];
    extract_js?: string;
    wait_for_url_pattern?: string;
  };
}

export interface IgLoginAccount {
  igid: string;
  fbid?: string;
  username: string;
  fullName: string;
  avatarUrl?: string;
}

/** Opaque session blob; Node only reads `igid`. Never log it. */
export type IgSessionState = Record<string, unknown> & { igid?: string };

export interface IgLoginResult {
  step: IgLoginStep;
  account?: IgLoginAccount;
  state?: IgSessionState;
}

// ─── Session ────────────────────────────────────────────────────────────────

export type IgBridgeStatus =
  | 'logged_out' | 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'auth_error' | 'checkpoint';

export interface IgStatus {
  status: IgBridgeStatus;
  loggedIn: boolean;
  connected: boolean;
  igid?: string;
  fbid?: string;
  username?: string;
  fullName?: string;
  avatarUrl?: string;
  seqId?: number;
  hasProxy: boolean;
  loginActive: boolean;
}

/** Status of an account as Deplao reports it (main process → renderer). */
export type IgAccountStatus =
  | 'stopped' | 'connecting' | 'connected' | 'disconnected'
  | 'auth_error' | 'checkpoint' | 'suspended' | 'rate_limited';

export interface IgAccountStatusInfo {
  accountId: string;
  status: IgAccountStatus;
  /** Stable reason id (bridge reason, 'manual', 'missing_state'...). */
  reason?: string;
  /** Vietnamese text for the notice (already translated). */
  message?: string;
  /** Set for checkpoint / suspended: page to open in the Instagram app or site. */
  url?: string;
  /** true when the user stopped the account (manual disconnect). */
  manual?: boolean;
  updatedAt: number;
}

// ─── Messages ───────────────────────────────────────────────────────────────

export type IgMessageKind =
  | 'text' | 'image' | 'video' | 'album' | 'voice' | 'audio' | 'gif' | 'sticker' | 'music_sticker' | 'share'
  | 'raven_image' | 'raven_video' | 'admin' | 'ai' | 'unknown';

export interface IgAttachmentRef {
  threadId: string;
  messageId: string;
  index: number;
  attachmentId?: string;
  mediaId?: string;
  shortcode?: string;
  reelIds?: string[];
  source?: 'message' | 'share' | 'raven' | 'reply';
}

export interface IgAttachment {
  kind: 'image' | 'video' | 'audio' | 'voice' | 'gif' | 'sticker' | 'file';
  ref: IgAttachmentRef;
  url?: string;
  fallbackUrl?: string;
  previewUrl?: string;
  mime?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  waveform?: number[];
  altText?: string;
  fileName?: string;
  size?: number;
  urlExpiresAt?: number;
}

export type IgShareType = 'post' | 'reel' | 'story' | 'profile' | 'link' | 'unknown';

export interface IgShare {
  type: IgShareType;
  title?: string;
  subtitle?: string;
  caption?: string;
  headerTitle?: string;
  headerSubtitle?: string;
  headerIconUrl?: string;
  targetUrl?: string;
  targetId?: string;
  preview?: IgAttachment;
  buttons?: Array<{ title: string; url?: string; type?: string }>;
  media?: IgAttachment[];
  unavailable?: boolean;
}

export interface IgRaven {
  viewMode: 'view_once' | 'view_twice' | 'keep_in_chat';
  expired?: boolean;
  attachment?: IgAttachment;
}

export interface IgAdminText {
  text: string;
  isReactionLog?: boolean;
  links?: string[];
}

export interface IgMention {
  userId: string;
  offset: number;
  /** UTF-16 units. */
  length: number;
  type?: 'person' | 'thread' | 'silent';
}

export interface IgMessage {
  id: string;
  threadId: string;
  /** fbid of the sender. */
  senderId: string;
  senderIgid?: string;
  senderName?: string;
  isSelf: boolean;
  timestamp: number;
  otid?: string;
  kind: IgMessageKind;
  text?: string;
  attachments?: IgAttachment[];
  share?: IgShare;
  raven?: IgRaven;
  admin?: IgAdminText;
  mentions?: IgMention[];
  replyTo?: { messageId: string; senderId?: string; text?: string; kind?: IgMessageKind };
  reactions?: Array<{ senderId: string; emoji: string; timestamp?: number }>;
  isForwarded?: boolean;
  isPinned?: boolean;
  isAi?: boolean;
  editCount?: number;
  editedAt?: number;
  expiresAt?: number;
  viewExpiresAt?: number;
  unsupportedType?: string;
}

export type IgFolder = 'inbox' | 'pending' | 'general' | 'hidden';

export interface IgParticipant {
  id: string;
  igid?: string;
  username?: string;
  fullName?: string;
  avatarUrl?: string;
  isSelf?: boolean;
  isAdmin?: boolean;
  isVerified?: boolean;
  isPrivate?: boolean;
  readAt?: number;
}

export interface IgThread {
  threadId: string;
  igThreadId?: string;
  isGroup: boolean;
  name?: string;
  avatarUrl?: string;
  folder: IgFolder;
  participants?: IgParticipant[];
  adminIds?: string[];
  lastActivity?: number;
  lastMessage?: IgMessage;
  unreadCount?: number;
  markedUnread?: boolean;
  /** 0 = not muted, -1 = forever, else ms. */
  mutedUntil?: number;
  pinned?: boolean;
  readWatermark?: number;
  canReply: boolean;
  disappearingSec?: number;
}

// ─── Events (bridge → Node) ─────────────────────────────────────────────────

export interface IgStateEventData { state: IgSessionState; reason: string }
export interface IgStatusEventData { status: IgBridgeStatus }
export interface IgConnectedEventData { subscribedSeqId?: number; latestSeqId?: number; catchingUp?: boolean }
export interface IgDisconnectedEventData { error?: string; failureCount?: number; willRetry?: boolean }
export interface IgAuthErrorEventData { reason: string; code: 'AUTH_EXPIRED'; message?: string }
export interface IgCheckpointEventData { reason: string; code: string; message?: string; url?: string; recheckInMs?: number }
export interface IgSeqIdEventData { seqId: number; timestamp?: number }
export interface IgMessageEventData { message: IgMessage; source: 'live' | 'catchup' | 'backfill' }
export interface IgBackfillBatchEventData {
  kind: 'mailbox' | 'messages';
  threadId?: string;
  threads?: IgThread[];
  messages?: IgMessage[];
  cursor?: string;
  hasMore: boolean;
}

/** Event types handled by the session layer (InstagramService); the rest go to ingest. */
export const IG_SESSION_EVENT_TYPES = [
  'state', 'status', 'connected', 'disconnected', 'authError', 'checkpoint', 'loggedOut', 'seqId', 'reconnectionState',
] as const;
