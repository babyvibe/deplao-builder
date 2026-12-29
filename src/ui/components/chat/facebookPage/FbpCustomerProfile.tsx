/**
 * Info panel of a customer of a Page: the way to their personal profile on Facebook, what they show everybody there (where they live, work…), and the
 * ads they came from. Facebook is asked only once the panel has shown a customer for a moment: leafing through the list costs nothing. What it told
 * before shows at once. One mount shows one conversation.
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
  AdIcon, BookIcon, BriefcaseIcon, ClockIcon, ExternalLinkIcon, GiftIcon, HomeIcon, MailIcon, MapPinIcon, PhoneIcon, ThumbsUpIcon, UserIcon,
} from '@/components/common/icons';
import CopyableText from '@/components/common/inputs/CopyableText';
import PhoneDisplay from '@/components/common/inputs/PhoneDisplay';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import type { FbpCustomerCard, FbpCustomerLineKind } from '../../../../models/facebookPage';
import { adIdsOf, isAdChat } from '../../../../shared/chat/adChat';
import { fbpPersonOf, fbpProfileLink } from '../../../../shared/facebookPage/ids';
import { appLocale, tr } from '../../../../shared/i18n';
import { openOnFacebook } from './comments/fbpCommentActions';

/** Long enough to click past a conversation. */
const PAUSE_MS = 600;

const ICONS: Record<FbpCustomerLineKind, typeof HomeIcon> = {
  phone: PhoneIcon, email: MailIcon, birthday: GiftIcon, address: MapPinIcon, lives: HomeIcon, from: MapPinIcon, work: BriefcaseIcon, school: BookIcon,
  since: ThumbsUpIcon,
};
const LINK = 'rounded font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
const QUIET = 'px-2 py-1 text-13 text-muted-foreground';

export function FbpCustomerProfile({ accountId, threadId, adIds }: { accountId: string; threadId: string; adIds?: string | null }) {
  const [card, setCard] = useState<FbpCustomerCard | null>(null);
  const [state, setState] = useState<'opening' | 'asking' | 'told' | 'failed'>('opening');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let left = false;
    const chat = { accountId, threadId };
    if (!attempt) {
      fbpIpc.customerCard({ ...chat, known: true }).then((res) => (res.success ? res.card : null), () => null).then((known) => {
        if (left) return;
        setCard((shown) => shown ?? known);
        setState((now) => (now !== 'opening' ? now : known ? 'told' : 'asking'));
      });
    }
    const timer = setTimeout(() => {
      fbpIpc.customerCard(chat).then((res) => (res.success ? res.card : null), () => null).then((told) => {
        if (left) return;
        if (told) setCard(told);
        setState(told ? 'told' : 'failed');
      });
    }, attempt ? 0 : PAUSE_MS);
    return () => { left = true; clearTimeout(timer); };
  }, [accountId, threadId, attempt]);

  const profile = card?.link || fbpProfileLink(fbpPersonOf(threadId));
  const ads = adIdsOf(adIds);
  return (
    <>
      <section className="border-b border-border px-2 py-3">
        <div className="mb-1 flex items-center gap-2 px-2 text-xs">
          <Title icon={<UserIcon className="size-3.5 flex-shrink-0" />}>{tr('Trang cá nhân Facebook')}</Title>
          {profile && (
            <button type="button" className={`flex flex-shrink-0 items-center gap-1 ${LINK}`} title={tr('Xem trang cá nhân trên Facebook')} onClick={() => openOnFacebook(profile)}>
              {tr('Xem trang')}<ExternalLinkIcon className="size-3" />
            </button>
          )}
        </div>
        {card?.lines.map(({ kind, text }, i) => {
          const Icon = ICONS[kind] ?? UserIcon;
          return (
            <Line key={i} icon={<Icon className="size-3.5" />}>
              {kind === 'phone' ? <PhoneDisplay phone={text} /> : kind === 'email' ? <CopyableText value={text} /> : text}
            </Line>
          );
        })}
        {card?.utcOffset != null && <Line icon={<ClockIcon className="size-3.5" />}><LocalTime utcOffset={card.utcOffset} /></Line>}
        {card && !card.lines.length && card.utcOffset == null && <p className={QUIET}>{tr('Không có thông tin công khai')}</p>}
        {!card && state === 'asking' && <p className={QUIET}>{tr('Đang lấy thông tin công khai…')}</p>}
        {!card && state === 'failed' && (
          <p className={QUIET}>
            {tr('Chưa lấy được thông tin công khai.')}{' '}
            <button type="button" className={LINK} onClick={() => { setState('asking'); setAttempt(attempt + 1); }}>{tr('Thử lại')}</button>
          </p>
        )}
      </section>
      {isAdChat({ ad_ids: adIds }) && (
        <section className="border-b border-border px-2 py-3">
          <div className="mb-1 flex px-2 text-xs"><Title icon={<AdIcon className="size-3.5 flex-shrink-0" />}>{tr('Từ quảng cáo')}</Title></div>
          {ads.map((id) => (
            <p key={id} className="px-2 py-1 text-13 text-foreground"><CopyableText value={id} className="tabular-nums">ID {id}</CopyableText></p>
          ))}
          {!ads.length && <p className={QUIET}>{tr('Facebook chưa cho biết ID quảng cáo')}</p>}
        </section>
      )}
    </>
  );
}

const Title = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-muted-foreground">{icon}<span className="truncate">{children}</span></span>
);

const Line = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <p className="flex items-start gap-2.5 px-2 py-1 text-13 text-foreground">
    <span className="mt-0.5 flex-shrink-0 text-muted-foreground">{icon}</span>
    <span className="pv-name min-w-0 flex-1 break-words">{children}</span>
  </p>
);

/** The time where the customer is, going on while it is read. */
function LocalTime({ utcOffset }: { utcOffset: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const time = new Date(now + utcOffset * 60_000).toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return <>{tr('Giờ địa phương {{time}}', { time })}</>;
}
