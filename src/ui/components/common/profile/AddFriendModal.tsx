import React, { useState } from 'react';
import { tr } from '../../../../shared/i18n';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Textarea } from '@/components/ui';

interface AddFriendModalProps {
  displayName: string;
  avatar?: string;
  sending?: boolean;
  onConfirm: (msg: string) => void;
  onClose: () => void;
}

/** Longest friend request message the platform accepts. */
const MAX_MESSAGE = 200;

/**
 * Modal to compose a friend request, shared by FriendList, ConversationList, etc.
 * UserProfilePopup uses its own inline compose inside the popup.
 */
export default function AddFriendModal({ displayName, avatar, sending, onConfirm, onClose }: AddFriendModalProps) {
  const initialMsg = tr('Xin chào! Mình muốn kết bạn với bạn.');
  const [msg, setMsg] = useState(initialMsg);
  const [error, setError] = useState<string | null>(null);

  // Length is checked on send and on leaving the field, not while typing.
  const checkLength = (text: string) => {
    if (text.length > MAX_MESSAGE) {
      setError(tr('Lời nhắn tối đa {{max}} ký tự.', { max: MAX_MESSAGE }));
      return false;
    }
    setError(null);
    return true;
  };

  const send = () => {
    if (!checkLength(msg)) return;
    onConfirm(msg.trim() || tr('Xin chào!'));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="sm" dirty={msg !== initialMsg}>
      <DialogHeader>
        <div className="flex min-w-0 items-center gap-3">
          {avatar
            ? <img src={avatar} alt="" className="size-11 shrink-0 rounded-full object-cover" />
            : <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-purple-600 text-lg font-bold text-white">
                {(displayName || '?').charAt(0).toUpperCase()}
              </div>}
          <div className="min-w-0">
            <DialogTitle className="truncate">{displayName}</DialogTitle>
            <DialogDescription>{tr('Soạn lời mời kết bạn')}</DialogDescription>
          </div>
        </div>
        <DialogClose />
      </DialogHeader>

      <DialogBody>
        <Textarea
          value={msg}
          onChange={e => { setMsg(e.target.value); if (error) setError(null); }}
          onBlur={() => checkLength(msg)}
          onKeyDown={handleKeyDown}
          rows={3}
          limit={MAX_MESSAGE}
          invalid={!!error}
          autoFocus
          className="w-full resize-none"
          placeholder={tr('Lời nhắn kết bạn...')}
        />
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <p className="text-11 text-muted-foreground">{tr('Ctrl+Enter để gửi')}</p>
      </DialogBody>

      <DialogFooter>
        <Button variant="secondary" onClick={onClose} disabled={sending}>
          {tr('Huỷ')}
        </Button>
        <Button
          loading={sending}
          onClick={send}
          leftIcon={
            <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
              <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
            </svg>
          }
        >
          {tr('Gửi lời mời')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
