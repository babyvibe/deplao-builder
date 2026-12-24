/**
 * Service messages in the chats of a Telegram bot (somebody joined, a new group name, a video chat…): a notice line in the chat, as on a
 * personal account. As ordinary messages they were empty, counted as unread, rang and started the "new message" workflows.
 *
 * The Bot API has one field per kind: https://core.telegram.org/bots/api#message. What somebody sends or pays (a payment, a gift, data from
 * a Web App, a shared contact…) is no notice: it is not listed here and stays a message.
 * Test: src/__tests__/telegram/telegramBotNotices.test.ts
 */
import Logger from '../../../utils/Logger';
import { tr } from '../../../shared/i18n';
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';
import { describeTelegramServiceAction } from '../messages/telegramServiceText';
import { botMessageTopicId, type BotAccount } from './TelegramBotIngressService';
import { botGroupUser, botMemberPicture, markBotGroupMemberLeft, rememberBotGroupMember } from './telegramBotMembers';

export interface BotNotice {
  /** Bot API field it comes from. */
  field: string;
  /** Type of event:groupEvent. */
  type: string;
  text: string;
  /** Bot API users named in the text: their names open the profile. */
  people: any[];
}

// ─── What it says ─────────────────────────────────────────────────────────────

const nameOf = (user: any): string => botGroupUser(user).name || tr('Thành viên');
const namesOf = (users: any[]): string => users.map(nameOf).join(', ');
const isSame = (a: any, b: any): boolean => a?.id != null && a.id === b?.id;

const line = (text: string, ...people: any[]) => ({ text, people: people.filter(person => person?.id != null) });

/** The sentence a personal account shows for the same thing (it knows the MTProto action, not the Bot API field). */
const personalLine = (message: any, className: string, action: object = {}) =>
  line(describeTelegramServiceAction({ action: { className, ...action }, post: message.chat?.type === 'channel' }));

