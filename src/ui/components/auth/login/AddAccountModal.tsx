import React, { useState, useEffect, useRef } from 'react';
import ipc from '@/lib/ipc';
import { useAccountStore, type AccountInfo } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import {ChannelLogo, ZaloIcon, MessengerLogo, TelegramIcon} from '../../common/avatars/ChannelBadge';
import { CHANNEL, isFacebook, isFacebookPage, isTelegramBot, isTelegramUser } from '@/lib/channels/channelHelper';
import { CHANNEL_CONFIG, type Channel } from '../../../../configs/channels/channelConfig';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { Spinner } from '@/components/common/PageLoading';
import { AlertIcon, CheckIcon, ClockIcon, CloseIcon, KeyIcon, LockIcon, PinIcon, PluginIcon, RefreshIcon, SmartphoneIcon, StarIcon, SunIcon, TimerIcon, WrenchIcon } from '@/components/common/icons';
import TelegramBotLoginStep from './TelegramBotLoginStep';
import PhoneLoginTab from './PhoneLoginTab';
import WhatsAppLoginTab from './WhatsAppLoginTab';
import InstagramLoginTab from './InstagramLoginTab';
import FacebookPageAddStep from './facebookPage/FacebookPageAddStep';
import NativeLoginWizard, { type NativeLoginAdapter } from './NativeLoginWizard';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Dialog, DialogHeader, DialogTitle, Textarea } from '@/components/ui';
import { markFeatureSeen, useFeatureSeen } from '@/lib/app/settingsSeenTabs';

interface AddAccountModalProps {
  onClose: () => void;
}

/** Terms footer, shared by the login tabs */
function TosFooter() {
  const { setView, setAddAccountModalOpen } = useAppStore();
  return (
    <p className="text-muted-foreground text-11 text-center pt-3 leading-relaxed">
      {tr('Khi bạn đăng nhập là đã đồng ý ')}
      <button
        type="button"
        onClick={() => {
          setAddAccountModalOpen(false);
          setView('settings');
          window.dispatchEvent(new CustomEvent('nav:settings', { detail: { tab: 'introduction' } }));
        }}
        className="text-blue-500 hover:text-blue-400 underline underline-offset-2 transition-colors"
      >
        {tr('điều khoản sử dụng tại đây')}
      </button>
    </p>
  );
}

/** "Mới" tag in the corner of a channel card that is new to this user (until they pick it). */
function NewCornerTag() {
  return (
    <span className="absolute right-2 top-2 rounded-full bg-red-500 px-1.5 text-10 font-semibold leading-4 text-white">
      {tr('Mới')}
    </span>
  );
}

type Step = 'channel' | 'proxy' | 'detail' | 'telegram' | 'telegram_user' | 'facebook_page';

