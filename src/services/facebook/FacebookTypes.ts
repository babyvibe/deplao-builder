/**
 * FacebookTypes.ts
 * All TypeScript interfaces and types for the Facebook integration
 */

import type { FbTemplate } from '../../shared/facebook/facebookTemplate';

// ─── Session & Auth ───────────────────────────────────────────────────────────

export interface FBSessionData {
  fb_dtsg: string;
  fb_dtsg_ag: string;
  jazoest: string;
  hash: string;
  sessionID: string;
  FacebookID: string;
  clientRevision: string;
  cookieFacebook: string;
}

export interface FBLoginResult {
  success?: {
    setCookies: string;
    accessTokenFB: string;
    cookiesKeyValueList: Array<{
      name: string;
      value: string;
      expires?: string;
      domain?: string;
      path?: string;
      secure?: boolean;
      httponly?: boolean;
    }>;
  };
  error?: {
    title: string;
    description: string;
    error_subcode?: number;
    error_code?: number;
    fbtrace_id?: string;
  };
}

// ─── Account ─────────────────────────────────────────────────────────────────

export type FBAccountStatus = 'connected' | 'disconnected' | 'connecting' | 'error' | 'cookie_expired' | 'max_retries';

export interface FBAccountRecord {
  id: string;             // Internal UUID
  facebook_id: string;    // Numeric ID of the Facebook user
  name: string;
  avatar_url: string;
  cookie_encrypted: string;
  session_data: string;   // JSON FBSessionData cached
  status: FBAccountStatus;
  last_cookie_check: number;
  created_at: number;
  updated_at: number;
}

// ─── Thread ───────────────────────────────────────────────────────────────────

export type FBThreadType = 'group' | 'user';

export interface FBThread {
  id: string;               // thread_fbid from Facebook
  account_id: string;
  name: string;
  type: FBThreadType;
  emoji?: string;
  participant_count: number;
  last_message_preview?: string;
  last_message_at?: number;
  unread_count: number;
  /** The conversation list answer had an unread count (unread_count 0 is then real, not a missing field). */
  unread_known?: boolean;
  is_muted: boolean;
  metadata?: Record<string, any>;
  synced_at?: number;
}

export interface FBThreadParticipant {
  id: string;
  name: string;
  avatar?: string;
  nickname?: string;
  isAdmin?: boolean;
}

// ─── Message ──────────────────────────────────────────────────────────────────

export type FBMessageType = 'text' | 'image' | 'video' | 'file' | 'audio' | 'gif' | 'unsent' | 'system';

export interface FBAttachment {
  id?: string;
  type: 'image' | 'video' | 'file' | 'audio' | 'gif';
  url?: string;
  name?: string;
  size?: number;
  mimeType?: string;
  width?: number;
  height?: number;
  duration?: number;
  localPath?: string;
}

export interface FBMessage {
  id: string;               // messageID from Facebook (mid.xxx)
  account_id: string;
  thread_id: string;
  sender_id: string;
  sender_name?: string;
  body: string | null;
  timestamp: number;
  type: FBMessageType;
  attachments: FBAttachment[];
  reply_to_id?: string;
  is_self: boolean;
  is_unsent: boolean;
  reactions: Record<string, string>; // userId → emoji
}

export interface FBMessageRecord {
  id: string;
  account_id: string;
  thread_id: string;
  sender_id: string;
  sender_name?: string;
  body?: string;
  timestamp: number;
  type: string;
  attachments?: string;   // JSON
  reply_to_id?: string;
  is_self: number;
  is_unsent: number;
  reactions?: string;     // JSON
  created_at: number;
}

// ─── Send Options ─────────────────────────────────────────────────────────────

export interface FBSendOptions {
  replyToMessageId?: string;
  /** @mentions: user id + UTF-16 offset / length inside the body (group messages). */
  mentions?: Array<{ userId: string; offset: number; length: number }>;
  /** Sticker id (sent instead of text). */
  stickerId?: string;
  typeAttachment?: 'gif' | 'image' | 'video' | 'file' | 'audio';
  attachmentId?: string | number;
  attachmentIds?: Array<{ id: string | number; type: 'gif' | 'image' | 'video' | 'file' | 'audio' }>;
  typeChat?: 'user' | null; // null = group
}

