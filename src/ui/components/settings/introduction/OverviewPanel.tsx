import React from 'react';
import ipc from '@/lib/ipc';
import {
  AwardIcon, BotIcon, BriefcaseIcon, CampaignIcon, ChartIcon, ClipboardListIcon, CloudIcon, CoffeeIcon,
  ExternalLinkIcon, GlobeIcon, HeartIcon, HomeIcon, InboxIcon, LayoutIcon, LightningIcon, LockIcon,
  MegaphoneIcon, MonitorIcon, PaletteIcon, PhoneIcon, PluginIcon, RefreshIcon, ShoppingCartIcon,
  SmartphoneIcon, SparklesIcon, StoreIcon, TargetIcon, TerminalIcon, UsersIcon,
} from '@/components/common/icons';
import { Badge, BulletList, Card, SectionTitle } from './introUi';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { McpIcon } from '@/components/mcp/McpIcon';
import { GITHUB_RELEASES_URL } from '@/lib/app/appLinks';


type InfoItem = { icon: React.ReactNode; title: string; desc: string };

// From the README "🎯 Phù hợp với ai?" (Who is it for?)
const TARGET_USERS: InfoItem[] = [
  { icon: <HomeIcon className="w-5 h-5" />, title: tr('Doanh nghiệp vừa và nhỏ (SME)'), desc: tr('Nhiều nhân viên cùng xử lý inbox của nhiều tài khoản Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram; giao tài khoản cho từng người và theo dõi hiệu suất qua báo cáo.') },
  { icon: <MegaphoneIcon className="w-5 h-5" />, title: tr('Marketing Agency / Freelancer Marketing'), desc: tr('Quản lý tài khoản của nhiều khách hàng (tách riêng bằng workspace), chạy chiến dịch gửi tin, quét thành viên nhóm để tìm khách mới, tự động chăm sóc khách tiềm năng.') },
  { icon: <ShoppingCartIcon className="w-5 h-5" />, title: tr('Shop online / Thương mại điện tử'), desc: tr('Chốt đơn, chăm sóc khách qua Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram; tra cứu và tạo đơn POS ngay khi đang chat, tạo vận đơn Ship Nhanh và nhận thanh toán SePay, Casso.') },
  { icon: <PhoneIcon className="w-5 h-5" />, title: tr('Sales & Telesales'), desc: tr('Theo dõi khách bằng nhãn, ghi chú nội bộ, lịch hẹn; lọc và sắp xếp theo tin nhắn gần nhất; dùng workflow để tự gửi tin nhắc lại (follow-up).') },
  { icon: <AwardIcon className="w-5 h-5" />, title: tr('Trung tâm đào tạo / Giáo dục'), desc: tr('Gửi thông báo lịch học, nhắc học viên, chăm sóc phụ huynh hàng loạt; phân nhóm theo lớp / khoá học bằng nhãn.') },
  { icon: <HeartIcon className="w-5 h-5" />, title: tr('Phòng khám / Spa / Làm đẹp'), desc: tr('Nhắc lịch hẹn và chăm sóc sau dịch vụ bằng workflow; lọc khách có sinh nhật hôm nay / tuần này trong CRM để gửi lời chúc, kéo khách quay lại.') },
  { icon: <CoffeeIcon className="w-5 h-5" />, title: tr('F&B / Nhà hàng / Quán ăn'), desc: tr('Gửi ưu đãi theo dịp, gom khách thân thiết bằng nhãn; nhận đặt bàn qua tin nhắn và tự xác nhận khi khách chuyển khoản (Sepay, Casso).') },
  { icon: <UsersIcon className="w-5 h-5" />, title: tr('Đội nhóm bán hàng nhiều người'), desc: tr('Boss cấp tài khoản nhân viên, giao từng tài khoản chat và phân quyền từng module; nhân viên kết nối qua mạng LAN hoặc Internet, Boss theo dõi hiệu suất từng người.') },
  { icon: <BriefcaseIcon className="w-5 h-5" />, title: tr('Đại lý / Nhà phân phối'), desc: tr('Gửi bảng giá, sản phẩm mới cho mạng lưới đại lý bằng chiến dịch hoặc workflow; phân nhóm đại lý theo khu vực bằng nhãn.') },
  { icon: <SmartphoneIcon className="w-5 h-5" />, title: tr('Content Creator / KOC / KOL'), desc: tr('Gom tin nhắn từ người theo dõi về một chỗ, dùng AI trả lời câu hỏi thường gặp 24/7, chăm sóc người theo dõi thành khách mua hàng.') },
  { icon: <TerminalIcon className="w-5 h-5" />, title: tr('Đội kỹ thuật / Tích hợp hệ thống'), desc: tr('Nối Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram vào website, n8n hay phần mềm riêng qua Public API, webhook hoặc ứng dụng tự viết chạy ngay trong Deplao.') },
];

