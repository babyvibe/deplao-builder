/**
 * NativeLoginWizard: step machine of the credential login (Messenger, Instagram). One bridge-side wizard answers with steps
 * (user_input / display_and_wait / cookies); this component renders them and the channel plugs in through a NativeLoginAdapter
 * (IPC calls, text translation, what counts as success).
 */
import React, { useState, useEffect, useRef } from 'react';
import { type NativeLoginIpcField, type NativeLoginIpcResult, type NativeLoginIpcStep } from '@/lib/ipc';
import { Spinner } from '@/components/common/PageLoading';
import { EyeIcon, EyeOffIcon } from '@/components/common/icons';
import { Input, Select } from '@/components/ui';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/** Answer of a wizard call: the Messenger shape plus the Instagram extras. */
export type NativeWizardResult = NativeLoginIpcResult & {
  /** The flow is over (bridge error): start again. */
  ended?: boolean;
  complete?: boolean;
  accountId?: string;
  reason?: string;
  code?: string;
};

export interface NativeLoginAdapter {
  /** Prefix of the input ids (label + focus). */
  fieldIdPrefix: string;
  intro: { title: string; body: string };
  start(proxyId?: number | null): Promise<NativeWizardResult | undefined>;
  submit(sessionId: string, input: Record<string, string>, proxyId?: number | null): Promise<NativeWizardResult | undefined>;
  wait(sessionId: string): Promise<NativeWizardResult | undefined>;
  back(sessionId: string): Promise<NativeWizardResult | undefined>;
  runWebStep(sessionId: string): Promise<NativeWizardResult | undefined>;
  cancel(sessionId: string): Promise<unknown>;
  /** The login finished and the account exists. */
  isDone(result: NativeWizardResult): boolean;
  /** Called once when done, after the accounts are refreshed. */
  doneNotices: { progress: string; added: string };
  stepInstruction(step: NativeLoginIpcStep): string;
  fieldDescription(value: string): string;
  fieldLabel(field: NativeLoginIpcField): string;
  option(value: string): string;
  /** Message for a failed answer. */
  errorText(result: NativeWizardResult): string;
  text: { startFailed: string; noNextStep: string };
  /** Label of the "other way" link on a step with can_cancel. */
  backLabel?(step: NativeLoginIpcStep): string;
  /** Open the verification window as soon as a cookies step arrives (once per step). */
  autoOpenWebStep?: boolean;
  /** Shown while the verification window is open. */
  webWaitingText?: string;
  /** The cookies step is a Google sign-in the app cannot run (Messenger only). */
  isGoogleStep?(step: NativeLoginIpcStep): boolean;
  /** Text under a Google step. */
  googleStepText?: string;
}

interface NativeLoginWizardProps {
  adapter: NativeLoginAdapter;
  proxyId?: number | null;
  onSuccess: () => void;
  /** Called with the answer that completed the login (accounts are refreshed by the caller of the wizard through this hook). */
  onDone: (result: NativeWizardResult) => Promise<void>;
  /** Terms footer of the modal. */
  footer?: React.ReactNode;
}

