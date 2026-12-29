/**
 * guidesFacebookPage.ts: guide for posts and comments of a Facebook Page through the API. Merged into GUIDES in guides.ts.
 * Edit here, do not edit docs/api/*.md.
 */
import type { Guide } from './guides';
import { tr } from '../../../shared/i18n';

const BASE = 'http://127.0.0.1:9900/api/v1/accounts/{accountId}';

function call(method: string, path: string, body?: string): string {
    return [
        '```bash',
        `curl${method === 'GET' ? '' : ` -X ${method}`} "${BASE}${path}" \\`,
        `  -H "Authorization: Bearer dpk_..."${body ? ' \\' : ''}`,
        ...(body ? [`  -H "Content-Type: application/json" \\`, `  -d '${body}'`] : []),
        '```',
    ].join('\n');
}

const COMMENTS = [
    tr('## Bài viết và bình luận của Facebook Page'),
    tr('Tài khoản kênh `facebook_page` nhận cả bình luận dưới bài viết của Page. `{accountId}` lấy từ `GET /accounts`. Đọc cần scope `chat:read`, viết và thả cảm xúc cần `chat:send`, sửa, ẩn, xoá cần `chat:manage`.'),
    tr('**Mọi thứ viết vào bình luận đều công khai**, trừ nhắn riêng. Người gọi API tự chịu trách nhiệm về nội dung, Deplao không hỏi lại.'),

    tr('### Hai cách nhìn cùng một bình luận'),
    [
        tr('- **Theo khách:** mọi thứ một khách viết dưới một bài, cùng câu trả lời của Page, là một hội thoại `type: "comment"`. Đọc, gắn nhãn, đánh dấu đã đọc như hội thoại thường; `POST …/conversations/{threadId}/messages` vào hội thoại này là trả lời công khai bình luận mới nhất của khách (hoặc bình luận ở `quote_msg_id`).'),
        tr('- **Theo bài viết:** `GET …/posts` rồi `GET …/posts/{postId}/comments` cho cả cây bình luận, kể cả bình luận của chính Page.'),
        tr('- Deplao tự tải dần 300 hội thoại bình luận mới nhất. Bài cũ hơn có `comments_count: null` cho tới khi được đọc: gọi `GET …/posts/{postId}/comments` là đọc bài đó.'),
    ].join('\n'),
    call('GET', '/conversations?type=comment&unreplied_only=true'),
    call('GET', '/posts'),
    call('GET', '/posts/{postId}/comments'),

    tr('### Trả lời, nhắn riêng, ẩn'),
    call('POST', '/comments/{commentId}/replies', '{ "text": "Dạ shop đã nhắn tin cho mình rồi ạ" }'),
    call('POST', '/comments/{commentId}/private-reply', '{ "text": "Dạ em gửi mình báo giá ạ" }'),
    call('PATCH', '/comments/{commentId}', '{ "hidden": true }'),
    [
        tr('- Nhắn riêng chỉ được một lần cho mỗi bình luận: xem `private_reply` (`can`, `done`, null). `thread_id` trả về là hội thoại Messenger của khách.'),
        tr('- Bình luận đã ẩn thì người viết và bạn bè của họ vẫn thấy, nên đừng dùng ẩn để giữ kín thông tin của khách.'),
        tr('- Mỗi bình luận kèm được một ảnh (`picture`), không gửi được video, file, tin thoại hay nhãn dán.'),
        tr('- Facebook có khi mất hơn 10 giây để đăng một bình luận. Nhận `504 TIMEOUT` thì đọc lại bài viết trước khi gửi lại, để không đăng hai lần.'),
    ].join('\n'),

    tr('### Khách nhắn từ quảng cáo hay bài viết nào'),
    tr('Khi khách nhắn từ một quảng cáo hoặc một bài viết, Facebook đặt vào hội thoại một dòng `msg_type: "system"`. `attachments[0]` của dòng đó có `type: "fbp.source"`, `kind` (`ad`, `post`, hoặc `comment` khi Page nhắn riêng từ một bình luận) và `url` của bài. `postId` có thêm sau khi dòng này được mở xem trong Deplao.'),
    tr('Hội thoại của khách đến từ quảng cáo có thêm `ad_ids`: ID các quảng cáo, mảng rỗng khi Facebook chưa cho biết ID. Không có trường này là khách không đến từ quảng cáo.'),
    tr('`GET …/conversations?ads_only=true` chỉ trả các khách đó. `GET …/conversations/{threadId}` của hội thoại Messenger có thêm `source` (`kind`, `time`, `link`, `ad_title`, `ad_subtitle`, `post`, `comment`) theo dòng mới nhất, không có khi chưa biết gì.'),

    tr('### Trang cá nhân của khách'),
    call('GET', '/users/{userId}'),
    tr('`userId` là `sender_id` của tin khách gửi, cần scope `contacts:read`. Kết quả có `facebook_profile`: `url` là trang cá nhân, `info` là những gì Facebook cho Page xem (`kind`: `phone`, `email`, `birthday`, `address`, `lives`, `from`, `work`, `school`, `since`; `text` theo ngôn ngữ Facebook của quản trị viên), `utc_offset_minutes` là múi giờ của khách. `null` là chưa hỏi được Facebook.'),

    tr('### Sự kiện'),
    tr('`comment.received` khi khách bình luận, `comment.sent` khi Page viết (từ app, trên Facebook, API hay workflow). `data.message` có dạng như tin nhắn, `data.conversation` là hội thoại bình luận, `data.post` là bài viết. Bình luận **không** bắn `message.received`, nên bot đang trả lời tin nhắn không lỡ trả lời công khai.'),
    [
        '```json',
        '{',
        '  "type": "comment.received",',
        '  "data": {',
        '    "message": { "msg_id": "1730654721881651", "thread_id": "cmt_122094642735607827_1000...", "text": "Giá sao shop?", "is_self": false },',
        '    "post": { "id": "122094642735607827", "text": "...", "link": "https://www.facebook.com/..." }',
        '  }',
        '}',
        '```',
    ].join('\n'),
].join('\n\n');

export const FACEBOOK_PAGE_GUIDES: Guide[] = [
    { id: 'facebook-page-comments', title: tr('Bài viết và bình luận của Facebook Page'), markdown: COMMENTS },
];