/** Bot API field → the line, given the value of the field and the whole message. */
const NOTICES: Record<string, (value: any, message: any) => { text: string; people: any[] }> = {
  // People
  new_chat_members: (users, message) => line(
    users.length === 1 && isSame(users[0], message.from)
      ? tr('{{names}} đã tham gia nhóm', { names: namesOf(users) })
      : tr('{{v1}} đã được thêm vào nhóm', { v1: namesOf(users) }),
    ...users,
  ),
  community_chat_joined: (_, { from }) => line(tr('{{names}} đã tham gia nhóm', { names: nameOf(from) }), from),
  left_chat_member: (user, message) => line(
    isSame(user, message.from)
      ? tr('{{deletedUserName}} đã rời khỏi nhóm', { deletedUserName: nameOf(user) })
      : tr('{{deletedUserName}} đã bị xoá khỏi nhóm', { deletedUserName: nameOf(user) }),
    user,
  ),
  chat_owner_left: () => line(tr('Chủ sở hữu đã rời đi')),
  chat_owner_changed: value => line(tr('{{name}} là chủ sở hữu mới', { name: nameOf(value.new_owner) }), value.new_owner),

  // The group itself
  group_chat_created: (_, message) => personalLine(message, 'MessageActionChatCreate', { title: message.chat?.title }),
  supergroup_chat_created: (_, message) => personalLine(message, 'MessageActionChannelCreate', { title: message.chat?.title }),
  channel_chat_created: (_, message) => personalLine(message, 'MessageActionChannelCreate', { title: message.chat?.title }),
  migrate_to_chat_id: (_, message) => personalLine(message, 'MessageActionChatMigrateTo'),
  migrate_from_chat_id: (_, message) => personalLine(message, 'MessageActionChannelMigrateFrom'),
  new_chat_title: (title, message) => personalLine(message, 'MessageActionChatEditTitle', { title }),
  new_chat_photo: (_, message) => personalLine(message, 'MessageActionChatEditPhoto'),
  delete_chat_photo: (_, message) => personalLine(message, 'MessageActionChatDeletePhoto'),
  chat_background_set: () => line(tr('Hình nền cuộc trò chuyện đã được thay đổi')),
  message_auto_delete_timer_changed: (value, message) =>
    personalLine(message, 'MessageActionSetMessagesTTL', { period: value.message_auto_delete_time }),
  community_chat_added: () => line(tr('Đã được thêm vào một cộng đồng Telegram')),
  community_chat_removed: () => line(tr('Đã được gỡ khỏi cộng đồng Telegram')),
  paid_message_price_changed: () => line(tr('Phí nhắn tin bằng Telegram Stars đã thay đổi')),
  direct_message_price_changed: () => line(tr('Phí nhắn tin bằng Telegram Stars đã thay đổi')),
  paid_messages_waived: () => line(tr('Phí nhắn tin bằng Telegram Stars đã thay đổi')),

  // Video chats (a live stream in a channel)
  video_chat_scheduled: (_, message) => personalLine(message, 'MessageActionGroupCallScheduled'),
  video_chat_started: (_, message) => personalLine(message, 'MessageActionGroupCall'),
  // Without a duration the sentence reads "started"
  video_chat_ended: (value, message) => personalLine(message, 'MessageActionGroupCall', { duration: Math.max(1, Number(value.duration) || 0) }),
  video_chat_participants_invited: (_, message) => personalLine(message, 'MessageActionInviteToGroupCall'),

  // Topics
  forum_topic_created: (topic, message) => personalLine(message, 'MessageActionTopicCreate', { title: topic.name }),
  forum_topic_edited: (topic, message) => personalLine(message, 'MessageActionTopicEdit', { title: topic.name }),
  forum_topic_closed: () => line(tr('Chủ đề đã được đóng')),
  forum_topic_reopened: () => line(tr('Chủ đề đã được mở lại')),
  general_forum_topic_hidden: () => line(tr('Chủ đề General đã được ẩn')),
  general_forum_topic_unhidden: () => line(tr('Chủ đề General đã được hiện lại')),

  // Things in the chat
  pinned_message: (_, message) => personalLine(message, 'MessageActionPinMessage'),
  poll_option_added: (option, { from }) => line(
    tr('{{fromName}} đã thêm “{{optionText}}” vào bình chọn', { fromName: nameOf(from), optionText: option.option_text || tr('một lựa chọn mới') }),
    from,
  ),
  poll_option_deleted: (option, { from }) => line(
    tr('{{fromName}} đã xoá “{{optionText}}” khỏi bình chọn', { fromName: nameOf(from), optionText: option.option_text || '…' }),
    from,
  ),
  checklist_tasks_done: (_, { from }) => line(tr('{{name}} đã cập nhật danh sách việc cần làm', { name: nameOf(from) }), from),
  checklist_tasks_added: (_, { from }) => line(tr('{{name}} đã cập nhật danh sách việc cần làm', { name: nameOf(from) }), from),
  boost_added: (value, { from }) => line(tr('{{name}} đã tặng {{count}} lượt boost', { name: nameOf(from), count: Number(value.boost_count) || 1 }), from),
  giveaway_created: () => line(tr('Đã tạo giveaway')),
  giveaway_completed: () => line(tr('Giveaway đã kết thúc')),
  proximity_alert_triggered: ({ traveler, watcher, distance }) => line(
    tr('{{v1}} đang ở cách {{v2}} {{distance}} m', { v1: nameOf(traveler), v2: nameOf(watcher), distance: Number(distance) || 0 }), traveler, watcher,
  ),

  // Between one person and the bot
  write_access_allowed: (_, { from }) => line(tr('{{name}} đã cho phép bot nhắn tin', { name: nameOf(from) }), from),
  connected_website: (site, { from }) => line(tr('{{name}} đã đăng nhập {{site}} bằng Telegram', { name: nameOf(from), site: String(site) }), from),
  managed_bot_created: (value, { from }) => line(tr('{{name}} đã tạo bot {{bot}}', { name: nameOf(from), bot: nameOf(value.bot) }), from, value.bot),
};

/** Names the other channels use for the same thing; the rest go by their field. */
const EVENT_TYPES: Record<string, string> = {
  new_chat_members: 'member_join',
  community_chat_joined: 'member_join',
  left_chat_member: 'member_leave',
  new_chat_title: 'title_change',
  new_chat_photo: 'photo_change',
  delete_chat_photo: 'photo_change',
};

/** The notice a Bot API message is, null = an ordinary message. */
export function botServiceNotice(message: any): BotNotice | null {
  const field = Object.keys(NOTICES).find(key => message?.[key] != null);
  return field ? { field, type: EVENT_TYPES[field] || field, ...NOTICES[field](message[field], message) } : null;
}

// ─── What it changes ──────────────────────────────────────────────────────────

