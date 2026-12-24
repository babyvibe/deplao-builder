/**
 * What a Bot API Message holds, the way Deplao stores it (messages.content, msg_type, attachments). Used for the messages a bot
 * receives and for the one Telegram hands back after a forward.
 */
import type { TelegramForwardCard } from '../../../shared/telegram/telegramForward';
import { botMessageWords } from '../../../shared/telegram/botMediaLabel';
import { isTelegramMetaAttachment } from '../../../shared/telegram/telegramAttachmentTypes';
import { tr } from '../../../shared/i18n';

export interface BotMessageContent {
  /** Text or caption; '' for media without a caption. */
  content: string;
  msgType: string;
  attachments: any[];
}

/** `poll` attachment of a Bot API Poll. */
export function normalizeBotPollAttachment(poll: any): any {
  return {
    type: 'poll',
    id: String(poll?.id || ''),
    poll_id: String(poll?.id || ''),
    question: String(poll?.question || tr('Bình chọn')),
    closed: !!poll?.is_closed,
    is_closed: !!poll?.is_closed,
    multiple_choice: !!poll?.allows_multiple_answers,
    allows_multiple_answers: !!poll?.allows_multiple_answers,
    quiz: !!poll?.type && poll.type === 'quiz',
    open_answers: !!poll?.allows_add_options,
    allows_add_options: !!poll?.allows_add_options,
    is_anonymous: !!poll?.is_anonymous,
    total_voters: Number(poll?.total_voter_count || 0),
    total_voter_count: Number(poll?.total_voter_count || 0),
    options: (poll?.options || []).map((option: any) => ({
      text: String(typeof option === 'string' ? option : option?.text || ''),
      voters: Number(option?.voter_count || 0),
      voter_count: Number(option?.voter_count || 0),
      persistent_id: String(option?.persistent_id || ''),
    })),
  };
}

/** Preserve Bot API mention entities for text and captions. */
export function getBotMentionAttachments(text: string, entities: any): any[] {
  if (!Array.isArray(entities)) return [];
  return entities
    .filter((entity: any) => entity?.type === 'mention' || entity?.type === 'text_mention')
    .map((entity: any) => {
      const offset = Math.max(0, Number(entity?.offset || 0));
      const length = Math.max(0, Number(entity?.length || 0));
      const userId = entity?.user?.id ?? entity?.user_id ?? '';
      const username = entity?.type === 'mention'
        ? String(text || '').slice(offset, offset + length).replace(/^@/, '')
        : '';
      return {
        type: 'telegram_mention',
        offset,
        length,
        user_id: userId === undefined || userId === null ? '' : String(userId),
        username,
      };
    })
    .filter((mention: any) => mention.length > 0 && mention.offset + mention.length <= String(text || '').length);
}

/** Album marker shared with the user-account path: the UI groups Telegram media by this `telegram_grouped_media` item. */
export function botAlbumAttachments(message: any): any[] {
  return message?.media_group_id ? [{ type: 'telegram_grouped_media', grouped_id: String(message.media_group_id) }] : [];
}

/** Where a forwarded message comes from (Message.forward_origin): the card the personal-account path stores too (getTelegramForwardAttachment). */
export function botForwardAttachments(message: any): TelegramForwardCard[] {
  const origin = message?.forward_origin;
  if (!origin?.type) return [];
  const user = origin.type === 'user' ? origin.sender_user : null;
  const chat = origin.type === 'channel' ? origin.chat : origin.type === 'chat' ? origin.sender_chat : null;
  const date = Number(origin.date);
  return [{
    type: 'telegram_forward',
    from_type: user ? 'user' : chat ? (origin.type === 'channel' ? 'channel' : 'chat') : 'hidden',
    from_id: String((user || chat)?.id ?? ''),
    from_name: user ? botPersonName(user) : chat ? String(chat.title || '') : String(origin.sender_user_name || ''),
    from_username: String((user || chat)?.username || ''),
    post_author: String(origin.author_signature || ''),
    channel_post_id: origin.type === 'channel' && origin.message_id ? String(origin.message_id) : '',
    date: date > 0 ? date * 1000 : 0,
  }];
}

/** Name of a Bot API User (or of a private Chat), '' when it has none. */
export function botPersonName(user: any): string {
  return [user?.first_name, user?.last_name].filter(Boolean).join(' ').trim();
}

/** A stored row, as far as forwarding it needs. */
export interface StoredBotMessage {
  msg_id: string;
  sender_id: string;
  is_sent: number;
  content: string;
  msg_type: string;
  timestamp: number;
  attachments: string;
}

/**
 * Content of the copy Telegram makes of a stored message. Forwarding an album answers with the new ids only, so the copy is put
 * together from the source: same text and files (a file_id stays valid for the bot), its own album marker, and the source card.
 * `source` = who wrote it; a message that was a forward itself keeps its first source, as on Telegram.
 */
