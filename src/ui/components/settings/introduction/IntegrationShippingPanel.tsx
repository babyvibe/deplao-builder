import React from 'react';
import ipc from '@/lib/ipc';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { AlertIcon, ClipboardListIcon, DollarIcon, ExternalLinkIcon, LightbulbIcon, PackageIcon, WrenchIcon } from '@/components/common/icons';
import { BulletList, Card, Paragraph, SectionTitle, StepList } from './introUi';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

const NHANH_SHIP_WEB = 'https://ship.nhanh.vn';

/** Tip box: semantic colors should work in both Light and Dark themes. */
function Tip({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2">
      <LightbulbIcon className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" />
      <p className="text-xs leading-relaxed text-foreground">{children}</p>
    </div>
  );
}

/** Opens ship.nhanh.vn in the OS browser (same rule as the rest of the app). */
function WebLink({ label }: { label: string }) {
  return (
    <button
      type="button"
      onClick={() => ipc.shell?.openExternal(NHANH_SHIP_WEB)}
      className="inline-flex items-center gap-1 text-11 font-medium text-blue-400 hover:underline"
    >
      <ExternalLinkIcon className="w-3.5 h-3.5" />
      {label}
    </button>
  );
}

export function IntegrationShippingPanel() {
  return (
    <div id="ship-nhanh" className="space-y-4">
      <Card>
        <SectionTitle>{trx('<0/> Ship Nhanh.vn - giao hàng nhiều hãng, miễn phí', { 0: <BrandLogo brand="ship-nhanh" size={20} className="inline-block align-middle" /> })}</SectionTitle>
        <Paragraph>
          {tr('Ship Nhanh là dịch vụ giao hàng của Nhanh.vn, miễn phí và giao qua nhiều hãng (SPX Express, GHN, J&T Express, Viettel Post...). Deplao kết nối bằng tài khoản Ship Nhanh của shop qua máy chủ Deplao, không phải dán khoá API.')}
        </Paragraph>
        <Tip>
          {tr('Kết nối một lần trên máy chủ shop: máy nhân viên dùng chung kết nối đó và chỉ thấy page được giao.')}
        </Tip>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> 3 bước chuẩn bị trên Ship Nhanh', { 0: <ClipboardListIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <StepList steps={[
          { title: tr('Có tài khoản Ship Nhanh'), desc: tr('Đăng ký miễn phí tại ship.nhanh.vn nếu chưa có.') },
          { title: tr('Xác minh người gửi'), desc: tr('Trên ship.nhanh.vn vào <strong class="text-foreground">Cài đặt</strong> → <strong class="text-foreground">Thông tin người gửi</strong> và xác minh thông tin người gửi.') },
          { title: tr('Bật Open API'), desc: tr('Đăng nhập tài khoản <strong class="text-foreground">Giám đốc</strong>, bật <strong class="text-foreground">Cho phép kết nối Open API</strong> ở <strong class="text-foreground">Cài đặt chung</strong> → <strong class="text-foreground">Cài đặt Open API</strong>.') },
        ]} />
        <WebLink label={tr('Mở ship.nhanh.vn')} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Cách kết nối', { 0: <WrenchIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <StepList steps={[
          { title: tr('Mở Công cụ → Tích hợp'), desc: tr('Nhóm <strong class="text-foreground">Vận chuyển</strong> → thẻ <strong class="text-foreground">Ship Nhanh.vn</strong> → bấm <strong class="text-foreground">Kết nối Ship Nhanh</strong>.') },
          { title: tr('Đăng nhập và cấp quyền'), desc: tr('Cửa sổ ship.nhanh.vn mở ra, đăng nhập bằng tài khoản Giám đốc rồi bấm đồng ý. Xong là Deplao tự kết nối, không cần quay lại trang này.') },
          { title: tr('Gắn page chat'), desc: tr('Trong Trung tâm Ship Nhanh → <strong class="text-foreground">Cài đặt</strong>, gắn từng page (tài khoản chat) với Ship Nhanh. Sang tab <strong class="text-foreground">Kho lấy hàng</strong> để thêm kho và gắn một kho cho một hoặc nhiều page; mỗi page dùng kho đã gắn khi tạo đơn. Kho khai tên, số điện thoại và địa chỉ 3 cấp Tỉnh / Quận / Phường; ô có dấu * là bắt buộc.') },
        ]} />
        <Paragraph>
          {tr('Token của Ship Nhanh có hạn; khi hết hạn Deplao báo trong Trung tâm và cho bấm Kết nối lại, không phải làm lại 3 bước chuẩn bị.')}
        </Paragraph>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Trung tâm Ship Nhanh', { 0: <BrandLogo brand="ship-nhanh" size={20} className="inline-block align-middle" /> })}</SectionTitle>
        <Paragraph>
          {trx('Mở nhanh bằng nút <0>Ship Nhanh</0> trên thanh trên cùng khi đang chat, hoặc mở toàn trang ở <1>Công cụ → Tích hợp → Ship Nhanh</1>.', { 0: <strong className="text-foreground" />, 1: <strong className="text-foreground" /> })}
        </Paragraph>
        <BulletList items={[
          tr('Đủ mục như ship.nhanh.vn: <strong class="text-foreground">Tổng quan, Vận đơn, Tạo vận đơn, Tra cước, Khiếu nại, Chăm sóc tự động, Cài đặt</strong>. Vận đơn lọc theo trạng thái, page, hãng, nhân viên, ngày.'),
          tr('Đơn cập nhật <strong class="text-foreground">realtime</strong> qua máy chủ Deplao; thông báo trong app (và trên máy tính nếu bật) khi đơn đổi trạng thái.'),
          tr('Chỉ hiện đơn tạo qua Deplao. Đơn tạo trên ship.nhanh.vn xem tại đó; cuối danh sách Vận đơn có ghi rõ.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Tạo vận đơn từ chat & Báo khách', { 0: <PackageIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('Nút <strong class="text-foreground">Tạo vận đơn</strong> ghim sẵn cạnh <em>Gợi ý AI</em> trên thanh ô soạn tin. Form mở ở panel bên phải, page và khách của hội thoại điền sẵn.'),
          tr('Bấm <strong class="text-foreground">Gửi hãng</strong> để tạo đơn; thẻ đơn hiện ngay trong hội thoại và tự đổi trạng thái khi hãng cập nhật.'),
          tr('Địa chỉ người nhận trong form đơn chọn 2 cấp: Tỉnh / Phường (địa chỉ mới).'),
          tr('<strong class="text-foreground">Gửi cho khách</strong> điền mẫu tin của trạng thái đơn lúc đó vào ô soạn (mẫu có sẵn gồm tên khách và mã đơn; sửa mẫu ở tab Chăm sóc tự động), xem lại rồi gửi.'),
          tr('Bấm thẻ đơn trong hội thoại để xem chi tiết: Gửi hãng, Huỷ, Khiếu nại, Nhắn khách.'),
          tr('Tab <strong class="text-foreground">Chăm sóc tự động</strong>: sửa một bộ tin rồi gắn cho một hoặc nhiều page; bật <strong class="text-foreground">Tự gửi</strong> cho từng trạng thái, tắt công tắc chung thì tin chỉ gửi tay bằng nút Gửi cho khách.'),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Tiền và vận hành', { 0: <DollarIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('COD, cước, đối soát và khiếu nại về tiền là việc giữa shop và Ship Nhanh; Deplao không giữ tiền. Mục Đối soát trong Trung tâm mở thẳng ship.nhanh.vn.')}
        </Paragraph>
        <WebLink label={tr('Hỗ trợ Ship Nhanh')} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Câu hỏi thường gặp', { 0: <AlertIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('<strong class="text-foreground">Token hết hạn / mất kết nối:</strong> mở Cài đặt trong Trung tâm Ship Nhanh, bấm <em>Kết nối lại</em> và đăng nhập lại bằng tài khoản Giám đốc.'),
          tr('<strong class="text-foreground">Báo thiếu quyền (403):</strong> kiểm tra tài khoản đang dùng là Giám đốc và đã bật "Cho phép kết nối Open API"; sau đó gắn lại page trong Cài đặt.'),
          tr('<strong class="text-foreground">Đơn không COD:</strong> để tiền thu hộ bằng 0; khách thanh toán bằng cách khác.'),
          tr('<strong class="text-foreground">Máy nhân viên không thấy page:</strong> chủ shop gắn page đó trong Cài đặt; nhân viên chỉ thấy page được giao.'),
          tr('<strong class="text-foreground">Đơn nháp chưa sang hãng:</strong> mở Vận đơn → chọn đơn → <em>Gửi hãng</em>.'),
        ]} />
      </Card>
    </div>
  );
}
