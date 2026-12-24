/** Which reactions people may use. Saves at once; the last chosen reaction cannot be taken away (that would be "off"). */
import React from 'react';
import { RadioGroup, Select } from '@/components/ui';
import { cn } from '@/lib/cn';
import { answered, usePagedList } from '@/hooks/telegram/usePagedList';
import {
  TELEGRAM_REACTIONS_PER_POST_MAX, type TelegramReactionMode,
} from '../../../../../shared/telegram/groupManage';
import { tr, trc } from '../../../../../shared/i18n';
import { displayReactionEmoji } from '../../messages/reactions/ReactionComponents';
import {
  ManageFailed, ManageHint, ManagePage, ManageSection, SavedNote, SaveFailed, type ManagePageProps,
} from './manageUi';

/** Chosen when someone switches to "only some" for the first time. */
const COMMON_REACTIONS = ['👍', '❤️', '🔥', '👏', '😁', '😢', '🙏'];

export default function ReactionsPage({ view, hidden, onBack }: ManagePageProps) {
  const { accountId, api, saves, change, manage: { facts, reactions } } = view;
  const channel = facts.peerType === 'channel';
  // A group knows no separate standard set: both mean every emoji there
  const mode: TelegramReactionMode = reactions.mode === 'official' && !channel ? 'all' : reactions.mode;
  const catalog = usePagedList<string>(accountId, async () => (
    { items: answered(await api.getReactionCatalog!({ accountId })).reactions ?? [], next: null }
  ));
  /** Same emoji with or without the variation mark. */
  const bare = (emoji: string) => emoji.replace(/\uFE0F/g, '');
  const chosen = new Set(reactions.emoticons.map(bare));
  // Chosen ones Telegram no longer offers stay visible, so they can be taken away
  const known = new Set((catalog.items ?? []).map(bare));
  const choices = [...(catalog.items ?? []), ...reactions.emoticons.filter((emoji) => !known.has(bare(emoji)))];
  const lastOne = reactions.emoticons.length + reactions.customIds.length <= 1;

  const setMode = (next: TelegramReactionMode) => {
    if (next !== 'some') {
      change({ setting: 'reactions', mode: next });
      return;
    }
    const common = COMMON_REACTIONS.map((emoji) => (catalog.items ?? []).find((item) => bare(item) === bare(emoji)) ?? emoji);
    change({ setting: 'reactions', mode: 'some', emoticons: reactions.emoticons.length ? reactions.emoticons : common });
  };

  const toggle = (emoji: string) => {
    const on = chosen.has(bare(emoji));
    if (on && lastOne) return;
    change({
      setting: 'reactions',
      mode: 'some',
      emoticons: on ? reactions.emoticons.filter((item) => bare(item) !== bare(emoji)) : [...reactions.emoticons, emoji],
    });
  };

  return (
    <ManagePage title={trc('trang quản lý nhóm', 'Cảm xúc')} onBack={onBack} hidden={hidden}>
      <ManageSection title={channel ? tr('Người theo dõi thả được') : tr('Thành viên thả được')} note={<SavedNote saves={saves} settings={['reactions']} />}>
        <RadioGroup value={mode} onChange={(value) => setMode(value as TelegramReactionMode)}
          options={[
            { value: 'all', label: tr('Mọi cảm xúc'), ...(channel ? { description: tr('Cả emoji riêng của người dùng Premium') } : {}) },
            ...(channel ? [{ value: 'official', label: tr('Bộ chuẩn của Telegram') }] : []),
            { value: 'some', label: tr('Chỉ một số cảm xúc') },
            { value: 'none', label: tr('Tắt cảm xúc') },
          ]} />
        <SaveFailed save={saves.reactions} onRetry={change} />
      </ManageSection>

      {mode === 'some' && (
        <ManageSection title={tr('Đang cho dùng {{count}} loại', { count: reactions.emoticons.length + reactions.customIds.length })}>
          {catalog.error && !catalog.items ? <ManageFailed error={catalog.error} onRetry={catalog.reload} /> : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1" role="group" aria-label={tr('Chọn cảm xúc')}>
              {choices.map((emoji) => {
                const on = chosen.has(bare(emoji));
                return (
                  <button key={emoji} type="button" role="checkbox" aria-checked={on} aria-label={emoji} onClick={() => toggle(emoji)}
                    title={on && lastOne ? tr('Phải còn ít nhất 1 cảm xúc') : undefined}
                    className={cn(
                      'flex h-10 items-center justify-center rounded-lg border text-xl leading-none press-sm',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                      on ? 'border-primary bg-primary/10' : 'border-transparent opacity-50 hover:bg-muted hover:opacity-100',
                    )}>
                    {displayReactionEmoji(emoji)}
                  </button>
                );
              })}
            </div>
          )}
          {!!reactions.customIds.length && (
            <ManageHint>{tr('Và {{count}} emoji riêng, đổi trong app Telegram.', { count: reactions.customIds.length })}</ManageHint>
          )}
        </ManageSection>
      )}

      {channel && mode !== 'none' && (
        <ManageSection title={tr('Tối đa mỗi bài')}>
          <Select value={String(reactions.limit)} searchable={false} aria-label={tr('Tối đa mỗi bài')}
            onChange={(event) => change({ setting: 'reactions', mode: reactions.mode, emoticons: reactions.emoticons, limit: Number(event.target.value) })}>
            {!reactions.limit && <option value="0">{tr('Mặc định của Telegram')}</option>}
            {Array.from({ length: TELEGRAM_REACTIONS_PER_POST_MAX }, (_, index) => index + 1).map((count) => (
              <option key={count} value={String(count)}>{tr('{{count}} loại cảm xúc', { count })}</option>
            ))}
          </Select>
          <ManageHint>{tr('Một bài hiện nhiều nhất chừng này loại cảm xúc khác nhau.')}</ManageHint>
        </ManageSection>
      )}
    </ManagePage>
  );
}
