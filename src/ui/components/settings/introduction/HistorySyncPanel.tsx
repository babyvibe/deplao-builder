import React from 'react';
import { AlertIcon, HistoryIcon, InfoIcon, RefreshIcon, SendIcon, SmartphoneIcon } from '@/components/common/icons';
import { BulletList, Card, Paragraph, SectionTitle, StepList } from './introUi';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/** Bold text inside the HTML string of BulletList / StepList. */
const b = (text: string) => `<strong class="text-foreground">${text}</strong>`;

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
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-semibold text-foreground">{title}</p>
        {children && <div className="text-xs leading-relaxed text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

export function HistorySyncPanel() {
  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>{trx('<0/> Đồng bộ tin nhắn cũ - Khi nào cần?', { 0: <RefreshIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Tin nhắn mới tự về Deplao khi app đang chạy, không cần làm gì thêm. Chỉ khi cần xem lại tin nhắn cũ chưa có trong app (ví dụ tin từ trước khi bạn đăng nhập tài khoản vào Deplao) mới dùng tính năng đồng bộ — mỗi kênh một cách:')}
        </Paragraph>
        <BulletList items={[
          tr('{{v1}} nút {{v2}} mở {{v3}}: lấy lịch sử từ Zalo trên điện thoại.', { v1: b('Zalo:'), v2: b(tr('Tải tin nhắn cũ')), v3: b(tr('Đồng bộ tin nhắn từ điện thoại')) }),
          tr('{{v1}} tin bị lỡ tự tải khi kết nối lại. Tin cũ hơn: cùng nút {{v2}}, chọn khoảng thời gian cần tải.', { v1: b(tr('Facebook, Facebook Page, Telegram cá nhân, Instagram, WhatsApp:')), v2: b(tr('Tải tin nhắn cũ')) }),
          tr('{{v1}} cuộn lên trong hội thoại là tự tải thêm tin cũ (xem cuối trang).', { v1: b(tr('Telegram cá nhân:')) }),
        ]} />
        <Callout tone="info" icon={<InfoIcon className="w-4 h-4" />} title={tr('Tìm nút đồng bộ ở đâu?')}>
          {tr('Một nút đồng hồ "Tải tin nhắn cũ" trên thanh trên cùng cho mọi kênh, hiện khi đang mở tài khoản Zalo, Facebook, Facebook Page, Telegram cá nhân, Instagram hoặc WhatsApp (hoặc khi Gộp trang có tài khoản đó). Nút đỏ: một tài khoản Zalo vừa mất kết nối từ 2 phút, có thể đã lỡ tin; trên máy Boss, ngay dưới nút có thẻ nhắc để bấm Đồng bộ ngay hoặc Để sau. Đồng bộ chạy trên máy đang đăng nhập tài khoản, máy nhân viên không có nút này.')}
        </Callout>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Zalo - Đồng bộ tin nhắn từ điện thoại', { 0: <SmartphoneIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Lấy tin nhắn trên Zalo điện thoại trong khoảng thời gian bạn chọn và ghép vào đúng các hội thoại trên Deplao. Đây là cách lấy tin nhắn Zalo cũ về app.')}
        </Paragraph>
        <StepList steps={[
          {
            title: tr('Mở popup đồng bộ'),
            desc: tr('Mở tài khoản cần tải, bấm nút đồng hồ {{v1}} trên thanh trên cùng. Có nhiều tài khoản thì đổi ở ô {{v2}} trong hộp thoại.', { v1: b(tr('Tải tin nhắn cũ')), v2: b(tr('Tài khoản')) }),
          },
          {
            title: tr('Chọn khoảng thời gian'),
            desc: tr('{{v1}} (mặc định) · {{v2}} (từ ngày → đến ngày) · {{v3}} — toàn bộ lịch sử trên điện thoại, có thể mất nhiều thời gian với tài khoản nhiều tin nhắn.', { v1: b(tr('1 tuần gần nhất')), v2: b(tr('Chọn ngày')), v3: b(tr('Toàn bộ')) }),
          },
          {
            title: tr('Chọn cách đồng bộ'),
            desc: tr('{{v1}} (mặc định): như Zalo Web, điện thoại gửi tin của từng hội thoại trong khoảng đã chọn. {{v2}}: điện thoại tạo bản sao lưu rồi gửi sang. Khi Zalo thay đổi làm cách mới không chạy, Deplao tự chuyển sang cách cũ và báo trong hộp thoại.', { v1: b(tr('Cách mới')), v2: b(tr('Cách cũ')) }),
          },
          {
            title: tr('Bấm "Bắt đầu đồng bộ" rồi xác nhận trên điện thoại'),
            desc: tr('Mở Zalo trên điện thoại, chọn {{v1}} ở yêu cầu đồng bộ tin nhắn (thiết bị "Chrome - Windows", với Cách cũ là "Web"). Nên xác nhận ngay: quá khoảng 3 phút yêu cầu hết hạn, phải bấm đồng bộ lại.', { v1: b(tr('Đồng ý')) }),
          },
          {
            title: tr('Giữ Zalo mở trên điện thoại tới khi xong'),
            desc: tr('Popup hiện từng bước: Xác nhận trên điện thoại → Điện thoại chuẩn bị dữ liệu → Tải dữ liệu về máy → Giải mã → Ghép tin nhắn vào hội thoại. Bấm {{v1}} để chạy nền, {{v2}} để dừng.', { v1: b(tr('Ẩn')), v2: b(tr('Huỷ đồng bộ')) }),
          },
        ]} />
        <BulletList items={[
          tr('{{v1}} báo số Tin nhắn mới và số Hội thoại đã ghép. Tin đã có hoặc loại tin không hỗ trợ được bỏ qua; tin ngoài khoảng thời gian không được tải.', { v1: b(tr('Kết quả:')) }),
          tr('Tin được ghép vào đúng hội thoại sẵn có; hội thoại chỉ có trên điện thoại được tạo mới kèm tên và ảnh đại diện. Hội thoại không còn truy cập được (đã xoá, đã rời nhóm) thì không nhập được.'),
          tr('Gồm tin chữ, ảnh, video, file, sticker, tin thoại, danh thiếp, vị trí, bản tin của tài khoản OA…'),
          tr('Ảnh / video cũ có thể đã hết hạn trên máy chủ Zalo: tin vẫn được nhập nhưng hiện "Ảnh đã hết hạn" / "Video đã hết hạn" (có nút Thử tải lại).'),
          tr('Đồng bộ lại bao nhiêu lần cũng được — tin đã có sẽ được bỏ qua, nên chọn khoảng thời gian chồng lên lần trước cũng không sao.'),
        ]} />
        <Callout tone="warning" icon={<AlertIcon className="w-4 h-4" />} title={tr('Điều kiện để đồng bộ được')}>
          <BulletList items={[
            tr('Tài khoản Zalo đang online trên Deplao.'),
            tr('Điện thoại có Zalo của chính tài khoản đó, có mạng và mở Zalo trong suốt quá trình. Điện thoại tạm dừng thì app báo, mở lại Zalo để tiếp tục. Chờ quá lâu thì phiên tự dừng: Cách mới sau 1 đến 3 phút, Cách cũ sau khoảng 30 phút.'),
            tr('Mỗi tài khoản chạy một phiên đồng bộ một lúc. Nếu Zalo trên điện thoại đang khôi phục dữ liệu, hãy thử lại sau.'),
          ]} />
        </Callout>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Facebook, Facebook Page, Telegram, Instagram, WhatsApp - Tin bị lỡ và tin nhắn cũ', { 0: <HistoryIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Tin đến lúc Deplao tắt, máy ngủ hoặc mất mạng tự tải khi kết nối lại, không cần bấm gì: Facebook tối đa 7 ngày, Telegram, Instagram và Facebook Page tải tiếp từ chỗ dừng, WhatsApp do máy chủ gửi lại.')}
        </Paragraph>
        <Paragraph>
          {tr('Cần tin cũ hơn thì dùng "Tải tin nhắn cũ": tải mọi hội thoại có hoạt động trong khoảng thời gian bạn chọn, từng trang tới hết khoảng, chạy nền và huỷ được.')}
        </Paragraph>
        <Callout tone="warning" icon={<AlertIcon className="w-4 h-4" />} title={tr('Không cần tin nhắn cũ thì đừng tải')}>
          {trx('Tin mới và tin bị lỡ vẫn tự về, không cần tải. Tải lịch sử gửi nhiều yêu cầu tới Facebook: Deplao đã giãn nhịp như người dùng thật (nghỉ ngẫu nhiên giữa các trang, nghỉ dài sau 30-50 trang, tối đa khoảng 240 trang / giờ, tự dừng khi Facebook có dấu hiệu hạn chế) nhưng <0>vẫn có thể bị checkpoint</0> (Facebook đòi xác minh hoặc tạm khoá tài khoản). Chọn khoảng thời gian ngắn nhất đủ dùng.', { 0: <strong className="text-foreground" /> })}
        </Callout>
        <StepList steps={[
          {
            title: tr('Mở hộp thoại tải'),
            desc: tr('Mở tài khoản cần tải, bấm nút đồng hồ {{v1}} trên thanh trên cùng. Có nhiều tài khoản thì đổi ở ô {{v2}} trong hộp thoại.', { v1: b(tr('Tải tin nhắn cũ')), v2: b(tr('Tài khoản')) }),
          },
          {
            title: tr('Chọn khoảng thời gian'),
            desc: tr('{{v1}} (mặc định) · {{v2}} · {{v3}}. "Toàn bộ" lâu nhất, gửi nhiều yêu cầu nhất và rủi ro checkpoint cao nhất — chỉ chọn khi thật sự cần.', { v1: b(tr('1 tuần gần nhất')), v2: b(tr('Chọn ngày')), v3: b(tr('Toàn bộ')) }),
          },
          {
            title: tr('Bắt đầu tải'),
            desc: tr('Facebook, Facebook Page và Instagram: đọc cảnh báo, tích {{v1}} (lượt tải nào cũng phải tích lại). Bấm {{v2}}.', { v1: b(tr('Tôi hiểu rủi ro và vẫn muốn tải')), v2: b(tr('Bắt đầu đồng bộ')) }),
          },
          {
            title: tr('Theo dõi hoặc để chạy nền'),
            desc: tr('Popup hiện hội thoại đang tải, lý do và thời gian đang nghỉ (đếm ngược), số Tin mới / Hội thoại. Bấm {{v1}} để chạy nền, {{v2}} để dừng — tin đã tải vẫn được giữ.', { v1: b(tr('Ẩn')), v2: b(tr('Huỷ đồng bộ')) }),
          },
        ]} />
        <BulletList items={[
          tr('Tải nhiều có thể mất vài giờ. Tin đã có được bỏ qua; tin mẫu của Trang trước đây hiện rỗng được sửa lại.'),
          tr('Nút này bỏ qua hội thoại mã hoá đầu cuối. Với hội thoại đó: cuộn lên đầu khung chat, bấm "Mở khoá bằng mã PIN", nhập mã PIN bạn đặt cho tin nhắn mã hoá trên Messenger, rồi mở lại hội thoại và cuộn lên để tải tin cũ.'),
          tr('Khi Facebook có dấu hiệu hạn chế, yêu cầu xác minh hoặc phiên hết hạn, đồng bộ tự dừng để bảo vệ tài khoản và tạm ngưng tải lịch sử khoảng 30 phút.'),
          tr('Tài khoản Facebook phải đang kết nối. Nếu báo có hội thoại Facebook chưa trả lời, bấm Đồng bộ lại để thử tiếp.'),
          tr('Cuộn lên đầu một hội thoại Facebook cũng tải thêm tin cũ — dùng chung nhịp tải an toàn ở trên.'),
          tr('Đang tự tải tin bị lỡ thì hộp thoại "Tải tin nhắn cũ" hiện tiến độ và nút Dừng. Tự tải bỏ qua hội thoại mã hoá đầu cuối.'),
        ]} />
        <BulletList items={[
          tr('{{v1}} mọi hội thoại có tin trong khoảng, cả mục Lưu trữ, tối đa 5.000 tin mỗi hội thoại. Ảnh, video tải khi bạn mở tới. Telegram bắt chờ quá lâu thì tải dừng và báo thời gian chờ.', { v1: b(tr('Telegram cá nhân:')) }),
          tr('{{v1}} thêm Page xong là danh sách toàn bộ hội thoại tự về. Mở hội thoại nào thì tin của hội thoại đó về ngay, 300 hội thoại gần nhất được tải dần ở chế độ nền. Chỉ dùng nút này khi cần có sẵn mọi tin trong một khoảng thời gian.', { v1: b('Facebook Page:') }),
          tr('{{v1}} 300 hội thoại bình luận mới nhất tải dần ở chế độ nền, bình luận cũ hơn tải khi bạn mở bài đó trong Bài viết của Page. Nút này chỉ tải tin nhắn, không tải bình luận.', { v1: b(tr('Bình luận của Facebook Page:')) }),
          tr('{{v1}} gồm cả tin nhắn chờ, giãn nhịp như Facebook (cũng phải tích "Tôi hiểu rủi ro") và tự dừng khi Instagram đòi xác minh hoặc phiên hết hạn.', { v1: b('Instagram:') }),
          tr('{{v1}} tin cũ do điện thoại gửi, mỗi lần 50 tin, tối đa 5.000 tin mỗi hội thoại. Điện thoại phải bật và có mạng suốt lúc tải; điện thoại không trả lời thì tải dừng và báo.', { v1: b('WhatsApp:') }),
        ]} />
      </Card>

      <Card>
        <SectionTitle><SendIcon className="w-4 h-4 inline" /> Telegram</SectionTitle>
        <BulletList items={[
          tr('{{v1}} cuộn lên đầu hội thoại là tự tải thêm tin cũ từ Telegram. Muốn lấy nhanh nhiều tin, bấm biểu tượng tải xuống {{v2}} ở đầu khung chat và nhập số tin (tối đa 5.000).', { v1: b(tr('Tài khoản Telegram cá nhân:')), v2: b(tr('Tải tin nhắn từ Telegram')) }),
          tr('{{v1}} Telegram không cho bot tải lại lịch sử chat tuỳ ý — bot chỉ nhận các tin còn trong hàng đợi.', { v1: b('Telegram Bot:') }),
        ]} />
      </Card>
    </div>
  );
}
