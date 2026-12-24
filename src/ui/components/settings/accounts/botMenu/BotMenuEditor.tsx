/**
 * Menu of one Telegram bot: what is on Telegram now, with the unsaved edit on top. Strips above the list say what needs a
 * decision (menu changed by another program, a separate menu for one language, answers switched off); then the items, the
 * Menu button, and short notes about groups and about when the bot answers.
 * Nothing here writes to Telegram: BotMenuSaveBar has the button, and the page around it decides where that bar stands.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { cn } from '@/lib/cn';
import { Button, EmptyState } from '@/components/ui';
import { AlertIcon, MenuIcon, PlusIcon } from '@/components/common/icons';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useBotMenuStore } from '@/store/telegram/botMenuStore';
import { isTelegramBot } from '@/lib/channels/channelHelper';
import type { BotMenuEditing } from '@/hooks/telegram/useBotMenu';
import { clearLists, menuChanged, moveRow, removeAllRows, removeRow, replaceCommands, upsertRow } from '@/lib/telegram/botMenuDraft';
import { rowAnswer, rowHandlers, startRow } from '@/lib/telegram/botMenuAnswers';
import { menuWorkflow } from '@/lib/workflow/botMenuWorkflow';
import {
  BOT_MENU_MAX, commandFromTitle, groupMenu, listsToMerge, menuLanguageName, overridingLists, privateList, replacedMenu, sameListKey,
} from '../../../../../shared/telegram/botMenu';
import { tr } from '../../../../../shared/i18n';
import { Notice } from '../../settingsUi';
import { fmtWhen } from '../../cloud/cloudUi';
import BotMenuRows, { type MenuRowView } from './BotMenuRows';
import BotMenuButtonField from './BotMenuButtonField';
import BotMenuChoiceDialog, { type MenuVersion } from './BotMenuChoiceDialog';
import BotMenuCommandDialog, { type CommandFormTarget } from './BotMenuCommandDialog';

/** From this many items on, starting over by deleting them one at a time is a chore. */
const CLEAR_ALL_FROM = 3;

/** "Dùng menu mẫu": names only, each one then waits for its answer. */
const sampleTitles = (): string[] => [tr('Bảng giá'), tr('Đặt hàng'), tr('Địa chỉ và giờ mở cửa'), tr('Gặp nhân viên')];

const NoticeText = ({ children }: { children: React.ReactNode }) => <p className="text-13 leading-relaxed">{children}</p>;

