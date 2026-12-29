import React from 'react';
import { AlertIcon, GlobeIcon, InboxIcon, KeyIcon, RefreshIcon, SparklesIcon, UserPlusIcon } from '@/components/common/icons';
import { BulletList, Card, Paragraph, SectionTitle, StepList } from './introUi';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/** One-line highlight box (colored by token, no hard-coded colors). */
function Highlight({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 bg-primary/10 border border-primary/30 rounded-lg px-3 py-2">
      <SparklesIcon className="text-primary w-4 h-4 flex-shrink-0 mt-0.5" />
      <p className="text-foreground text-xs font-medium leading-relaxed">{children}</p>
    </div>
  );
}

/** Login guide block for one channel. */
function ChannelLogin({ title, note, items }: { title: string; note: string; items: string[] }) {
  return (
    <div className="bg-muted rounded-lg p-3 space-y-2">
      <p className="text-foreground text-xs font-semibold">
        {title} <span className="text-muted-foreground font-normal">· {note}</span>
      </p>
      <BulletList items={items} />
    </div>
  );
}

export function MultiAccountPanel() {
  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>{trx('<0/> Thêm tài khoản Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram', { 0: <UserPlusIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {trx('Deplao cho phép đăng nhập <0>không giới hạn tài khoản</0> Zalo (cá nhân / Business), Facebook Messenger, Facebook Page, WhatsApp, Instagram, Telegram (tài khoản cá nhân) và Telegram Bot trong một giao diện. Mỗi tài khoản có phiên đăng nhập riêng (Zalo, Facebook, WhatsApp, Instagram gắn được proxy riêng) và hoạt động độc lập với nhau.', { 0: <strong className="text-foreground font-semibold" /> })}
        </Paragraph>
        <StepList steps={[
          { title: tr('Mở hộp "Thêm tài khoản"'), desc: tr('Bấm <strong class="text-foreground">Thêm tài khoản</strong> trên Dashboard, hoặc nút <strong class="text-foreground">+</strong> (viền nét đứt) dưới danh sách avatar ở thanh bên trái.') },
          { title: tr('Chọn kênh'), desc: tr('<strong class="text-foreground">Zalo cá nhân</strong> (QR Code hoặc Cookie) · <strong class="text-foreground">Facebook Messenger</strong> (đăng nhập tài khoản) · <strong class="text-foreground">Facebook Page</strong> (chọn từ tài khoản Messenger quản trị Page) · <strong class="text-foreground">WhatsApp</strong> (quét QR hoặc mã ghép nối) · <strong class="text-foreground">Instagram</strong> (tài khoản và mật khẩu) · <strong class="text-foreground">Telegram</strong> (số điện thoại) · <strong class="text-foreground">Telegram Bot</strong> (Bot Token).') },
          { title: tr('Chọn proxy (Zalo, Facebook, WhatsApp, Instagram)'), desc: tr('Ở bước <em>Chọn Proxy (tuỳ chọn)</em>: chọn proxy đã lưu rồi bấm <em>Test ngay</em>, hoặc chọn <em>Không dùng proxy</em> để kết nối trực tiếp. Bỏ qua cũng được: thêm hoặc đổi proxy sau ở Cài đặt → Tài khoản. Telegram không có bước này, Facebook Page dùng proxy của tài khoản Messenger đi cùng.') },
          { title: tr('Đăng nhập'), desc: tr('Làm theo hướng dẫn từng kênh ở mục bên dưới. Xong, tài khoản hiện trên Dashboard và thanh bên trái, tin nhắn mới bắt đầu về.') },
          { title: tr('Dùng tiếp những lần sau'), desc: tr('Phiên đăng nhập được lưu trên máy: mở app là tự kết nối lại, không phải đăng nhập lại (trừ khi phiên hết hạn). Khi mất mạng, app tự thử kết nối lại.') },
          { title: tr('Chuyển tài khoản'), desc: tr('Bấm avatar ở thanh bên trái, hoặc giữ <strong class="text-foreground">Ctrl</strong> và nhấn <strong class="text-foreground">Tab</strong> để chọn rồi thả Ctrl (Shift+Tab: đi ngược, Esc: huỷ). Ở màn Chat, nút <strong class="text-foreground">»</strong> trên cùng danh sách tài khoản mở rộng danh sách kèm ô tìm kiếm.') },
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Cách đăng nhập từng kênh', { 0: <KeyIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <div className="space-y-2">
          <ChannelLogin title="Zalo" note={tr('tài khoản cá nhân, kể cả Zalo Business')} items={[
            tr('<strong class="text-foreground">Quét mã QR</strong> (khuyên dùng): mở Zalo trên điện thoại → quét mã → xác nhận đăng nhập trên điện thoại. Mã hết hạn sau 1 phút, bấm <em>Làm mới QR</em> để lấy mã mới.'),
            tr('<strong class="text-foreground">Cookies / IMEI</strong> (nâng cao): dán khối Auth JSON (gồm imei, cookies, userAgent) lấy từ công cụ trích xuất cookie trên trình duyệt.'),
            tr('Không cần và không lưu mật khẩu Zalo.'),
          ]} />
          <ChannelLogin title="Facebook Messenger" note={tr('tài khoản cá nhân')} items={[
            tr('<strong class="text-foreground">Đăng nhập tài khoản</strong>: nhập email / tên người dùng và mật khẩu Facebook, rồi làm bước xác minh nếu Facebook yêu cầu - mã 6 số từ ứng dụng xác thực, mã SMS / WhatsApp / email, mã dự phòng, captcha, thử thách trong <em>cửa sổ xác minh</em>, hoặc đồng ý trên thiết bị khác (app tự đi tiếp khi bạn đồng ý). Muốn đổi cách xác minh: <em>Thử cách xác minh khác</em>.'),
            tr('App chưa hỗ trợ xác minh bằng tài khoản Google: hãy thêm ứng dụng xác thực hoặc SMS làm xác thực hai lớp cho Facebook.'),
            tr('Mật khẩu chỉ dùng lúc đăng nhập, app không lưu lại. App tự quản lý phiên đăng nhập, bạn không phải tự thay cookie.'),
          ]} />
          <ChannelLogin title="Facebook Page" note={tr('hộp thư của fanpage')} items={[
            tr('Không có bước đăng nhập riêng: Deplao mở hộp thư của Page bằng <strong class="text-foreground">tài khoản Messenger đang quản trị Page</strong> đó. Chưa có thì bấm <em>Đăng nhập Messenger</em>, xong app quay lại đúng bước này.'),
            tr('Chọn tài khoản Messenger, tích một hay nhiều Page trong danh sách rồi bấm <em>Thêm Page</em>. Không thấy Page thì bấm <em>Không thấy Page cần thêm?</em> và dán link hộp thư của Page.'),
            tr('Lần đầu app tải danh sách toàn bộ hội thoại. Tin nhắn về khi bạn mở hội thoại, phần còn lại tải dần ở chế độ nền.'),
            tr('Bình luận dưới bài viết của Page cũng về Deplao. Không cần thì tắt riêng cho từng Page: Cài đặt → Tài khoản, chọn Page rồi tắt <em>Nhận bình luận</em>.'),
            tr('Đây không phải cách kết nối chính thức của Meta: tài khoản quản trị Page có thể bị Facebook bắt xác minh hoặc khoá. Nên gửi tin vừa phải và để Page có thêm một quản trị viên khác.'),
          ]} />
          <ChannelLogin title="WhatsApp" note={tr('tài khoản cá nhân')} items={[
            tr('<strong class="text-foreground">Quét mã QR</strong>: mở WhatsApp trên điện thoại → Thiết bị đã liên kết → Liên kết thiết bị → quét mã trên màn hình. Mã tự đổi sau ít giây, cứ để màn hình mở.'),
            tr('<strong class="text-foreground">Mã ghép nối</strong>: chọn tab <em>Mã ghép nối</em>, nhập số điện thoại (có mã quốc gia) rồi nhập mã 8 ký tự vào WhatsApp trên điện thoại. Dùng khi không quét được QR.'),
            tr('Trong phần <em>Nâng cao</em> chọn tải <em>Gần đây</em> (nhanh) hoặc <em>Toàn bộ</em> lịch sử mà điện thoại gửi sang.'),
            tr('Không dùng mật khẩu. Điện thoại vẫn dùng bình thường, Deplao chỉ là một thiết bị liên kết thêm. Nếu điện thoại gỡ liên kết, bấm <em>Đăng nhập lại</em> và quét lại.'),
          ]} />
          <ChannelLogin title="Instagram" note={tr('tài khoản cá nhân')} items={[
            tr('Nhập tên người dùng (hoặc email) và mật khẩu Instagram, rồi làm bước xác minh nếu Instagram yêu cầu: mã 6 số từ ứng dụng xác thực hoặc SMS, hoặc xác nhận trong <em>cửa sổ xác minh</em>.'),
            tr('Instagram báo cần xác minh: mở app Instagram trên điện thoại, xác nhận đây là bạn rồi thử lại.'),
            tr('Mật khẩu chỉ dùng lúc đăng nhập, app không lưu lại.'),
          ]} />
          <ChannelLogin title="Telegram" note={tr('tài khoản cá nhân')} items={[
            tr('Chọn mã quốc gia (mặc định +84), nhập số điện thoại → <em>Gửi mã OTP</em>.'),
            tr('Nhập mã 5 hoặc 6 chữ số được gửi vào ứng dụng Telegram của bạn → <em>Xác nhận</em>.'),
            tr('Tài khoản có bật xác thực 2 lớp: nhập thêm mật khẩu cloud (cloud password) của Telegram.'),
          ]} />
          <ChannelLogin title="Telegram Bot" note={tr('kết nối bằng Bot Token')} items={[
            tr('Trong Telegram, mở <strong class="text-foreground">@BotFather</strong> → gửi lệnh <strong class="text-foreground">/newbot</strong> → làm theo hướng dẫn và copy Bot Token.'),
            tr('Dán token → <em>Kiểm tra Token</em> → <em>Kết nối Bot</em>.'),
            tr('Deplao đọc luôn menu đang có của bot. Đặt các mục như Bảng giá, Đặt hàng và câu trả lời ở Cài đặt → Tài khoản → chọn bot → <em>Menu của bot</em>, hoặc nút + cạnh ô tìm hội thoại.'),
            tr('Bot chỉ thấy tin nhắn từ lúc khách bấm "Start", không có lịch sử cũ. Dùng bot trong nhóm: tắt Privacy Mode ở BotFather để bot thấy hết tin nhắn.'),
          ]} />
        </div>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Proxy riêng cho từng tài khoản', { 0: <GlobeIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Highlight>{tr('Mỗi tài khoản Zalo, Facebook, Facebook Page, WhatsApp, Instagram gắn được một proxy riêng - tách IP giữa các tài khoản.')}</Highlight>
        <Paragraph>
          {tr('Dùng khi cần tách IP cho từng tài khoản, dùng proxy của công ty, hoặc đăng nhập tài khoản từ vùng địa lý khác.')}
        </Paragraph>
        <BulletList items={[
          tr('<strong class="text-foreground">Tạo proxy:</strong> Cài đặt → Proxy → <em>Thêm proxy</em> → nhập Tên proxy, Giao thức (HTTP · HTTPS · SOCKS4 · SOCKS5), Host / IP, Port, Username / Password nếu có → <em>Lưu proxy</em>. Bấm <em>Thử kết nối</em> để kiểm tra.'),
          tr('<strong class="text-foreground">Gán khi đăng nhập:</strong> ở bước <em>Chọn Proxy (tuỳ chọn)</em>, chọn proxy → <em>Test ngay</em> → <em>Tiếp tục với proxy</em>. Proxy lỗi thì đăng nhập sẽ thất bại - sửa proxy hoặc tiếp tục không dùng proxy.'),
          tr('<strong class="text-foreground">Thêm, đổi, bỏ proxy về sau:</strong> Cài đặt → Tài khoản → chọn tài khoản → mục <em>Proxy</em> → chọn proxy (hoặc <em>Không dùng proxy</em>) → <em>Áp dụng</em>. Hoặc Cài đặt → Proxy → dòng <em>Tài khoản</em> dưới mỗi proxy → tick tài khoản. Deplao thử proxy trước, rồi tài khoản tự kết nối lại qua proxy mới, không cần đăng nhập lại. Proxy không phản hồi thì giữ nguyên như cũ.'),
          tr('<strong class="text-foreground">Theo dõi:</strong> Cài đặt → Proxy ghi tài khoản đang dùng dưới mỗi proxy. Sửa thông tin proxy thì các tài khoản đó kết nối lại ngay với thông tin mới; xoá proxy thì các tài khoản đó kết nối lại không qua proxy.'),
          tr('Telegram hiện chưa có bước chọn proxy.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Chế độ Gộp tài khoản (Gộp trang)', { 0: <InboxIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Highlight>{tr('Xem và trả lời tin nhắn của nhiều tài khoản Zalo, Facebook, Facebook Page, WhatsApp, Instagram, Telegram trong một danh sách hội thoại - không phải chuyển qua lại.')}</Highlight>
        <BulletList items={[
          tr('<strong class="text-foreground">Bật:</strong> Dashboard → <em>Gộp tài khoản</em> (hiện khi có từ 2 tài khoản) → chọn tài khoản (mặc định chọn tất cả, tối thiểu 2) → <em>Vào chế độ gộp</em>. App mở màn Chat với danh sách hội thoại chung, mới nhất ở trên.'),
          tr('<strong class="text-foreground">Lọc theo tài khoản:</strong> thanh bên trái hiện biểu tượng "tất cả tài khoản" và avatar từng tài khoản đã gộp (kèm số hội thoại chưa đọc) - bấm một avatar để chỉ xem hội thoại của tài khoản đó, bấm lại để bỏ lọc.'),
          tr('<strong class="text-foreground">Trả lời đúng tài khoản:</strong> mỗi hội thoại có avatar nhỏ của tài khoản sở hữu và biểu tượng kênh; bấm vào hội thoại là app tự chuyển sang đúng tài khoản đó.'),
          tr('<strong class="text-foreground">Bộ lọc dùng chung:</strong> Tất cả · Chưa đọc · Nhãn và menu ⋮ (Khác (lưu trữ), Chưa trả lời, Theo khoảng ngày, Tin đánh dấu, lọc theo Kênh) áp dụng cho mọi tài khoản đã gộp; nhãn trùng tên giữa các tài khoản được gộp thành một.'),
          tr('<strong class="text-foreground">Tìm kiếm:</strong> tìm theo tên / biệt danh trên toàn bộ hội thoại đã gộp; khi nhập số điện thoại, app hỏi chọn tài khoản để tra cứu.'),
          tr('<strong class="text-foreground">Thoát:</strong> bấm <em>Đang Gộp tài khoản</em> trên Dashboard, hoặc nút × cạnh biểu tượng "tất cả tài khoản" ở thanh bên trái.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Mất kết nối, hết phiên: đăng nhập lại', { 0: <RefreshIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('<strong class="text-foreground">Dấu hiệu:</strong> thẻ tài khoản trên Dashboard viền đỏ kèm biểu tượng cảnh báo; avatar ở thanh bên trái chuyển xám (chưa kết nối) hoặc có dấu <strong class="text-foreground">!</strong> đỏ. Facebook hết phiên còn hiện thông báo "đã hết phiên đăng nhập".'),
          tr('<strong class="text-foreground">Thử trước:</strong> bấm <em>Kết nối lại</em> trên thẻ để kết nối lại bằng phiên đang lưu.'),
          tr('<strong class="text-foreground">Zalo:</strong> nếu vẫn lỗi, bấm <em>Quét QR mới</em> (mở hộp Thêm tài khoản) → chọn Zalo và quét bằng đúng tài khoản Zalo đó.'),
          tr('<strong class="text-foreground">Facebook, Instagram, Telegram:</strong> bấm <em>Đăng nhập lại</em> → mở thẳng bước đăng nhập của kênh đó; Facebook chọn sẵn proxy đang dùng.'),
          tr('<strong class="text-foreground">Facebook Page:</strong> đăng nhập lại tài khoản Messenger quản trị Page, các Page mở bằng tài khoản đó tự kết nối lại.'),
          tr('<strong class="text-foreground">WhatsApp:</strong> bấm <em>Đăng nhập lại</em> rồi quét QR hoặc nhập mã ghép nối bằng đúng số điện thoại cũ.'),
          tr('Đăng nhập lại bằng <strong class="text-foreground">đúng tài khoản cũ</strong> thì hội thoại, tin nhắn và dữ liệu CRM được giữ nguyên - không cần xoá tài khoản rồi thêm lại.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Lưu ý quan trọng', { 0: <AlertIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('Zalo: dùng tài khoản cá nhân (kể cả Zalo Business) đang hoạt động bình thường; tài khoản bị Zalo khoá hoặc hạn chế tính năng có thể không đăng nhập hoặc không gửi tin được.'),
          tr('Deplao đăng nhập Zalo theo kiểu Zalo Web: Zalo trên điện thoại và Zalo PC vẫn dùng song song bình thường, nhưng sau khi đăng nhập vào Deplao thì không đăng nhập thêm Zalo Web (chat.zalo.me) cho cùng tài khoản được.'),
          tr('App không lưu mật khẩu Zalo, Facebook, Instagram, Telegram - chỉ giữ phiên đăng nhập trên máy này.'),
          tr('Gửi hàng loạt (chiến dịch, workflow) càng nhiều thao tác, nội dung càng dài và delay càng ngắn thì càng dễ bị đánh dấu spam - hãy giãn cách và tuân thủ quy định của từng nền tảng.'),
          tr('WhatsApp, Instagram: dùng như một người thật, đừng gửi dồn dập. Nếu bị khoá tạm hoặc yêu cầu xác minh, app báo ngay và chiến dịch tự dừng.'),
          tr('Facebook: đồng bộ lịch sử tin nhắn gửi nhiều yêu cầu, vẫn có rủi ro bị checkpoint (Facebook yêu cầu xác minh hoặc tạm khoá) - chỉ tải khoảng thời gian cần thiết.'),
          tr('Gộp tài khoản: tài khoản chưa kết nối vẫn nằm trong danh sách gộp (avatar xám) nhưng không nhận tin mới cho tới khi kết nối lại.'),
          tr('Chuyển sang máy mới: nếu máy cũ đã bật Đồng bộ dữ liệu (Cài đặt → Internet &amp; Cloud), ở máy mới bấm <em>Khôi phục dữ liệu từ đám mây</em> trong hộp Thêm tài khoản để lấy lại dữ liệu từ bản sao trên Cloudflare R2 hoặc Google Drive, rồi đăng nhập lại các kênh được yêu cầu.'),
        ]} />
      </Card>
    </div>
  );
}