// From the README "✨ Điểm nổi bật" (Highlights)
const HIGHLIGHTS: InfoItem[] = [
  { icon: <UsersIcon className="w-4 h-4" />, title: tr('Đa tài khoản, đa kênh'), desc: tr('Zalo, Messenger, Facebook Page (cả bình luận), WhatsApp, Instagram, Telegram, Telegram Bot - không giới hạn tài khoản') },
  { icon: <InboxIcon className="w-4 h-4" />, title: tr('Hộp thư tập trung'), desc: tr('Gộp hội thoại của nhiều tài khoản vào một danh sách') },
  { icon: <RefreshIcon className="w-4 h-4" />, title: tr('Đồng bộ tin nhắn cũ'), desc: tr('Theo khoảng thời gian: Zalo, WhatsApp từ điện thoại; Messenger, Facebook Page, Instagram, Telegram cá nhân từ máy chủ') },
  { icon: <CampaignIcon className="w-4 h-4" />, title: tr('CRM & Chiến dịch'), desc: tr('Liên hệ, nhãn, ghi chú, quét thành viên nhóm, gửi tin hàng loạt') },
  { icon: <LightningIcon className="w-4 h-4" />, title: tr('Workflow tự động hoá'), desc: tr('Kéo-thả hoặc nhờ AI copilot, chạy thử ở chế độ Mô phỏng') },
  { icon: <BotIcon className="w-4 h-4" />, title: tr('Trợ lý AI'), desc: tr('Gợi ý trả lời, hỏi đáp trong khung chat, trả lời khách 24/7') },
  { icon: <StoreIcon className="w-4 h-4" />, title: tr('Tích hợp bán hàng'), desc: tr('POS, vận chuyển, thanh toán, Google Sheets, Email, HTTP…') },
  { icon: <PluginIcon className="w-4 h-4" />, title: tr('Ứng dụng & Public API'), desc: tr('Hơn 300 API, webhook, ứng dụng tự phát triển') },
  { icon: <McpIcon className="w-4 h-4" />, title: tr('Kết nối AI Agent (MCP)'), desc: tr('Claude, ChatGPT, Cursor… đọc chat, tra khách và đơn hàng, soạn trả lời giúp bạn') },
  { icon: <CloudIcon className="w-4 h-4" />, title: tr('Internet & Cloud'), desc: tr('Địa chỉ cố định qua Cloudflare, sao lưu lên R2 / Google Drive') },
  { icon: <ChartIcon className="w-4 h-4" />, title: tr('Báo cáo & phân tích'), desc: tr('Tin nhắn, liên hệ, nhãn, nhân viên, chiến dịch, workflow, AI') },
  { icon: <ClipboardListIcon className="w-4 h-4" />, title: tr('Quản lý công việc (ERP)'), desc: tr('Công việc, lịch làm việc, ghi chú nội bộ') },
  { icon: <BriefcaseIcon className="w-4 h-4" />, title: tr('Workspace Boss ↔ nhân viên'), desc: tr('Kết nối LAN / Internet, phân quyền, theo dõi hiệu suất') },
  { icon: <PaletteIcon className="w-4 h-4" />, title: tr('Giao diện theo ý bạn'), desc: tr('Sáng, Tối hoặc theo hệ thống; cỡ chữ 75-200 %, phông chữ; tiếng Việt, Anh, Trung') },
  { icon: <GlobeIcon className="w-4 h-4" />, title: tr('Proxy riêng từng tài khoản'), desc: tr('Chọn khi đăng nhập, đổi lúc nào cũng được') },
  { icon: <LockIcon className="w-4 h-4" />, title: tr('Dữ liệu lưu trên máy bạn'), desc: tr('Tin nhắn, danh bạ, CRM, ảnh / video nằm trên máy') },
];

