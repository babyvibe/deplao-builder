/**
 * Writes something about one comment that must not be mixed up with an answer everybody reads: the one private message to its author, or new
 * words for a comment of the Page. The text stays when it does not go through.
 */
import { useRef, useState } from 'react';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Textarea } from '@/components/ui';
import { commentCounter, counted } from '@/lib/facebookPage/fbpComments';
import type { FbpStoredComment } from '../../../../../models/facebookPage/comments';
import { commentFiles, commentWords } from '../../../../../shared/facebookPage/commentMessage';
import { tr } from '../../../../../shared/i18n';
import { editComment, replyInPrivate } from '../comments/fbpCommentActions';
import { commentRefusal } from '../comments/fbpComposer';
import { fbpTextCounter } from '../fbpMessageView';

export interface CommentTask { kind: 'private' | 'edit'; one: FbpStoredComment }

export function CommentTextDialog({ accountId, task: { kind, one }, onClose }: { accountId: string; task: CommentTask; onClose: () => void }) {
  const inPrivate = kind === 'private';
  const before = inPrivate ? '' : one.text;
  const [text, setText] = useState(before);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const counter = inPrivate ? fbpTextCounter(text) : commentCounter(text);
  const words = text.trim();
  const quoted = commentWords(one).replace(/\s+/g, ' ').trim();

  const save = async () => {
    if (!inPrivate && words === before.trim()) { onClose(); return; }
    const refusal = words || (!inPrivate && commentFiles(one).length) ? commentRefusal(words, 0, inPrivate) : tr('Bạn chưa viết gì');
    setError(refusal);
    if (refusal) { field.current?.focus(); return; }
    setBusy(true);
    const done = await (inPrivate ? replyInPrivate({ accountId, id: one.id }, words) : editComment({ accountId, id: one.id }, words));
    setBusy(false);
    if (done) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} size="md" dirty={text !== before}>
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{inPrivate ? tr('Nhắn riêng cho {{name}}', { name: one.author.name || tr('Người dùng Facebook') }) : tr('Sửa bình luận')}</DialogTitle>
          <DialogDescription>
            {inPrivate ? tr('Gửi vào Messenger, chỉ khách đọc được. Facebook cho nhắn riêng một lần cho mỗi bình luận.') : tr('Mọi người đọc bài viết sẽ thấy nội dung mới.')}
          </DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        {inPrivate && quoted && <p className="pv-message line-clamp-3 border-l-2 border-border pl-3 text-13 text-muted-foreground">{quoted}</p>}
        <FormField label={inPrivate ? tr('Tin nhắn') : tr('Nội dung')} htmlFor="fbp-comment-text" error={error}
          hint={counter.show ? tr('Còn viết được {{count}} chữ', counted(Math.max(0, counter.remaining))) : undefined}>
          <Textarea id="fbp-comment-text" ref={field} value={text} rows={4} autoResize maxRows={10} readOnly={busy}
            onChange={(e) => { setText(e.target.value); setError(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } }} />
        </FormField>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={onClose}>{tr('Huỷ')}</Button>
        <Button loading={busy} onClick={() => void save()}>{inPrivate ? tr('Gửi tin nhắn riêng') : tr('Lưu')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
