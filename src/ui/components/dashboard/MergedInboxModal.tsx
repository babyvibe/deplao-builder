import React, { useState } from 'react';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { tr } from '../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
} from '@/components/ui';
import AccountMultiDropdown from '@/components/common/accounts/AccountMultiDropdown';


interface Props {
  onClose: () => void;
}

export default function MergedInboxModal({ onClose }: Props) {
  const { accounts } = useAccountStore();
  const { enterMergedInbox, mergedInboxMode, mergedInboxAccounts } = useAppStore();

  // Pre-select currently merged accounts if already in merged mode
  const [selected, setSelected] = useState<string[]>(
    mergedInboxMode ? mergedInboxAccounts : accounts.map(a => a.zalo_id)
  );

  const handleEnter = () => {
    if (selected.length < 2) return;
    enterMergedInbox(selected);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="md">
      <DialogHeader>
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-10 flex-shrink-0 items-center justify-center rounded-xl border border-blue-600/40 bg-blue-600/20">
            <svg width="1.25rem" height="1.25rem" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" strokeWidth="2">
              <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/>
              <circle cx="9" cy="7" r="4"/>
              <path d="M23 21v-2a4 4 0 00-3-3.87"/>
              <path d="M16 3.13a4 4 0 010 7.75"/>
            </svg>
          </div>
          <div className="min-w-0">
            <DialogTitle>{tr('Chế độ Gộp tài khoản')}</DialogTitle>
            <DialogDescription>{tr('Xem tất cả hội thoại từ nhiều tài khoản trong 1 nơi')}</DialogDescription>
          </div>
        </div>
        <DialogClose />
      </DialogHeader>

      <DialogBody>
        <FormField
          label={trx('Chọn tài khoản ({{count}}/{{count1}})', { count: selected.length, count1: accounts.length })}
          hint={selected.length < 2 ? tr('Chọn ít nhất 2 tài khoản để gộp') : undefined}
        >
          <AccountMultiDropdown
            accounts={accounts}
            selectedIds={selected}
            onChange={setSelected}
            fullWidth
            minSelected={2}
            showOnlyAction={false}
          />
        </FormField>
      </DialogBody>

      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>
          {tr('Huỷ')}
        </Button>
        <Button
          onClick={handleEnter}
          disabled={selected.length < 2}
          leftIcon={
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/>
              <circle cx="9" cy="7" r="4"/>
              <path d="M23 21v-2a4 4 0 00-3-3.87"/>
              <path d="M16 3.13a4 4 0 010 7.75"/>
            </svg>
          }
        >
          {trx('Vào chế độ gộp ({{count}})', { count: selected.length })}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
