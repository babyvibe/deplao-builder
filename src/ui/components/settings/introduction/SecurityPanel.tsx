import React from 'react';
import { AlertIcon, CheckCircleIcon, CloudIcon, HardDriveIcon, KeyIcon, LockIcon, ShieldIcon } from '@/components/common/icons';
import { BulletList, Card, Paragraph, SectionTitle, StepList } from './introUi';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/** Warning box (colored by the warning token, correct in both Light and Dark themes). */
function WarningBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 bg-warning/10 border border-warning/30 rounded-lg px-3 py-3">
      <AlertIcon className="w-5 h-5 text-warning flex-shrink-0" />
      <div className="space-y-1.5">
        <p className="text-warning text-xs font-semibold">{title}</p>
        <p className="text-muted-foreground text-xs leading-relaxed">{children}</p>
      </div>
    </div>
  );
}

const CODE_CLASS = 'font-mono text-11 text-foreground bg-muted px-1.5 py-0.5 rounded';

export function SecurityPanel() {
  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>{trx('<0/> Dữ liệu & phiên đăng nhập', { 0: <LockIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Deplao chạy và lưu dữ liệu ngay trên máy tính của bạn. Đám mây, Public API, Kết nối AI Agent (MCP) hay kết nối nhân viên đều là tuỳ chọn, chỉ hoạt động khi bạn tự bật.')}
        </Paragraph>
        <BulletList items={[
          tr('<strong class="text-foreground">Lưu trên máy:</strong> tin nhắn, danh bạ, CRM, cài đặt và ảnh / video / file đều nằm trong thư mục dữ liệu trên máy (xem đường dẫn ở Cài đặt → Lưu trữ).'),
          tr('<strong class="text-foreground">Không qua máy chủ của Deplao:</strong> app kết nối thẳng từ máy bạn tới Zalo, Facebook, Telegram, WhatsApp, Instagram (qua proxy nếu bạn gán); nội dung tin nhắn, danh bạ không được gửi về máy chủ của Deplao.'),
          tr('<strong class="text-foreground">Không lưu mật khẩu tài khoản:</strong> Zalo đăng nhập bằng QR / cookie, WhatsApp bằng QR / mã ghép nối; mật khẩu Facebook, Instagram, Telegram chỉ dùng lúc đăng nhập; Facebook Page dùng chung phiên của tài khoản Messenger quản trị. App chỉ giữ phiên đăng nhập (cookie, token) trên máy này, mã hoá bằng cơ chế bảo mật của hệ điều hành (phiên Zalo, Telegram, WhatsApp, Instagram, token bot, cookie Facebook); chép thư mục dữ liệu sang máy hoặc tài khoản Windows khác thì phải đăng nhập lại.'),
          tr('<strong class="text-foreground">Số liệu sử dụng:</strong> mỗi ngày một lần, app gửi về deplaoapp.com một mã cố định cho mỗi tài khoản đang dùng, tên kênh, phiên bản app, một mã máy ngẫu nhiên và thời điểm gửi, để đếm số tài khoản theo từng kênh. Mã được tính ngay trên máy, không phải UID, Page ID hay số điện thoại.'),
          tr('<strong class="text-foreground">Quét thành viên nhóm ẩn (Zalo), cần bạn đồng ý:</strong> phần này chạy trên máy chủ Deplao nên phải gửi phiên đăng nhập Zalo (cookie + IMEI) lên deplaoapp.com. Mặc định tắt; app hỏi trước khi gửi, bật / tắt ở CRM → Nhóm → Quét thành viên. Máy chủ không lưu cookie.'),
          tr('<strong class="text-foreground">Máy nhân viên không giữ dữ liệu gốc:</strong> dữ liệu được lấy từ máy Boss qua kết nối; máy nhân viên chỉ có bộ nhớ đệm ảnh / video / file (tự xoá file cũ nhất khi vượt 2 GB).'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Khoá màn hình ứng dụng', { 0: <ShieldIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>{tr('Đặt mật khẩu để người khác không mở được Deplao trên máy của bạn.')}</Paragraph>
        <StepList steps={[
          { title: tr('Bật khoá'), desc: tr('Cài đặt → <strong class="text-foreground">Bảo mật</strong> → đặt mật khẩu (tối thiểu 4 ký tự), nhập lại → <em>Bật khoá màn hình</em>. Từ đó app hỏi mật khẩu mỗi khi mở.') },
          { title: tr('Lưu mã khôi phục'), desc: tr('App hiện một mã khôi phục: cất ở nơi an toàn, tích <em>Tôi đã lưu mã khôi phục</em> rồi bấm <em>Hoàn tất</em>. Xem lại ở cùng trang này, mục <em>Mã khôi phục</em> → <em>Xem mã khôi phục</em> (cần nhập mật khẩu).') },
          { title: tr('Khoá nhanh'), desc: tr('Bấm biểu tượng ổ khoá trên thanh trên cùng hoặc nhấn <strong class="text-foreground">Ctrl+Shift+L</strong>.') },
          { title: tr('Quên mật khẩu'), desc: tr('Ở màn hình khoá bấm <em>Quên mật khẩu?</em> → nhập mã khôi phục (ô <em>Recovery Key</em>) → đặt mật khẩu mới.') },
          { title: tr('Đổi hoặc tắt'), desc: tr('Cùng trang Bảo mật: mục <em>Đổi mật khẩu</em> và mục <em>Tắt khoá màn hình</em>, cả hai đều hỏi mật khẩu hiện tại.') },
        ]} />
        <WarningBox title={tr('Khoá màn hình không mã hoá ổ đĩa')}>
          {tr('Khoá màn hình chỉ chặn người khác mở giao diện Deplao; file dữ liệu trên ổ đĩa không được mã hoá bằng mật khẩu này. Hãy đặt thêm mật khẩu đăng nhập Windows / macOS cho máy.')}
        </WarningBox>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Nhân viên, Public API & ứng dụng: chỉ truy cập phần được cấp', { 0: <KeyIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('<strong class="text-foreground">Nhân viên</strong> chỉ thấy và thao tác trên các tài khoản được giao, trong phạm vi quyền từng module (Cài đặt → Nhân viên).'),
          tr('<strong class="text-foreground">Thu hồi ngay:</strong> khoá, xoá hoặc đổi mật khẩu một nhân viên là phiên đăng nhập của người đó hết hiệu lực. Nghi lộ tài khoản: bấm <em>Đăng xuất tất cả nhân viên</em> (Cài đặt → Nhân viên) - mọi máy nhân viên phải đăng nhập lại.'),
          tr('<strong class="text-foreground">Public API tắt sẵn:</strong> chỉ hoạt động khi bạn bật server ở Công cụ → Ứng dụng, API &amp; Webhook → API và tự tạo API key. Mỗi key giới hạn theo quyền, tài khoản được dùng, IP được phép và hạn dùng; key chỉ hiện một lần lúc tạo, có nút <em>Thu hồi tất cả API key</em>.'),
          tr('<strong class="text-foreground">Quyền "admin"</strong> của API key bao gồm mọi quyền khác (kể cả quản lý nhân viên và cài đặt) - chỉ cấp cho hệ thống bạn hoàn toàn tin tưởng.'),
          tr('<strong class="text-foreground">Ứng dụng (plugin):</strong> bạn duyệt danh sách quyền trước khi cài; ứng dụng chỉ gọi được những thao tác đã duyệt, trên các tài khoản được cấp.'),
          tr('<strong class="text-foreground">Kết nối AI Agent (MCP) tắt sẵn:</strong> bật ở Công cụ → Kết nối AI Agent (MCP). Mỗi AI agent một token riêng, chỉ thấy tài khoản và nhóm công cụ bạn chọn; bạn chọn AI gửi tin luôn hay chờ bạn duyệt từng tin. Tin nhắn agent đọc được sẽ đi tới nhà cung cấp AI bạn chọn; hội thoại Zalo ẩn bằng mã PIN thì AI không thấy và không mở được.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Đám mây là tuỳ chọn', { 0: <CloudIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {trx('Mặc định mọi dữ liệu nằm trên máy. <0>Cài đặt → Internet & Cloud</0> (chỉ có trên máy chủ, không có ở máy nhân viên) chỉ hoạt động khi bạn tự kết nối.', { 0: <strong className="text-foreground" /> })}
        </Paragraph>
        <BulletList items={[
          tr('<strong class="text-foreground">Dùng tài khoản của chính bạn:</strong> Cloudflare (địa chỉ Internet cố định, kho R2) hoặc Google Drive. Deplao chỉ tạo tunnel, tên miền con và bucket có tên deplao-…, không đụng tới dữ liệu sẵn có trên Cloudflare; token Cloudflare được lưu mã hoá trên máy.'),
          tr('<strong class="text-foreground">Google Drive:</strong> đăng nhập Google trên trình duyệt; Deplao chỉ thấy các file do chính Deplao tạo trên Drive của bạn (thư mục "Deplao").'),
          tr('<strong class="text-foreground">Bản sao lưu dữ liệu được mã hoá ngay trên máy</strong> bằng <em>Mật khẩu sao lưu</em> trước khi tải lên. Quên mật khẩu này thì máy khác không mở được bản sao lưu - hãy ghi lại cẩn thận.'),
          tr('<strong class="text-foreground">Ảnh, video, file</strong> đồng bộ kèm được tải lên kho của bạn dưới dạng file gốc (không mã hoá) - hãy bảo vệ tài khoản Cloudflare / Google bằng mật khẩu mạnh và xác thực hai lớp.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Thư mục lưu trữ, dung lượng & Workspace', { 0: <HardDriveIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <WarningBox title={tr('Windows: mặc định dữ liệu nằm ở ổ C - có thể đầy nhanh!')}>
          {trx('Mặc định toàn bộ tin nhắn, ảnh, video, file được lưu trong thư mục dữ liệu của ứng dụng (Windows: <0>%AppData%\\Deplao</0>). Với nhiều tài khoản và nhiều nhóm gửi ảnh, video, thư mục này có thể lên <1>vài GB đến hàng chục GB</1> sau vài tháng; cài lại Windows cũng xoá sạch dữ liệu trên ổ C.', { 0: <code className={CODE_CLASS} />, 1: <strong className="text-foreground" /> })}
        </WarningBox>
        <BulletList items={[
          tr('<strong class="text-foreground">Đổi thư mục:</strong> Cài đặt → Lưu trữ → <em>Chọn thư mục khác</em> → chọn thư mục ở ổ D, E… hoặc ổ ngoài. Dữ liệu (kể cả ảnh, video, file) được sao chép sang và áp dụng ngay, không cần khởi động lại. Đừng đóng app khi đang sao chép.'),
          tr('<strong class="text-foreground">Thư mục đã có dữ liệu Deplao:</strong> chọn <em>Dùng dữ liệu có sẵn ở đây</em> (dữ liệu hiện tại vẫn giữ ở chỗ cũ) hoặc <em>Chép dữ liệu hiện tại sang đây</em> (ghi đè dữ liệu cũ ở đó, không hoàn tác được).'),
          tr('<strong class="text-foreground">Kiểm tra:</strong> mục <em>Thư mục dữ liệu</em> ở trang Lưu trữ ghi rõ thư mục và file dữ liệu đang dùng. Nếu báo <em>Dữ liệu đang đọc ở thư mục khác</em> (thường gặp sau khi cập nhật hoặc cài lại app), bấm <em>Chọn thư mục khác</em> và trỏ về đúng thư mục cũ để lấy lại dữ liệu. <em>Đặt lại mặc định</em> để quay về thư mục gốc.'),
          tr('<strong class="text-foreground">Giảm dung lượng:</strong> bật <em>Tự động xoá media</em> cho từng tài khoản (Cài đặt → Tài khoản, chọn tài khoản rồi tới mục Tự động xoá media; xoá file cũ hơn số ngày đã đặt, chạy mỗi ngày lúc 3:00), hoặc lưu media lên Cloudflare R2 / Google Drive và chọn giải phóng ổ máy.'),
          tr('<strong class="text-foreground">Workspace:</strong> mỗi workspace (Cài đặt → Workspace, tối đa 5) có dữ liệu, tài khoản và cài đặt riêng - <em>Trên máy này</em> cho máy Boss / dùng một mình, <em>Kết nối máy chủ</em> để nhân viên nối tới máy Boss. Xoá một workspace Trên máy này là xoá vĩnh viễn dữ liệu của workspace đó.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Khuyến nghị', { 0: <CheckCircleIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('Đặt thư mục dữ liệu ở ổ riêng và sao lưu định kỳ: bật Đồng bộ dữ liệu lên đám mây, hoặc thoát hẳn app (chuột phải vào biểu tượng Deplao ở khay hệ thống → <em>Thoát hoàn toàn</em>) rồi copy cả thư mục dữ liệu sang ổ ngoài.'),
          tr('Không chia sẻ thư mục dữ liệu hay file dữ liệu (.db) cho người khác - trong đó có tin nhắn, danh bạ và phiên đăng nhập của các tài khoản.'),
          tr('Bật khoá màn hình nếu máy dùng chung; giữ kín API key, mật khẩu nhân viên và Mật khẩu sao lưu.'),
          tr('Không dùng một tài khoản nữa: Cài đặt → Tài khoản → <em>Xoá tài khoản…</em> → chọn <em>Chỉ xoá tài khoản</em> (giữ dữ liệu trên máy) hoặc <em>Xoá tất cả dữ liệu</em> (xoá vĩnh viễn tin nhắn, danh bạ, CRM và media của tài khoản đó).'),
          tr('Deplao là công cụ quản lý tài khoản của chính bạn: hãy tuân thủ điều khoản của Zalo, Facebook, Telegram, WhatsApp, Instagram và quy định về bảo vệ dữ liệu cá nhân; không dùng để gửi tin rác hay thu thập dữ liệu trái phép.'),
        ]} />
      </Card>
    </div>
  );
}
