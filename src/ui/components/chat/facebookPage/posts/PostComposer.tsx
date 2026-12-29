/**
 * The box under a post. Everything written here is public: a comment of the Page, or an answer to one of those above it, as the line over
 * the box says. After an answer it stays with that comment, so that nothing typed next lands somewhere else. What is not sent is kept until
 * Deplao closes, for each comment by itself: the box is mounted anew for another one.
 */
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MutableRefObject } from 'react';
import { CloseIcon, ImageIcon, SendIcon, SmileIcon } from '@/components/common/icons';
import { OverDialog } from '@/components/common/OverDialog';
import { Button, Textarea, Tooltip } from '@/components/ui';
import { Popover } from '@/components/ui/popover';
import { EMOJI_CATEGORIES } from '@/lib/chat/messages/emojiUtils';
import { blobToBase64, imageFilesFromClipboard } from '@/lib/chat/notes/noteImageInput';
import { commentCounter } from '@/lib/facebookPage/fbpComments';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import type { FbpStoredComment } from '../../../../../models/facebookPage/comments';
import { commentWords } from '../../../../../shared/facebookPage/commentMessage';
import { formatNumber, tr } from '../../../../../shared/i18n';
import ClipboardImageStrip, { type ClipboardImage } from '../../composer/ClipboardImageStrip';
import LibraryPickerModal from '../../composer/LibraryPickerModal';
import { commentRefusal, saveCommentPictures, type CommentPicture } from '../comments/fbpComposer';
import { writeUnderPost } from './postWriting';

interface Draft { text: string; images: ClipboardImage[] }

const drafts = new Map<string, Draft>();
export const forgetPostDraftsForTests = (): void => drafts.clear();

let pictures = 0;

interface Props {
  accountId: string;
  postId: string;
  pageName: string;
  /** The comment it answers; null = it writes directly under the post. */
  answers: FbpStoredComment | null;
  onCancelAnswer: () => void;
  /** Ready to type: somebody just asked for it. */
  autoFocus: boolean;
  /** Takes pictures dropped anywhere on the post. */
  takePictures: MutableRefObject<((files: Blob[]) => void) | null>;
}

