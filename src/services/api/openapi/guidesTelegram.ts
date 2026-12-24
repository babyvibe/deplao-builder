/**
 * guidesTelegram.ts: guide for managing Telegram groups and channels through the API. Merged into GUIDES in guides.ts.
 * The two tables of names come from the lists the app itself uses, so they cannot drift. Edit here, do not edit docs/api/*.md.
 */
import type { Guide } from './guides';
import {
    TELEGRAM_ADMIN_RIGHT_KEYS, TELEGRAM_PERMISSION_KEYS, telegramAdminRightLabel, telegramPermissionLabel,
} from '../../../shared/telegram/groupManage';
import { telegramAdminRightField, telegramPermissionField } from '../../../shared/telegram/botGroupRights';
import { tr } from '../../../shared/i18n';

const GROUP_URL = 'http://127.0.0.1:9900/api/v1/accounts/{accountId}/groups/{groupId}';

function call(method: string, path: string, body?: string): string {
    return [
        '```bash',
        `curl${method === 'GET' ? '' : ` -X ${method}`} "${GROUP_URL}${path}" \\`,
        `  -H "Authorization: Bearer dpk_..."${body ? ' \\' : ''}`,
        ...(body ? [`  -H "Content-Type: application/json" \\`, `  -d '${body}'`] : []),
        '```',
    ].join('\n');
}