export interface FBSendResult {
  success: boolean;
  messageId?: string;
  timestamp?: number;
  error?: string;
  /**
   * fbchat-v2 2.3.2: an E2EE send whose server acknowledgement timed out. The
   * message may have been delivered, so it is reported as not successful, is
   * not cached as locally sent and must not be retried automatically.
   * `messageId` is set so a later echo can be matched.
   */
  uncertain?: boolean;
  /**
   * Facebook answered the send with an error: no message was created, so the message may be sent another way
   * (send/facebookSendFallback.ts). Never set for a timeout / lost connection.
   */
  rejected?: boolean;
}

// ─── Attachment Upload ────────────────────────────────────────────────────────

export interface FBAttachmentUploadResult {
  attachmentId: string | number;
  attachmentUrl?: string;
  attachmentType: string;
}

// ─── Reaction ─────────────────────────────────────────────────────────────────

export type FBReactionAction = 'add' | 'remove';

// ─── Thread Management ────────────────────────────────────────────────────────

export interface FBThreadDataResult {
  dataGet: string;
  processingTime: number;
  last_seq_id: string;
  dataAllThread: {
    threadIDList: string[];
    threadNameList: string[];
    countThread: number;
    error?: string;
  };
}

export interface FBMessageRequest {
  senderID: string;
  snippet: string;
  timestamp_precise: string;
}

// ─── MQTT / Realtime ─────────────────────────────────────────────────────────

export interface FBMQTTAttachment {
  id: string | number;
  url: string | null;
  /** 'image' | 'video' | 'audio' | 'file' - detected from __typename */
  attachmentType?: string;
  /** Original filename for file/doc attachments */
  name?: string;
  /** File size in bytes */
  fileSize?: number;
  /** MIME type */
  mimeType?: string;
  // ─── E2EE media download fields ──────────────────────────────────────
  /** Direct path for E2EE media download via bridge */
  directPath?: string;
  /** Media key (base64) for E2EE decryption */
  mediaKey?: string;
  /** Media SHA256 hash (base64) for E2EE verification */
  mediaSha256?: string;
  /** Encrypted media SHA256 hash (base64) for E2EE decryption */
  mediaEncSha256?: string;
  /** Page template message (attachmentType 'template'): text, images, buttons, carousel: see shared/facebook/facebookTemplate.ts */
  template?: FbTemplate;
}

export interface FBMQTTMessage {
  body: string | null;
  timestamp: string;
  userID: string;
  messageID: string;
  replyToID: string;
  type: FBThreadType;
  /** Message mentions */
  mentions?: any[];
  /** Primary attachment (first one - backward compat) */
  attachments: FBMQTTAttachment;
  /** All attachments when message contains multiple (e.g. batch image send) */
  allAttachments?: FBMQTTAttachment[];
  /** ID of the message being replied to (if this is a reply) */
  replyToMessageId?: string;
  /** Sender ID of the message being replied to */
  replyToSenderId?: string;
  /** Text of the message being replied to, as the bridge sends it with the reply */
  replyToText?: string;
  // ─── E2EE fields (set when message comes from E2EE bridge) ──────────────
  /** E2EE chat JID (e.g. "100012345678@msgr") - only for 1:1 encrypted messages */
  chatJid?: string;
  /** E2EE sender JID - sender's identity in encrypted chat */
  senderJid?: string;
  /** Whether this message was decrypted by the E2EE bridge */
  isE2EE?: boolean;
  /** Content the bridge cannot display (view once, payment…) → replacement text, no empty bubble is saved */
  unsupported?: string;
  /** Self-delete timer on Messenger (ms, encrypted chats): Messenger deletes the message, Deplao keeps it and shows the timer */
  ttl?: number;
  /**
   * Thread kind when the source really knows it (MQTT thread key, bridge thread type, E2EE chat JID). `type` above can be a
   * guess; only this value may create the thread row / set the conversation type.
   */
  threadKind?: 'user' | 'group';
}

// ─── E2EE Bridge Types ───────────────────────────────────────────────────────