export default function BotMenuEditor({ editing, addCommand, onOpenWorkflow }: {
  editing: BotMenuEditing;
  /** Opens the form of this command as soon as the menu is there. */
  addCommand?: string;
  /** Leaves for the workflow editor; undefined = no such buttons. */
  onOpenWorkflow?: (workflowId: string) => void;
}) {
  const { accountId, account, snapshot, draft, dirty, workflows, lockedWorkflowId, edit, saving } = editing;
  const accounts = useAccountStore((s) => s.accounts);
  const { acceptCurrent, setWorkflowEnabled } = useBotMenuStore.getState();
  const [form, setForm] = useState<CommandFormTarget | null>(null);
  const [merging, setMerging] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'enable' | null>(null);

  const requested = useRef(false);
  useEffect(() => {
    if (!addCommand || !draft || requested.current) return;
    requested.current = true;
    const row = draft.rows.find((item) => item.command === addCommand);
    setForm(row ? { kind: 'row', id: row.id } : { kind: 'new', command: addCommand });
  }, [addCommand, draft]);

  const { rows, start } = useMemo(() => {
    if (!draft) return { rows: [] as MenuRowView[], start: undefined };
    const answerOf = (row: Parameters<typeof rowHandlers>[3]) =>
      (workflows ? rowAnswer(rowHandlers(workflows, accountId, draft, row), row.reply) : null);
    const greeting = startRow(draft);
    return {
      rows: draft.rows.map((row): MenuRowView => ({ id: row.id, title: row.title, command: row.command, answer: answerOf(row) })),
      start: greeting ? answerOf(greeting) : undefined,
    };
  }, [draft, workflows, accountId]);

  if (!draft || !snapshot) {
    if (!editing.readError || editing.reading) return <EditorSkeleton />;
    return (
      <Notice tone="destructive" title={tr('Chưa đọc được menu của bot')}
        action={<Button variant="outline" size="sm" onClick={editing.reload}>{tr('Thử lại')}</Button>}>
        <NoticeText>{editing.readError}</NoticeText>
      </Notice>
    );
  }

  const replaced = dirty ? null : replacedMenu(snapshot);
  const separate = overridingLists(snapshot.lists).filter((list) => !draft.clear.some((key) => sameListKey(key, list)));
  const languages = separate.map((list) => menuLanguageName(list.language)).join(', ');
  const answersWorkflow = workflows ? menuWorkflow(workflows, accountId) : null;
  const switchedOff = !!answersWorkflow && !answersWorkflow.enabled && answersWorkflow.id !== lockedWorkflowId
    && [...rows.map((row) => row.answer), start].some((value) => value?.answer.kind === 'text' && value.answer.off);
  const sharedWith = answersWorkflow
    ? accounts.filter((acc) => isTelegramBot(acc.channel) && acc.zalo_id !== accountId
      && (!answersWorkflow.pageIds.length || answersWorkflow.pageIds.includes(acc.zalo_id)))
    : [];
  const groups = groupMenu(snapshot.lists);
  const full = draft.rows.length >= BOT_MENU_MAX;

  const run = async (what: 'accept' | 'enable', action: () => Promise<unknown>) => {
    setBusy(what);
    try { await action(); } finally { setBusy(null); }
  };
  const addSamples = () => edit((current) => sampleTitles().reduce((next, title) => upsertRow(next, {
    id: null, title, command: commandFromTitle(title, next.rows.map((row) => row.command)),
  }, uuidv4), current));

  /** The general menu as edited here, then one version per language that has its own. */
  const versions = (): MenuVersion[] => [
    ...(draft.rows.length ? [{ id: '', title: tr('Menu chung'), commands: draft.rows.map((row) => ({ description: row.title })) }] : []),
    ...separate.map((list) => ({ id: list.language, title: tr('Menu {{language}}', { language: menuLanguageName(list.language) }), commands: list.commands })),
  ];
  const merge = (language: string) => {
    setMerging(false);
    const chosen = separate.find((list) => list.language === language);
    edit((current) => clearLists(chosen ? replaceCommands(current, chosen.commands) : current, listsToMerge(snapshot.lists)));
  };

  const formGone = form?.kind === 'row' && !draft.rows.some((row) => row.id === form.id);

  return (
    // A disabled fieldset locks every control inside while the menu is being written
    <fieldset disabled={saving} className="m-0 min-w-0 space-y-5 border-0 p-0">
      {editing.readError && (
        <Notice tone="warning" title={tr('Chưa đọc được menu mới nhất')}
          action={<Button variant="outline" size="sm" loading={editing.reading} onClick={editing.reload}>{tr('Thử lại')}</Button>}>
          <NoticeText>{editing.readError} {tr('Đang hiện bản đọc lúc {{time}}.', { time: fmtWhen(snapshot.readAt) })}</NoticeText>
        </Notice>
      )}
      {replaced && (
        <Notice tone="warning" title={tr('Menu đã bị đổi ở nơi khác')} action={(
          <>
            <Button variant="outline" size="sm" loading={busy === 'accept'} onClick={() => void run('accept', () => acceptCurrent(accountId))}>{tr('Giữ menu này')}</Button>
            <Button variant="outline" size="sm" onClick={() => edit((current) => replaceCommands(current, replaced.commands, replaced.button))}>
              {tr('Lấy lại menu của Deplao')}
            </Button>
          </>
        )}>
          <NoticeText>{tr('BotFather hoặc phần mềm khác đã thay menu mà Deplao cập nhật lúc {{time}}. Khách đang thấy menu bên dưới.', { time: fmtWhen(replaced.at) })}</NoticeText>
        </Notice>
      )}
      {separate.length > 0 && (
        <Notice tone="warning" title={tr('Khách dùng Telegram {{languages}} thấy menu khác', { languages })}
          action={<Button variant="outline" size="sm" onClick={() => setMerging(true)}>{tr('Gộp thành một menu…')}</Button>}>
          <NoticeText>{tr('Bot đang có menu riêng cho ngôn ngữ này nên khách không thấy menu bên dưới.')}</NoticeText>
        </Notice>
      )}
      {switchedOff && answersWorkflow && (
        <Notice tone="warning" title={tr('Câu trả lời đang tắt')} action={(
          <Button variant="outline" size="sm" loading={busy === 'enable'} onClick={() => void run('enable', () => setWorkflowEnabled(answersWorkflow.id, true))}>
            {tr('Bật lại')}
          </Button>
        )}>
          <NoticeText>{tr('Workflow “{{name}}” đang tắt nên khách bấm menu mà không nhận được câu trả lời.', { name: answersWorkflow.name })}</NoticeText>
        </Notice>
      )}

      <div className="space-y-3">
        <BotMenuRows start={start} rows={rows} disabled={saving}
          onOpenStart={() => setForm({ kind: 'start' })}
          onOpen={(id) => setForm({ kind: 'row', id })}
          onMove={(id, index) => edit((current) => moveRow(current, id, index))}
          onRemove={(id) => edit((current) => removeRow(current, id))} />
        {draft.rows.length ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="outline" leftIcon={<PlusIcon className="size-4" />} disabled={full}
              title={full ? tr('Menu tối đa {{max}} mục', { max: BOT_MENU_MAX }) : undefined} onClick={() => setForm({ kind: 'new' })}>
              {tr('Thêm mục…')}
            </Button>
            {/* No question asked: nothing leaves Telegram before the save, and Huỷ brings every item back */}
            {draft.rows.length >= CLEAR_ALL_FROM && (
              <Button variant="destructive" onClick={() => edit(removeAllRows)}>{tr('Xoá tất cả')}</Button>
            )}
          </div>
        ) : (
          <EmptyState compact className="rounded-xl border border-dashed border-border" icon={<MenuIcon className="size-6" />}
            title={tr('Bot chưa có menu')}
            description={tr('Thêm các mục như Bảng giá, Đặt hàng để khách bấm chọn thay vì phải gõ.')}
            action={(
              <>
                <Button variant="outline" onClick={() => setForm({ kind: 'new' })}>{tr('Thêm mục…')}</Button>
                <Button variant="ghost" onClick={addSamples}>{tr('Dùng menu mẫu')}</Button>
              </>
            )} />
        )}
      </div>

      <BotMenuButtonField key={`${editing.accountId}:${editing.discards}`} button={draft.button} editing={editing} />

      <div className="space-y-1 text-13 leading-relaxed text-muted-foreground">
        {account && !account.isConnected ? (
          <p className="flex gap-1.5 text-foreground">
            <AlertIcon className="mt-0.5 size-4 flex-shrink-0 text-warning" />
            <span className="min-w-0">{tr('Bot đang mất kết nối nên chưa trả lời khách được. Menu vẫn cập nhật được.')}</span>
          </p>
        ) : <p>{tr('Bot trả lời khi Deplao đang mở. Lúc tắt, khách vẫn thấy menu; mở lại trong 24 giờ thì bot trả lời bù.')}</p>}
        {groups.kind === 'other' && <p>{tr('Trong nhóm chat, thành viên thấy một menu khác ({{count}} mục).', { count: groups.commands.length })}</p>}
        {groups.kind === 'none' && <p>{tr('Trong nhóm chat, bot không hiện menu.')}</p>}
        {sharedWith.length > 0 && answersWorkflow && (
          <p>{tr('Câu trả lời dùng chung với {{bots}} (workflow “{{name}}”).', { bots: sharedWith.map((acc) => acc.full_name || acc.zalo_id).join(', '), name: answersWorkflow.name })}</p>
        )}
      </div>

      {form && !formGone && (
        <BotMenuCommandDialog key={form.kind === 'row' ? form.id : form.kind} target={form} draft={draft} accountId={accountId} workflows={workflows}
          lockedWorkflowId={lockedWorkflowId} onSubmit={edit} onOpenWorkflow={onOpenWorkflow} onClose={() => setForm(null)} />
      )}
      {merging && separate.length > 0 && (
        <BotMenuChoiceDialog title={tr('Gộp thành một menu')} versions={versions()} onPick={merge} onClose={() => setMerging(false)}
          description={tr('Chọn menu cho mọi khách. Các menu còn lại bị xoá khi bạn bấm “Cập nhật lên Telegram”.')} />
      )}
      {editing.conflict && (
        <BotMenuChoiceDialog title={tr('Menu vừa bị đổi ở nơi khác')}
          description={tr('BotFather hoặc phần mềm khác đã sửa menu trong lúc bạn đang sửa. Chọn bản muốn giữ.')}
          versions={[
            { id: 'mine', title: tr('Bản bạn đang sửa'), commands: draft.rows.map((row) => ({ description: row.title })) },
            { id: 'telegram', title: tr('Bản đang có trên Telegram'), commands: privateList(editing.conflict.lists)?.commands ?? [] },
          ]}
          onPick={(id) => editing.answerConflict(id === 'mine' ? 'mine' : 'telegram')} onClose={() => editing.answerConflict('later')} />
      )}
    </fieldset>
  );
}

