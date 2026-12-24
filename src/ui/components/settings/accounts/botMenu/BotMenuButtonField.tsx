/** What the Menu button next to the customer's message box opens: the list of items, or a web page inside Telegram. */
import React, { useId, useRef } from 'react';
import { FormField, Input, RadioGroup } from '@/components/ui';
import type { BotMenuEditing } from '@/hooks/telegram/useBotMenu';
import { menuButtonProblems, type BotMenuButton } from '../../../../../shared/telegram/botMenu';
import { tr } from '../../../../../shared/i18n';

type WebButton = Extract<BotMenuButton, { type: 'web_app' }>;

export default function BotMenuButtonField({ button, editing }: { button: BotMenuButton; editing: BotMenuEditing }) {
  const { edit, buttonErrors, setButtonErrors, buttonFieldId } = editing;
  const titleId = useId();
  const web = button.type === 'web_app' ? button : null;
  // Kept while the other option is picked, so going back does not empty the fields. Gone with a cancelled edit and on
  // another bot: the editor gives this component a new key then.
  const lastWeb = useRef<WebButton>({ type: 'web_app', text: '', url: '' });
  if (web) lastWeb.current = web;

  const put = (next: BotMenuButton) => edit((draft) => ({ ...draft, button: next }));
  const type = (change: Partial<Pick<WebButton, 'text' | 'url'>>) => {
    const [field] = Object.keys(change) as Array<'text' | 'url'>;
    setButtonErrors({ ...buttonErrors, [field]: undefined });
    put({ ...lastWeb.current, ...change });
  };
  /** Leaving a field: trims it and says what is wrong with it. An empty one is only reported by the save. */
  const leave = (field: 'text' | 'url') => {
    if (!web) return;
    const trimmed = { ...web, [field]: web[field].trim() };
    if (trimmed[field] !== web[field]) put(trimmed);
    if (trimmed[field] || buttonErrors[field]) setButtonErrors({ ...buttonErrors, [field]: menuButtonProblems(trimmed)[field] });
  };

  return (
    <div role="group" aria-labelledby={titleId}>
      <p id={titleId} className="text-sm font-medium text-foreground">{tr('Nút Menu cạnh ô nhập của khách')}</p>
      <RadioGroup className="mt-1" value={web ? 'web' : 'list'}
        onChange={(value) => {
          setButtonErrors({});
          put(value === 'web' ? lastWeb.current : { type: 'commands' });
        }}
        options={[
          { value: 'list', label: tr('Mở danh sách ở trên') },
          { value: 'web', label: tr('Mở trang web'), description: tr('Ví dụ trang bán hàng, form đặt lịch. Danh sách ở trên vẫn hiện khi khách gõ dấu “/”.') },
        ]} />
      {web && (
        <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-x-4 gap-y-[1.375rem] pl-[1.875rem]">
          <FormField label={tr('Chữ trên nút')} htmlFor={buttonFieldId('text')} error={buttonErrors.text}>
            <Input id={buttonFieldId('text')} value={web.text} placeholder={tr('VD: Mua hàng')} autoComplete="off"
              onChange={(event) => type({ text: event.target.value })} onBlur={() => leave('text')} />
          </FormField>
          <FormField label={tr('Link trang web')} htmlFor={buttonFieldId('url')} error={buttonErrors.url}>
            <Input id={buttonFieldId('url')} type="url" inputMode="url" value={web.url} placeholder="https://shop.vn" autoComplete="off" spellCheck={false}
              onChange={(event) => type({ url: event.target.value })} onBlur={() => leave('url')} />
          </FormField>
        </div>
      )}
    </div>
  );
}
