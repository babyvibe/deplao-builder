import React from 'react';
import { Card, SectionTitle } from './introUi';
import { CallRecordingPolicyContent } from '../calls/CallRecordingPolicyContent';
import { tr } from '../../../../shared/i18n';

export function CallRecordingPolicyPanel() {
    return (
        <div className="space-y-4">
            <Card>
                <SectionTitle>{tr('Chính sách ghi âm cuộc gọi')}</SectionTitle>
                <CallRecordingPolicyContent />
            </Card>
        </div>
    );
}