/** Same shape as the list while the menu is read for the first time. */
function EditorSkeleton() {
  return (
    <div role="status" aria-label={tr('Đang đọc menu của bot')} className="divide-y divide-border/60 rounded-xl border border-border/60">
      {[0, 1, 2].map((row) => (
        <div key={row} className="space-y-2.5 px-4 py-4">
          <div className="h-3 w-32 animate-pulse rounded bg-muted" />
          <div className="h-2.5 w-56 max-w-full animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

/** Huỷ + the button that writes to Telegram (or only saves the answers when the menu itself is unchanged). */
export function BotMenuSaveBar({ editing, onCancel, className }: {
  editing: BotMenuEditing;
  onCancel: () => void;
  className?: string;
}) {
  const { draft, saving, saveError, save } = editing;
  return (
    <div className={cn('flex flex-wrap items-center justify-end gap-3', className)}>
      {saveError && <p role="alert" className="min-w-0 flex-[1_1_14rem] text-13 text-destructive">{saveError}</p>}
      <Button variant="secondary" disabled={saving} onClick={onCancel}>{tr('Huỷ')}</Button>
      <Button loading={saving} onClick={save}>
        {!draft || menuChanged(draft) ? tr('Cập nhật lên Telegram') : tr('Lưu câu trả lời')}
      </Button>
    </div>
  );
}
