import React from 'react';
import { BulletList, Paragraph } from '../introduction/introUi';
import { tr } from '../../../../shared/i18n';

/**
 * Legal policy for call recording, shared by Settings → Introduction and the first-enable confirmation in
 * Settings → Calls. Keep the same wording in both places.
 */
export function CallRecordingPolicyContent() {
    return (
        <div className="space-y-3">
            <Paragraph>
                {tr('Khi sử dụng tính năng ghi âm cuộc gọi, bạn phải tuân thủ đúng quy định của pháp luật hiện hành về quyền riêng tư và bí mật thông tin. Deplao từ chối mọi trách nhiệm nếu bạn dùng sai mục đích, gây thiệt hại hoặc vi phạm pháp luật.')}
            </Paragraph>
            <BulletList items={[
                tr('Ghi âm lén cuộc gọi của người khác: Bạn không tham gia cuộc gọi nhưng dùng thiết bị hoặc phần mềm nghe lén, thu âm cuộc đàm thoại riêng tư giữa hai người khác.'),
                tr('Sử dụng file ghi âm sai mục đích: Dùng đoạn ghi âm để đe dọa, tống tiền, vu khống, bôi nhọ danh dự, nhân phẩm của đối phương.'),
                tr('Phát tán công khai trái phép: Tự ý đăng tải cuộc gọi lên mạng xã hội hoặc gửi cho bên thứ ba làm lộ bí mật đời tư, bí mật kinh doanh khi chưa được người kia đồng ý.'),
            ]} />
        </div>
    );
}