function table(head: [string, string], rows: Array<[string, string]>): string {
    return [`| ${head.join(' | ')} |`, '| --- | --- |', ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n');
}

const GROUPS = [
    tr('## Quản lý nhóm Telegram'),
    tr('Gần như mọi thao tác ở màn **Quản lý nhóm** của app đều gọi được qua API, cho cả nhóm và kênh. `{groupId}` là `thread_id` của hội thoại (siêu nhóm và kênh có dạng `-100…`), lấy từ `GET /accounts/{accountId}/groups`.'),
    tr('Xem cần scope `chat:read`. Đổi cài đặt, xem link mời và nhật ký quản trị cần `chat:manage`. Tài khoản cũng phải có quyền tương ứng trong nhóm, thiếu quyền thì nhận `403 FORBIDDEN_GROUP`.'),

    tr('### Đọc và đổi cài đặt'),
    call('GET', '/settings'),
    tr('`editable` trong kết quả là các mục tài khoản này đổi được ngay. Khi đổi, chỉ gửi trường cần đổi:'),
    call('PATCH', '/settings', '{ "slow_mode_seconds": 30, "history_visible": false, "permissions": { "can_send_photos": false } }'),
    [
        tr('- Giá trị trùng với giá trị đang có thì không gọi Telegram, nên chạy lặp lại bao nhiêu lần cũng được.'),
        tr('- Deplao kiểm tra hết các trường trước khi đổi. Có một trường không hợp lệ thì không trường nào bị đổi.'),
        tr('- Telegram từ chối giữa chừng thì lỗi có `details: { "applied": […], "failed": […] }`, cho biết phần nào đã đổi xong.'),
    ].join('\n'),

    tr('### Tên quyền'),
    tr('Tên quyền giống Bot API của Telegram. `permissions` là quyền của thành viên: dùng cho cả nhóm ở `/settings`, hoặc cho một người ở `/members/{userId}/restrictions`.'),
    table([tr('Quyền thành viên'), tr('Ý nghĩa')], TELEGRAM_PERMISSION_KEYS.map(key => [`\`${telegramPermissionField(key)}\``, telegramPermissionLabel(key)])),
    tr('`rights` là quyền của quản trị viên, dùng ở `POST …/admins`. Quyền không ghi thì không được cấp; bỏ trống cả mục thì cấp mọi quyền trừ ẩn danh và thêm quản trị viên.'),
    table([tr('Quyền quản trị'), tr('Ý nghĩa')], TELEGRAM_ADMIN_RIGHT_KEYS.map(key => [`\`${telegramAdminRightField(key)}\``, telegramAdminRightLabel(key, 'supergroup')])),

    tr('### Đếm người vào từ từng nơi quảng cáo'),
    tr('Tạo cho mỗi nơi một link có tên riêng:'),
    call('POST', '/invite-links', '{ "name": "Facebook Ads", "member_limit": 500 }'),
    tr('`GET …/invite-links` trả `joined_count` của từng link, `GET …/invite-links/{code}/members` cho biết ai đã vào qua link đó. Link cần duyệt (`join_approval: true`) thì không đặt được `member_limit`.'),

    tr('### Hạn chế, xoá, chặn'),
    tr('Tắt tiếng một người tới một thời điểm (`until` là epoch ms). Không gửi `permissions` nghĩa là chỉ được đọc:'),
    call('PUT', '/members/{userId}/restrictions', '{ "until": 1798736400000 }'),
    table([tr('Lời gọi'), tr('Kết quả')], [
        ['`DELETE …/members/{userId}/restrictions`', tr('Gỡ hạn chế')],
        ['`DELETE …/members/{userId}`', tr('Xoá khỏi nhóm, vẫn vào lại được bằng link mời')],
        ['`POST …/blocked-members`', tr('Chặn: rời nhóm và không vào lại được')],
        ['`DELETE …/blocked-members/{userId}`', tr('Bỏ chặn')],
        ['`GET …/members/{userId}`', tr('Xem một người đang là gì trong nhóm: `owner`, `admin`, `member`, `restricted`, `blocked`, `left`')],
    ]),

    tr('### Nhóm thường và siêu nhóm'),
    tr('Nhóm mới tạo của Telegram là nhóm thường, chưa có hạn chế từng người, chế độ chậm, chủ đề và nhật ký quản trị: gọi các phần đó nhận `409 CONFLICT` hoặc `422 CHANNEL_UNSUPPORTED`. `POST …/upgrade` nâng nhóm lên siêu nhóm. Nhóm có ID mới trong `group_id`, từ đó dùng ID này.'),

    tr('### Tài khoản bot'),
    tr('Bot phải là quản trị viên của nhóm, và Telegram chỉ mở một phần cho bot:'),
    table([tr('Bot làm được'), tr('Chỉ tài khoản cá nhân làm được')], [
        [tr('Tên, ảnh, mô tả, quyền mặc định của thành viên'), tr('Chế độ chậm, cảm xúc, bật tắt chủ đề, chống sao chép, tự xoá tin, tên công khai')],
        [tr('Cấp và gỡ quản trị viên, chức danh'), tr('Nhật ký quản trị, xoá mọi tin của một người')],
        [tr('Hạn chế, xoá, chặn, bỏ chặn thành viên'), tr('Danh sách người bị hạn chế, bị chặn')],
        [tr('Đọc và đổi link chính, tạo và thu hồi link của bot'), tr('Danh sách link mời, đếm người vào qua từng link, sửa link')],
        [tr('Duyệt người xin vào khi đã biết ID của họ'), tr('Danh sách người đang chờ duyệt, thêm người vào nhóm')],
    ]),
    tr('Gọi phần bot không làm được sẽ nhận `422 CHANNEL_UNSUPPORTED`, không có gì bị đổi.'),
    tr('Hay dùng nhất: mỗi khách trả tiền nhận một link vào nhóm dùng 1 lần, tự hết hạn (`expires_at` là epoch ms). Bot không xem lại được danh sách link, nên hãy lưu `link` trả về.'),
    call('POST', '/invite-links', '{ "name": "Order 1024", "member_limit": 1, "expires_at": 1798736400000 }'),

    tr('### Không có trong API'),
    tr('Chuyển quyền sở hữu nhóm cần mật khẩu xác minh 2 bước của Telegram, nên chỉ làm được trong app. Mật khẩu này không bao giờ đi qua API.'),
    tr('Gắn và gỡ nhóm thảo luận của kênh cũng làm trong app. Nhóm đang gắn có ở `linked_chat` khi đọc cài đặt.'),
].join('\n\n');

export const TELEGRAM_GUIDES: Guide[] = [
    { id: 'telegram-groups', title: tr('Quản lý nhóm Telegram'), markdown: GROUPS.trim() },
];