/**
 * Name of the chat in the conversation list. A chat not seen yet gets its row here: when the bot is added to a group, that notice is the
 * first thing it receives. Unread count and last message of a chat already listed stay as they are. True = a new row.
 */
function saveChat(accountId: string, chatId: string, message: any, notice: BotNotice, timestamp: number): boolean {
  const db = DatabaseService.getInstance();
  const isPrivate = message.chat.type === 'private';
  const name = String(message.new_chat_title || message.chat.title || (isPrivate ? botGroupUser(message.chat).name : ''));
  const saved = db.queryOne<{ display_name: string }>(
    `SELECT display_name FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, chatId]);
  if (!saved) {
    db.run(`
      INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message, last_message_time, channel)
      VALUES (?, ?, ?, '', 0, ?, 0, ?, ?, 'telegram_bot')
    `, [accountId, chatId, name, isPrivate ? 'user' : 'group', `🔔 ${notice.text}`, timestamp]);
  } else if (name && (notice.type === 'title_change' || !saved.display_name)) {
    db.run(`UPDATE contacts SET display_name = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [name, accountId, chatId]);
  }
  return !saved;
}

/** The Bot API lists only the admins of a group: who came and who left is known from these messages. */
function followMembers(accountId: string, chatId: string, message: any): void {
  const left = String(message.left_chat_member?.id ?? '');
  for (const user of [message.from, ...(message.new_chat_members || [])]) {
    if (user && String(user.id) !== left) rememberBotGroupMember(accountId, chatId, user);
  }
  if (left) markBotGroupMemberLeft(accountId, chatId, left);
}

/**
 * Stores the notice line and tells the windows, once: after an error Telegram hands the same message over again. Nothing here counts as a
 * new message, so nothing turns unread, no notification shows and no workflow starts.
 */
export function receiveBotNotice(account: BotAccount, message: any, notice: BotNotice): void {
  const { accountId } = account;
  const chatId = String(message.chat?.id || '');
  if (!chatId) return;
  const chatType = message.chat.type;
  const msgId = String(message.message_id);
  const timestamp = (Number(message.date) || Math.floor(Date.now() / 1000)) * 1000;
  // Telegram reports the bot's own pins too: only the line
  const quiet = notice.field === 'pinned_message';
  try {
    const db = DatabaseService.getInstance();
    const people = notice.people.map(botGroupUser).map(({ id, name }) => ({ id, dName: name, avatar: botMemberPicture(accountId, chatId, id) }));
    const isNewChat = !quiet && saveChat(accountId, chatId, message, notice, timestamp);
    const stored = db.runChanges(`
      INSERT OR IGNORE INTO messages
        (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, status, channel, attachments, topic_id)
      VALUES (?, ?, ?, ?, 'system', ?, 'system', ?, 0, 'received', 'telegram_bot', ?, ?)
    `, [msgId, accountId, chatId, chatType === 'private' ? 0 : 1, notice.text, timestamp, JSON.stringify(people), botMessageTopicId(message) || null]) > 0;
    if (!stored || quiet) return;

    if (chatType === 'private') {
      // event:groupEvent would make a group of a chat the window does not know yet
      EventBroadcaster.emit('db:unreadChanged', { zaloId: accountId, source: 'telegram_history_batch', threadIds: [chatId] });
      return;
    }
    if (chatType !== 'channel') followMembers(accountId, chatId, message);
    if (isNewChat || notice.type === 'title_change') {
      EventBroadcaster.emit('event:groupInfoUpdate', { zaloId: accountId, groupId: chatId, name: String(message.new_chat_title || message.chat.title || '') });
    }
    const isMembership = notice.type === 'member_join' || notice.type === 'member_leave';
    EventBroadcaster.emit('event:groupEvent', {
      zaloId: accountId,
      channel: 'telegram_bot',
      groupId: chatId,
      eventType: notice.type,
      data: { action: notice.field, updateMembers: isMembership ? people : [] },
      systemMembers: people,
      systemText: notice.text,
      msgId,
      timestamp,
    });
    if (isNewChat || notice.type === 'photo_change') {
      // telegramBotGroups works through TelegramBotChannelService, which calls this file: loaded here, or the three load in a circle
      void import('./telegramBotGroups').then(groups => groups.refreshGroupPicture(accountId, chatId));
    }
  } catch (err: any) {
    Logger.error(`[TelegramBotChannel] ${accountId}: notice ${notice.field} not saved: ${err.message}`);
  }
}