export default function AddAccountModal({ onClose }: AddAccountModalProps) {
  const { addAccountInitialChannel, addAccountInitialProxyId } = useAppStore();
  const initialCh = addAccountInitialChannel as Channel | null;

  // If there is an initialChannel (re-login) → skip channel selection
  const getInitialStep = (): Step => {
    if (!initialCh) return 'channel';
    if (isTelegramBot(initialCh)) return 'telegram';
    if (isTelegramUser(initialCh)) return 'telegram_user';
    if (isFacebookPage(initialCh)) return 'facebook_page';
    return 'proxy';
  };

  const [step, setStep] = useState<Step>(getInitialStep());
  const [channel, setChannel] = useState<Channel>(initialCh || 'zalo');
  // The + button's red dot clears once the channel picker shows; the "Mới" tag stays on a new channel until it is picked
  const whatsappSeen = useFeatureSeen('channelWhatsapp');
  const instagramSeen = useFeatureSeen('channelInstagram');
  const facebookPageSeen = useFeatureSeen('channelFacebookPage');
  useEffect(() => {
    if (step === 'channel') markFeatureSeen('newChannels2');
  }, [step]);
  // Move to another machine: restore data from the copy on Cloudflare R2 (server, app build with the Cloudflare module).
  const canRestoreFromCloud = useEmployeeStore(s => s.mode) !== 'employee' && !!(ipc as { cloudflare?: unknown }).cloudflare;
  const openCloudRestore = () => {
    void import('../../settings/cloud/restore/RestoreWizard').then(m => { m.openRestoreWizard({ mode: 'new' }); });
  };
  const [tab, setTab] = useState<'qr' | 'cookie'>('qr');
  // Re-login: preselect the account's current proxy (it can still be changed at the proxy step)
  const [selectedProxyId, setSelectedProxyId] = useState<number | null>(addAccountInitialProxyId);
  const [proxies, setProxies] = useState<any[]>([]);
  const [proxyLoading, setProxyLoading] = useState(false);
  // Facebook Page: the Messenger account picked, and the way back to that step after its login
  const [pageHostId, setPageHostId] = useState<string | null>(null);
  const [loginForPage, setLoginForPage] = useState(false);
  const knownMessengers = useRef<Set<string>>(new Set());

  // Load proxies when the proxy step is shown
  useEffect(() => {
    if (step === 'proxy') {
      setProxyLoading(true);
      ipc.proxy?.list().then((res) => {
        const list = res?.proxies || [];
        setProxies(list);
        // The proxy preselected for re-login may have been deleted
        if (Array.isArray(res?.proxies)) {
          setSelectedProxyId((id) => (id != null && !list.some((p: any) => p.id === id) ? null : id));
        }
      }).finally(() => setProxyLoading(false));
    }
  }, [step]);

  const handleSelectChannel = (ch: Channel) => {
    if (ch === CHANNEL.WHATSAPP) markFeatureSeen('channelWhatsapp');
    else if (ch === CHANNEL.INSTAGRAM) markFeatureSeen('channelInstagram');
    else if (ch === CHANNEL.FACEBOOK_PAGE) markFeatureSeen('channelFacebookPage');
    setChannel(ch);
    if (isTelegramBot(ch)) {
      setStep('telegram');
    } else if (isTelegramUser(ch)) {
      setStep('telegram_user');
    } else if (isFacebookPage(ch)) {
      setStep('facebook_page');
    } else {
      setStep('proxy');
    }
  };

  const messengerIds = () => useAccountStore.getState().accounts.filter((a) => isFacebook(a.channel)).map((a) => a.zalo_id);

  const openMessengerLoginForPage = (again?: AccountInfo) => {
    knownMessengers.current = new Set(messengerIds());
    setLoginForPage(true);
    setChannel('facebook');
    setSelectedProxyId(again?.proxy_id ?? null);
    setStep('proxy');
  };

  const handleMessengerDone = () => {
    if (!loginForPage) { onClose(); return; }
    // The account just signed in is the one to pick Pages from; signing in to a known one again keeps the choice
    const added = messengerIds().find((id) => !knownMessengers.current.has(id));
    if (added) setPageHostId(added);
    setLoginForPage(false);
    setStep('facebook_page');
  };

  const handleBack = () => {
    if (step === 'detail') setStep('proxy');
    else if (step === 'proxy' && loginForPage) { setLoginForPage(false); setStep('facebook_page'); }
    else if (step === 'proxy') setStep('channel');
    else setStep('channel');
  };

  const headerTitle =
    step === 'channel' ? tr('Thêm tài khoản')
    : step === 'proxy' ? tr('Chọn Proxy (tuỳ chọn)')
    : step === 'telegram' ? tr('Kết nối Telegram Bot')
    : step === 'telegram_user' ? tr('Đăng nhập Telegram cá nhân')
    : step === 'facebook_page' ? tr('Thêm Facebook Page')
    : channel === CHANNEL.ZALO ? tr('Đăng nhập {{v1}} cá nhân', { v1: 'Zalo' })
    : channel === CHANNEL.WHATSAPP ? tr('Đăng nhập {{v1}} cá nhân', { v1: 'WhatsApp' })
    : channel === CHANNEL.INSTAGRAM ? tr('Đăng nhập {{v1}} cá nhân', { v1: 'Instagram' })
    : tr('Đăng nhập {{v1}} cá nhân', { v1: 'Facebook' });

  return (
    // The channel picker shows three cards per row, so it needs the wider size, and the Page picker a list; the login steps keep the narrow form size
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size={step === 'channel' ? 'lg' : step === 'facebook_page' ? 'md' : 'sm'} closeOnOverlay={false}>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* Header */}
        <DialogHeader>
          <div className="flex items-center gap-3">
            {step !== 'channel' && (
              <button
                onClick={handleBack}
                className="text-muted-foreground hover:text-foreground transition-colors"
                title={tr('Quay lại')}
              >
                <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
            )}
            <DialogTitle>{headerTitle}</DialogTitle>
          </div>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <svg width="1.25rem" height="1.25rem" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" />
            </svg>
          </button>
        </DialogHeader>

        {/* Step 1 - Channel Selection */}
        {step === 'channel' && (
          <div className="p-6 space-y-4">
            <p className="text-muted-foreground text-sm text-center mb-6">{tr('Chọn kênh bạn muốn thêm tài khoản')}</p>
            {/* Three cards per row; a narrow window or a large font size drops to two. Cards start at the top so the
                icons and names line up even when a subtitle wraps. Order: Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram. */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
              {/* Zalo */}
              <button
                onClick={() => handleSelectChannel('zalo')}
                className="flex flex-col items-center justify-start gap-3 px-4 py-5 rounded-2xl border-2 border-input hover:border-blue-500 hover:bg-blue-500/10 bg-muted/50 transition-colors group press-lg"
              >
                <div className="w-14 h-14 rounded-full bg-[#2B6AFF]/20 flex items-center justify-center group-hover:bg-[#2B6AFF]/30 transition-colors">
                  <ZaloIcon size={32} />
                </div>
                <div className="text-center">
                  <p className="text-foreground font-semibold text-sm">{tr('Zalo cá nhân')}</p>
                  <p className="text-muted-foreground text-xs mt-0.5">{tr('QR Code hoặc Cookie')}</p>
                </div>
              </button>

              {/* Facebook */}
              <button
                onClick={() => handleSelectChannel('facebook')}
                className="flex flex-col items-center justify-start gap-3 px-4 py-5 rounded-2xl border-2 border-input hover:border-blue-400 hover:bg-blue-400/10 bg-muted/50 transition-colors group relative press-lg"
              >
                <div className="w-14 h-14 rounded-full bg-[#A033FF]/15 flex items-center justify-center group-hover:bg-[#A033FF]/25 transition-colors">
                  <MessengerLogo size={32} />
                </div>
                <div className="text-center">
                  <p className="text-foreground font-semibold text-sm">Messenger</p>
                  <p className="text-muted-foreground text-xs mt-0.5">{tr('Đăng nhập tài khoản')}</p>
                </div>
              </button>
              {/* Facebook Page: opened with a Messenger account */}
              {CHANNEL_CONFIG.facebook_page.available && (
                <button
                  onClick={() => handleSelectChannel('facebook_page')}
                  className="flex flex-col items-center justify-start gap-3 px-4 py-5 rounded-2xl border-2 border-input hover:border-blue-500 hover:bg-blue-500/10 bg-muted/50 transition-colors group relative press-lg"
                >
                  <div className="w-14 h-14 rounded-full bg-[#1877F2]/15 flex items-center justify-center group-hover:bg-[#1877F2]/25 transition-colors">
                    <ChannelLogo channel="facebook_page" size={32} />
                  </div>
                  <div className="text-center">
                    <p className="text-foreground font-semibold text-sm">Facebook Page</p>
                    <p className="text-muted-foreground text-xs mt-0.5">{tr('Hộp thư của Page')}</p>
                  </div>
                  {!facebookPageSeen && <NewCornerTag />}
                </button>
              )}
              {/* WhatsApp (shown once the channel is available) */}
              {CHANNEL_CONFIG.whatsapp.available && (
                <button
                  onClick={() => handleSelectChannel('whatsapp')}
                  className="flex flex-col items-center justify-start gap-3 px-4 py-5 rounded-2xl border-2 border-input hover:border-green-500 hover:bg-green-500/10 bg-muted/50 transition-colors group relative press-lg"
                >
                  <div className="w-14 h-14 rounded-full bg-[#25D366]/15 flex items-center justify-center group-hover:bg-[#25D366]/25 transition-colors">
                    <BrandLogo brand="whatsapp" size={32} />
                  </div>
                  <div className="text-center">
                    <p className="text-foreground font-semibold text-sm">WhatsApp</p>
                    <p className="text-muted-foreground text-xs mt-0.5">{tr('QR hoặc mã ghép nối')}</p>
                  </div>
                  {!whatsappSeen && <NewCornerTag />}
                </button>
              )}
              {/* Instagram (shown once the channel is available) */}
              {CHANNEL_CONFIG.instagram.available && (
                <button
                  onClick={() => handleSelectChannel('instagram')}
                  className="flex flex-col items-center justify-start gap-3 px-4 py-5 rounded-2xl border-2 border-input hover:border-pink-500 hover:bg-pink-500/10 bg-muted/50 transition-colors group relative press-lg"
                >
                  <div className="w-14 h-14 rounded-full bg-[#E1306C]/15 flex items-center justify-center group-hover:bg-[#E1306C]/25 transition-colors">
                    <BrandLogo brand="instagram" size={32} />
                  </div>
                  <div className="text-center">
                    <p className="text-foreground font-semibold text-sm">Instagram</p>
                    <p className="text-muted-foreground text-xs mt-0.5">{tr('Đăng nhập tài khoản')}</p>
                  </div>
                  {!instagramSeen && <NewCornerTag />}
                </button>
              )}
              {/* Telegram User */}
              <button
                onClick={() => handleSelectChannel('telegram_user')}
                className="flex flex-col items-center justify-start gap-3 px-4 py-5 rounded-2xl border-2 border-input hover:border-blue-400 hover:bg-blue-400/10 bg-muted/50 transition-colors group relative press-lg"
              >
                <div className="w-14 h-14 rounded-full bg-[#0088CC]/20 flex items-center justify-center group-hover:bg-[#0088CC]/30 transition-colors">
                  <TelegramIcon size={32} />
                </div>
                <div className="text-center">
                  <p className="text-foreground font-semibold text-sm">Telegram</p>
                  <p className="text-muted-foreground text-xs mt-0.5">{tr('Đăng nhập bằng SĐT')}</p>
                </div>
              </button>
              {/* Telegram Bot */}
              <button
                  onClick={() => handleSelectChannel('telegram_bot')}
                  className="flex flex-col items-center justify-start gap-3 px-4 py-5 rounded-2xl border-2 border-input hover:border-blue-400 hover:bg-blue-400/10 bg-muted/50 transition-colors group relative press-lg"
              >
                <div className="w-14 h-14 rounded-full bg-[#0088CC]/20 flex items-center justify-center group-hover:bg-[#0088CC]/30 transition-colors">
                  <TelegramIcon size={32} />
                </div>
                <div className="text-center">
                  <p className="text-foreground font-semibold text-sm">Telegram Bot</p>
                  <p className="text-muted-foreground text-xs mt-0.5">{tr('Nhập Bot Token')}</p>
                </div>
              </button>
            </div>

            <p className="text-muted-foreground text-11 text-center pt-2">
              {tr('Thêm nhiều tài khoản để quản lý tin nhắn đa kênh')}
            </p>
            {canRestoreFromCloud && (
              <p className="text-muted-foreground text-11 text-center">
                {tr('Chuyển từ máy khác? ')}
                <button type="button" onClick={openCloudRestore} className="text-primary hover:underline underline-offset-2">
                  {tr('Khôi phục dữ liệu từ đám mây')}
                </button>
              </p>
            )}
          </div>
        )}

        {/* Step 2 - Proxy selection (Zalo only) */}
        {step === 'proxy' && (
          <ProxySelectStep
            proxies={proxies}
            loading={proxyLoading}
            selectedProxyId={selectedProxyId}
            onSelect={setSelectedProxyId}
            onContinue={() => setStep('detail')}
          />
        )}

        {/* Step 3 - Login Detail */}
        {step === 'detail' && channel === CHANNEL.ZALO && (
          <>
            {/* Proxy indicator */}
            {selectedProxyId && proxies.length > 0 && (
              <div className="px-6 pt-3 pb-0">
                <div className="flex items-center gap-2 bg-green-900/20 border border-green-700/40 rounded-lg px-3 py-1.5">
                  <span className="text-green-400 text-sm"><LockIcon className="w-4 h-4" /></span>
                  <span className="text-xs text-green-300">
                    {tr('Proxy:')} <strong>{proxies.find(p => p.id === selectedProxyId)?.name}</strong>
                  </span>
                  <button
                    onClick={() => setSelectedProxyId(null)}
                    className="ml-auto text-muted-foreground hover:text-foreground/80 text-xs"
                  >✕</button>
                </div>
              </div>
            )}
            {/* Zalo sub-tabs */}
            <div className="flex border-b border-border">
              {(['qr', 'cookie'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={`flex-1 py-3 text-sm font-medium transition-colors ${
                    tab === t
                      ? 'text-blue-400 border-b-2 border-blue-400'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t === 'qr' ? tr('Quét mã QR') : tr('Cookies / IMEI')}
                </button>
              ))}
            </div>
            <div className="p-6">
              {tab === 'qr' ? (
                <QRLoginTab onSuccess={onClose} proxyId={selectedProxyId} />
              ) : (
                <CookieLoginTab onSuccess={onClose} proxyId={selectedProxyId} />
              )}
            </div>
          </>
        )}

        {step === 'detail' && isFacebook(channel) && (
          <>
            {/* Proxy indicator */}
            {selectedProxyId && proxies.length > 0 && (
              <div className="px-6 pt-3 pb-0">
                <div className="flex items-center gap-2 bg-green-900/20 border border-green-700/40 rounded-lg px-3 py-1.5">
                  <span className="text-green-400 text-sm"><LockIcon className="w-4 h-4" /></span>
                  <span className="text-xs text-green-300">
                    {tr('Proxy:')} <strong>{proxies.find(p => p.id === selectedProxyId)?.name}</strong>
                  </span>
                  <button
                    onClick={() => setSelectedProxyId(null)}
                    className="ml-auto text-muted-foreground hover:text-foreground/80 text-xs"
                  >✕</button>
                </div>
              </div>
            )}
            <div className="p-6">
              <FacebookMessengerLiteLoginTab onSuccess={handleMessengerDone} proxyId={selectedProxyId} />
            </div>
          </>
        )}

        {step === 'detail' && (channel === CHANNEL.WHATSAPP || channel === CHANNEL.INSTAGRAM) && (
          <div className="p-6">
            {channel === CHANNEL.WHATSAPP
              ? <WhatsAppLoginTab onSuccess={onClose} proxyId={selectedProxyId} />
              : <InstagramLoginTab onSuccess={onClose} proxyId={selectedProxyId} />}
          </div>
        )}

        {/* Facebook Page: pick the Messenger account, then its Pages */}
        {step === 'facebook_page' && (
          <FacebookPageAddStep
            hostAccountId={pageHostId}
            onHostChange={setPageHostId}
            onMessengerLogin={openMessengerLoginForPage}
            onBack={() => setStep('channel')}
            onDone={onClose}
          />
        )}

        {/* Step Telegram - Bot Token */}
        {step === 'telegram' && (
          <TelegramBotLoginStep
            onSuccess={onClose}
            onBack={() => setStep('channel')}
          />
        )}

        {/* Step Telegram User - Phone Login */}
        {step === CHANNEL.TELEGRAM_USER && (
          <PhoneLoginTab
            onSuccess={onClose}
            onBack={() => setStep('channel')}
          />
        )}
      </div>
    </Dialog>
  );
}

// ─── Proxy Select Step ────────────────────────────────────────────────────────
function ProxySelectStep({
  proxies,
  loading,
  selectedProxyId,
  onSelect,
  onContinue,
}: {
  proxies: any[];
  loading: boolean;
  selectedProxyId: number | null;
  onSelect: (id: number | null) => void;
  onContinue: () => void;
}) {
  const { setView, setAddAccountModalOpen } = useAppStore();
  const [testState, setTestState] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');
  const [testError, setTestError] = useState('');

  const selectedProxy = proxies.find((p) => p.id === selectedProxyId);

  const handleTest = async () => {
    if (!selectedProxy) return;
    setTestState('testing');
    setTestError('');
    const res = await ipc.proxy?.test(selectedProxy);
    if (res?.success) {
      setTestState('ok');
    } else {
      setTestState('fail');
      setTestError(res?.error || tr('Proxy không hoạt động'));
    }
  };

  // Reset the test state when the proxy changes
  const handleSelect = (id: number | null) => {
    onSelect(id);
    setTestState('idle');
    setTestError('');
  };

  return (
    <div className="p-6 space-y-4">
      <p className="text-muted-foreground text-sm">
        {trx('Chọn proxy cho tài khoản này <0>(không bắt buộc)</0>. Nếu bỏ qua, tài khoản sẽ kết nối trực tiếp.', { 0: <strong /> })}
      </p>

      {loading ? (
        <div className="flex justify-center py-6">
          <Spinner size={6} />
        </div>
      ) : proxies.length === 0 ? (
        <div className="text-center py-6 space-y-3">
          <div className="text-3xl justify-items-center"><LockIcon className="w-4 h-4" /></div>
          <p className="text-sm text-muted-foreground">{tr('Chưa có proxy nào được cài đặt')}</p>
          <button
            onClick={() => {
              setAddAccountModalOpen(false);
              setView('settings');
              window.dispatchEvent(new CustomEvent('nav:settings', { detail: { tab: 'proxy' } }));
            }}
            className="text-blue-400 hover:text-blue-300 text-xs underline"
          >
            {tr('Vào Cài đặt → Proxy để thêm')}
          </button>
        </div>
      ) : (
        <div className="space-y-2 max-h-56 overflow-y-auto">
          {/* Option: No proxy */}
          <button
            onClick={() => handleSelect(null)}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors ${
              selectedProxyId === null
                ? 'border-blue-500 bg-blue-500/10 text-foreground'
                : 'border-input text-muted-foreground hover:border-border-strong'
            } press`}
          >
            <span className="text-lg"><CloseIcon className="w-4 h-4" /></span>
            <div className="text-left">
              <p className="text-sm font-medium">{tr('Không dùng proxy')}</p>
              <p className="text-xs text-muted-foreground">{tr('Kết nối trực tiếp')}</p>
            </div>
            {selectedProxyId === null && (
              <svg className="ml-auto text-blue-400" width="1rem" height="1rem" viewBox="0 0 24 24" fill="currentColor">
                <path d="M20 6L9 17l-5-5" stroke="currentColor" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            )}
          </button>
          {proxies.map((proxy) => (
            <button
              key={proxy.id}
              onClick={() => handleSelect(proxy.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors ${
                selectedProxyId === proxy.id
                  ? 'border-blue-500 bg-blue-500/10 text-foreground'
                  : 'border-input text-muted-foreground hover:border-border-strong'
              } press`}
            >
              <span className="text-lg"><LockIcon className="w-4 h-4" /></span>
              <div className="text-left flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{proxy.name}</p>
                <p className="text-xs text-muted-foreground font-mono truncate">
                  {proxy.type.toUpperCase()} · {proxy.host}:{proxy.port}
                </p>
              </div>
              {selectedProxyId === proxy.id && (
                <svg className="ml-auto text-blue-400 flex-shrink-0" width="1rem" height="1rem" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M20 6L9 17l-5-5" stroke="currentColor" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Test proxy section (when a specific proxy is selected) */}
      {selectedProxy && (
        <div className={`rounded-xl p-3 border ${
          testState === 'ok' ? 'bg-green-900/20 border-green-700/40' :
          testState === 'fail' ? 'bg-red-900/20 border-red-700/40' :
          'bg-muted border-input'
        }`}>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{tr('Kiểm tra kết nối proxy trước khi đăng nhập')}</span>
            <button
              type="button"
              onClick={handleTest}
              disabled={testState === 'testing'}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                testState === 'ok' ? 'text-green-400 bg-green-900/30' :
                testState === 'fail' ? 'text-red-400 bg-red-900/30' :
                'text-blue-400 bg-blue-900/30 hover:bg-blue-900/50'
              } press`}
            >
              {testState === 'testing' ? (
                <>{trx('<0/> Đang test...', { 0: <Spinner size={3} /> })}</>
              ) : testState === 'ok' ? <>{trx('<0/> Kết nối tốt', { 0: <CheckIcon className="w-4 h-4 inline" /> })}</>
              : testState === 'fail' ? <>{trx('<0/> Test lại', { 0: <RefreshIcon className="w-4 h-4 inline" /> })}</>
              : tr('Test ngay')}
            </button>
          </div>
          {testState === 'fail' && testError && (
            <p className="mt-2 text-xs text-red-400"><AlertIcon className="w-4 h-4 inline" /> {testError}</p>
          )}
        </div>
      )}

      {/* Warning when the proxy has an error */}
      {testState === 'fail' && (
        <div className="bg-yellow-900/20 border border-yellow-700/40 rounded-xl p-3">
          <p className="text-xs text-yellow-400 font-medium">{trx('<0/> Proxy không hoạt động', { 0: <AlertIcon className="w-4 h-4 inline" /> })}</p>
          <p className="text-xs text-yellow-300/70 mt-1">
            {tr('Đăng nhập qua proxy lỗi sẽ thất bại. Bạn vẫn có thể tiếp tục không dùng proxy.')}
          </p>
        </div>
      )}

      <button
        onClick={onContinue}
        className="press btn-primary w-full"
      >
        {selectedProxyId ? <>{trx('<0/> Tiếp tục với proxy', { 0: <CheckIcon className="w-4 h-4 inline" /> })}</> : tr('Tiếp tục không cần proxy →')}
      </button>
    </div>
  );
}

// ─── QR Login Tab ─────────────────────────────────────────────────────────────

/**
 * zca-js cancels the QR code 100 s after it is created. It used to count 60 s: a code that could still be used was hidden and reported as expired, and the user
 * clicked Refresh, which cancelled the exact attempt just scanned → the phone reported a successful login but Deplao had no account.
 */
const QR_TIMEOUT_SECONDS = 100;

type QRStatus = 'idle' | 'loading' | 'waiting' | 'scanned' | 'success' | 'expired' | 'declined' | 'error';

function QRLoginTab({ onSuccess, proxyId }: { onSuccess: () => void; proxyId?: number | null }) {
  const [qrData, setQrData] = useState<string>('');
  const [status, setStatusState] = useState<QRStatus>('idle');
  // Current state for when the window closes (the effect's cleanup only sees the value at mount time)
  const statusRef = useRef<QRStatus>('idle');
  const setStatus = (next: QRStatus) => {
    statusRef.current = next;
    setStatusState(next);
  };
  const [errorText, setErrorText] = useState('');
  const [timeLeft, setTimeLeft] = useState(QR_TIMEOUT_SECONDS);
  const tempId = useRef(`qr_${Date.now()}`);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);
  const { showNotification } = useAppStore();
  const { setAccounts, accounts: existingAccounts } = useAccountStore();

  const clearTimer = () => {
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
  };

  const startCountdown = () => {
    clearTimer();
    setTimeLeft(QR_TIMEOUT_SECONDS);
    timerRef.current = setInterval(() => {
      setTimeLeft((t) => {
        if (t <= 1) {
          clearTimer();
          setStatus('expired');
          return 0;
        }
        return t - 1;
      });
    }, 1000);
  };

  const startQR = async () => {
    // Create a new tempId on every refresh
    tempId.current = `qr_${Date.now()}`;
    setQrData('');
    setErrorText('');
    setStatus('loading');
    clearTimer();

    console.log('[QRLoginTab] Starting QR with tempId:', tempId.current);
    await ipc.login?.loginQR(tempId.current, proxyId ?? null);
  };

  const handleRefresh = async () => {
    // Abort the old QR first
    if (tempId.current) {
      await ipc.login?.loginQRAbort?.(tempId.current).catch(() => {});
    }
    startQR();
  };

  useEffect(() => {
    // Subscribe to qr:update events
    const unsub = ipc.on('qr:update', (data: any) => {
      console.log('[QRLoginTab] Received qr:update:', data.status, 'tempId match:', data.tempId === tempId.current, 'qrDataUrl length:', data.qrDataUrl?.length || 0);

      if (data.tempId !== tempId.current) return;

      if (data.status === 'waiting' && data.qrDataUrl) {
        // Make sure the prefix is always there
        const url = data.qrDataUrl.startsWith('data:')
          ? data.qrDataUrl
          : `data:image/png;base64,${data.qrDataUrl}`;
        setQrData(url);
        setStatus('waiting');
        startCountdown();
      }

      if (data.status === 'scanned') {
        clearTimer();
        setStatus('scanned');
      }

      if (data.status === 'success') {
        clearTimer();
        setStatus('success');
        showNotification(tr('Đăng nhập thành công! Đang hoàn tất thiết lập tài khoản...'), 'success');
        const existingIds = new Set(existingAccounts.map(a => a.zalo_id));

        const loadAccounts = async () => {
          const res = await ipc.login?.getAccounts();
          if (res?.accounts?.length) {
            setAccounts(res.accounts);
            const newAccounts = res.accounts.filter((acc: any) => !existingIds.has(acc.zalo_id));
            if (newAccounts.length > 0) {
              showNotification(tr('Tài khoản đã được thêm vào ứng dụng!'), 'success');
            }
            return true;
          }
          return false;
        };

        loadAccounts().then(async (ok) => {
          if (!ok) {
            await new Promise((r) => setTimeout(r, 500));
            await loadAccounts();
          }
          // 2nd pass sau 2.5s: ZaloLoginHelper fetch phone async sau success broadcast
          // → needs a reload so the store has enough info (phone, isBusiness)
          setTimeout(loadAccounts, 2500);
        });
        setTimeout(onSuccess, 1800);
      }

      if (data.status === 'expired' || data.status === 'declined') {
        clearTimer();
        setStatus(data.status);
      }

      if (data.status === 'error') {
        clearTimer();
        setErrorText(typeof data.message === 'string' ? data.message : '');
        setStatus('error');
      }
    });

    unsubRef.current = unsub;
    startQR();

    return () => {
      clearTimer();
      unsub();
      // Cancel the pending QR to avoid an orphaned background process. Already scanned, waiting for confirmation on the phone → let the login attempt
      // keep running: closing the window at this point used to cancel the exact attempt the phone had just confirmed ("Operation aborted"); after that
      // useZaloEvents reloads the account list.
      if (statusRef.current === 'scanned') return;
      ipc.login?.loginQRAbort?.(tempId.current).catch(() => {});
    };
  }, []);

  return (
    <div className="text-center">
      {/* Loading */}
      {status === 'idle' || status === 'loading' ? (
        <div className="flex flex-col items-center gap-4 py-4">
          <div className="w-48 h-48 bg-muted rounded-xl flex items-center justify-center">
            <Spinner size={8} />
          </div>
          <p className="text-muted-foreground text-sm">{tr('Đang tạo mã QR...')}</p>
        </div>
      ) : null}

      {/* QR Waiting */}
      {status === 'waiting' && (
        <div className="flex flex-col items-center gap-3">
          <div className="bg-white p-3 rounded-xl shadow-lg">
            <img src={qrData} alt={tr('QR Code')} className="w-52 h-52 object-contain" />
          </div>
          <p className="text-foreground/80 text-sm">{tr('Mở Zalo → Quét mã QR')}</p>
          <div className={`text-sm font-mono font-medium ${timeLeft <= 10 ? 'text-red-400' : 'text-muted-foreground'}`}>
            <TimerIcon className="size-3.5 inline-block align-[-0.125em] mr-1" />{String(Math.floor(timeLeft / 60)).padStart(2, '0')}:{String(timeLeft % 60).padStart(2, '0')}
          </div>
        </div>
      )}

      {/* Scanned */}
      {status === 'scanned' && (
        <div className="py-8 flex flex-col items-center gap-3">
          <div className="text-5xl"><SmartphoneIcon className="w-4 h-4" /></div>
          <p className="text-green-400 font-medium">{tr('Đã quét! Đang xác nhận trên điện thoại...')}</p>
          <Spinner size={5} className="text-green-400" />
        </div>
      )}

      {/* Success */}
      {status === 'success' && (
        <div className="py-8 flex flex-col items-center gap-3">
          <div className="text-5xl"><StarIcon className="w-4 h-4" /></div>
          <p className="text-green-400 font-semibold text-lg">{tr('Đăng nhập thành công!')}</p>
        </div>
      )}

      {/* Expired / Declined / Error → show the Refresh button */}
      {(status === 'expired' || status === 'declined' || status === 'error') && (
        <div className="py-6 flex flex-col items-center gap-4">
          <div className="text-5xl">{status === 'expired' ? <ClockIcon className="w-5 h-5" /> : <CloseIcon className="w-5 h-5" />}</div>
          <p className="text-foreground/80 text-sm">
            {status === 'expired' ? tr('Mã QR đã hết hạn')
              : status === 'declined' ? tr('Đã từ chối đăng nhập trên điện thoại')
              : (errorText || tr('Có lỗi xảy ra'))}
          </p>
          <button
            onClick={handleRefresh}
            className="press btn-primary flex items-center gap-2"
          >
            <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
            </svg>
            {tr('Làm mới QR')}
          </button>
        </div>
      )}
      <TosFooter />
    </div>
  );
}

// ─── Facebook Messenger Lite Login Tab (fbchat-login-bridge) ────────────────

/** Messenger plugs its IPC calls and Vietnamese texts into the shared wizard (NativeLoginWizard). */
const MESSENGER_LOGIN_ADAPTER: NativeLoginAdapter = {
  fieldIdPrefix: 'fb-native-login-',
  intro: {
    title: tr('Đăng nhập trực tiếp bằng tài khoản'),
    body: tr('Ứng dụng tự quản lý phiên đăng nhập; nếu Facebook yêu cầu xác minh lại, bạn chỉ cần đăng nhập lại tại đây.'),
  },
  start: (proxyId) => ipc.fb?.startMessengerLiteLogin({ proxyId }),
  submit: (sessionId, input, proxyId) => ipc.fb?.submitMessengerLiteLogin({ sessionId, input, proxyId }),
  wait: (sessionId) => ipc.fb?.waitMessengerLiteLogin({ sessionId }),
  back: (sessionId) => ipc.fb?.backMessengerLiteLogin({ sessionId }),
  runWebStep: (sessionId) => ipc.fb?.runMessengerLiteWebStep({ sessionId }),
  cancel: (sessionId) => ipc.fb?.cancelMessengerLiteLogin({ sessionId }) ?? Promise.resolve(),
  isDone: (result) => !!(result.account || result.facebookId),
  doneNotices: { progress: tr('Đăng nhập Facebook thành công! Đang hoàn tất thiết lập tài khoản...'), added: tr('Tài khoản Facebook đã được thêm vào ứng dụng!') },
  stepInstruction: (step) => translateMessengerLiteInstruction(step.instructions),
  fieldDescription: translateMessengerLiteInstruction,
  fieldLabel: (field) => translateMessengerLiteField(field.name, field.id),
  option: translateMessengerLiteOption,
  errorText: (result) => friendlyMessengerLiteError(result.error) || tr('Xác thực Facebook thất bại.'),
  text: { startFailed: tr('Không thể khởi tạo đăng nhập Facebook.'), noNextStep: tr('Facebook chưa trả về bước xác thực tiếp theo. Vui lòng thử lại.') },
  isGoogleStep: (step) => step.step_id.endsWith('.google_oauth'),
  googleStepText: tr('Ứng dụng chưa hỗ trợ xác minh bằng Google. Hãy thêm ứng dụng xác thực hoặc SMS làm xác thực hai lớp cho tài khoản Facebook.'),
};

function FacebookMessengerLiteLoginTab({ onSuccess, proxyId }: { onSuccess: () => void; proxyId?: number | null }) {
  const { showNotification } = useAppStore();
  const { setAccounts } = useAccountStore();
  return (
    <NativeLoginWizard
      adapter={MESSENGER_LOGIN_ADAPTER}
      proxyId={proxyId}
      onSuccess={onSuccess}
      footer={<TosFooter />}
      onDone={async () => {
        showNotification(MESSENGER_LOGIN_ADAPTER.doneNotices.progress, 'success');
        const accounts = await ipc.login?.getAccounts();
        if (accounts?.accounts) setAccounts(accounts.accounts);
        showNotification(MESSENGER_LOGIN_ADAPTER.doneNotices.added, 'success');
      }}
    />
  );
}

function translateMessengerLiteField(label: string, id: string): string {
  const mapped: Record<string, string> = {
    username: tr('Email hoặc tên người dùng'), password: tr('Mật khẩu'), email_code: tr('Mã xác minh từ email'),
    totp_code: tr('Mã xác thực 6 chữ số'), sms_code: tr('Mã xác minh qua SMS'), whatsapp_code: tr('Mã xác minh qua WhatsApp'),
    backup_code: tr('Mã dự phòng'), captcha_code: tr('Mã captcha'), mfatype: tr('Phương thức xác thực'),
    otp_code: tr('Mã xác minh được gửi cho bạn'), contact_point: tr('Nơi nhận mã xác minh'), dialog_action: tr('Lựa chọn'),
    account: tr('Tài khoản Facebook'),
  };
  return mapped[id] || ({
    'Username or email address': tr('Email hoặc tên người dùng'), Password: tr('Mật khẩu'), 'Six-digit code': tr('Mã xác thực 6 chữ số'),
    'Code from email': tr('Mã xác minh từ email'), 'Login method': tr('Phương thức xác thực'), 'Captcha code': tr('Mã captcha'),
    'One-time code sent to you': tr('Mã xác minh được gửi cho bạn'), 'Phone number or email': tr('Số điện thoại hoặc email'),
    'Backup code': tr('Mã dự phòng'), 'Continue login': tr('Lựa chọn'),
  }[label] || label);
}

/**
 * Errors of the login helper written for developers, in plain words: a Facebook login screen the helper does not know yet
 * (the screen name stays, it tells which step to support), or an account picker it could not read.
 */
function friendlyMessengerLiteError(raw: string | undefined): string {
  const text = String(raw || '');
  const screen = /(?:unexpected new screen|can't handle new screen)\s+([a-z0-9_.-]+)/i.exec(text);
  if (screen) {
    return tr('Facebook yêu cầu một bước đăng nhập Deplao chưa hỗ trợ ({{screen}}). Hãy thử lại, đăng nhập trước trên facebook.com, hoặc gửi ảnh lỗi này cho Deplao.', {
      screen: screen[1].replace(/^com\.bloks\.www\./, ''),
    });
  }
  if (/couldn't find accounts on account selection page/i.test(text)) {
    return tr('Facebook yêu cầu chọn tài khoản nhưng Deplao không đọc được danh sách. Hãy thử lại, hoặc đăng nhập trước trên facebook.com rồi quay lại đây.');
  }
  return text;
}

function translateMessengerLiteOption(value: string): string {
  return ({
    totp: tr('Ứng dụng xác thực'), sms: tr('Tin nhắn SMS'), whatsapp: 'WhatsApp', backup_code: tr('Mã dự phòng'),
    'Notification on another device': tr('Thông báo trên thiết bị khác'), 'Authentication app': tr('Ứng dụng xác thực'),
    Email: 'Email', 'Text message': tr('Tin nhắn SMS'), 'Backup code': tr('Mã dự phòng'), 'Verify with Google': tr('Xác minh bằng Google'),
    Continue: tr('Tiếp tục'), Cancel: tr('Huỷ'), Other: tr('Khác'), OK: 'OK', 'Try another way': tr('Thử cách khác'),
  }[value] || value);
}

function translateMessengerLiteInstruction(value: string): string {
  if (!value) return tr('Hoàn tất bước xác thực trên Facebook.');
  if (value.includes('Enter your Facebook credentials')) {
    if (value.includes('Invalid username or password')) return tr('Email hoặc mật khẩu chưa chính xác. Vui lòng kiểm tra và thử lại.');
    if (value.includes('rejected that login')) return tr('Facebook từ chối lần đăng nhập này. Vui lòng kiểm tra thông tin và thử lại.');
    return tr('Nhập email và mật khẩu Facebook của bạn.');
  }
  if (value.includes('Invalid username or password')) return tr('Email hoặc mật khẩu chưa chính xác. Vui lòng kiểm tra và thử lại.');
  if (value.includes("isn't connected to a Messenger account")) return tr('Tài khoản này chưa được liên kết với Messenger.');
  if (value.includes('rejected that code')) return tr('Mã xác minh chưa đúng. Vui lòng kiểm tra và nhập lại.');
  if (value.includes('That code was not sent')) return tr('Mã chưa được gửi tới Facebook. Vui lòng thử lại.');
  if (value.includes('backup codes')) return tr('Nhập một mã dự phòng của xác thực hai lớp.');
  if (value.includes('Facebook requires solving a captcha')) return tr('Facebook yêu cầu nhập mã captcha hiển thị bên trên.');
  if (value.includes('rejected that captcha')) return tr('Mã captcha chưa đúng. Vui lòng thử lại.');
  if (value.includes('Google reCAPTCHA')) return tr('Facebook yêu cầu hoàn tất thử thách Google reCAPTCHA.');
  if (value.includes('Sign in with your Google account')) return tr('Facebook yêu cầu xác minh bằng tài khoản Google.');
  if (value.includes('Choose the Facebook account')) return tr('Chọn tài khoản Facebook cần kết nối.');
  if (value.includes('Choose how to finish signing in')) return tr('Chọn phương thức để hoàn tất đăng nhập.');
  if (value.includes('Choose where to receive')) return tr('Chọn nơi nhận mã xác minh.');
  if (value.includes('rejected the login without providing a reason')) return tr('Facebook từ chối đăng nhập mà không nêu lý do. Hãy thử lại, đăng nhập trên ứng dụng/website Facebook trước, hoặc đổi cài đặt xác thực hai lớp.');
  if (/^We sent an? .*notification|^Check your notifications|^Open the notification|^You need to sign in on/.test(value)) {
    return tr('Facebook đã gửi thông báo xác nhận đến một thiết bị khác của bạn. Hãy mở thông báo và chọn đồng ý đăng nhập.');
  }
  if (value.includes('SMS code')) return tr('Nhập mã SMS vừa được gửi tới số điện thoại của bạn.');
  if (value.includes('WhatsApp')) return tr('Nhập mã vừa được gửi qua WhatsApp.');
  if (value.includes('code from your email') || value.startsWith('Enter the code') || value.startsWith('We sent a code')) return tr('Nhập mã xác minh Facebook vừa gửi cho bạn.');
  if (value.includes('six-digit')) return tr('Nhập mã xác minh gồm 6 chữ số từ ứng dụng xác thực.');
  if (value.includes('captcha')) return tr('Nhập mã captcha hiển thị bên trên.');
  if (value.includes('requires a confirmation')) return tr('Facebook yêu cầu xác nhận để tiếp tục.');
  // Dialogs and pages carry Facebook's own wording; show it rather than a
  // generic line that hides what is being asked.
  return value;
}

// ─── Cookie Login Tab ─────────────────────────────────────────────────────────

function CookieLoginTab({ onSuccess, proxyId }: { onSuccess: () => void; proxyId?: number | null }) {
  const [authJson, setAuthJson] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { showNotification } = useAppStore();
  const { setAccounts } = useAccountStore();

  // Validate JSON as the user types
  const jsonError = (() => {
    if (!authJson.trim()) return '';
    try {
      const p = JSON.parse(authJson);
      if (!p.imei) return tr('Thiếu trường "imei"');
      if (!p.cookies) return tr('Thiếu trường "cookies"');
      if (!p.userAgent) return tr('Thiếu trường "userAgent"');
      return '';
    } catch {
      return tr('JSON không hợp lệ');
    }
  })();

  const handleLogin = async () => {
    if (!authJson.trim()) { setError(tr('Vui lòng dán thông tin auth')); return; }
    if (jsonError) { setError(jsonError); return; }
    setLoading(true);
    setError('');
    try {
      const result = await ipc.login?.loginAuth(authJson.trim(), proxyId ?? null);
      if (result?.success) {
        showNotification(tr('Đăng nhập thành công! Đang hoàn tất thiết lập tài khoản...'), 'success');
        const res = await ipc.login?.getAccounts();
        if (res?.accounts) setAccounts(res.accounts);
        if (result.zaloId) {
          showNotification(tr('Tài khoản đã được thêm vào ứng dụng!'), 'success');
        }
        onSuccess();
      } else {
        setError(result?.error || tr('Đăng nhập thất bại'));
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <label className="text-xs text-muted-foreground mb-1 block font-medium">
          {trx('Auth JSON <0>- dán nguyên khối từ tool extract</0>', { 0: <span className="text-muted-foreground font-normal" /> })}
        </label>
        <Textarea
          value={authJson}
          onChange={(e) => { setAuthJson(e.target.value); setError(''); }}
          placeholder={'{\n  "imei": "...",\n  "cookies": "...",\n  "userAgent": "..."\n}'}
          rows={7}
          className={`text-xs resize-none font-mono leading-relaxed ${jsonError && authJson ? 'border-yellow-600 focus:border-yellow-500' : ''}`}
          disabled={loading}
          spellCheck={false}
          autoComplete="off"
        />
        {/* Inline JSON validation hint */}
        {jsonError && authJson && (
          <p className="text-yellow-400 text-xs mt-1"><AlertIcon className="size-3 inline-block align-[-0.125em] mr-1" />{jsonError}</p>
        )}
      </div>

      {(error) && (
        <div className="bg-red-900/30 border border-red-700 rounded-lg p-2 text-red-400 text-xs">
          {error}
        </div>
      )}

      <button
        onClick={handleLogin}
        disabled={loading || !authJson.trim() || !!jsonError}
        className="press btn-primary w-full"
      >
        {loading ? (
          <span className="flex items-center justify-center gap-2">
            {trx('<0/>Đang đăng nhập...', { 0: <Spinner size={4} /> })}
          </span>
        ) : tr('Đăng nhập')}
      </button>

      <p className="text-muted-foreground text-xs text-center pt-1">
        {tr('Lấy auth JSON bằng cách chạy tool extract cookies từ trình duyệt')}
      </p>
      <TosFooter />
    </div>
  );
}