/** E2EE bridge connection status */
export type FBE2EEStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Configuration passed to the Go bridge's newClient method */
export interface FBE2EEBridgeConfig {
  cookies: Record<string, string>;
  platform: 'facebook';
  logLevel: 'none' | 'error' | 'warn' | 'info' | 'debug';
  e2eeMemoryOnly: boolean;
  devicePath?: string;
  /** Encrypted-at-rest state supplied by Electron secureStorage. */
  deviceData?: string;
}

/** JSON-RPC request sent to the Go bridge */
export interface FBJsonRpcRequest {
  id: number;
  method: string;
  params?: any;
}

/** JSON-RPC success response from the Go bridge */
export interface FBJsonRpcResponse {
  id: number;
  ok: boolean;
  data?: any;
  error?: string;
}

/** Async event emitted by the Go bridge (no `id` field) */
export interface FBJsonRpcEvent {
  event: {
    type: string;
    data: any;
    timestamp: number;
  };
}

/** Payload for sending E2EE messages */
export interface FBE2EESendPayload {
  chatJid: string;
  text: string;
  replyToId?: string;
  replyToSenderJid?: string;
}

/** Result from sending an E2EE message */
export interface FBE2EESendResult {
  messageId?: string;
  timestampMs?: number;
  /** 'unknown' when the bridge timed out waiting for the server (fbchat-v2 2.3.2). */
  deliveryStatus?: 'acknowledged' | 'unknown';
}

/** E2EE message shape from bridge - normalized before passing to handleIncomingMessage */
export interface FBE2EEMessageRaw {
  id: string;
  text: string | null;
  timestampMs: number;
  senderId: string;
  threadId: string;
  chatJid?: string;
  senderJid?: string;
  mentions?: any[];
  attachments?: any[];
  type: 'e2ee';
  /** Content type the bridge cannot display yet (view_once, payment, contact…) */
  unsupported?: string;
  /** Disappearing timer of the chat the message carries (seconds; counted after reading when disappearAfterRead) */
  disappearSeconds?: number;
  disappearAfterRead?: boolean;
  /** Original message being replied to (if this message is a reply) */
  replyTo?: {
    messageId: string;
    senderId: string;
    /** Quoted text (bridge ReplyTo.text) */
    text?: string;
  };
}

export type FBConnectionStatus = 'connected' | 'disconnected' | 'connecting' | 'error' | 'cookie_expired' | 'max_retries';

// ─── IPC Payloads ─────────────────────────────────────────────────────────────

export interface FBAddAccountPayload {
  cookie: string;
}

export interface FBAddAccountWithCredentialsPayload {
  username: string;
  password: string;
  twoFASecret?: string;
  proxyId?: number | null;
}

export interface FBSendMessagePayload {
  accountId: string;
  threadId: string;
  body: string;
  options?: FBSendOptions;
}

export interface FBSendAttachmentPayload {
  accountId: string;
  threadId: string;
  filePath: string;
  body?: string;
  typeChat?: 'user' | null;
}

export interface FBReactionPayload {
  accountId: string;
  messageId: string;
  emoji: string;
  action: FBReactionAction;
}

export interface FBUnsendPayload {
  accountId: string;
  messageId: string;
}

export interface FBGetMessagesPayload {
  accountId: string;
  threadId: string;
  limit?: number;
  offset?: number;
}

export interface FBChangeThreadNamePayload {
  accountId: string;
  threadId: string;
  name: string;
}

export interface FBChangeNicknamePayload {
  accountId: string;
  threadId: string;
  userId: string;
  nickname: string;
}

export interface FBChangeEmojiPayload {
  accountId: string;
  threadId: string;
  emoji: string;
}

// ─── DB Record Types ──────────────────────────────────────────────────────────

export interface FBThreadRecord {
  id: string;
  account_id: string;
  name: string;
  type: string;
  emoji?: string;
  participant_count: number;
  last_message_preview?: string;
  last_message_at?: number;
  unread_count: number;
  is_muted: number;
  metadata?: string;
  synced_at?: number;
}

export interface FBCRMContactRecord {
  id: string;
  fb_account_id: string;
  facebook_user_id: string;
  facebook_thread_id?: string;
  display_name: string;
  avatar_url?: string;
  tag_ids?: string;   // JSON
  notes?: string;     // JSON
  custom_fields?: string; // JSON
  created_at: number;
  updated_at: number;
}