export function PostComposer({ accountId, postId, pageName, answers, onCancelAnswer, autoFocus, takePictures }: Props) {
  const key = `${accountId}|${postId}|${answers?.id || ''}`;
  const [draft, setDraft] = useState<Draft>(() => drafts.get(key) ?? { text: '', images: [] });
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState(false);
  const [emojis, setEmojis] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const { text, images } = draft;
  const words = text.trim();
  const counter = commentCounter(text);
  const say = useAppStore((s) => s.showNotification);

  const change = (update: (old: Draft) => Draft) => setDraft((old) => {
    const next = update(old);
    if (next.text || next.images.length) drafts.set(key, next);
    else drafts.delete(key);
    return next;
  });
  const hold = (added: Array<Omit<ClipboardImage, 'id'>>) => {
    if (added.length) change((old) => ({ ...old, images: [...old.images, ...added.map((image) => ({ ...image, id: `post_${++pictures}` }))] }));
    field.current?.focus();
  };
  takePictures.current = (files) => {
    Promise.all(files.map(async (blob) => ({ blob, dataUrl: `data:${blob.type || 'image/png'};base64,${await blobToBase64(blob)}` })))
      .then(hold, () => say(tr('Không đọc được ảnh vừa thả'), 'error'));
  };

  useEffect(() => { if (autoFocus) field.current?.focus(); }, [autoFocus]);

  const send = async () => {
    if (busy || (!words && !images.length)) return;
    const refusal = commentRefusal(words, images.length, false);
    if (refusal) { say(refusal, 'error'); return; }
    let files: CommentPicture[] = [];
    if (images.length) {
      setBusy(true);
      try {
        files = await saveCommentPictures(images);
      } catch (err: any) {
        say(String(err?.message || err), 'error');
        return;
      } finally {
        setBusy(false);
      }
    }
    change(() => ({ text: '', images: [] }));
    void writeUnderPost({ accountId, postId, answerTo: answers?.id || '', text: words, pictures: files });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      if (answers) onCancelAnswer();
      else field.current?.blur();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imageFilesFromClipboard(e.clipboardData);
    if (!files.length) return;
    e.stopPropagation(); // the composer of the chat behind this window listens for pictures too
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    takePictures.current?.(files);
  };

  const insert = (emoji: string) => {
    const box = field.current;
    const [from, to] = [box?.selectionStart ?? text.length, box?.selectionEnd ?? text.length];
    change((old) => ({ ...old, text: old.text.slice(0, from) + emoji + old.text.slice(to) }));
    requestAnimationFrame(() => box?.setSelectionRange(from + emoji.length, from + emoji.length));
  };

  const answered = answers && (answers.fromPage ? pageName : answers.author.name || tr('Người dùng Facebook'));
  return (
    <div className="flex flex-col">
      {answers && (
        <div className="flex items-center gap-2 px-4 pt-2 text-13 text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            <span className="pv-name font-medium text-foreground">{tr('Trả lời {{name}}', { name: answered })}</span>
            <span className="pv-message">{` ${commentWords(answers).replace(/\s+/g, ' ')}`}</span>
          </span>
          <button type="button" title={tr('Thôi trả lời')} aria-label={tr('Thôi trả lời')} onClick={onCancelAnswer}
            className="flex size-6 flex-shrink-0 items-center justify-center rounded-md press-sm hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <CloseIcon className="size-3.5" />
          </button>
        </div>
      )}
      <ClipboardImageStrip images={images} accountId={accountId} onClear={() => change((old) => ({ ...old, images: [] }))}
        onRemove={(id) => change((old) => ({ ...old, images: old.images.filter((image) => image.id !== id) }))} />
      <div className="flex items-end gap-2 px-4 py-3">
        <Tooltip content={tr('Gửi kèm ảnh')} side="top">
          <Button size="icon" variant="ghost" aria-label={tr('Gửi kèm ảnh')} onClick={() => setLibrary(true)}><ImageIcon className="size-5" /></Button>
        </Tooltip>
        <div className="relative flex min-w-0 flex-1">
          <Textarea ref={field} value={text} rows={1} autoResize maxRows={6} readOnly={busy} invalid={counter.over} className="min-h-10 py-[0.5625rem] pr-11"
            aria-label={answers ? tr('Trả lời {{name}}', { name: answered }) : tr('Viết bình luận')}
            placeholder={answers ? tr('Trả lời công khai dưới tên {{page}}…', { page: pageName }) : tr('Viết bình luận dưới tên {{page}}…', { page: pageName })}
            onChange={(e) => { const typed = e.target.value; change((old) => ({ ...old, text: typed })); }} onKeyDown={onKeyDown} onPaste={onPaste} />
          <button ref={emojiButton} type="button" title={tr('Biểu tượng cảm xúc')} aria-label={tr('Biểu tượng cảm xúc')} aria-expanded={emojis}
            onMouseDown={(e) => e.preventDefault()} onClick={() => setEmojis(!emojis)}
            className="absolute bottom-1 right-1.5 flex size-8 items-center justify-center rounded-lg text-muted-foreground press-sm hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <SmileIcon className="size-5" />
          </button>
        </div>
        {counter.show && (
          <span className={cn('pb-2.5 text-xs tabular-nums', counter.over ? 'text-destructive' : 'text-muted-foreground')} title={tr('Số chữ còn viết được')}>{formatNumber(counter.remaining)}</span>
        )}
        <Button size="icon" aria-label={tr('Đăng bình luận')} title={tr('Đăng bình luận')} loading={busy} disabled={!words && !images.length} onClick={() => void send()}>
          {!busy && <SendIcon className="size-5" />}
        </Button>
      </div>
      <Popover open={emojis} onOpenChange={setEmojis} anchorRef={emojiButton} placement="top-end" className="w-80">
        <EmojiGrid onPick={insert} />
      </Popover>
      {library && (
        <OverDialog onClose={() => setLibrary(false)}>
          <LibraryPickerModal zaloId={accountId} threadId="" threadType={0} initialType="image" onClose={() => setLibrary(false)} onPick={hold} />
        </OverDialog>
      )}
    </div>
  );
}

function EmojiGrid({ onPick }: { onPick: (emoji: string) => void }) {
  return (
    <div className="flex flex-col gap-3 p-1">
      {Object.entries(EMOJI_CATEGORIES).map(([category, list]) => (
        <div key={category}>
          <p className="mb-1.5 px-1 text-11 font-medium text-muted-foreground">{category}</p>
          <div className="grid grid-cols-8 gap-0.5">
            {list.map((emoji, i) => (
              // The caret stays in the box: a press must not take the focus
              <button key={`${emoji}-${i}`} type="button" tabIndex={-1} title={emoji} onMouseDown={(e) => { e.preventDefault(); onPick(emoji); }}
                className="flex aspect-square items-center justify-center rounded-lg p-1 text-xl press-sm hover:bg-muted">
                {emoji}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
