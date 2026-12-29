import React from 'react';
import {
  AlertIcon, CalendarIcon, ChartIcon, ChatIcon, ClipboardIcon, ClockIcon, CreditCardIcon, EditIcon, EyeOffIcon, FileTextIcon,
  FolderIcon, ImageIcon, InfoIcon, LightningIcon, PaperclipIcon, PhoneIcon, PinIcon, ReplyIcon, SearchIcon, SendIcon,
  SettingsIcon, ShareIcon, ShieldIcon, SmileIcon, StoreIcon, TagIcon, UserIcon, WaveIcon,
} from '@/components/common/icons';
import { BulletList, Card, Paragraph, SectionTitle } from './introUi';
import { tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/** Bold text inside the HTML string of BulletList. */
const b = (text: string) => `<strong class="text-foreground">${text}</strong>`;
/** Keyboard key inside the HTML string of BulletList. */
const kbd = (keys: string) =>
  `<kbd class="px-1 rounded border border-border bg-muted text-foreground font-mono text-10">${keys}</kbd>`;

/** Note box colored by status (semantic tokens, correct in both Light and Dark themes). */
function Callout({ tone, icon, title, children }: {
  tone: 'info' | 'warning';
  icon: React.ReactNode;
  title: string;
  children?: React.ReactNode;
}) {
  const toneClass = tone === 'warning'
    ? 'bg-warning/10 border-warning/30 text-warning'
    : 'bg-primary/10 border-primary/30 text-primary';
  return (
    <div className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 ${toneClass}`}>
      <span className="flex-shrink-0 mt-0.5">{icon}</span>
      <div className="min-w-0 space-y-0.5">
        <p className="text-xs font-semibold text-foreground">{title}</p>
        {children && <div className="text-xs leading-relaxed text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

const COMPOSER_FEATURES: { icon: React.ReactNode; feat: string; desc: string }[] = [
  { icon: <EditIcon className="w-4 h-4 inline" />, feat: tr('Định dạng chữ'), desc: tr('Zalo: đậm, nghiêng, gạch chân, gạch ngang, cỡ chữ, màu chữ; WhatsApp: đậm, nghiêng, gạch ngang') },
  { icon: <ImageIcon className="w-4 h-4 inline" />, feat: tr('Ảnh và album'), desc: tr('Chọn từ thư viện / máy tính, dán Ctrl+V hoặc kéo-thả; gửi nhiều ảnh một lần') },
  { icon: <PaperclipIcon className="w-4 h-4 inline" />, feat: tr('Video và file'), desc: tr('Chọn từ Thư viện Media hoặc máy tính') },
  { icon: <WaveIcon className="w-4 h-4 inline" />, feat: tr('Tin thoại'), desc: tr('Bấm Ghi âm giọng nói, bấm lần nữa để dừng và gửi') },
  { icon: <SmileIcon className="w-4 h-4 inline" />, feat: tr('Emoji và sticker'), desc: tr('Sticker Zalo như trên Zalo: kho sticker, nút + thêm bộ mới, tab GIF có ô tìm, gợi ý sticker ngay khi gõ chữ; Telegram có bảng Emoji · Sticker · GIF; Messenger có bảng sticker riêng (sticker đã gửi, đã nhận và nút Like)') },
  { icon: <ReplyIcon className="w-4 h-4 inline" />, feat: tr('Trả lời'), desc: tr('Trích dẫn một tin cụ thể; Esc để bỏ trích dẫn') },
  { icon: <span className="font-semibold">@</span>, feat: tr('Nhắc tên'), desc: tr('Gõ @ trong nhóm để chọn thành viên, có cả @all') },
  { icon: <ChartIcon className="w-4 h-4 inline" />, feat: tr('Bình chọn'), desc: tr('Tạo poll trong nhóm, bỏ phiếu ngay trong khung chat; Zalo có thêm thời hạn, chọn nhiều, ẩn danh') },
  { icon: <FileTextIcon className="w-4 h-4 inline" />, feat: trc('tên mục', 'Ghi chú'), desc: tr('Khung ghi chú bên phải: chữ, ảnh và tin nhắn, xếp theo thời gian; ghi chú nhóm Zalo (ghim đầu hội thoại)') },
  { icon: <ClockIcon className="w-4 h-4 inline" />, feat: tr('Nhắc hẹn (Zalo)'), desc: tr('Tiêu đề, biểu tượng, màu, giờ hẹn, lặp hằng ngày / tuần / tháng') },
  { icon: <ClipboardIcon className="w-4 h-4 inline" />, feat: tr('Danh thiếp (Zalo)'), desc: tr('Gửi danh thiếp; gõ SĐT trong ô soạn tin, app gợi ý gửi kèm danh thiếp') },
  { icon: <CreditCardIcon className="w-4 h-4 inline" />, feat: tr('Thẻ ngân hàng (Zalo)'), desc: tr('Chọn ngân hàng, số tài khoản, tên chủ tài khoản; lưu sẵn thẻ hay dùng') },
];

export function MessagingPanel() {
  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>{trx('<0/> Hộp thư tập trung - Danh sách hội thoại', { 0: <ChatIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Mục Chat gom hội thoại của mọi tài khoản Zalo, Facebook Messenger, Facebook Page, WhatsApp, Instagram, Telegram cá nhân và Telegram Bot. Muốn xử lý nhiều tài khoản trong cùng một danh sách, bật chế độ Gộp trang (xem mục Đa tài khoản).')}
        </Paragraph>
        <BulletList items={[
          tr('{{v1}} Tất cả · Chưa đọc · Nhãn (Nhãn Local hoặc Nhãn Zalo; chọn nhiều nhãn theo kiểu "Tất cả nhãn đã chọn" hoặc "Có chứa 1 trong số nhãn"). Bấm {{v2}} là bỏ mọi bộ lọc đang bật (kể cả các bộ lọc của menu ⋮) và về danh sách đầy đủ.', { v1: b(tr('Bộ lọc:')), v2: b(tr('Tất cả')) }),
          tr('{{v1}} {{v2}} (hội thoại ít quan trọng: không phát âm thanh, không hiện thông báo, không tính vào số chưa đọc; hội thoại Telegram đã lưu trữ cũng nằm ở đây), {{v3}}, nhóm Lọc, lọc theo {{v4}} (hiện khi danh sách gộp từ 2 kênh) và nhóm Tự động gồm {{v5}}, {{v6}}. Bộ lọc đang bật hiện thành nhãn dưới thanh bộ lọc, bấm ✕ để bỏ từng cái.', { v1: b(tr('Menu ⋮ cạnh bộ lọc:')), v2: b(tr('Khác (lưu trữ)')), v3: b(tr('Tin đánh dấu')), v4: b(tr('Kênh')), v5: b(tr('Tự động đánh dấu đã đọc')), v6: b(tr('Đánh dấu đã trả lời hàng loạt')) }),
          tr('{{v1}} Cá nhân hoặc Nhóm; {{v2}}; {{v3}} (chưa đọc và có người @ bạn); {{v4}} (ngày của tin cuối); {{v5}} (theo ngày viết ghi chú); {{v6}} (sắp tới, hôm nay, 7 ngày tới, mọi lúc hoặc từ ngày đến ngày, tính các lịch hẹn gắn với hội thoại). Các bộ lọc dùng chung được với nhau.', { v1: b(tr('Nhóm Lọc trong menu ⋮:')), v2: b(tr('Chưa trả lời')), v3: b(tr('Nhắc đến tôi')), v4: b(tr('Theo khoảng ngày')), v5: b(tr('Có ghi chú')), v6: b(tr('Có lịch hẹn')) }),
          tr('{{v1}} (cũng trong nhóm Lọc, hiện khi danh sách có Facebook Page): chỉ còn khách nhắn hoặc bình luận đến từ quảng cáo.', { v1: b(tr('Từ quảng cáo')) }),
          tr('{{v1}} tính theo tin cuối của hội thoại: của bạn (gửi từ app hay máy khác) là đã trả lời, của khách là chưa trả lời. Thông báo hệ thống, tin OA, cuộc gọi đã nghe, thẻ sinh nhật và nhắc hẹn không tính. Bộ lọc Chưa trả lời chỉ gồm hội thoại 1:1, đã đọc hay chưa đều tính.', { v1: b(tr('Đã trả lời / Chưa trả lời:')) }),
          tr('{{v1}} biểu tượng xám ngay trước tên cho biết đó là nhóm, bình luận dưới bài viết hay kênh; chat cá nhân không có biểu tượng. Rê chuột vào biểu tượng để xem tên loại.', { v1: b(tr('Loại hội thoại:')) }),
          tr('{{v1}} khi tin cuối là của bạn, góc phải hội thoại hiện ✓ đã gửi, ✓✓ xám đã nhận, ✓✓ xanh đã xem (Telegram cá nhân, Messenger, Facebook Page, WhatsApp, Instagram). Zalo, Telegram Bot, kênh phát tin Telegram và My Documents hiện mũi tên đã trả lời.', { v1: b(tr('Khách xem tin chưa:')) }),
          tr('{{v1}} hội thoại có tin mới mở ra đúng ở tin chưa đọc đầu tiên, phía trên có vạch "Tin nhắn chưa đọc" (trừ nhóm Telegram có chủ đề).', { v1: b(tr('Đọc tiếp chỗ đang dở:')) }),
          tr('{{v1}} mở hội thoại (bấm trong danh sách, bấm thông báo, phím Tab, Chat nhanh) là báo đã đọc lên nền tảng; đang chat thì tin mới cũng được báo — khi hội thoại đang hiện, cửa sổ đang mở và bạn có thao tác chuột / phím trong 1 phút (bỏ máy đi thì báo khi bạn quay lại). Đang ở trang khác (Tổng quan, CRM, Cài đặt…) thì tin mới vẫn là chưa đọc. Chiều ngược lại: đọc trên Zalo (điện thoại, Zalo PC) hay Telegram ở máy khác thì Deplao tự bỏ số chưa đọc của hội thoại đó. Telegram Bot không có trạng thái đã đọc.', { v1: b(tr('Đã đọc trên Zalo, Facebook, Facebook Page, Telegram, WhatsApp, Instagram:')) }),
          tr('{{v1}} tin mới hiện thành thẻ ở góc trên bên phải (ảnh và tên tài khoản, tên hội thoại, tin tối đa 2 dòng) trong 2 giây, tối đa 3 thẻ; bấm thẻ để mở hội thoại, ✕ để tắt nhanh, rê chuột để giữ lại. Không hiện với hội thoại đã tắt thông báo, ở thư mục Khác, đang mở, hoặc tin tải lại / đồng bộ lại. Bật / tắt từng tài khoản hoặc tất cả (cả tài khoản thêm sau): chuông trên thanh tiêu đề → ⚙, Cài đặt → Thông báo, hoặc Cài đặt → Tài khoản → chọn tài khoản → Thông báo trong app.', { v1: b(tr('Thông báo tin nhắn trong app:')) }),
          tr('{{v1}} (menu ⋮ → Tự động): chọn thời gian tin nhắn cuối, xem trước số hội thoại chưa trả lời rồi đánh dấu đã trả lời mà không cần gửi tin (chỉ trong app). Khách nhắn tiếp thì hội thoại tự chuyển lại Chưa trả lời.', { v1: b(tr('Đánh dấu đã trả lời hàng loạt')) }),
          tr('{{v1}} (menu ⋮ → Tự động): đánh dấu đã đọc hàng loạt các hội thoại chưa đọc theo thời gian tin nhắn cuối (Tất cả · Hôm nay · 7 ngày qua · 30 ngày qua · Cũ hơn 7 ngày · Tuỳ chọn), có thể gồm cả Khác (lưu trữ) và đồng bộ "đã đọc" lên Zalo, Facebook, Facebook Page, Telegram, WhatsApp, Instagram. Xem trước số hội thoại rồi bấm Bắt đầu; đóng popup vẫn chạy nền.', { v1: b(tr('Tự động đánh dấu đã đọc')) }),
          tr('{{v1}} Đánh dấu đã đọc / chưa đọc · Đánh dấu đã trả lời / chưa trả lời (hội thoại 1:1) · Tắt thông báo (Trong 1 giờ · Trong 4 giờ · Cho đến 8:00 AM · Cho đến khi được mở lại) · Ghim (đồng bộ Zalo, Telegram, WhatsApp, Instagram) hoặc Ghim trong app · Ẩn hội thoại bằng mã PIN (Zalo) · Chuyển vào Khác (lưu trữ) / Đưa về danh sách chính · Mời vào nhóm · Xóa hội thoại (chỉ xoá trên app này).', { v1: b(tr('Chuột phải vào hội thoại:')) }),
          tr('{{v1}} cạnh ô tìm kiếm: chọn tài khoản rồi tạo nhóm Zalo / Telegram / Messenger / WhatsApp / Instagram, tham gia nhóm bằng link (xem trước nhóm trước khi vào), thêm bạn Zalo theo số điện thoại hoặc thêm liên hệ Telegram. Mục "Công việc của tôi" có Thêm lịch hẹn và Ghi chú nhanh (khi được dùng Quản lý công việc).', { v1: b(tr('Nút "+" (Thao tác nhanh)')) }),
          tr('Hội thoại ghim luôn nằm đầu danh sách; My Documents (Zalo, Telegram) luôn ở trên cùng. Gộp trang: My Documents mọi tài khoản là 1 dòng, bấm vào rồi chọn tài khoản.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Tìm kiếm hội thoại và tin nhắn', { 0: <SearchIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} ({{v2}}): tìm liên hệ theo tên, biệt danh, số điện thoại — gõ không dấu vẫn ra (gõ "nguyen" tìm được "Nguyễn", "duc" tìm được "Đức"). Tin nhắn cũng tìm không dấu và tìm được khi đang gõ dở ("don ha" ra "Đơn hàng"); từ 2 ký tự trở lên mới tìm trong tin nhắn. Kết quả chia tab Tất cả · Liên hệ · Tin nhắn; bấm một tin để mở đúng chỗ đó trong hội thoại.', { v1: b(tr('Ô "Tìm kiếm..."')), v2: kbd('Ctrl+K') }),
          tr('{{v1}} nhập SĐT để tìm người dùng Zalo, kết bạn hoặc nhắn tin ngay. Khi Gộp trang, app hỏi dùng tài khoản nào để tra.', { v1: b(tr('Tra số điện thoại Zalo:')) }),
          tr('{{v1}} nhập @tên_người_dùng.', { v1: b(tr('Tìm người dùng Telegram:')) }),
          tr('{{v1}} mở một tài khoản rồi gõ vào ô tìm kiếm. Messenger có mục "Trên Messenger" (bạn bè, người khác, Trang, nhóm), Instagram có mục "Trên Instagram" (tên hoặc tên người dùng), WhatsApp thì gõ số điện thoại rồi bấm "Nhắn tin tới …".', { v1: b(tr('Nhắn người mới trên Messenger, Instagram, WhatsApp:')) }),
          tr('{{v1}} ({{v2}}): cửa sổ nhỏ để chọn tài khoản gửi, tìm người nhận, xem tin cũ và gửi chữ, ảnh, tệp mà không rời trang đang mở.', { v1: b(tr('Nhắn tin nhanh')), v2: kbd('Ctrl+Shift+N') }),
          tr('{{v1}} bấm link Zalo (zalo.me/g/…), WhatsApp (chat.whatsapp.com, wa.me) hay Telegram (t.me) trong tin nhắn là mở ngay trong Deplao: đã vào thì tới hội thoại đó, chưa vào thì xem trước rồi bấm Tham gia.', { v1: b(tr('Link nhóm, link chat:')) }),
          tr('{{v1}} biểu tượng kính lúp ở đầu khung chat ({{v2}}); {{v3}} / {{v4}} để tới kết quả tiếp theo / trước đó.', { v1: b(tr('Tìm trong hội thoại:')), v2: kbd('Ctrl+F'), v3: kbd('Enter'), v4: kbd('Shift+Enter') }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Soạn và gửi tin nhắn', { 0: <EditIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <div className="grid grid-cols-2 gap-2">
          {COMPOSER_FEATURES.map((f) => (
            <div key={f.feat} className="bg-muted rounded-lg px-2.5 py-2">
              <p className="text-foreground text-11 font-medium">{f.icon} {f.feat}</p>
              <p className="text-muted-foreground text-11 mt-0.5">{f.desc}</p>
            </div>
          ))}
        </div>
        <BulletList items={[
          tr('{{v1}} trên thanh công cụ (hoặc {{v2}}) mở khung Ghi chú bên phải: ghi chú mới nhất ở trên cùng, dán ảnh bằng Ctrl+V hoặc kéo thả ảnh vào, có ô tìm kiếm. Chuột phải vào tin (hoặc chọn nhiều tin) rồi chọn Thêm vào ghi chú hội thoại: hộp ghi chú mở ngay với chữ và ảnh của tin, viết thêm rồi Lưu. Bấm trích dẫn là về đúng tin đó. Nhóm Zalo có thêm nút tạo ghi chú nhóm (cả nhóm cùng thấy) trên đầu khung. Hội thoại đã có ghi chú thì nút hiện số ghi chú màu cam.', { v1: b(tr('Nút Ghi chú')), v2: kbd('Ctrl+N') }),
          tr('{{v1}} trên thanh công cụ: Tạo bình chọn, Tạo nhắc hẹn, Tích hợp nhanh (tra cứu đơn, sản phẩm, vận chuyển…) và các nút bạn đã ẩn khỏi thanh.', { v1: b(tr('Nút ⋯ (Thêm tính năng)')) }),
          tr('{{v1}} bấm bánh răng trong nút ⋯ để ẩn, hiện và kéo đổi thứ tự các nút, kể cả nút ghim từ Tích hợp nhanh và nút của ứng dụng. Nút bị ẩn vẫn dùng được trong nút ⋯; Khôi phục mặc định để về như cũ.', { v1: b(tr('Tuỳ chỉnh thanh công cụ:')) }),
          tr('{{v1}} {{v2}} gửi, {{v3}} xuống dòng, {{v4}} / {{v5}} / {{v6}} định dạng. Bấm biểu tượng bàn phím cuối thanh công cụ để xem đủ phím tắt (Tab chuyển hội thoại, {{v7}} ghim trong app, {{v8}} ghi chú nội bộ…).', { v1: b(tr('Phím tắt:')), v2: kbd('Enter'), v3: kbd('Shift+Enter'), v4: kbd('Ctrl+B'), v5: kbd('Ctrl+I'), v6: kbd('Ctrl+U'), v7: kbd('Ctrl+P'), v8: kbd('Ctrl+N') }),
          tr('Đang soạn dở mà chuyển sang hội thoại khác: nội dung nháp và trích dẫn được giữ riêng cho từng hội thoại.'),
          tr('Nút nào kênh không hỗ trợ sẽ tự ẩn: danh thiếp, thẻ ngân hàng, nhắc hẹn chỉ có ở Zalo; định dạng chữ có ở Zalo và WhatsApp; WhatsApp, Instagram, Facebook Page không có sticker; Instagram không gửi được tệp (chỉ ảnh, video, ghi âm).'),
          tr('Gợi ý AI trên thanh công cụ và Trợ lý AI ở đầu khung chat: xem mục Trợ lý AI. Ứng dụng đã cài (Công cụ → Ứng dụng, API &amp; Webhook) có thể thêm nút vào thanh công cụ và panel riêng trong khung chat.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Tin nhắn nhanh', { 0: <LightningIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {trx('Lưu sẵn các mẫu tin hay dùng, gõ <0>/</0> ở đầu ô soạn tin để gọi ra theo từ khoá — đỡ gõ lại cùng một nội dung mỗi ngày.', { 0: <code className="px-1 rounded border border-border bg-muted text-foreground font-mono" /> })}
        </Paragraph>
        <BulletList items={[
          tr('{{v1}} gõ / và vài chữ của từ khoá hoặc nội dung → chọn bằng ↑ ↓ → {{v2}} hoặc {{v3}} để chèn. Hoặc bấm nút "Tin nhắn nhanh" trên thanh công cụ.', { v1: b(tr('Dùng:')), v2: kbd('Enter'), v3: kbd('Tab') }),
          tr('{{v1}} mẫu Local gửi được nhiều ảnh và video cùng nội dung (ảnh / video gửi trước, chữ gửi sau).', { v1: b(tr('Kèm ảnh / video:')) }),
          tr('{{v1}} Local — lưu trong Deplao, không bị Zalo giới hạn số lượng; Zalo — lưu trên Zalo, dùng được cả trên điện thoại nhưng có thể bị giới hạn nếu không dùng gói trả phí của Zalo. Các kênh khác dùng Local.', { v1: b(tr('Hai chế độ với Zalo:')) }),
          tr('{{v1}} Cài đặt → Tin nhắn nhanh/Nhãn → Tin nhắn nhanh: thêm / sửa / xoá, lưu một mẫu cho nhiều tài khoản cùng lúc, sao chép tin nhắn nhanh từ tài khoản này sang tài khoản khác.', { v1: b(tr('Quản lý tập trung:')) }),
          tr('Phím tắt gõ đúng đứng đầu danh sách, tin đang tắt không hiện. Lưu một phím tắt đã có tin khác dùng thì app hiện tin đó, chỉ thay khi bạn bấm {{v1}}.', { v1: b(tr('Ghi đè bằng bản này')) }),
          tr('Khi chat với bot trên Telegram, gõ / sẽ hiện danh sách lệnh của bot thay cho tin nhắn nhanh. Bấm vào lệnh hoặc nhấn {{v1}} là gửi luôn; nhấn {{v2}} để điền lệnh vào ô rồi viết thêm.', { v1: kbd('Enter'), v2: kbd('Tab') }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Menu tin nhắn và thả cảm xúc', { 0: <SettingsIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>{tr('Chuột phải vào tin nhắn để mở menu — các mục hiện ra tuỳ loại tin và kênh.')}</Paragraph>
        <BulletList items={[
          tr('{{v1}} bấm hoặc giữ chuột trên nút 👍 dưới tin nhắn để mở thanh cảm xúc dạng dọc (tự mở lên / xuống theo chỗ trống); bấm lại cảm xúc của mình để gỡ. Zalo, Facebook, Facebook Page có 6 cảm xúc quen thuộc; WhatsApp, Instagram có 6 cảm xúc và chọn thêm được trong menu chuột phải; Telegram có đủ bộ cảm xúc của hội thoại (cuộn trong thanh, hoặc menu chuột phải → nút mở rộng).', { v1: b(tr('Thả cảm xúc:')) }),
          tr('{{v1}}, Sao chép link, Copy hình ảnh, Mở trong thư mục, Lưu về máy. Ảnh, video hay tệp có chữ kèm thì có thêm Sao chép chữ.', { v1: b(tr('Trả lời · Chuyển tiếp · Sao chép')) }),
          tr('{{v1}} chọn nhiều tin (hoặc giữ chuột kéo qua nhiều tin) để Sao chép hoặc Chuyển tiếp một lần.', { v1: b(tr('Chọn tin nhắn:')) }),
          tr('{{v1}} (khi được dùng Quản lý công việc): tạo task từ tin (chữ và ảnh của tin thành nội dung task, ngày giờ trong tin thành hạn), tạo lịch hẹn từ tin, ngày giờ tự đọc trong tin ("Mai 9h" thành 9:00 ngày mai), ghi chú là nội dung tin kèm người gửi; nhắc trước thì chuông trên thanh tiêu đề báo "15 phút nữa tới lịch hẹn", tới giờ hiện popup nhắc như nhắc hẹn Zalo, bấm Mở hội thoại để về đúng tin. Chọn nhiều tin thì thanh dưới cũng có các nút này.', { v1: b(tr('Tạo task · Thêm vào lịch · Lưu vào ghi chú công việc')) }),
          tr('{{v1}} ngay dưới tin có ngày giờ sắp tới ("mai 9h", "20 phút nữa", "thứ 6", "20/11"), như Zalo: bấm là điền sẵn ngày giờ theo tin; tin chỉ có ngày thì bạn chọn giờ. Nút tự ẩn khi đã qua giờ hẹn.', { v1: b(tr('Tạo lịch hẹn')) }),
          tr('{{v1}} của bạn; trưởng / phó nhóm có thêm Xoá tin nhắn của thành viên. Ngoài ra có Xóa (chỉ mình tôi) và Xóa vĩnh viễn khỏi app.', { v1: b(tr('Thu hồi tin nhắn')) }),
          tr('{{v1}} đã gửi: có ở Messenger, Telegram, WhatsApp (trong 15 phút) và Instagram (trong 15 phút, tối đa 5 lần). Zalo và Facebook Page không cho sửa tin. Tin Telegram bạn gửi có thêm dòng "Đã xem" cho biết ai đã xem (trong nhóm) hoặc xem lúc nào (chat riêng).', { v1: b(tr('Sửa tin nhắn')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Chuyển tiếp tin nhắn', { 0: <ShareIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('Chuột phải vào tin → Chuyển tiếp, hoặc chọn nhiều tin rồi bấm Chuyển tiếp.'),
          tr('Trong hộp chuyển tiếp: thêm lời nhắn kèm, chọn {{v1}}, tìm người nhận theo tên / SĐT / ID hoặc theo tab Gần nhất · Bạn bè · Nhóm · Nhãn; chọn nhiều người nhận rồi bấm {{v2}}.', { v1: b(tr('Tài khoản gửi')), v2: b(tr('Chuyển tiếp (n)')) }),
          tr('Zalo: chuyển tiếp đúng mọi loại tin — chữ có định dạng, link, danh thiếp, sticker, tin thoại, video, album, cả ảnh chưa tải về máy.'),
          tr('Telegram: sang hội thoại khác của cùng tài khoản, tin mới ghi "Chuyển tiếp từ …" như trong app Telegram, album và bình chọn giữ nguyên. Tin gốc đã bị xoá, hoặc nhóm / kênh nguồn chặn chuyển tiếp, thì Deplao gửi lại nội dung thành tin mới, không có dòng đó.'),
          tr('Không chuyển tiếp được cuộc gọi, bình chọn (trừ Telegram), thẻ thông báo, bản tin OA, tin hệ thống: app tự bỏ qua và báo cho bạn.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Zalo: trạng thái truy cập, tự xoá tin, hội thoại ẩn, sản phẩm', { 0: <ShieldIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} (Zalo 1:1): bấm avatar trên đầu khung chat hoặc mở chi tiết hội thoại → "Trực tuyến", "Truy cập 14:05" hoặc "Đã ẩn trạng thái truy cập" (theo Zalo, hỏi lại tối đa mỗi phút). Dòng dưới tên trên đầu khung chat nhắc lại trạng thái đã biết.', { v1: b(tr('Trạng thái truy cập')) }),
          tr('{{v1}} (Zalo): chi tiết hội thoại hoặc Quản lý nhóm → Tắt · 1 ngày · 7 ngày · 14 ngày. Zalo xoá tin trên điện thoại và Zalo PC của mọi người; {{v2}}. Đồng hồ cạnh tên hội thoại và cạnh giờ của tin có hẹn tự xoá. Tin gửi từ Deplao vào hội thoại đang bật (trừ sticker) cũng tự xoá trên Zalo. Tin đã quá hạn: đồng hồ gạch chéo và "(đã tự xoá trên Zalo)" — nội dung vẫn còn trong Deplao.', { v1: b(tr('Tự xoá tin nhắn')), v2: b(tr('Deplao vẫn giữ nguyên tin trên máy này')) }),
          tr('{{v1}} (Zalo, dùng chung mã PIN với app Zalo): chuột phải → Ẩn hội thoại (mã PIN), lần đầu đặt PIN 4 số. Kính lúp của ô tìm kiếm màu đỏ = tài khoản có hội thoại ẩn; gõ đúng 4 số PIN vào ô tìm kiếm thì danh sách chỉ còn các hội thoại ẩn — bấm kính lúp đỏ hoặc ✕ ở dòng "Hội thoại ẩn" để ẩn lại. Tự ẩn lại khi khoá app, đổi tài khoản hoặc 5 phút không thao tác. Hội thoại ẩn không phát âm thanh, không thông báo, không tính chưa đọc. Quên mã PIN: Cài đặt → Tài khoản → chọn tài khoản Zalo → Hội thoại ẩn → "Quên mã PIN? Đặt lại" (hỏi 2 lần, khoá màn hình đang bật thì nhập lại mật khẩu; Zalo có thể xoá tin của các hội thoại đang ẩn trên điện thoại, Deplao vẫn giữ). Đổi / xoá mã PIN trên điện thoại: bấm kính lúp đỏ để Deplao đọc lại từ Zalo — xoá PIN thì các hội thoại hiện lại như thường.', { v1: b(tr('Hội thoại ẩn')) }),
          tr('{{v1}} (tài khoản Zalo Business): nút túi hàng trên thanh soạn tin → chọn danh mục, chọn sản phẩm (chọn nhiều thì gửi cách nhau 2 giây) → gửi link sản phẩm kèm tên và giá. Bấm Quản lý để thêm / sửa / xoá danh mục và sản phẩm (tối đa 5 ảnh).', { v1: b(tr('Gửi sản phẩm')) }),
          tr('{{v1}}: Cài đặt → Tài khoản → chọn tài khoản Zalo → mục Quyền riêng tư Zalo (ngày sinh, trạng thái truy cập, "Đã xem", ai được nhắn tin / gọi điện, nguồn kết bạn); mục Hội thoại ẩn để đặt / đổi / đặt lại mã PIN.', { v1: b(tr('Quyền riêng tư Zalo')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Tin ghim, Tin đánh dấu và My Documents', { 0: <PinIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Callout tone="info" icon={<InfoIcon className="w-4 h-4" />} title={tr('Ghim không giới hạn trong app')}>
          {tr('Zalo chỉ đồng bộ tối đa 3 tin ghim mỗi hội thoại. Ghim thêm thì tin vẫn được ghim trên máy này nhưng không đồng bộ lên Zalo.')}
        </Callout>
        <BulletList items={[
          tr('{{v1}} chuột phải vào tin → Ghim tin nhắn. Với Zalo, ghim và bỏ ghim trong app hiện cả trên điện thoại. Thanh ghim nằm đầu khung chat: bấm để nhảy tới tin gốc, bấm +n để xem tất cả.', { v1: b(tr('Ghim tin nhắn:')) }),
          tr('{{v1}} (nhóm Zalo): nút ở đầu khung chat hoặc trong thông tin nhóm, gom Tin ghim · Ghi chú · Bình chọn của nhóm.', { v1: b(tr('Bảng tin nhóm')) }),
          tr('{{v1}} chuột phải vào tin → Đánh dấu tin nhắn; xem lại ở menu ⋮ → Tin đánh dấu (xếp theo ngày, bấm để mở đúng tin). Dùng cho mọi kênh; khi Gộp trang hiện tin đánh dấu của các tài khoản đang gộp.', { v1: b(tr('Tin đánh dấu:')) }),
          tr('{{v1}} (Zalo "Cloud của tôi", Telegram "Tin nhắn đã lưu"): hội thoại lưu trữ riêng của tài khoản, luôn ở đầu danh sách. Chuột phải vào tin → Lưu vào My Documents để lưu bản sao, xem được cả trên điện thoại và máy tính. Gộp trang: 1 dòng My Documents chung, bấm vào rồi chọn tài khoản (như chủ đề nhóm); lọc theo tài khoản thì hiện My Documents của tài khoản đó.', { v1: b('My Documents') }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Gắn nhãn hội thoại', { 0: <TagIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} hàng nhãn ngay trên ô soạn tin — bấm để gắn / gỡ. Ẩn / hiện bằng nút nhãn trên thanh công cụ hoặc {{v2}}. Dùng được cho mọi kênh.', { v1: b(tr('Nhãn Local:')), v2: kbd('Ctrl+T') }),
          tr('{{v1}} bấm "Nhãn Zalo" dưới tên hội thoại ở đầu khung chat để gán; đồng bộ với Zalo.', { v1: b(tr('Nhãn Zalo:')) }),
          tr('{{v1}} tab Nhãn trong danh sách hội thoại. Với Nhãn Zalo có nút Cập nhật (lấy nhãn mới nhất từ Zalo) và Chỉnh sửa nhãn.', { v1: b(tr('Lọc theo nhãn:')) }),
          tr('{{v1}} Cài đặt → Tin nhắn nhanh/Nhãn → Nhãn.', { v1: b(tr('Quản lý nhãn:')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Mốc ngày, bộ sưu tập ảnh và nhảy tới tin', { 0: <CalendarIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('Mốc ngày giữa các tin ("Hôm nay", "Hôm qua", "5 ngày trước, 12-10"…); khi cuộn, nhãn ngày nổi ở đầu khung chat cho biết bạn đang xem ngày nào.'),
          tr('Cuộn lên đầu để xem tin cũ hơn: Telegram cá nhân, Facebook, Facebook Page, Instagram tự tải thêm từ máy chủ, WhatsApp tải từ điện thoại (điện thoại cần có mạng); tin Zalo cũ lấy bằng Đồng bộ tin nhắn từ điện thoại (xem mục Đồng bộ tin nhắn cũ).'),
          tr('Bấm vào ảnh để mở bộ sưu tập ảnh của hội thoại: ← / → xem ảnh cũ hơn / mới hơn, phóng to / thu nhỏ, Copy hình ảnh, Lưu ảnh, Mở trong trình duyệt.'),
          tr('Nhảy tới tin gốc: bấm thanh ghim, phần trích dẫn, kết quả tìm kiếm hoặc một Tin đánh dấu.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Kho media và file', { 0: <FolderIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} (nút bên phải đầu khung chat, {{v2}}): Ảnh/Video · File · Link đã chia sẻ, Xem tất cả, tải về, mở thư mục.', { v1: b(tr('Panel thông tin hội thoại')), v2: kbd('Ctrl+I') }),
          tr('{{v1}} khi bấm Gửi ảnh / Gửi file / Gửi video: chia thư mục, Yêu thích, chọn phạm vi một trang hoặc Tất cả trang, tìm trong thư viện; "Upload vào…" để lưu file vào thư viện, "Chọn từ Máy tính" để gửi thẳng; chọn nhiều file rồi bấm Gửi.', { v1: b(tr('Thư viện Media')) }),
          tr('Zalo chỉ giữ ảnh / video trên máy chủ một thời gian: file đã hết hạn hiện "Ảnh đã hết hạn" / "Video đã hết hạn" kèm nút Thử tải lại.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Thông tin liên hệ và nhóm', { 0: <UserIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>{tr('Bấm nút Thông tin hội thoại (bên phải đầu khung chat) hoặc Ctrl+I. Các mục hiện theo kênh và quyền của bạn trong nhóm.')}</Paragraph>
        <BulletList items={[
          tr('{{v1}} sửa tên gợi nhớ (Zalo: đồng bộ lên Zalo; kênh khác: lưu trong app), số điện thoại, sinh nhật, giới tính; Tắt thông báo, Ghim, Tạo nhóm; Nhóm chung, Chặn tin nhắn và cuộc gọi, Báo xấu, Xoá khỏi danh sách bạn bè, Xoá lịch sử trò chuyện (chỉ xoá trên thiết bị này).', { v1: b(tr('Liên hệ:')) }),
          tr('{{v1}} đổi tên nhóm, Thêm thành viên (kênh Telegram: Mời người theo dõi), Quản lý nhóm, Chờ duyệt vào nhóm (Zalo, WhatsApp; cho người quản trị nhóm; Zalo hiện cả câu trả lời của người xin vào), Chủ đề (nhóm Telegram có chủ đề), Bảng tin nhóm (Zalo), Báo xấu, Rời nhóm.', { v1: b(tr('Nhóm:')) }),
          tr('{{v1}} quyền của thành viên, chế độ phê duyệt thành viên mới, link tham gia nhóm.', { v1: b(tr('Quản lý nhóm Zalo:')) }),
          tr('{{v1}} mô tả, link mời (Sao chép, Đặt lại link), quản trị viên, Chỉ quản trị viên được nhắn, Khoá cài đặt nhóm, Duyệt thành viên mới và danh sách yêu cầu vào nhóm, Thành viên được thêm người, Tin nhắn tự huỷ. Cộng đồng có danh sách nhóm con; kênh có Theo dõi và Tắt thông báo.', { v1: b(tr('Quản lý nhóm WhatsApp:')) }),
          tr('{{v1}} đổi tên và ảnh nhóm, thêm hoặc gỡ quản trị viên, xoá thành viên, rời nhóm.', { v1: b(tr('Quản lý nhóm Instagram:')) }),
          tr('{{v1}} danh sách đầy đủ (gồm cả thành viên đã quét ở CRM / thu thập từ Telegram), tìm không dấu, Tải thêm thành viên, nút Tải lại thành viên từ Zalo / Telegram. Nhãn vai trò: {{v2}} (Zalo: trưởng nhóm · Telegram: người tạo) và {{v3}} (Zalo: phó nhóm · Telegram: quản trị viên).', { v1: b(tr('Thành viên:')), v2: b(tr('Trưởng nhóm')), v3: b(tr('Phó nhóm')) }),
          tr('Trưởng / phó nhóm bấm ⋯ cạnh một thành viên để: Xem thông tin, Đặt làm phó nhóm / Xóa phó nhóm, Chặn khỏi nhóm, Xóa khỏi nhóm.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Cài đặt → Hội thoại: che nội dung, ẩn đã xem, dịch, hình nền', { 0: <EyeOffIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} làm mờ tin nhắn gần nhất, tin trong cuộc trò chuyện, ảnh đại diện hoặc tên, rê chuột vào để xem. Bật tắt nhanh tất cả bằng {{v2}}. Đang che thì thông báo trên màn hình cũng ẩn nội dung tin.', { v1: b(tr('Chống nhìn trộm:')), v2: kbd('Ctrl+Shift+H') }),
          tr('{{v1}} người bên kia không thấy bạn đang gõ, không biết bạn đã xem; trong Deplao hội thoại vẫn tính là đã đọc. Điện thoại vẫn theo cài đặt của ứng dụng trên điện thoại.', { v1: b(tr('Ẩn "Đang soạn tin", Ẩn "Đã xem":')) }),
          tr('{{v1}} chuột phải vào tin → Dịch. Chọn ngôn ngữ ở Dịch sang; bật Tự dịch tin đến để dịch luôn tin nhận được trong hội thoại đang mở. Khi dịch, chữ của tin được gửi tới Google Dịch.', { v1: b(tr('Dịch tin nhắn:')) }),
          tr('{{v1}} 6 mẫu có sẵn hoặc ảnh từ máy. Cỡ chữ tin nhắn chỉnh riêng chữ trong khung chat.', { v1: b(tr('Hình nền hội thoại:')) }),
          tr('{{v1}} hội thoại vừa được workflow có bước AI hoặc plugin trợ lý AI trả lời vẫn hiện như tin chưa đọc để bạn xem lại.', { v1: b(tr('AI trả lời xong thì để chưa đọc:')) }),
          tr('{{v1}} khi có trên 5 tài khoản, tài khoản vừa nhận tin mới được đưa lên đầu danh sách. Đổi tài khoản nhanh bằng {{v2}}.', { v1: b(tr('Tài khoản có tin mới tự lên đầu:')), v2: kbd('Ctrl+Tab') }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Cuộc gọi Zalo', { 0: <PhoneIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>{tr('Gọi và nghe thoại, video 1-1 bằng tài khoản Zalo ngay trong Deplao: nút điện thoại, máy quay ở đầu hội thoại. Chỉnh ở Cài đặt → Cuộc gọi:')}</Paragraph>
        <BulletList items={[
          tr('{{v1}} chọn bản có sẵn hoặc tệp nhạc của bạn, có nút Nghe thử. Thông báo ở góc màn hình và Đổ chuông trên máy Boss tắt được riêng.', { v1: b(tr('Nhạc chuông:')) }),
          tr('{{v1}} bấm Ghi âm trong cửa sổ cuộc gọi, hoặc bật Tự động ghi âm cuộc gọi (mặc định tắt); nghe lại ngay trong hội thoại. Tệp chỉ lưu trên máy giữ kết nối Zalo. Bật Báo cho khách khi ghi âm thì khách nhận một tin báo, câu báo sửa được.', { v1: b(tr('Ghi âm:')) }),
          tr('{{v1}} gọi đi được sẵn từ máy nhân viên; cuộc gọi đến chỉ sang máy nhân viên khi bạn chọn Tất cả nhân viên hoặc Chỉ nhân viên được chọn (mặc định Không gửi). Nhân viên cần quyền Tin nhắn và được giao tài khoản đó.', { v1: b(tr('Với nhân viên:')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Riêng cho Messenger', { 0: <ChatIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} cuộn lên đầu khung chat, bấm {{v2}}, nhập mã PIN bạn đặt cho tin nhắn mã hoá trên Messenger, rồi mở lại hội thoại và cuộn lên để tải. Deplao không lưu mã này; nhập sai nhiều lần có thể bị Messenger khoá.', { v1: b(tr('Tin cũ của hội thoại mã hoá:')), v2: b(tr('Mở khoá bằng mã PIN')) }),
          tr('{{v1}} tin từ người lạ nằm ở Khác (lưu trữ); mở ra có thanh để Chấp nhận hoặc Xóa.', { v1: b(tr('Tin nhắn chờ:')) }),
          tr('{{v1}} thêm, xoá thành viên, đặt quản trị viên, đổi tên và ảnh nhóm, rời nhóm.', { v1: b(tr('Quản lý nhóm Messenger:')) }),
          tr('{{v1}} xem ngay trong Deplao, không phải mở trình duyệt.', { v1: b(tr('Reel, video được chia sẻ:')) }),
          tr('{{v1}} (hội thoại mã hoá) Messenger xoá khi hết hạn; Deplao vẫn giữ tin trên máy này và chỉ hiện thời hạn.', { v1: b(tr('Tin tự huỷ')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Riêng cho Facebook Page', { 0: <StoreIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} lần đầu tải danh sách toàn bộ hội thoại, tin nhắn về khi bạn mở hội thoại, 300 hội thoại gần nhất được tải dần ở chế độ nền. Những lần sau chỉ tải phần đến lúc Deplao tắt.', { v1: b(tr('Tải tin nhắn:')) }),
          tr('{{v1}} chatbot, phần mềm bán hàng gửi bằng Page thì thẻ, nút bấm, câu trả lời nhanh đều hiện trong Deplao, kèm tên bên gửi. Khách bấm nút thì tin của khách có dòng "Khách bấm nút".', { v1: b(tr('Tin gửi từ nơi khác:')) }),
          tr('{{v1}} mỗi khách dưới mỗi bài viết là một hội thoại riêng trong danh sách, trên cùng có bài viết họ đang hỏi, bấm ảnh để xem lớn. Chỉ xem bình luận: menu ⋮ của danh sách, chọn {{v2}}.', { v1: b(tr('Bình luận dưới bài viết:')), v2: b(tr('Bình luận')) }),
          tr('{{v1}} ô soạn tin có hai lựa chọn. {{v2}} hiện dưới bài viết, ai cũng đọc được, gửi được chữ và ảnh. {{v3}} vào Messenger của khách, Facebook cho gửi một lần với mỗi bình luận.', { v1: b(tr('Trả lời bình luận:')), v2: b(tr('Trả lời công khai')), v3: b(tr('Nhắn riêng')) }),
          tr('{{v1}} chuột phải một bình luận để thả cảm xúc, ẩn, xoá, sửa bình luận của Page, mở trên Facebook hoặc xem trong bài viết. Bình luận đã ẩn thì khách và bạn bè của họ vẫn thấy.', { v1: b(tr('Xử lý bình luận:')) }),
          tr('{{v1}} khách đã có hội thoại Messenger với Page thì bấm {{v2}} trong menu ⋯ của bình luận hoặc ngay trên ô soạn tin: một cửa sổ nhỏ hiện lên để xem tin cũ và trả lời. Đóng lại là làm tiếp bình luận đang xem.', { v1: b(tr('Nhắn tin từ bình luận:')), v2: b(tr('Mở tin nhắn')) }),
          tr('{{v1}} nút ở đầu khung chat, hoặc menu ⋮ của danh sách, mở một cửa sổ riêng: chọn bài, xem mọi bình luận của bài, trả lời hoặc viết bình luận mới dưới tên Page.', { v1: b(tr('Bài viết của Page:')) }),
          tr('{{v1}} khách nhắn từ một quảng cáo hay một bài viết thì ngay chỗ đó trong hội thoại có thẻ của bài: ảnh, chữ, ngày đăng, số bình luận. Bấm {{v2}} để xem đủ. Tin nhắn riêng gửi từ một bình luận cũng kèm bình luận đó.', { v1: b(tr('Biết khách đến từ bài nào:')), v2: b(tr('Xem cả bài viết')) }),
          tr('{{v1}} khách đến từ quảng cáo Facebook có nhãn {{v2}} ở góc dưới bên trái ảnh đại diện. ID quảng cáo nằm trong khung thông tin bên phải, bấm vào để chép.', { v1: b(tr('Khách từ quảng cáo:')), v2: b('Ad') }),
          tr('{{v1}} khung thông tin bên phải có nút {{v2}} mở trang cá nhân Facebook của khách, cùng những gì Facebook cho Page xem: nơi sống, quê quán, nơi làm việc, giờ địa phương.', { v1: b(tr('Thông tin khách:')), v2: b(tr('Xem trang')) }),
          tr('{{v1}} Page chỉ nhắn được cho khách đã từng nhắn cho Page; khách mới chỉ bình luận thì nhắn riêng được một lần từ bình luận đó. Khách im lặng quá 24 giờ thì Facebook có thể không nhận tin.', { v1: b(tr('Khách phải nhắn trước:')) }),
          tr('{{v1}} sửa hoặc thu hồi tin đã gửi, gửi sticker, gửi chữ kèm ảnh trong một tin (app gửi thành hai tin). Ghim tin và hội thoại chỉ lưu trong Deplao.', { v1: b(tr('Không có:')) }),
          tr('{{v1}} khi Facebook chưa xác nhận, Deplao không tự gửi lại để khách không nhận hai lần. Xem lại hội thoại rồi mới bấm gửi lại.', { v1: b(tr('Tin chưa rõ đã gửi hay chưa:')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Riêng cho Telegram', { 0: <SendIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} Nhóm mới, Kênh mới (công khai hoặc riêng tư), Tham gia nhóm bằng link, Thêm liên hệ Telegram (SĐT hoặc @tên người dùng), Danh bạ (trạng thái, nhắn tin), Cuộc gọi (nhật ký, tab Gọi nhỡ).', { v1: b(tr('Nút "+" cạnh ô tìm kiếm:')) }),
          tr('{{v1}} (trong thông tin hội thoại): mô tả, Riêng tư / Công khai, link mời (tạo link riêng cho từng nơi, xem ai vào bằng link nào), yêu cầu tham gia, quyền của thành viên, chế độ chậm, quản trị viên (chọn từng quyền, chức danh), người bị hạn chế, người bị chặn, chủ đề, cảm xúc, chặn sao chép, tự xoá tin nhắn, nhóm thảo luận (kênh), nhật ký quản trị 48 giờ, chuyển quyền sở hữu. Mục nào hiện ra tuỳ quyền của bạn.', { v1: b(tr('Quản lý nhóm / kênh')) }),
          tr('{{v1}} bấm ⋯ cạnh tên để đặt làm quản trị viên, đặt nhãn, hạn chế (có thể hẹn ngày tự gỡ), xoá khỏi nhóm (vẫn vào lại được bằng link mời), chặn (không vào lại được tới khi bỏ chặn) hoặc xoá mọi tin nhắn của người đó.', { v1: b(tr('Thành viên nhóm Telegram:')) }),
          tr('{{v1}} khi bot là quản trị viên thì đổi được tên, ảnh, mô tả, quyền của thành viên, quản trị viên và link chính. Các cài đặt khác Telegram chỉ cho đổi bằng tài khoản cá nhân.', { v1: b(tr('Nhóm của Telegram Bot:')) }),
          tr('{{v1}} (nút Sticker · GIF trên thanh công cụ) đồng bộ với tài khoản: bộ đã thêm, gần đây, yêu thích, GIF đã lưu; tìm bộ sticker / GIF; bấm sticker trong chat để xem và thêm cả bộ.', { v1: b(tr('Bảng Emoji · Sticker · GIF')) }),
          tr('{{v1}} thẻ link hiện tên trang, tiêu đề, mô tả; link có video (TikTok…) phát ngay trong thẻ — tự phát không tiếng, bật tiếng tại chỗ. Video trong chat từ 10 MB trở xuống tự tải, lớn hơn thì bấm để tải rồi phát.', { v1: b(tr('Xem trước link:')) }),
          tr('Cảm xúc đủ bộ và đồng bộ 2 chiều; nhóm có chủ đề hiện danh sách Chủ đề như Telegram (tin mới nhất, chưa đọc, chủ đề ghim ở đầu); chat với bot: gõ / để xem lệnh của bot.'),
          tr('{{v1}} nút dưới tin của bot bấm được ngay trong chat. Mini App mở trong Deplao, có Thu gọn, Phóng to, Tải lại; trang nào không cho mở trong ứng dụng khác thì có nút Mở trong trình duyệt. Trang web xin đăng nhập bằng tài khoản Telegram thì Deplao hỏi bạn trước.', { v1: b(tr('Bot và Mini App:')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Hạn chế cần lưu ý', { 0: <AlertIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Callout tone="warning" icon={<AlertIcon className="w-4 h-4" />} title={tr('Nghe / gọi thoại, video trong Deplao')}>
          {tr('Zalo đã hỗ trợ gọi và nghe thoại/video 1-1 ngay trong Deplao: bấm nút điện thoại hoặc máy quay ở đầu hội thoại; cuộc gọi đến hiện cửa sổ riêng hoặc ở góc màn hình. Có thể ghi âm cuộc gọi Zalo để nghe lại trong hội thoại (xem Chính sách ghi âm cuộc gọi). Messenger, Facebook Page, WhatsApp và Instagram chưa hỗ trợ gọi trong Deplao. Với Telegram, Deplao chỉ hiện nhật ký cuộc gọi và báo khi có cuộc gọi đến (để từ chối hoặc mở hội thoại) — hãy nghe máy trên điện thoại hoặc Telegram Desktop.')}
        </Callout>
        <BulletList items={[
          tr('Ghim tin Zalo: mỗi hội thoại chỉ đồng bộ tối đa 3 tin ghim lên Zalo.'),
          tr('WhatsApp: sửa tin trong 15 phút, thu hồi trong 48 giờ (hoặc khi bạn là quản trị nhóm). Tin Trạng thái và kênh chỉ để xem, không soạn được.'),
          tr('Instagram: mỗi tin tối đa 1000 ký tự, sửa tối đa 5 lần trong 15 phút. Tin từ người chưa theo dõi vào mục tin nhắn chờ: chọn Chấp nhận, Xóa hoặc Chặn.'),
          tr('Messenger: hội thoại mã hoá đầu cuối chỉ có sẵn tin nhận khi Deplao đang chạy; tin cũ hơn cần mã PIN (xem Riêng cho Messenger).'),
          tr('Zalo: ảnh / video cũ có thể đã hết hạn trên máy chủ Zalo và không xem lại được.'),
          tr('Telegram Bot: không có trạng thái "đã đọc", và Telegram không cho bot tải lại lịch sử chat cũ.'),
          tr('Xóa hội thoại / Xoá lịch sử trò chuyện trong Deplao chỉ xoá trên máy này. Muốn xóa cả trên Zalo, Messenger hoặc Instagram thì tích ô "Xóa cả trên ..." khi xóa hội thoại.'),
        ]} />
      </Card>
    </div>
  );
}
