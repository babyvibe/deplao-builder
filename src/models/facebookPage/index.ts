/**
 * TypeScript shapes of the Facebook Page channel (channel 'facebook_page').
 * Ids are always strings: Page, customer and message ids are longer than a JS number holds. Times are unix ms.
 * A conversation is always one customer: threadId = the customer's Facebook id.
 */

// ─── What the Page line reports ─────────────────────────────────────────────

export type FbpAttachmentType = 'image' | 'gif' | 'video' | 'audio' | 'file' | 'sticker' | 'card';

export interface FbpButton {
  title: string;
  /** web_url | postback | phone_number | feedback_send | other */
  type: string;
  url?: string;
}

export interface FbpCardItem {
  title?: string;
  subtitle?: string;
  image?: string;
  url?: string;
  buttons: FbpButton[];
}

export interface FbpAttachment {
  type: FbpAttachmentType;
  /** Facebook id of the uploaded file. */
  id?: string;
  /** Full size file (CDN link with an end date). */
  url?: string;
  previewUrl?: string;
  expiresAt?: number;
  name?: string;
  mime?: string;
  size?: number;
  /** Size as Facebook writes it ("53 B"): documents carry no number. */
  sizeText?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  // Cards: text with buttons, galleries, shared links
  title?: string;
  subtitle?: string;
  text?: string;
  image?: string;
  buttons?: FbpButton[];
  items?: FbpCardItem[];
  /** Facebook does not show this content to the Page. */
  unavailable?: boolean;
}

export interface FbpReply {
  messageId: string;
  text?: string;
  senderId?: string;
  imageUrl?: string;
}

/** A quick reply the Page offered under its message. */
export interface FbpChoice {
  title: string;
  type?: string;
  image?: string;
}

/** The button or quick reply a customer pressed: their message carries it. */
export interface FbpPressed {
  type: 'button' | 'quick_reply';
  /** The shop's own data of a quick reply. */
  payload?: string;
  /** The message the button belongs to. */
  messageId?: string;
}

interface FbpEventBase {
  threadId: string;
  at: number;
}

export interface FbpMessage extends FbpEventBase {
  kind: 'message';
  messageId: string;
  /** Number the sending client gave the message. */
  clientId?: string;
  senderId: string;
  fromPage: boolean;
  text: string;
  attachments: FbpAttachment[];
  /** true = just happened. false = a list or the history shows it again: store it, announce nothing. */
  fresh: boolean;
  replyTo?: FbpReply;
  forwarded?: boolean;
  unsent?: boolean;
  system?: boolean;
  /** The link beside a line of Facebook; `type`: Facebook's name for what it opens. */
  link?: { url: string; title?: string; type?: string };
  /** Admin who answered from another screen. */
  sentBy?: string;
  /** App that sent it through the official API. */
  appId?: string;
  choices?: FbpChoice[];
  pressed?: FbpPressed;
}

export interface FbpUnsend extends FbpEventBase { kind: 'unsend'; messageId: string }
export interface FbpReaction extends FbpEventBase { kind: 'reaction'; messageId: string; senderId: string; fromPage: boolean; reaction: string }
/** fromPage: the Page itself read the chat on another screen; else the customer saw the messages. */
export interface FbpRead extends FbpEventBase { kind: 'read'; senderId: string; fromPage: boolean; upTo: number }
export interface FbpDelivery extends FbpEventBase { kind: 'delivery'; senderId: string; fromPage: boolean; upTo: number }
export interface FbpThread extends FbpEventBase {
  kind: 'thread';
  /** The Page has read up to here. */
  readAt: number;
  snippet: string;
  lastSenderId: string;
  folder: string;
  picture: string;
  /** The Page cannot answer (left the platform, blocked the Page...). */
  cannotReply: boolean;
}
export interface FbpContact extends FbpEventBase { kind: 'contact'; name: string; picture: string }
/** The conversation came from an ad. No number: Facebook only said that it did. */
export interface FbpFromAd extends FbpEventBase { kind: 'ad'; adIds: string[] }

export type FbpEvent = FbpMessage | FbpUnsend | FbpReaction | FbpRead | FbpDelivery | FbpThread | FbpContact | FbpFromAd;

// ─── A customer ─────────────────────────────────────────────────────────────

/**
 * lives, from, work, school: what the person shows everybody on their own profile. since: how long they have liked the Page. The other four are contact
 * details the admins noted in Business Suite.
 */
export type FbpCustomerLineKind = 'phone' | 'email' | 'birthday' | 'address' | 'lives' | 'from' | 'work' | 'school' | 'since';

/** What Facebook tells the admins of a Page about a customer. */
export interface FbpCustomerCard {
  /** Address of their personal profile. */
  link: string;
  /** `text`: Facebook's own sentence ("Sống ở Hà Nội"), in the language of the admin's account. */
  lines: Array<{ kind: FbpCustomerLineKind; text: string }>;
  /** Their clock: minutes ahead of UTC. null = Facebook does not tell. */
  utcOffset: number | null;
  /** When Facebook told it. */
  readAt: number;
}

// ─── Pages and accounts ─────────────────────────────────────────────────────

/** A Page an admin manages, as the "Your Pages" list gives it. */
export interface FbpManagedPage {
  pageId: string;
  /** Id of the profile that belongs to the Page (its public address). */
  profileId: string;
  name: string;
  avatarUrl: string;
  unread: number;
}

/** Status of a Page account as Deplao reports it (main process → renderer). */
export type FbpAccountStatus = 'stopped' | 'connecting' | 'connected' | 'disconnected' | 'auth_error';

export interface FbpAccountStatusInfo {
  accountId: string;
  status: FbpAccountStatus;
  /** Stable reason id: 'manual', 'signed_out', 'no_host', 'no_access', 'page_changed', 'network'... */
  reason?: string;
  /** Text for the notice, already translated. */
  message?: string;
  /** true when the user stopped the account. */
  manual?: boolean;
  updatedAt: number;
}

/** Progress of the work behind the scenes after connecting. */
export interface FbpSyncProgress {
  /** list = every conversation (first time), missed = messages that came while away, messages = slow fill. */
  phase: 'list' | 'missed' | 'messages';
  done: number;
  total?: number;
  finished: boolean;
}
