/**
 * Video message content: a local file → player frame (Telegram auto-plays small files silently); Zalo with no local file → cover image +
 * playback from the CDN; Telegram and Facebook Page not downloaded yet → download on click. Caption (clickable link / @name), Telegram
 * link card with a video.
 */
import { isFacebook, isTelegramUser, isZalo } from '@/lib/channels/channelHelper';
import { getLocalMediaPath } from '@/lib/media/mediaResolver';
import { fbpFiles } from '@/lib/facebookPage/fbpFiles';
import { FbpVideoPending } from '../../facebookPage/FbpMedia';
import FBVideoThumb from '../../media/FBVideoThumb';
import { ZaloRemoteVideoThumb } from '../../zalo/messages/ZaloMediaExpiry';
import { getMentionRanges } from '@/lib/chat/messages/messageParser';
import { videoCaption as videoCaptionOf } from '@/lib/chat/messages/messageCaption';
import { getTelegramVideoMedia, TelegramVideoPending, TextWithMentions } from '../../messages/ChatWindowBubbles';
import { getTelegramWebpageMeta, TelegramLinkPreviewCard, TelegramPreviewRefresh } from '../../telegram/messages/TelegramLinkPreview';
import { MessageTranslationBlock } from './MessageTranslationBlock';
import type { MessageRowContext, RowLocals } from './rowContext';

/** Telegram video that auto-plays silently in the chat window: only small files (= downloaded automatically), like Telegram. */
const TELEGRAM_INLINE_AUTOPLAY_MAX_BYTES = 10 * 1024 * 1024;

type VideoMessageBodyProps = { ctx: MessageRowContext } & Pick<RowLocals, 'msg' | 'telegramPostMeta'> & Partial<Pick<RowLocals, 'isSent'>>;

export function VideoMessageBody({ ctx, msg, isSent = false, telegramPostMeta }: VideoMessageBodyProps) {
  const { contactList, groupMembers, openVideoPlayer, searchHighlightQuery, setUserProfilePopup } = ctx;
  let videoPath = '';
  try {
    const lp = typeof msg.local_paths === 'string'
      ? JSON.parse(msg.local_paths || '{}') : (msg.local_paths || {});
    videoPath = lp.file || lp.video || lp.main || '';
    if (!videoPath) {
      const attKey = Object.keys(lp).find(k => k.startsWith('att_'));
      if (attKey) videoPath = lp[attKey];
    }
  } catch {}
  if (!videoPath && isFacebook(msg.channel)) {
    videoPath = getLocalMediaPath(msg, 'video') || getLocalMediaPath(msg);
  }
  const pageFile = fbpFiles(msg).find((f) => f.moving);
  if (!videoPath && pageFile) videoPath = pageFile.localPath;
  // Caption from the content (Telegram video + text); Facebook list labels ("🎬 Video", "📎 name") are not one (lib/chat/messages/messageCaption)
  const videoCaption = videoCaptionOf(msg);
  // Zalo has no local file (e.g. a message synced from the phone) → thumbnail + playback from the CDN,
  // shows "Video đã hết hạn" (Video expired) when Zalo no longer keeps the file
  const videoNode = !videoPath && isZalo(msg.channel)
    ? <ZaloRemoteVideoThumb msg={msg} onPlay={() => openVideoPlayer(msg)} />
    // Telegram has no file: download on click (≤ 10 MB downloads automatically), then open the player. Before, clicking did nothing
    : !videoPath && isTelegramUser(msg.channel)
      ? <TelegramVideoPending msg={msg} onPlay={(downloaded) => openVideoPlayer(downloaded)} />
      : !videoPath && pageFile
      ? <FbpVideoPending msg={msg} file={pageFile} onPlay={openVideoPlayer} />
      : (() => {
          // Telegram: frame at the real aspect ratio + a blurred cover image while the first frame is captured (matches the not-yet-loaded state)
          const tgVideo = isTelegramUser(msg.channel) ? getTelegramVideoMedia(msg) : null;
          return (
            <FBVideoThumb videoPath={videoPath} onPlay={() => openVideoPlayer(msg)} dimsMsg={msg}
              width={tgVideo?.width || pageFile?.width || undefined} height={tgVideo?.height || pageFile?.height || undefined}
              placeholderSrc={tgVideo?.thumb || pageFile?.previewUrl || undefined}
              autoPlayInline={pageFile?.type === 'gif' || (!!tgVideo && tgVideo.size > 0 && tgVideo.size <= TELEGRAM_INLINE_AUTOPLAY_MAX_BYTES)}
              duration={tgVideo?.duration || pageFile?.durationSec || undefined} />
          );
        })();
  // Link preview with a video (e.g. fxTikTok): link on top, site name / title / description card wrapping the video, like Telegram
  const videoWebpage = isTelegramUser(msg.channel) ? getTelegramWebpageMeta(msg) : null;
  // Caption: clickable link / @name (previously plain text), then its translation (Cài đặt → Hội thoại → Dịch tin nhắn)
  const captionNode = videoCaption ? (
    <>
      <TextWithMentions text={videoCaption} channel={msg.channel} allContacts={contactList} groupMembersList={groupMembers}
        mentionRanges={getMentionRanges(msg.attachments)}
        highlight={searchHighlightQuery}
        onMentionClick={(uid, e) => setUserProfilePopup({ userId: uid, x: e.clientX, y: e.clientY })} />
      <MessageTranslationBlock msg={msg} text={videoCaption.trim()} isSent={isSent} />
    </>
  ) : null;
  // Old record (video link without a card / missing title): ask Telegram to fill it in when shown, batched
  const previewRefresh = isTelegramUser(msg.channel) ? <TelegramPreviewRefresh msg={msg} /> : null;
  if (videoWebpage) {
    return (
      <div className={telegramPostMeta ? 'flex w-full flex-col px-3 pt-2' : 'flex w-[19.5rem] max-w-full flex-col'}>
        {previewRefresh}
        {captionNode && <div className="pb-1.5 text-sm break-words">{captionNode}</div>}
        <TelegramLinkPreviewCard meta={videoWebpage}>{videoNode}</TelegramLinkPreviewCard>
      </div>
    );
  }
  if (captionNode) {
    return (
      <div className={telegramPostMeta ? 'flex w-full flex-col' : 'flex flex-col max-w-xs'}>
        {previewRefresh}
        {videoNode}
        <div className={telegramPostMeta ? 'px-3 pt-2 text-sm break-words' : 'pt-1.5 text-sm break-words'}>
          {captionNode}
        </div>
      </div>
    );
  }
  return <>{previewRefresh}{videoNode}</>;
}