export function OverviewPanel() {
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
          <BotIcon className="w-5 h-5" />
        </span>
        <div>
          <h3 className="text-foreground font-bold text-base">Deplao</h3>
          <p className="text-muted-foreground text-xs mt-0.5 leading-relaxed">
            {trx('Phần mềm desktop quản lý nhiều tài khoản <0>Zalo</0> (cá nhân / Business), <1>Facebook Messenger</1>, <6>Facebook Page</6>, <2>WhatsApp</2>, <3>Instagram</3>, <4>Telegram</4> (tài khoản cá nhân) và <5>Telegram Bot</5> trong một ứng dụng. Tích hợp CRM, chiến dịch gửi tin, Workflow tự động, Trợ lý AI, POS - vận chuyển - thanh toán và quản lý công việc nội bộ, giúp đội bán hàng, chăm sóc khách hàng và marketing làm việc tập trung.', { 0: <strong className="text-foreground" />, 1: <strong className="text-foreground" />, 2: <strong className="text-foreground" />, 3: <strong className="text-foreground" />, 4: <strong className="text-foreground" />, 5: <strong className="text-foreground" />, 6: <strong className="text-foreground" /> })}
          </p>
          <div className="flex gap-1.5 mt-2 flex-wrap">
            <Badge text={tr('Desktop App')} color="bg-primary/15 text-primary" />
            <Badge text="Windows · macOS · Linux" color="bg-muted text-muted-foreground" />
            <Badge text={tr('Dữ liệu lưu trên máy bạn')} color="bg-success/15 text-success" />
            <Badge text={tr('Mã nguồn công khai')} color="bg-muted text-muted-foreground" />
          </div>
        </div>
      </div>

      <Card>
        <SectionTitle>{trx('<0/> Ứng dụng được xây dựng cho ai?', { 0: <TargetIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <div className="space-y-2">
          {TARGET_USERS.map((item, i) => (
            <div key={i} className="flex gap-2.5 bg-muted rounded-lg p-2.5">
              <span className="flex-shrink-0 mt-0.5 text-foreground/80">{item.icon}</span>
              <div>
                <p className="text-foreground text-11 font-semibold">{item.title}</p>
                <p className="text-muted-foreground text-11 mt-0.5 leading-relaxed">{item.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Tính năng nổi bật', { 0: <SparklesIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <div className="grid grid-cols-2 gap-2">
          {HIGHLIGHTS.map((f, i) => (
            <div
              key={i}
              className={`flex items-start gap-2 bg-muted rounded-lg px-3 py-2 ${i === HIGHLIGHTS.length - 1 && HIGHLIGHTS.length % 2 === 1 ? 'col-span-2' : ''}`}
            >
              <span className="text-primary flex-shrink-0 mt-0.5">{f.icon}</span>
              <div className="min-w-0">
                <p className="text-foreground text-xs font-medium">{f.title}</p>
                <p className="text-muted-foreground text-11 mt-0.5 leading-relaxed">{f.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Các khu vực chính trong app', { 0: <LayoutIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('<strong class="text-foreground">Menu chính:</strong> Dashboard · Chat · CRM · Báo cáo · Công cụ · Cài đặt, nằm ngang phía trên. Nút <em>Thoát chế độ xem đầy đủ</em> ở đầu menu đưa các mục này về thanh bên trái.'),
          tr('<strong class="text-foreground">Thanh bên trái:</strong> avatar các tài khoản, bấm để chuyển tài khoản, nút <strong class="text-foreground">+</strong> để thêm.'),
          tr('<strong class="text-foreground">Công cụ:</strong> Workflow, Tích hợp, Quản lý công việc (ERP), Ứng dụng, API &amp; Webhook và Kết nối AI Agent (MCP).'),
          tr('<strong class="text-foreground">Thanh trên cùng:</strong> nút <em>Tất cả tính năng</em> để tìm và mở nhanh mọi trang (có thể ẩn / hiện từng mục trên menu chính), đồng bộ tin nhắn cũ (Zalo từ điện thoại, kênh khác chọn khoảng thời gian), đổi giao diện Sáng / Tối.'),
          tr('<strong class="text-foreground">Cài đặt:</strong> Hội thoại, Cuộc gọi, Tin nhắn nhanh/Nhãn, Giao diện, Thông báo, Tài khoản, Proxy, Bảo mật, Nhân viên, Workspace, Lưu trữ, Internet &amp; Cloud, Giới thiệu, Log phiên bản, Nhật ký.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Yêu cầu hệ thống & vận hành', { 0: <MonitorIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('<strong class="text-foreground">Windows 10 / 11</strong> (64-bit) - bộ cài <strong class="text-foreground">.exe</strong>'),
          tr('<strong class="text-foreground">macOS</strong> - chip Apple Silicon (M1 trở lên) hoặc Intel, bộ cài <strong class="text-foreground">.dmg</strong>'),
          tr('<strong class="text-foreground">Ubuntu / Linux</strong> - file <strong class="text-foreground">.AppImage</strong> (cấp quyền chạy bằng <em>chmod +x</em>) hoặc gói <strong class="text-foreground">.deb</strong>'),
          tr('RAM tối thiểu: <strong class="text-foreground">4 GB</strong> (đề xuất 8 GB trở lên)'),
          tr('Ổ đĩa còn nhiều dung lượng trống: tin nhắn, ảnh, video lưu trên máy và tăng dần theo thời gian (chuyển thư mục dữ liệu sang ổ khác ở Cài đặt → Lưu trữ)'),
          tr('Kết nối Internet ổn định để nhận tin nhắn theo thời gian thực'),
          tr('Để app chạy liên tục <strong class="text-foreground">24/7</strong> nếu dùng workflow, chiến dịch hoặc cho nhân viên kết nối vào máy Boss. Nút × trên thanh tiêu đề chỉ ẩn app xuống khay hệ thống (vẫn nhận tin); muốn tắt hẳn: chuột phải vào biểu tượng Deplao ở khay hệ thống → <em>Thoát hoàn toàn</em>. Deplao tự mở cùng máy nên khởi động lại máy không lỡ tin; tắt hoặc chọn chỉ chạy ngầm ở khay tại Cài đặt → Thông báo → Khởi động cùng máy.'),
          tr('Bộ cài chưa ký chứng chỉ nên lần đầu mở có thể bị cảnh báo: Windows chọn <em>More info</em> → <em>Run anyway</em>; macOS chuột phải → <em>Open</em> (hoặc System Settings → Privacy &amp; Security → <em>Open Anyway</em>).'),
        ]} />
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => ipc.shell?.openExternal(GITHUB_RELEASES_URL)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-muted hover:bg-accent text-foreground text-xs font-medium rounded-lg transition-colors press"
          >
            {trx('<0/> Tải bộ cài / xem tất cả phiên bản', { 0: <ExternalLinkIcon className="w-3.5 h-3.5" /> })}
          </button>
        </div>
      </Card>
    </div>
  );
}
