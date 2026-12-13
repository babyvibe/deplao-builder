/**
 * Ship Nhanh → Cài đặt → "Định vị cho giao hoả tốc": how the app finds the receiver's coordinates that same-day
 * carriers need. Free (the location the customer sent in chat, a pasted Google Maps link, the in-app map) or, on top of
 * that, Google Geocoding API with the shop's own key (address → coordinates; Google bills the shop's card).
 * The key is saved encrypted on the boss machine and never comes back to the screen (only its last 4 characters).
 * Settings rules: a choice saves at once, "Đã lưu" grey for 2 s, a failed save keeps the old value with "Thử lại".
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { cn } from '@/lib/cn';
import { useNhanhShipStore, type ShipLocationSettingsPatch } from '@/store/integrations/nhanhShipStore';
import {
  GOOGLE_BILLING_URL, GOOGLE_CLOUD_CONSOLE_URL, GOOGLE_CREDENTIALS_URL, GOOGLE_GEOCODING_API_URL, looksLikeGoogleApiKey,
} from '../../../../../shared/maps/googleApiKey';
import type { ShipLocationMethod } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import {
  ChevronDownIcon, ExternalLinkIcon, EyeIcon, EyeOffIcon, MapPinIcon,
} from '@/components/common/icons';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { Notice } from '@/components/settings/settingsUi';
import {
  Button, Card, CardContent, CardDescription, CardHeader, CardTitle, ChoiceCard, ChoiceCardGroup, FormField, Input,
} from '@/components/ui';

/** One setup step: text and, when it has one, the Google Cloud page to open. */
function GuideStep({ index, children, link }: { index: number; children: React.ReactNode; link?: { url: string; label: string } }) {
  return (
    <li className="flex min-w-0 gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">
        {index}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
        <p className="text-13 text-foreground">{children}</p>
        {link ? (
          <Button
            variant="link"
            size="sm"
            className="self-start"
            rightIcon={<ExternalLinkIcon className="size-3.5" />}
            onClick={() => ipc.shell?.openExternal(link.url)}
          >
            {link.label}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export default function InstantLocationSettings() {
  const state = useNhanhShipStore((s) => s.state);
  const settings = useNhanhShipStore((s) => s.locationSettings);
  const loadLocationSettings = useNhanhShipStore((s) => s.loadLocationSettings);
  const saveLocationSettings = useNhanhShipStore((s) => s.saveLocationSettings);
  const isBoss = state?.isBossMachine !== false;

  /** Google picked while no key is saved yet: the key box shows, the choice is saved together with the key. */
  const [pendingGoogle, setPendingGoogle] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'method' | 'key' | 'delete'>(null);
  const [methodError, setMethodError] = useState<{ method: ShipLocationMethod; message: string } | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyRef = useRef<HTMLInputElement | null>(null);
  const keyId = useId();
  const guideId = useId();

  useEffect(() => { void loadLocationSettings(true); }, [loadLocationSettings]);
  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); }, []);

  const configured = !!settings?.googleConfigured;
  const method: ShipLocationMethod = pendingGoogle ? 'google' : settings?.method === 'google' ? 'google' : 'free';

  // The steps start open for a shop that has no key yet.
  useEffect(() => {
    if (method === 'google' && !configured) setGuideOpen(true);
  }, [method, configured]);

  const flashSaved = () => {
    setSavedNote(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSavedNote(false), 2000);
  };

  const save = async (patch: ShipLocationSettingsPatch) => {
    const res = await saveLocationSettings(patch);
    if (res.ok) flashSaved();
    return res;
  };

  const chooseMethod = async (next: ShipLocationMethod) => {
    if (!isBoss || busy) return;
    setMethodError(null);
    setKeyError(null);
    if (next === 'google' && !configured) {
      setPendingGoogle(true);
      // Nothing to save yet: the key comes first.
      requestAnimationFrame(() => keyRef.current?.focus());
      return;
    }
    setPendingGoogle(false);
    if ((settings?.method === 'google' ? 'google' : 'free') === next) return;
    setBusy('method');
    const res = await save({ method: next });
    setBusy(null);
    if (!res.ok) setMethodError({ method: next, message: (res as { ok: false; message: string }).message });
  };

  const saveKey = async () => {
    if (!isBoss || busy) return;
    const key = keyInput.trim();
    if (!key && !configured) {
      setKeyError(tr('Dán key Google vào ô này'));
      keyRef.current?.focus();
      return;
    }
    if (key && !looksLikeGoogleApiKey(key)) {
      setKeyError(tr('Key Google bắt đầu bằng AIza và dài 39 ký tự. Kiểm tra lại.'));
      keyRef.current?.focus();
      return;
    }
    setBusy('key');
    setKeyError(null);
    // An empty box with a saved key re-checks that key.
    const res = await save(key ? { method: 'google', googleApiKey: key } : { method: 'google', test: true });
    setBusy(null);
    if (!res.ok) {
      setKeyError((res as { ok: false; message: string }).message);
      keyRef.current?.focus();
      return;
    }
    setKeyInput('');
    setShowKey(false);
    setPendingGoogle(false);
  };

  const deleteKey = async () => {
    if (!isBoss || busy) return;
    const agreed = await showConfirm({
      title: tr('Xoá key Google?'),
      message: tr('Hoả tốc quay về cách miễn phí. Key trong Google Cloud vẫn còn, muốn dùng lại thì dán vào đây.'),
      confirmText: tr('Xoá key'),
      cancelText: tr('Huỷ'),
    });
    if (!agreed) return;
    setBusy('delete');
    setKeyError(null);
    const res = await save({ googleApiKey: null });
    setBusy(null);
    if (!res.ok) {
      setKeyError((res as { ok: false; message: string }).message);
      return;
    }
    setKeyInput('');
    setPendingGoogle(false);
  };

  const keyHint = configured && settings?.googleKeyHint
    ? tr('Đã lưu key …{{hint}}. Dán key khác để thay, hoặc bấm Kiểm tra để thử lại key đang lưu.', { hint: settings.googleKeyHint })
    : configured
      ? tr('Đã lưu key trên máy chủ shop.')
      : tr('Key bắt đầu bằng AIza, lấy theo 4 bước bên dưới.');

  return (
    <Card>
      <CardHeader actions={savedNote ? <span className="text-13 text-muted-foreground" role="status">{tr('Đã lưu')}</span> : undefined}>
        <CardTitle>{tr('Định vị cho giao hoả tốc')}</CardTitle>
        <CardDescription>
          {tr('Hoả tốc (Ahamove, Grab…) cần vị trí người nhận và vị trí kho. Chọn cách app tìm vị trí người nhận.')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-[1.375rem]">
          {!isBoss ? <Notice tone="info">{tr('Chỉ máy chủ shop đổi được cài đặt này.')}</Notice> : null}

          <ChoiceCardGroup aria-label={tr('Cách tìm vị trí người nhận')}>
            <ChoiceCard
              selected={method === 'free'}
              onSelect={() => void chooseMethod('free')}
              disabled={!isBoss || busy === 'method'}
              icon={<MapPinIcon className="size-5 text-primary" />}
              title={tr('Miễn phí')}
              badge={tr('Nên dùng')}
              description={tr('Lấy vị trí khách gửi trong chat, link Google Maps dán vào, hoặc chọn trên bản đồ trong app.')}
            />
            <ChoiceCard
              selected={method === 'google'}
              onSelect={() => void chooseMethod('google')}
              disabled={!isBoss || busy === 'method'}
              icon={<BrandLogo brand="google-maps" size={24} className="rounded-md" />}
              title={tr('Google Geocoding API')}
              description={tr('Tự tìm toạ độ từ địa chỉ đã nhập, bằng key Google của shop. Google tính phí theo lượt.')}
            />
          </ChoiceCardGroup>

          {methodError ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="text-13 text-destructive" role="alert">{tr('Chưa lưu được')} · {methodError.message}</p>
              <Button variant="link" size="sm" onClick={() => void chooseMethod(methodError.method)}>{tr('Thử lại')}</Button>
            </div>
          ) : null}

          {method === 'google' ? (
            <div className="flex flex-col gap-[1.375rem]">
              {isBoss ? (
                <FormField label={tr('Key Google Geocoding')} htmlFor={keyId} hint={keyHint} error={keyError}>
                  <div className="flex min-w-0 flex-wrap items-start gap-2">
                    <Input
                      ref={keyRef}
                      id={keyId}
                      wrapperClassName="min-w-0 flex-1 basis-60"
                      type={showKey ? 'text' : 'password'}
                      value={keyInput}
                      onChange={(event) => {
                        setKeyInput(event.target.value);
                        if (keyError) setKeyError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter') return;
                        event.preventDefault();
                        void saveKey();
                      }}
                      placeholder={configured && settings?.googleKeyHint ? `AIza…${settings.googleKeyHint}` : 'AIza…'}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={!!busy && busy !== 'key'}
                      rightSlot={(
                        <button
                          type="button"
                          onClick={() => setShowKey((open) => !open)}
                          aria-label={showKey ? tr('Ẩn key') : tr('Hiện key')}
                          className="inline-flex size-8 items-center justify-center rounded-md text-subtle-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          {showKey ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
                        </button>
                      )}
                    />
                    {configured ? (
                      <Button variant="destructive" loading={busy === 'delete'} disabled={!!busy && busy !== 'delete'} onClick={() => void deleteKey()}>
                        {tr('Xoá key')}
                      </Button>
                    ) : null}
                    <Button loading={busy === 'key'} disabled={!!busy && busy !== 'key'} onClick={() => void saveKey()}>
                      {configured && !keyInput.trim() ? tr('Kiểm tra') : tr('Kiểm tra và lưu')}
                    </Button>
                  </div>
                </FormField>
              ) : (
                <p className="text-13 text-muted-foreground">
                  {configured ? tr('Máy chủ shop đã cài key Google.') : tr('Máy chủ shop chưa cài key Google.')}
                </p>
              )}

              <div className="flex flex-col gap-1.5 rounded-lg bg-muted/50 px-4 py-3">
                <p className="text-13 font-medium text-foreground">{tr('Chi phí')}</p>
                <p className="text-13 text-muted-foreground">
                  {tr('Google miễn phí 10.000 lượt mỗi tháng, sau đó 5 USD cho 1.000 lượt, tính vào thẻ shop gắn trong Google Cloud. App chỉ hỏi Google khi mở khối Hoả tốc mà đơn chưa có vị trí, mỗi địa chỉ một lần.')}
                </p>
                <p className="text-13 text-muted-foreground">
                  {tr('Toạ độ Google trả về chỉ dùng cho đơn đang tạo, không lưu trên máy. Key được mã hoá trên máy chủ shop, máy nhân viên dùng qua máy chủ.')}
                </p>
              </div>

              {isBoss ? (
                <div className="flex flex-col">
                  <button
                    type="button"
                    aria-expanded={guideOpen}
                    aria-controls={guideId}
                    onClick={() => setGuideOpen((open) => !open)}
                    className="inline-flex h-9 items-center gap-1.5 self-start rounded-lg text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <ChevronDownIcon
                      className={cn(
                        'size-4 text-subtle-foreground transition-transform duration-150 ease-[var(--ease-out)] motion-reduce:transition-none',
                        !guideOpen && '-rotate-90',
                      )}
                    />
                    {tr('Cách lấy key (4 bước)')}
                  </button>
                  {guideOpen ? (
                    <ol id={guideId} className="flex flex-col gap-3 pt-3">
                      <GuideStep index={1} link={{ url: GOOGLE_CLOUD_CONSOLE_URL, label: tr('Mở Google Cloud') }}>
                        {tr('Vào Google Cloud Console, đăng nhập tài khoản Google rồi tạo một dự án (Project) mới.')}
                      </GuideStep>
                      <GuideStep index={2} link={{ url: GOOGLE_BILLING_URL, label: tr('Mở Billing') }}>
                        {tr('Bật thanh toán (Billing) và gắn thẻ. Google bắt buộc có thẻ, kể cả khi chỉ dùng phần miễn phí.')}
                      </GuideStep>
                      <GuideStep index={3} link={{ url: GOOGLE_GEOCODING_API_URL, label: tr('Mở Geocoding API') }}>
                        {tr('Vào APIs & Services → Library, tìm "Geocoding API" rồi bấm Enable.')}
                      </GuideStep>
                      <GuideStep index={4} link={{ url: GOOGLE_CREDENTIALS_URL, label: tr('Mở Credentials') }}>
                        {tr('Vào Credentials → Create credentials → API key. Nên giới hạn key chỉ dùng Geocoding API, rồi chép key dán vào ô trên.')}
                      </GuideStep>
                    </ol>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
