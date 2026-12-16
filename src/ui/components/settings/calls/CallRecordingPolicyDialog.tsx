import React, { useEffect, useState } from 'react';
import { Button, Checkbox, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { CallRecordingPolicyContent } from './CallRecordingPolicyContent';
import { tr } from '../../../../shared/i18n';

/** Confirmation shown the first time the user enables call recording in Settings → Calls. */
export function CallRecordingPolicyDialog({
    open,
    onCancel,
    onAccept,
}: {
    open: boolean;
    onCancel: () => void;
    onAccept: () => void;
}) {
    const [accepted, setAccepted] = useState(false);

    useEffect(() => {
        if (open) setAccepted(false);
    }, [open]);

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }} size="md">
            <DialogHeader>
                <DialogTitle>{tr('Chính sách ghi âm cuộc gọi')}</DialogTitle>
            </DialogHeader>
            <DialogBody className="max-h-[60vh] space-y-3 overflow-y-auto">
                <CallRecordingPolicyContent />
                <p className="text-11 text-muted-foreground">
                    {tr('Bạn có thể xem lại chính sách tại Cài đặt → Giới thiệu → Chính sách ghi âm cuộc gọi.')}
                </p>
                <Checkbox
                    checked={accepted}
                    onCheckedChange={setAccepted}
                    label={tr('Tôi đã đọc, hiểu và cam kết tuân thủ chính sách ghi âm cuộc gọi.')}
                />
            </DialogBody>
            <DialogFooter>
                <Button variant="secondary" onClick={onCancel}>{tr('Huỷ')}</Button>
                <Button onClick={onAccept} disabled={!accepted}>{tr('Đồng ý và bật ghi âm')}</Button>
            </DialogFooter>
        </Dialog>
    );
}
