/**
 * Asks before a WhatsApp business message button opens its link: scam messages ("verify your account") hide a fake page
 * behind a friendly button, and the button sits where a stray click lands. Shows where the link really goes; loud (scam
 * warning, Huỷ focused) for a sender nobody saved, a bait text or a suspicious address, quiet otherwise.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { tr } from '../../../../shared/i18n';
import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { cn } from '@/lib/cn';
import { openChatLink } from '@/lib/chat/links/chatLinks';
import { describeLink, isPhoneOnlyName, looksLikeAccountBait, type LinkRiskReason } from '@/lib/chat/links/linkRisk';
import { useChatStore } from '@/store/chat/chatStore';

export interface LinkWarningInput {
  url: string;
  /** Who sent it, as the chat shows it */
  senderName: string;
  /** The sender is only a phone number (not saved, no verified name) */
  unknownSender: boolean;
  /** The message text baits for a login / verification / prize */
  bait: boolean;
}

const reasonText = (reason: LinkRiskReason): string => {
  switch (reason) {
    case 'shortener': return tr('Link rút gọn, chưa biết trang thật');
    case 'ip': return tr('Link dùng số IP, không có tên miền');
    case 'punycode': return tr('Tên miền có chữ lạ, dễ giả trang thật');
    case 'http': return tr('Trang không mã hoá (http)');
    default: return tr('Không phải link trang web');
  }
};

/** Loud when anything looks wrong: unknown sender, bait text or a suspicious address. */
export function isLoudLinkWarning(input: LinkWarningInput): boolean {
  return input.unknownSender || input.bait || describeLink(input.url).reasons.length > 0;
}

export function LinkWarningDialog({ input, onClose }: { input: LinkWarningInput; onClose: (open: boolean) => void }) {
  const info = React.useMemo(() => describeLink(input.url), [input.url]);
  const loud = isLoudLinkWarning(input);
  const who = input.unknownSender || !input.senderName
    ? tr('Tin này từ số lạ, chưa được xác minh.')
    : tr('{{name}} gửi liên kết này.', { name: input.senderName });
  const advice = loud
    ? tr('Đừng nhập mật khẩu, mã OTP hay số tài khoản vào trang mở ra.')
    : tr('Chỉ mở khi bạn tin người gửi.');
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(false); }} size="sm">
      <DialogHeader>
        <div className="flex min-w-0 items-start gap-3">
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', loud ? 'bg-warning/15 text-warning' : 'bg-info/10 text-info')}>
            <svg className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              {loud ? (
                <>
                  <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </>
              ) : (
                <>
                  <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" />
                  <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
                </>
              )}
            </svg>
          </span>
          <DialogTitle className="min-w-0 pt-1.5">{loud ? tr('Cẩn thận lừa đảo') : tr('Mở liên kết?')}</DialogTitle>
        </div>
      </DialogHeader>
      <DialogBody className="gap-4">
        <p className="text-sm leading-relaxed text-muted-foreground">{who} {advice}</p>
        <div className="min-w-0 rounded-lg border border-border bg-muted px-4 py-3">
          {info.host && <p className="break-all text-sm font-medium text-foreground">{info.host}</p>}
          <p className="mt-0.5 line-clamp-3 break-all text-13 text-muted-foreground">{info.url}</p>
        </div>
        {info.reasons.length > 0 && (
          <ul className="flex flex-col gap-1">
            {info.reasons.map((reason) => (
              <li key={reason} className="flex items-start gap-2 text-13 text-warning">
                <span className="mt-[0.4375rem] size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
                <span className="min-w-0">{reasonText(reason)}</span>
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" autoFocus={loud} onClick={() => onClose(false)}>{tr('Huỷ')}</Button>
        <Button variant={loud ? 'destructive' : 'primary'} autoFocus={!loud} onClick={() => onClose(true)}>
          {loud ? tr('Vẫn mở') : tr('Mở liên kết')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Shows the warning; true = the user chose to open the link. */
export function confirmLinkOpen(input: LinkWarningInput): Promise<boolean> {
  return new Promise((resolve) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const close = (open: boolean) => {
      root.unmount();
      container.remove();
      resolve(open);
    };
    root.render(<LinkWarningDialog input={input} onClose={close} />);
  });
}

/** What the warning needs to know about a message: who sent it (as the chat shows it) and whether its text is bait. */
export function waLinkWarningInput(msg: any, url: string): LinkWarningInput {
  const accountId = String(msg?.owner_zalo_id || '');
  const list = useChatStore.getState().contacts[accountId] || [];
  const isGroup = String(msg?.thread_id || '').endsWith('@g.us');
  // 1:1: the chat is the sender; group: the sender's own chat row when there is one
  const contact = list.find((c) => c.contact_id === String(isGroup ? msg?.sender_id : msg?.thread_id));
  const senderName = String(contact?.alias || contact?.display_name || '').trim();
  return { url, senderName, unknownSender: isPhoneOnlyName(senderName), bait: looksLikeAccountBait(msg?.content) };
}

/** A business message button link: warn first, then open it like a link in the text. */
export async function openWaButtonLink(msg: any, url: string): Promise<void> {
  if (!url) return;
  if (await confirmLinkOpen(waLinkWarningInput(msg, url))) openChatLink(url, { accountId: String(msg?.owner_zalo_id || '') });
}
