import React, { useMemo, useState } from 'react';
import { ClipboardListIcon, EditIcon, UsersIcon } from '@/components/common/icons';
import AccountMultiDropdown from '@/components/common/accounts/AccountMultiDropdown';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  Button, ChoiceCard, ChoiceCardGroup, Dialog, DialogBody, DialogClose, DialogFooter,
  DialogHeader, DialogTitle, FormField, Input,
} from '@/components/ui';


export interface CampaignCloneOptions {
  includeContacts: boolean;
  newName: string;
  /** Accounts that get a copy (at least one). */
  targetIds: string[];
}

interface CampaignCloneModalProps {
  campaignName: string;
  totalContacts: number;
  /** Account that owns the campaign: picked by default and listed first. */
  sourceAccountId: string;
  /** Accounts of the campaign's channel that can get a copy (employees: their assigned accounts). */
  accounts: AccountInfo[];
  /** Other accounts get the recipients that have a phone number (the channel looks numbers up when sending: Zalo); else none. */
  canCopyPhoneRecipients: boolean;
  /** The campaign invites into groups: group IDs belong to each account, a copy for another account picks its own groups. */
  invitesToGroups: boolean;
  onClose: () => void;
  onConfirm: (options: CampaignCloneOptions) => Promise<void>;
}

export default function CampaignCloneModal({
  campaignName, totalContacts, sourceAccountId, accounts, canCopyPhoneRecipients, invitesToGroups, onClose, onConfirm,
}: CampaignCloneModalProps) {
  const [includeContacts, setIncludeContacts] = useState(false);
  const [cloning, setCloning] = useState(false);
  const defaultCloneName = tr('{{campaignName}} (bản sao)', { campaignName });
  const [cloneName, setCloneName] = useState(defaultCloneName);
  const [targetIds, setTargetIds] = useState<string[]>([sourceAccountId]);

  // The campaign's own account first, then the others in the usual order
  const orderedAccounts = useMemo(() => {
    const own = accounts.find(a => a.zalo_id === sourceAccountId);
    return own ? [own, ...accounts.filter(a => a.zalo_id !== sourceAccountId)] : accounts;
  }, [accounts, sourceAccountId]);
  const toOtherAccounts = targetIds.some(id => id !== sourceAccountId);

  const handleConfirm = async () => {
    if (!cloneName.trim() || targetIds.length === 0) return;
    setCloning(true);
    try {
      await onConfirm({ includeContacts, newName: cloneName.trim(), targetIds });
      onClose();
    } catch {
      // error notification handled by parent
    } finally {
      setCloning(false);
    }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="sm" dirty={cloneName !== defaultCloneName}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <ClipboardListIcon className="size-4" />
          {tr('Nhân bản chiến dịch')}
        </DialogTitle>
        <DialogClose />
      </DialogHeader>

      <DialogBody>
        <div className="space-y-4">
          {/* Campaign preview */}
          <div className="bg-muted/60 rounded-xl px-4 py-3">
            <p className="text-11 text-muted-foreground mb-0.5">{tr('Chiến dịch gốc')}</p>
            <p className="text-sm text-foreground font-medium truncate">{campaignName}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{trx('{{totalContacts}} liên hệ', { totalContacts })}</p>
          </div>

          {/* New name input */}
          <FormField label={tr('Tên bản sao')} htmlFor="clone-campaign-name">
            <Input
              id="clone-campaign-name"
              value={cloneName}
              onChange={e => setCloneName(e.target.value)}
              placeholder={tr('Nhập tên cho bản sao...')}
              className="w-full"
            />
            {!cloneName.trim() && (
              <p className="text-11 text-red-400 mt-1">{tr('Tên không được để trống')}</p>
            )}
          </FormField>

          {/* Accounts that get a copy: one draft per account (only accounts of the same channel are listed) */}
          {orderedAccounts.length > 1 && (
            <div>
              <label className="text-xs text-muted-foreground font-medium mb-1.5 block">{tr('Tài khoản nhận bản sao')}</label>
              <AccountMultiDropdown
                accounts={orderedAccounts}
                selectedIds={targetIds}
                onChange={setTargetIds}
                fullWidth
                minSelected={1}
                showOnlyAction
                searchable
                placeholder={tr('Chọn tài khoản...')}
                triggerClassName="bg-muted rounded-xl py-2.5 text-sm"
              />
            </div>
          )}

          {/* Include contacts option */}
          <div>
            <p className="text-xs text-muted-foreground font-medium mb-2">{tr('Tuỳ chọn sao chép tệp khách')}</p>
            <ChoiceCardGroup aria-label={tr('Tuỳ chọn sao chép tệp khách')} className="grid grid-cols-1 gap-2">
              <ChoiceCard
                selected={!includeContacts}
                onSelect={() => setIncludeContacts(false)}
                icon={<EditIcon className="size-4" />}
                title={tr('Chỉ clone template')}
                description={tr('Sao chép nội dung trừ danh sách tệp gửi.')}
              />
              <ChoiceCard
                selected={includeContacts}
                onSelect={() => setIncludeContacts(true)}
                icon={<UsersIcon className="size-4" />}
                title={tr('Clone giống hệt')}
                description={tr('Sao chép toàn bộ, cả danh sách tệp gửi.')}
              />
            </ChoiceCardGroup>
            {/* Recipient and group IDs belong to each account (shared/crm/campaignCopy): say what another account gets */}
            {toOtherAccounts && (includeContacts || invitesToGroups) && (
              <div className="mt-2 space-y-1 text-11 leading-snug text-muted-foreground">
                {includeContacts && (
                  <p>{canCopyPhoneRecipients
                    ? tr('Tài khoản khác chỉ nhận người nhận có SĐT.')
                    : tr('Tài khoản khác chỉ nhận nội dung, không kèm người nhận.')}</p>
                )}
                {invitesToGroups && <p>{tr('Tài khoản khác cần chọn lại nhóm mời.')}</p>}
              </div>
            )}
          </div>
        </div>
      </DialogBody>

      <DialogFooter>
        <Button variant="secondary" onClick={onClose} className="flex-1">
          {tr('Hủy')}
        </Button>
        <Button
          onClick={handleConfirm}
          loading={cloning}
          disabled={!cloneName.trim() || targetIds.length === 0}
          className="flex-1"
        >
          {cloning
            ? tr('Đang nhân bản...')
            : targetIds.length > 1
              ? tr('Nhân bản sang {{count}} tài khoản', { count: targetIds.length })
              : tr('Nhân bản')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