export default function NativeLoginWizard({ adapter, proxyId, onSuccess, onDone, footer }: NativeLoginWizardProps) {
  const [sessionId, setSessionId] = useState('');
  const [step, setStep] = useState<NativeLoginIpcStep | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  const [started, setStarted] = useState(false);
  const sessionRef = useRef('');
  const hasStartedRef = useRef(false);
  // Bumped to stop a running approval wait (new step, back, cancel, unmount).
  const waitGenRef = useRef(0);
  const autoOpenedRef = useRef('');

  const resetSession = () => {
    waitGenRef.current++;
    sessionRef.current = '';
    setSessionId('');
    setStep(null);
    setValues({});
    setStarted(false);
    setWaiting(false);
    hasStartedRef.current = false;
    autoOpenedRef.current = '';
  };

  const applyResult = async (result: NativeWizardResult) => {
    if (!result.success) {
      // A wait interrupted by "Thử cách khác" or cancel: the caller moved on.
      if (result.cancelled) return;
      setError(adapter.errorText(result));
      if (result.expired || result.ended) resetSession();
      return;
    }
    if (adapter.isDone(result)) {
      waitGenRef.current++;
      sessionRef.current = '';
      setSessionId('');
      await onDone(result);
      onSuccess();
      return;
    }
    const nextStep = result.step;
    if (!result.sessionId || !nextStep) {
      setError(adapter.text.noNextStep);
      return;
    }
    sessionRef.current = result.sessionId;
    setSessionId(result.sessionId);
    setStep(nextStep);
    // Wrong password → the channel returns to the old input step: keep the typed email/name, only clear the password and code
    setValues((prev) => Object.fromEntries((nextStep.user_input?.fields || []).map((field) => [
      field.id,
      field.default_value || (field.type === 'username' ? prev[field.id] || '' : ''),
    ])));
    setStarted(true);
    if (nextStep.type === 'display_and_wait') void waitForApproval(result.sessionId);
  };

  // Approval on another device: each call long-polls for about 90 s, so keep
  // asking until it is approved, replaced by another step or cancelled.
  const waitForApproval = async (sid: string) => {
    const gen = ++waitGenRef.current;
    setWaiting(true);
    setError('');
    try {
      while (gen === waitGenRef.current && sessionRef.current === sid) {
        const result = await adapter.wait(sid);
        if (gen !== waitGenRef.current || sessionRef.current !== sid) return;
        if (!result) {
          setError(tr('Không kiểm tra được trạng thái xác nhận.'));
          return;
        }
        if (result.success && result.waiting) continue;
        await applyResult(result);
        return;
      }
    } catch (err: any) {
      if (gen === waitGenRef.current) setError(err?.message || tr('Không kiểm tra được trạng thái xác nhận.'));
    } finally {
      if (gen === waitGenRef.current) setWaiting(false);
    }
  };

  const start = async () => {
    if (hasStartedRef.current) return;
    hasStartedRef.current = true;
    setLoading(true);
    setError('');
    try {
      const result = await adapter.start(proxyId);
      await applyResult(result || { success: false, error: adapter.text.startFailed });
      if (!result?.success) hasStartedRef.current = false;
    } catch (err: any) {
      setError(err.message || adapter.text.startFailed);
      hasStartedRef.current = false;
    } finally {
      setLoading(false);
    }
  };

  /** Run one step action (submit, back, verification window) with a spinner. */
  const runAction = async (action: () => Promise<NativeWizardResult | undefined>, fallbackError: string) => {
    const sid = sessionRef.current;
    setLoading(true);
    setError('');
    try {
      const result = await action();
      // Cancelled (or replaced) while the verification window was open: this answer belongs to a dead wizard.
      if (sid && sessionRef.current !== sid) return;
      await applyResult(result || { success: false, error: fallbackError });
    } catch (err: any) {
      setError(err.message || fallbackError);
    } finally {
      setLoading(false);
    }
  };

  const fieldId = (id: string) => `${adapter.fieldIdPrefix}${id}`;

  const submit = async () => {
    if (!sessionId) return;
    const fields = step?.user_input?.fields || [];
    const missing = fields.find((field) => !values[field.id]?.trim());
    if (missing) {
      setError(tr('Vui lòng nhập {{v1}}.', { v1: adapter.fieldLabel(missing).toLowerCase() }));
      document.getElementById(fieldId(missing.id))?.focus();
      return;
    }
    // Text fields carry a server max length (shown as a counter while typing); code fields cap it natively.
    const tooLong = fields.find((field) => field.type !== '2fa_code' && field.type !== 'captcha_code' && field.max_length && (values[field.id] || '').length > field.max_length);
    if (tooLong) {
      setError(tr('{{v1}} tối đa {{v2}} ký tự.', { v1: adapter.fieldLabel(tooLong), v2: tooLong.max_length }));
      document.getElementById(fieldId(tooLong.id))?.focus();
      return;
    }
    await runAction(() => adapter.submit(sessionId, values, proxyId), tr('Không thể tiếp tục đăng nhập.'));
  };

  const back = async () => {
    const sid = sessionRef.current;
    if (!sid) return;
    // Stop the wait loop; the login helper interrupts its pending poll itself.
    waitGenRef.current++;
    setWaiting(false);
    await runAction(() => adapter.back(sid), tr('Không thể chuyển sang cách xác minh khác.'));
  };

  const openVerification = async () => {
    const sid = sessionRef.current;
    if (!sid) return;
    await runAction(() => adapter.runWebStep(sid), tr('Không hoàn tất được bước xác minh.'));
  };

  // "Huỷ" abandons this attempt and reopens the credential form.
  const cancel = async () => {
    const sid = sessionRef.current;
    resetSession();
    setError('');
    if (sid) await adapter.cancel(sid).catch(() => {});
    await start();
  };

  // Open directly on the first credential step. The user should not have to
  // understand or manually start the underlying login state machine.
  useEffect(() => { void start(); }, []);

  useEffect(() => () => {
    waitGenRef.current++;
    if (sessionRef.current) void adapter.cancel(sessionRef.current);
  }, []);

  // New input step: put the cursor in the first empty field (type, press Enter to continue). Wait for loading to finish, because a field
  // that is locked cannot take focus; each step only focuses once.
  const focusedStepRef = useRef<NativeLoginIpcStep | null>(null);
  useEffect(() => {
    if (loading || !step || step.type !== 'user_input' || focusedStepRef.current === step) return;
    focusedStepRef.current = step;
    const stepFields = step.user_input?.fields || [];
    const target = stepFields.find((field) => !values[field.id]?.trim()) || stepFields[0];
    if (target) document.getElementById(fieldId(target.id))?.focus();
  }, [step, loading, values]);

  const isInputStep = step?.type === 'user_input';
  const isWaitStep = step?.type === 'display_and_wait';
  const isWebStep = step?.type === 'cookies';
  const isGoogleStep = isWebStep && !!step && !!adapter.isGoogleStep?.(step);

  // Channels whose verification page is the only thing to do open it by themselves, once per step.
  useEffect(() => {
    if (!adapter.autoOpenWebStep || loading || !step || !isWebStep || isGoogleStep || autoOpenedRef.current === step.step_id) return;
    autoOpenedRef.current = step.step_id;
    void openVerification();
  }, [step, loading]);

  const fields = step?.user_input?.fields || [];
  const attachment = step?.user_input?.attachments?.find((item) => item.content && item.info?.mimetype?.startsWith('image/'));
  const canTryAnotherWay = !!(step?.user_input?.can_cancel || step?.display_and_wait?.can_cancel);

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-3 text-xs leading-relaxed text-foreground/80">
        <p className="font-semibold text-blue-400 mb-1">{adapter.intro.title}</p>
        {adapter.intro.body}
      </div>

      {!started && !error && <div className="flex justify-center gap-2 py-5 text-sm text-muted-foreground">{trx('<0/> Đang mở biểu mẫu đăng nhập...', { 0: <Spinner size={4} /> })}</div>}
      {!started && error && <button onClick={start} disabled={loading} className="press btn-primary w-full">{tr('Thử lại')}</button>}

      {started && step && (
        <>
          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-sm font-medium text-foreground whitespace-pre-line">{adapter.stepInstruction(step)}</p>
            {isWaitStep && (
              <p className="text-xs text-muted-foreground mt-1.5 flex items-center gap-2">
                {waiting && <Spinner size={4} />}
                {waiting
                  ? tr('Đang chờ bạn xác nhận trên thiết bị khác... Đăng nhập sẽ tự tiếp tục khi bạn đồng ý.')
                  : tr('Hãy xác nhận đăng nhập trên thiết bị khác rồi bấm "Kiểm tra lại".')}
              </p>
            )}
            {isWebStep && !isGoogleStep && (
              loading && adapter.webWaitingText
                ? <p className="text-xs text-muted-foreground mt-1.5 flex items-center gap-2"><Spinner size={4} />{adapter.webWaitingText}</p>
                : <p className="text-xs text-muted-foreground mt-1.5">{tr('Một cửa sổ xác minh sẽ mở ra. Hoàn tất thử thách trong cửa sổ đó, cửa sổ sẽ tự đóng và đăng nhập tiếp tục.')}</p>
            )}
            {isGoogleStep && (
              <p className="text-xs text-amber-400 mt-1.5">{adapter.googleStepText}</p>
            )}
          </div>
          {attachment?.content && <img src={`data:${attachment.info?.mimetype || 'image/png'};base64,${attachment.content}`} alt={tr('Captcha')} className="mx-auto max-h-28 rounded-lg border border-input" />}
          {/* Enter in the input = click "Tiếp tục" (Continue) (noValidate: validation happens in submit(), not with the browser's bubbles) */}
          <form
            noValidate
            className="space-y-3"
            onSubmit={(event) => { event.preventDefault(); if (isInputStep && !loading) void submit(); }}
          >
            {fields.map((field) => <NativeLoginField key={field.id} adapter={adapter} field={field} inputId={fieldId(field.id)} value={values[field.id] || ''} disabled={loading} onChange={(value) => { setValues((current) => ({ ...current, [field.id]: value })); setError(''); }} />)}
            {canTryAnotherWay && (
              <button type="button" onClick={back} disabled={loading} className="text-xs text-blue-400 hover:text-blue-300 underline underline-offset-2 disabled:opacity-50">
                {adapter.backLabel?.(step) || tr('Thử cách xác minh khác')}
              </button>
            )}
            <div className="flex gap-2">
              <button type="button" onClick={cancel} disabled={loading && !(isWebStep && !!adapter.webWaitingText)} className="press btn-secondary flex-1">{tr('Huỷ')}</button>
              {isInputStep && (
                <button type="submit" disabled={loading} className="press btn-primary flex-[2]">
                  {loading ? <span className="flex items-center justify-center gap-2">{trx('<0/> Đang xác thực...', { 0: <Spinner size={4} /> })}</span> : tr('Tiếp tục')}
                </button>
              )}
              {isWaitStep && !waiting && (
                <button type="button" onClick={() => void waitForApproval(sessionId)} disabled={loading} className="press btn-primary flex-[2]">{tr('Kiểm tra lại')}</button>
              )}
              {isWebStep && !isGoogleStep && (
                <button type="button" onClick={openVerification} disabled={loading} className="press btn-primary flex-[2]">
                  {loading ? <span className="flex items-center justify-center gap-2">{trx('<0/> Đang xác minh...', { 0: <Spinner size={4} /> })}</span> : tr('Mở cửa sổ xác minh')}
                </button>
              )}
            </div>
          </form>
        </>
      )}

      {error && <div className="bg-red-900/30 border border-red-700 rounded-lg p-2 text-red-400 text-xs">{error}</div>}
      {footer}
    </div>
  );
}

