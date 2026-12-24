/**
 * Renderer calls of the Telegram group management screens. Every call resolves: `success: false` carries a sentence for the user.
 * - personal account: preload `telegramUser.*`, electron/ipc/telegram/telegramUserIpc.ts;
 * - bot account: preload `telegram.*`, electron/ipc/telegram/telegramBotGroupIpc.ts. Same names, only what the Bot API can do.
 */
import type { TelegramAdminLogEvent, TelegramAdminLogFilter } from './adminLog';
import type { TelegramChatSettings } from './telegramQuickModel';
import type {
  TelegramAdminEntry, TelegramAdminRights, TelegramGroupPerson, TelegramInviteDraft, TelegramInviteLink, TelegramJoinRequest,
  TelegramLinkMember, TelegramMemberPermissions, TelegramMemberStatus, TelegramRestrictedEntry, TelegramSettingChange,
} from './groupManage';

interface ChatRef { accountId: string; chatId: string }
interface PersonRef extends ChatRef { userId: string }
/** Position after the last row of a page. */
export interface TelegramLinkPage { date: number; link: string }
export interface TelegramPersonPage { date: number; userId: string }

type Answer<T = object> = Promise<{ success: boolean; error?: string; code?: string } & Partial<T>>;

export interface TelegramLinkAdminEntry extends TelegramGroupPerson { linksCount: number; revokedCount: number }

export interface TelegramGroupManageApi {
  updateChatSetting: (params: ChatRef & { change: TelegramSettingChange }) => Answer<{ settings: TelegramChatSettings }>;
  /** Telegram's standard reactions. */
  getReactionCatalog: (params: { accountId: string }) => Answer<{ reactions: string[] }>;
  /** Basic group → supergroup; the chat has a new id afterwards. */
  upgradeGroup: (params: ChatRef) => Answer<{ chatId: string }>;

  getInviteLinks: (params: ChatRef & { adminId?: string; revoked?: boolean; offset?: TelegramLinkPage | null; limit?: number }) =>
    Answer<{ links: TelegramInviteLink[]; total: number; next: TelegramLinkPage | null }>;
  getInviteLinkAdmins: (params: ChatRef) => Answer<{ admins: TelegramLinkAdminEntry[] }>;
  /** `link` missing = a new link; `permanent` = the main link (only its name can change). */
  saveInviteLink: (params: ChatRef & { link?: string; draft: TelegramInviteDraft; permanent?: boolean }) => Answer<{ link: TelegramInviteLink }>;
  /** Revokes a link; revoking the main one returns the new main link. */
  stopInviteLink: (params: ChatRef & { link: string }) => Answer<{ link: TelegramInviteLink | null; replacement: TelegramInviteLink | null }>;
  /** `link` missing = every revoked link of the admin. */
  deleteInviteLink: (params: ChatRef & { link?: string; adminId?: string }) => Answer;
  getInviteLinkMembers: (params: ChatRef & { link: string; offset?: TelegramPersonPage | null; limit?: number }) =>
    Answer<{ members: TelegramLinkMember[]; total: number; next: TelegramPersonPage | null }>;

  getJoinRequests: (params: ChatRef & { query?: string; link?: string; offset?: TelegramPersonPage | null; limit?: number }) =>
    Answer<{ requests: TelegramJoinRequest[]; total: number; next: TelegramPersonPage | null }>;
  /** `userIds` missing = everyone waiting. */
  reviewJoinRequests: (params: ChatRef & { userIds?: string[]; approve: boolean; link?: string }) =>
    Answer<{ done: string[]; failed: Array<{ userId: string; error: string }> }>;

  getGroupAdminDetails: (params: ChatRef) => Answer<{ admins: TelegramAdminEntry[] }>;
  getGroupMemberStatus: (params: PersonRef) => Answer<{ status: TelegramMemberStatus }>;
  /** `rights` null = no longer an admin, 'default' = what Telegram gives a new admin; `rank` missing = keep the title. */
  setAdminRights: (params: PersonRef & { rights: Partial<TelegramAdminRights> | 'default' | null; rank?: string }) => Answer;
  setMemberRank: (params: PersonRef & { rank: string }) => Answer;

  getRestrictedMembers: (params: ChatRef & { kind: 'restricted' | 'removed'; query?: string; offset?: number; limit?: number }) =>
    Answer<{ members: TelegramRestrictedEntry[]; total: number; next: number | null }>;
  /** `permissions` null = lift the restriction. */
  restrictMember: (params: PersonRef & { permissions: Partial<TelegramMemberPermissions> | null; untilDate?: number }) => Answer;
  unblockGroupMember: (params: PersonRef & { addBack?: boolean }) => Answer<{ added: boolean; addError: string }>;
  deleteMemberMessages: (params: PersonRef) => Answer<{ marked: number }>;
  /** No password: asks Telegram whether a transfer is possible (`code: 'PASSWORD_NEEDED'` = yes). Boss only. */
  transferOwnership: (params: PersonRef & { password?: string }) => Answer;

  getAdminLog: (params: ChatRef & { filters?: TelegramAdminLogFilter[]; adminIds?: string[]; query?: string; beforeId?: string; limit?: number }) =>
    Answer<{ events: TelegramAdminLogEvent[]; next: string | null }>;
}

/** Reading a group and changing its name, description, picture, main link and people: both kinds of accounts. */
export interface TelegramChatApi {
  getGroupInfo: (params: ChatRef) => Answer<{ info: any }>;
  getGroupMembers: (params: ChatRef & { limit?: number }) => Answer<{ members: any[] }>;
  getChatSettings: (params: ChatRef) => Answer<{ settings: TelegramChatSettings }>;
  editChatTitle: (params: ChatRef & { title: string }) => Answer;
  editChatAbout: (params: ChatRef & { about: string }) => Answer;
  editChatPhoto: (params: ChatRef & { photoPath: string }) => Answer;
  exportChatInvite: (params: ChatRef) => Answer<{ link: string }>;
  revokeInviteLink: (params: ChatRef) => Answer<{ link: string }>;
  /** `allowReturn` = the person may join again with a link; otherwise they stay out until unblocked. */
  deleteChatUser: (params: PersonRef & { allowReturn?: boolean }) => Answer;
  leaveChat: (params: ChatRef) => Answer;
}

export type TelegramBotGroupApi = TelegramChatApi & Pick<TelegramGroupManageApi,
  'updateChatSetting' | 'getGroupAdminDetails' | 'getGroupMemberStatus' | 'setAdminRights' | 'setMemberRank' | 'restrictMember' | 'unblockGroupMember'>;

/** Either account behind one name. Calls a bot does not have are missing: telegramManageAccess hides what needs them. */
export type TelegramManageClient = TelegramBotGroupApi & Partial<TelegramGroupManageApi>;