export function forwardedBotMessageContent(
  row: StoredBotMessage,
  source: Pick<TelegramForwardCard, 'from_type' | 'from_id' | 'from_name'>,
  albumId: string,
): BotMessageContent {
  let stored: any[] = [];
  try {
    const parsed = JSON.parse(row.attachments || '[]');
    if (Array.isArray(parsed)) stored = parsed;
  } catch { /* unreadable: the text still goes with it */ }
  const card: TelegramForwardCard = stored.find((att) => att?.type === 'telegram_forward') || {
    type: 'telegram_forward',
    ...source,
    from_username: '',
    post_author: '',
    channel_post_id: source.from_type === 'channel' ? row.msg_id : '',
    date: Number(row.timestamp) || 0,
  };
  return {
    content: botMessageWords(row.msg_type, row.content),
    msgType: row.msg_type,
    attachments: [
      ...stored.filter((att) => att?.type !== 'telegram_forward' && att?.type !== 'telegram_grouped_media'),
      ...botAlbumAttachments({ media_group_id: albumId }),
      card,
    ],
  };
}

/** The attachment to download: the largest size of a photo, otherwise the first media item (never a mention or album marker). */
export function botDownloadAttachment(msgType: string, attachments: any[]): any | undefined {
  const media = (attachments || []).filter((att: any) => att?.file_id && !isTelegramMetaAttachment(att));
  return msgType === 'photo' ? media[media.length - 1] : media[0];
}

export function botMessageContent(message: any): BotMessageContent {
  let content = '';
  let msgType = 'text';
  let attachments: any[] = [];

  if (message.text) {
    content = message.text;
    msgType = 'text';
  } else if (message.photo) {
    msgType = 'photo';
    content = message.caption || '';
    attachments = message.photo.map((p: any) => ({
      type: 'photo',
      file_id: p.file_id,
      file_unique_id: p.file_unique_id,
      width: p.width,
      height: p.height,
      file_size: p.file_size,
    }));
  } else if (message.video) {
    msgType = 'video';
    content = message.caption || '';
    attachments = [{
      type: 'video',
      file_id: message.video.file_id,
      file_unique_id: message.video.file_unique_id,
      width: message.video.width,
      height: message.video.height,
      duration: message.video.duration,
      file_size: message.video.file_size,
    }];
  } else if (message.animation) {
    // GIF/Animation
    msgType = 'gif';
    content = message.caption || '';
    attachments = [{
      type: 'gif',
      file_id: message.animation.file_id,
      file_unique_id: message.animation.file_unique_id,
      width: message.animation.width,
      height: message.animation.height,
      duration: message.animation.duration,
      file_size: message.animation.file_size,
      mime_type: message.animation.mime_type || '',
    }];
  } else if (message.document) {
    msgType = 'file';
    content = message.caption || '';
    attachments = [{
      type: 'file',
      file_id: message.document.file_id,
      file_unique_id: message.document.file_unique_id,
      file_name: message.document.file_name,
      mime_type: message.document.mime_type,
      file_size: message.document.file_size,
    }];
  } else if (message.sticker) {
    const isAnimated = message.sticker.is_animated === true;
    const isVideo = message.sticker.is_video === true;
    msgType = 'sticker';
    attachments = [{
      type: 'sticker',
      is_sticker: true,
      sticker_format: isAnimated ? 'tgs' : isVideo ? 'webm' : 'webp',
      mime_type: isAnimated ? 'application/x-tgsticker' : isVideo ? 'video/webm' : 'image/webp',
      file_id: message.sticker.file_id,
      file_unique_id: message.sticker.file_unique_id,
      emoji: message.sticker.emoji,
      width: message.sticker.width,
      height: message.sticker.height,
    }];
  } else if (message.video_note) {
    // Round video message
    msgType = 'video_note';
    attachments = [{
      type: 'video_note',
      file_id: message.video_note.file_id,
      file_unique_id: message.video_note.file_unique_id,
      length: message.video_note.length,
      duration: message.video_note.duration,
      file_size: message.video_note.file_size,
    }];
  } else if (message.audio) {
    msgType = 'audio';
    content = message.caption || '';
    attachments = [{
      type: 'audio',
      file_id: message.audio.file_id,
      duration: message.audio.duration,
      title: message.audio.title,
      file_size: message.audio.file_size,
    }];
  } else if (message.voice) {
    msgType = 'voice';
    content = message.caption || '';
    attachments = [{
      type: 'voice',
      file_id: message.voice.file_id,
      duration: message.voice.duration,
      file_size: message.voice.file_size,
    }];
  } else if (message.contact) {
    msgType = 'contact';
    content = message.contact.phone_number || '';
    attachments = [{
      type: 'contact',
      phone_number: message.contact.phone_number,
      first_name: message.contact.first_name,
      last_name: message.contact.last_name || '',
      user_id: message.contact.user_id || '',
    }];
  } else if (message.location) {
    msgType = 'location';
    content = message.location.title || `${message.location.latitude}, ${message.location.longitude}`;
    attachments = [{
      type: 'location',
      latitude: message.location.latitude,
      longitude: message.location.longitude,
    }];
  } else if (message.venue) {
    msgType = 'venue';
    content = message.venue.title || '';
    attachments = [{
      type: 'venue',
      title: message.venue.title,
      address: message.venue.address || '',
      latitude: message.venue.location?.latitude,
      longitude: message.venue.location?.longitude,
    }];
  } else if (message.poll) {
    msgType = 'telegram.poll';
    content = message.poll.question || '';
    attachments = [normalizeBotPollAttachment(message.poll)];
  }

  // Bot API puts entities for captions in caption_entities, not entities.
  const entities = message.text ? message.entities : message.caption_entities;
  attachments.push(...getBotMentionAttachments(content, entities));
  attachments.push(...botAlbumAttachments(message), ...botForwardAttachments(message));
  return { content, msgType, attachments };
}
