/** What can be done with a comment of a Page: in the right-click menu of its message, and in the menu it has under its post (`Item`: the look of a row there). */
import { EditIcon, ExternalLinkIcon, EyeIcon, EyeOffIcon, LinkIcon, PostIcon, TrashIcon } from '@/components/common/icons';
import { tr } from '../../../../../shared/i18n';
import { MessageMenuItem } from '../../messages/MessageMenuItem';
import { copyCommentLink, deleteComment, hideComment, openOnFacebook, type CommentTarget } from './fbpCommentActions';

export function FbpCommentMenuItems({ target, onShowPost, onEdit, onClose, Item = MessageMenuItem }: {
  target: CommentTarget;
  /** Left out where the comment is under its post already. */
  onShowPost?: () => void;
  onEdit?: () => void; onClose: () => void; Item?: typeof MessageMenuItem;
}) {
  const run = (action: () => unknown) => () => { onClose(); void action(); };
  return (
    <>
      {onShowPost && <Item icon={<PostIcon className="size-4" />} label={tr('Xem trong bài viết')} onClick={run(onShowPost)} />}
      {target.link && (
        <>
          <Item icon={<LinkIcon className="size-4" />} label={tr('Sao chép liên kết')} onClick={run(() => copyCommentLink(target))} />
          <Item icon={<ExternalLinkIcon className="size-4" />} label={tr('Mở trên Facebook')} onClick={run(() => openOnFacebook(target.link))} />
        </>
      )}
      {target.canEdit && onEdit && <Item icon={<EditIcon className="size-4" />} label={tr('Sửa bình luận')} onClick={run(onEdit)} />}
      {!target.fromPage && (target.hidden
        ? <Item icon={<EyeIcon className="size-4" />} label={tr('Bỏ ẩn bình luận')} onClick={run(() => hideComment(target, false))} />
        : (
          <Item
            icon={<EyeOffIcon className="size-4" />} label={tr('Ẩn bình luận')} title={tr('Khách và bạn bè của họ vẫn thấy, người khác thì không')}
            onClick={run(() => hideComment(target, true))}
          />
        ))}
      <Item icon={<TrashIcon className="size-4" />} label={tr('Xoá bình luận')} onClick={run(() => deleteComment(target))} danger />
    </>
  );
}