function NativeLoginField({ adapter, field, inputId, value, disabled, onChange }: { adapter: NativeLoginAdapter; field: NativeLoginIpcField; inputId: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const isSecret = field.type === 'password';
  const isCode = field.type === '2fa_code' || field.type === 'captcha_code';
  // Show the password to check it before sending
  const [revealed, setRevealed] = useState(false);
  const label = adapter.fieldLabel(field);
  const input = (
    <Input id={inputId} type={isSecret && !revealed ? 'password' : 'text'} inputMode={isCode ? 'numeric' : undefined} autoComplete={isSecret ? 'current-password' : 'off'} spellCheck={isSecret ? false : undefined} autoCapitalize={isSecret ? 'off' : undefined} autoCorrect={isSecret ? 'off' : undefined} value={value} onChange={(event) => onChange(event.target.value)} placeholder={field.type === '2fa_code' ? tr('Mã 6 chữ số') : label} {...(isCode ? { maxLength: field.max_length || undefined } : { limit: field.max_length || undefined })} pattern={field.pattern || undefined} disabled={disabled} className={`text-sm ${isCode ? 'font-mono tracking-wider' : ''} ${isSecret ? 'pr-10' : ''}`} />
  );
  return (
    <div>
      <label htmlFor={inputId} className="text-xs text-foreground/80 mb-1 block font-medium">{label}</label>
      {field.description && <p className="text-11 text-muted-foreground mb-1">{adapter.fieldDescription(field.description)}</p>}
      {field.type === 'select' ? (
        <Select id={inputId} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
          <option value="">{tr('Chọn một mục')}</option>
          {(field.options || []).map((option) => <option key={option} value={option}>{adapter.option(option)}</option>)}
        </Select>
      ) : isSecret ? (
        <div className="relative">
          {input}
          {/* Crossed-out eye = hidden, eye = shown */}
          <button
            type="button"
            onClick={() => setRevealed((v) => !v)}
            className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-foreground transition-colors"
            title={revealed ? tr('Ẩn mật khẩu') : tr('Hiện mật khẩu')}
            aria-label={revealed ? tr('Ẩn mật khẩu') : tr('Hiện mật khẩu')}
            aria-pressed={revealed}
          >
            {revealed ? <EyeIcon size={4} /> : <EyeOffIcon size={4} />}
          </button>
        </div>
      ) : input}
    </div>
  );
}
