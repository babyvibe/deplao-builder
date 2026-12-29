import React from 'react';
import ipc from '@/lib/ipc';
import { FileTextIcon } from '@/components/common/icons';
import { BulletList, Card, Paragraph, SectionTitle } from './introUi';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { GITHUB_ISSUES_URL, TERMS_URL, linkLabel } from '@/lib/app/appLinks';


export function PolicyPanel() {
  return (
    <div className="space-y-4">
      <div className="bg-primary/5 border border-primary/30 rounded-xl p-4">
        <p className="text-primary text-xs font-semibold mb-1">{trx('<0/> Chính sách sử dụng & Tuyên bố miễn trách nhiệm pháp lý', { 0: <FileTextIcon className="w-4 h-4 inline" /> })}</p>
        <p className="text-muted-foreground text-11">
          {trx('Đây là bản tóm tắt. Bản đầy đủ, có số phiên bản và ngày hiệu lực: <0>{{url}}</0>', {
            0: <button type="button" className="text-primary hover:underline" onClick={() => ipc.shell?.openExternal(TERMS_URL)} />,
            url: linkLabel(TERMS_URL),
          })}
        </p>
      </div>

      <Card>
        <SectionTitle>{tr('1. Mục đích sử dụng hợp pháp')}</SectionTitle>
        <Paragraph>
          {trx('Deplao là phần mềm hỗ trợ quản lý giao tiếp trên các nền tảng Zalo, Facebook, Telegram, WhatsApp, Instagram dành cho mục đích<0> kinh doanh hợp pháp</0>, chăm sóc khách hàng và Tự động hoá quy trình làm việc. Phần mềm <1>không được thiết kế</1> và <2>không khuyến khích sử dụng</2> cho các hành vi:', { 0: <strong className="text-foreground font-semibold" />, 1: <strong className={"text-foreground"} />, 2: <strong className={"text-foreground"} /> })}
        </Paragraph>
        <BulletList items={[
          tr('Gửi tin nhắn spam, quảng cáo hàng loạt không có sự đồng ý của người nhận'),
          tr('Thu thập thông tin cá nhân trái phép'),
          tr('Phát tán nội dung vi phạm pháp luật, nội dung khiêu dâm, bạo lực'),
          tr('Lừa đảo, gian lận, hoặc bất kỳ hành vi vi phạm pháp luật Việt Nam nào'),
          tr('Vi phạm Điều khoản dịch vụ của Zalo, Facebook, Telegram, WhatsApp, Instagram'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{tr('2. Dữ liệu người dùng & Quyền riêng tư')}</SectionTitle>
        <BulletList items={[
          tr('<strong class="text-foreground">Dữ liệu lưu hoàn toàn cục bộ</strong> trên máy tính của người dùng. Chúng tôi <em>không</em> thu thập, lưu trữ hoặc xử lý nội dung tin nhắn, danh bạ hay thông tin khách hàng của bạn trên bất kỳ server nào của chúng tôi.'),
          tr('<strong class="text-foreground">Số liệu sử dụng</strong>: mỗi ngày một lần, app gửi về deplaoapp.com để đếm số tài khoản theo từng kênh: một mã cố định cho mỗi tài khoản (tính ngay trên máy, không phải UID, Page ID hay số điện thoại), tên kênh, phiên bản app, một mã máy ngẫu nhiên và thời điểm gửi. Không gửi tên, số điện thoại hay tin nhắn.'),
          tr('<strong class="text-foreground">Không chia sẻ với bên thứ 3</strong>: Deplao không tích hợp bất kỳ SDK thu thập dữ liệu, analytics hay quảng cáo của bên thứ 3.'),
          tr('<strong class="text-foreground">Phiên Zalo</strong>: Cookie phiên Zalo được mã hóa AES và lưu cục bộ, chỉ dùng để duy trì kết nối Zalo từ máy bạn.'),
          tr('<strong class="text-foreground">Tin nhắn tự xoá trên Zalo</strong>: khi hội thoại bật "Tự xoá tin nhắn", Zalo xoá tin trên các thiết bị Zalo nhưng Deplao <em>vẫn giữ</em> bản đã lưu trên máy bạn (và trong bản sao lưu nếu có).'),
          tr('<strong class="text-foreground">Đám mây và Public API là tuỳ chọn, mặc định tắt</strong>: lưu media, sao lưu dữ liệu lên Cloudflare R2 hoặc Google Drive chỉ chạy khi bạn tự kết nối tài khoản Cloudflare / Google <em>của chính bạn</em> và bật tính năng (bản sao lưu cơ sở dữ liệu được mã hoá ngay trên máy trước khi tải lên). Public API chạy ngay trên máy bạn và chỉ gọi được bằng API key do bạn tạo.'),
          tr('<strong class="text-foreground">Kết nối AI Agent (MCP) là tuỳ chọn, mặc định tắt</strong>: khi bạn bật và nối một AI agent (Claude, Cursor…), agent đó đọc nội dung chat bạn cho phép rồi gửi tới nhà cung cấp AI <em>do bạn chọn</em>, theo điều khoản của nhà cung cấp đó; Deplao không gửi gì về máy chủ của chúng tôi. Mỗi agent có token riêng, thu hồi được một chạm; nhật ký chỉ ghi AI đã gọi công cụ nào, không lưu nội dung tin nhắn.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{tr('3. Yêu cầu vận hành 24/7')}</SectionTitle>
        <Paragraph>
          {trx('Để các tính năng Tự động hoá (Workflow, nhắn tin theo lịch, nhận tin nhắn thời gian thực) hoạt động liên tục, ứng dụng cần được <0>để chạy nền 24/7</0> trên máy tính. Người dùng chịu trách nhiệm đảm bảo máy tính có nguồn điện ổn định và kết nối Internet. Việc tắt máy hoặc ngắt kết nối Internet sẽ làm gián đoạn các automation đang chạy.', { 0: <strong className="text-foreground font-semibold" /> })}
        </Paragraph>
      </Card>

      <Card>
        <SectionTitle>{tr('4. Tuyên bố miễn trách nhiệm')}</SectionTitle>
        <BulletList items={[
          tr('Deplao là công cụ hỗ trợ. Người dùng <strong class="text-foreground">hoàn toàn chịu trách nhiệm</strong> về cách sử dụng phần mềm và tuân thủ pháp luật hiện hành.'),
          tr('Kết nối Zalo, Facebook (gồm Facebook Page), WhatsApp và Instagram <strong class="text-foreground">không phải cách chính thức</strong> của các nền tảng này. Họ có thể bắt xác minh, hạn chế hoặc khoá tài khoản, kể cả tài khoản Messenger quản trị Page. Chúng tôi không chịu trách nhiệm khi điều đó xảy ra.'),
          tr('Dữ liệu lưu trên máy bạn là trách nhiệm của bạn. Hãy sao lưu định kỳ để tránh mất mát.'),
          tr('Phần mềm được cung cấp "nguyên trạng" (as-is). Chúng tôi không đảm bảo phần mềm hoạt động hoàn toàn không có lỗi trong mọi môi trường.'),
          tr('<strong class="text-foreground">Giấy phép</strong>: Deplao theo PolyForm Shield 1.0.0. Phần kết nối Facebook Page, Messenger và Instagram theo AGPL-3.0, WhatsApp dùng thư viện MPL-2.0, Zalo và Telegram dùng thư viện MIT. Danh sách đầy đủ nằm trong thư mục licenses của app và tệp THIRD_PARTY_NOTICES.md trên GitHub.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{tr('5. Liên hệ & Báo lỗi')}</SectionTitle>
        <BulletList items={[
          tr('Báo lỗi, góp ý hoặc cần hỗ trợ: <strong class="text-foreground">{{url}}</strong>', { url: linkLabel(GITHUB_ISSUES_URL) }),
        ]} />
        <button
          onClick={() => ipc.shell?.openExternal(GITHUB_ISSUES_URL)}
          className="text-11 text-primary hover:underline text-left"
        >
          {tr('Mở trang Issues trên GitHub →')}
        </button>
      </Card>
    </div>
  );
}
