import React from 'react';
import { MessageBubble } from './MessageBubbles';
import { BubbleTime, MessageTimeElsewhereContext } from './MessageTime';
import { waMediaTemplate } from '../whatsapp/waMessageView';

interface SharedMessageContentProps {
  msg: any;
  isSelf: boolean;
  senderName?: string;
  onManage?: () => void;
  onView?: (src: string) => void;
  onOpenProfile?: (userId: string, e: React.MouseEvent) => void;
  isPoll?: boolean;
  isGroupMedia?: boolean;
  isVideo?: boolean;
  isVoice?: boolean;
  isFile?: boolean;
  isMedia?: boolean;
  isCard?: boolean;
  isEcard?: boolean;
  isSticker?: boolean;
  isRtf?: boolean;
  isBankCard?: boolean;
  isLocation?: boolean;
  /** Facebook Page template message (card + button) */
  isFbTemplate?: boolean;
  renderFbTemplate?: () => React.ReactNode;
  /** Zalo Official Account zinstant message (chat.webcontent / .v2): news, notices, promotions */
  isZinstant?: boolean;
  renderZinstant?: () => React.ReactNode;
  renderPoll?: () => React.ReactNode;
  renderGroupMedia?: () => React.ReactNode;
  renderVideo?: () => React.ReactNode;
  renderVoice?: () => React.ReactNode;
  renderFile?: () => React.ReactNode;
  renderMedia?: () => React.ReactNode;
  renderCard?: () => React.ReactNode;
  renderEcard?: () => React.ReactNode;
  renderSticker?: () => React.ReactNode;
  renderRtf?: () => React.ReactNode;
  renderBankCard?: () => React.ReactNode;
  renderText?: () => React.ReactNode;
}

/**
 * Unified message-content renderer used by both ChatWindow and QuickChatModal.
 * Screen-specific message types (poll/group-media) can be injected via render props.
 */
export default function SharedMessageContent(props: SharedMessageContentProps) {
  const timeElsewhere = React.useContext(MessageTimeElsewhereContext);
  // WhatsApp photo / video / file with buttons: the chat window draws them under this content (WaMediaTemplateExtras, which also
  // draws the send time after them), so the content must not draw its own. The quick chat has no renderText and no extras.
  const timeBelowButtons = !!props.renderText && !!waMediaTemplate(props.msg)?.buttons?.length;
  return (
    <MessageTimeElsewhereContext.Provider value={timeElsewhere || timeBelowButtons}>
      <MessageContent {...props} />
    </MessageTimeElsewhereContext.Provider>
  );
}

function MessageContent({
  msg,
  isSelf,
  senderName,
  onManage,
  onView,
  onOpenProfile,
  isPoll,
  isGroupMedia,
  isVideo,
  isVoice,
  isFile,
  isMedia,
  isCard,
  isEcard,
  isSticker,
  isRtf,
  isBankCard,
  isLocation,
  isFbTemplate,
  renderFbTemplate,
  isZinstant,
  renderZinstant,
  renderPoll,
  renderGroupMedia,
  renderVideo,
  renderVoice,
  renderFile,
  renderMedia,
  renderCard,
  renderEcard,
  renderSticker,
  renderRtf,
  renderBankCard,
  renderText,
}: SharedMessageContentProps) {
  if (isGroupMedia && renderGroupMedia) return <>{renderGroupMedia()}</>;
  if (isPoll && renderPoll) return <>{renderPoll()}</>;
  if (isVideo && renderVideo) return <>{renderVideo()}</>;
  if (isVoice && renderVoice) return <>{renderVoice()}</>;
  if (isFile && renderFile) return <>{renderFile()}</>;
  if (isMedia && renderMedia) return <>{renderMedia()}</>;
  if (isCard && renderCard) return <>{renderCard()}</>;
  if (isBankCard && renderBankCard) return <>{renderBankCard()}</>;
  if (isEcard && renderEcard) return <>{renderEcard()}</>;
  if (isSticker && renderSticker) return <>{renderSticker()}</>;
  if (isRtf && renderRtf) return <>{renderRtf()}</>;
  if (isFbTemplate && renderFbTemplate) return <>{renderFbTemplate()}</>;
  if (isZinstant && renderZinstant) return <>{renderZinstant()}</>;
  if (isLocation) {
    return (
      <MessageBubble
        msg={msg}
        isSelf={isSelf}
        senderName={senderName}
        onManage={onManage}
        onView={onView}
        onOpenProfile={onOpenProfile}
      />
    );
  }
  if (renderText) return <>{renderText()}</>;

  return (
    <MessageBubble
      msg={msg}
      isSelf={isSelf}
      senderName={senderName}
      onManage={onManage}
      onView={onView}
      onOpenProfile={onOpenProfile}
    />
  );
}
