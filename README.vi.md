<div align="center">

<img src="https://deplaoapp.com/assets/icon-CuJ0M91u.png" alt="Deplao" width="120" />

# Deplao

**App Desktop tích hợp Zalo personal, Facebook Page, Messenger, Whatsapp, Instagram, Telegram personal & Telegram bot**

[Website](https://deplaoapp.com/) · [English](./README.md)

![Version](https://img.shields.io/badge/version-26.12.7-22c55e)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Ubuntu-3b82f6)
![Electron](https://img.shields.io/badge/Electron-41-47848f?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-18-61dafb?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22+-339933?logo=node.js&logoColor=white)
![License](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-f59e0b)
![Stars](https://img.shields.io/github/stars/babyvibe/deplao-builder?style=social)
![Forks](https://img.shields.io/github/forks/babyvibe/deplao-builder?style=social)

</div>

<p align="center">
  <a href="#tai-xuong">Tải xuống</a> &nbsp;|&nbsp;
  <a href="#tinh-nang">Tính năng</a> &nbsp;|&nbsp;
  <a href="#bao-mat">Bảo mật</a> &nbsp;|&nbsp;
  <a href="#cong-nghe">Công nghệ</a> &nbsp;|&nbsp;
  <a href="#cai-dat">Cài đặt</a> &nbsp;|&nbsp;
  <a href="#public-api">Public API</a> &nbsp;|&nbsp;
  <a href="#giay-phep">Giấy phép</a> &nbsp;|&nbsp;
  <a href="#lien-he">Liên hệ</a>
</p>

---

> [!NOTE]
> Deplao kết nối nhiều nền tảng nhắn tin trong một ứng dụng. Phần lớn các kênh — Zalo, Messenger, Facebook Page, WhatsApp và Instagram — dùng thư viện hoặc giao thức không chính thức, mô phỏng phiên của ứng dụng/web gốc. Chỉ **Telegram** dùng API chính thức (Bot API cho bot và MTProto cho tài khoản người dùng). Các kết nối này dùng cho hộp thư hợp nhất, đăng nhập đa tài khoản, đồng bộ tin nhắn, nhãn, CRM, chiến dịch, workflow, trả lời AI và các thao tác qua Public API. Deplao là ứng dụng local-first: phiên tài khoản nằm trên máy và được mã hoá bằng khoá của hệ điều hành, như mô tả trong phần [Bảo mật](#bao-mat).

> [!WARNING]
> Các kết nối không chính thức không liên kết, không được bảo trợ và không được các nền tảng đó chấp thuận; các nền tảng có thể thay đổi dịch vụ bất kỳ lúc nào. Việc dùng chúng có thể dẫn đến yêu cầu xác minh, hạn chế tính năng, tạm khoá hoặc khoá vĩnh viễn tài khoản. Deplao và những người đóng góp không chịu trách nhiệm cho việc tài khoản bị hạn chế, thất lạc tin nhắn hay dữ liệu, chiến dịch bị lỡ, hoặc bất kỳ tổn thất nào khác. Chỉ dùng với tài khoản bạn sở hữu hoặc được phép quản lý, tuân thủ điều khoản của từng nền tảng, tránh spam và gửi tin hàng loạt, nên thử bằng tài khoản ít quan trọng trước và sao lưu dữ liệu quan trọng. Cảnh báo này áp dụng cho các kênh dùng kết nối không chính thức; Telegram dùng API chính thức. Bạn tự chịu rủi ro.

<a id="tai-xuong"></a>

## ⬇️ Tải xuống

<table>
<tr>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-Setup-26.12.7.exe">
<img src="https://img.shields.io/badge/Windows_10/11-v26.12.7-0078d4?style=for-the-badge&logo=windows&logoColor=white" alt="Download Windows" />
</a>

<big><strong>Deplao-Setup-26.12.7.exe</strong></big>

</td>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-26.12.7-arm64.dmg">
<img src="https://img.shields.io/badge/macOS_M1+-v26.12.7-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Download macOS Apple Silicon" />
</a>

<big><strong>Deplao-26.12.7-arm64.dmg</strong></big>

</td>
</tr>
<tr>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-26.12.7.AppImage">
<img src="https://img.shields.io/badge/Ubuntu_Linux-v26.12.7-e95420?style=for-the-badge&logo=ubuntu&logoColor=white" alt="Download Ubuntu" />
</a>

<big><strong>Deplao-26.12.7.AppImage</strong></big><br>
<big>chạy mọi distro - <code>chmod +x</code> là dùng được</big>

</td>
<td align="center" width="50%">

<a href="https://github.com/babyvibe/deplao-builder/releases/latest/download/Deplao-26.12.7.dmg">
<img src="https://img.shields.io/badge/macOS_Intel-v26.12.7-555555?style=for-the-badge&logo=apple&logoColor=white" alt="Download macOS Intel" />
</a>

<big><strong>Deplao-26.12.7.dmg</strong></big>

</td>
</tr>
</table>

<p align="center">
<strong><a href="https://github.com/babyvibe/deplao-builder/releases">Xem tất cả phiên bản</a></strong>
</p>

<details>
<summary>Lưu ý khi mở file cài đặt (bị chặn bởi Windows / macOS / Linux)</summary>

Do Deplao chưa được ký chứng chỉ (code signing) - nói thẳng ra là nghèo, nên hệ điều hành có thể hiển thị cảnh báo khi mở file. Bạn có thể làm theo hướng dẫn dưới đây:

---

### Windows (.exe)

Khi mở file `.exe`, Windows có thể hiển thị cảnh báo **"Windows protected your PC"**:

Cách xử lý:
1. Nhấn **More info**
2. Chọn **Run anyway**

---

### macOS (.dmg)

Khi mở file `.dmg`, macOS có thể báo **"cannot be opened because it is from an unidentified developer"**

Cách xử lý:

**Cách 1:**
- Chuột phải vào file → chọn **Open**
- Nhấn **Open** lần nữa

**Cách 2 (nếu vẫn bị chặn):**
1. Vào **System Settings → Privacy & Security**
2. Kéo xuống phần Security
3. Nhấn **Open Anyway**

---

### Ubuntu Linux (.AppImage)

Sau khi tải file `.AppImage`:

```bash
chmod +x Deplao-*.AppImage
./Deplao-*.AppImage
```

> Nếu gặp lỗi "FUSE: fuse2 not available", cài `libfuse2`:
> ```bash
> sudo apt install libfuse2
> ```

Hoặc cài bản `.deb`:
```bash
sudo dpkg -i Deplao_*_amd64.deb
```

</details>

## 🚀 Deplao là gì?

Nếu nhìn nhanh, có thể hiểu Deplao là:

- **trung tâm vận hành**: nhiều tài khoản Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram, inbox tập trung, trả lời nhanh, đồng bộ lịch sử chat
- **lớp quản lý khách hàng**: CRM, nhãn, lịch sử tương tác, chiến dịch cho bạn bè và khách hàng đã nhắn tin
- **lớp tự động hóa**: workflow, AI, trigger và action chạy nền
- **lớp kết nối kinh doanh**: POS, vận chuyển, thanh toán, Public API, webhook và ứng dụng tự phát triển
- **lớp quản trị nội bộ**: báo cáo, ERP, phân quyền, workspace nhân viên, sao lưu đám mây

## ✨ Điểm nổi bật

- **Đa tài khoản Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram Bot, Telegram User** - đăng nhập không giới hạn tài khoản, chuyển đổi qua lại nhanh
- **Hộp thư tập trung** - chế độ gộp tài khoản giúp gom và xử lý hội thoại từ nhiều tài khoản trong một giao diện duy nhất
- **Đồng bộ tin nhắn cũ** - theo khoảng thời gian: lịch sử chat Zalo, WhatsApp kéo từ điện thoại; Messenger, Facebook Page, Instagram, Telegram cá nhân tải từ máy chủ
- **Tin nhắn và bình luận Facebook Page** - nằm cùng danh sách với các kênh khác: trả lời công khai hoặc nhắn riêng, ẩn bình luận, biết khách đến từ quảng cáo nào
- **CRM & Campaign** - quản lý liên hệ, nhãn, ghi chú nội bộ, chăm sóc khách cũ; gửi chiến dịch cho bạn bè và khách hàng đã nhắn tin, xem trước nội dung như khung chat, thống kê realtime
- **Workflow tự động hóa** - kéo-thả Trigger → Node → Action hoặc trò chuyện với AI copilot để tạo quy trình, chạy thử ở chế độ Mô phỏng, chạy nền 24/7 không cần code
- **AI Assistant** - hỗ trợ gợi ý câu trả lời, chat trực tiếp trong hội thoại. Còn giúp phân loại tin nhắn, trả lời khách hàng 24/7.
- **Tích hợp ngoài** - POS, vận chuyển, thanh toán, Google Sheets, Telegram, Email, HTTP Request... Kết hợp sử dụng khi chat hoặc workflow
- **Ứng dụng & Public API** - hơn 300 API, webhook, sự kiện realtime và ứng dụng tự phát triển chạy ngay trong Deplao
- **Kết nối AI Agent (MCP)** - kết nối các AI agent (Claude, ChatGPT, Cursor, VS Code, Gemini CLI, n8n...) để đọc chat, soạn hoặc gửi trả lời, tra cứu khách hàng, giá và đơn hàng, dựng workflow, soạn chiến dịch nháp và làm báo cáo trong Deplao; tắt sẵn, mỗi agent có bộ quyền riêng
- **Internet & Cloud** - địa chỉ Internet cố định qua Cloudflare của bạn; lưu media, sao lưu + đồng bộ DB đã mã hoá lên Cloudflare R2 hoặc Google Drive (Google One), xem mức dùng và phí ước tính; khôi phục sang máy mới
- **Báo cáo & phân tích** - theo dõi tin nhắn, liên hệ, nhãn, nhân viên, chiến dịch, workflow, AI.
- **ERP nội bộ** - task, lịch làm việc, notes và phối hợp vận hành nội bộ ngay trong cùng hệ thống
- **Workspace boss ↔ nhân viên** - kết nối qua **LAN hoặc Internet**, tự kết nối lại, đồng bộ realtime hai chiều, phân quyền chi tiết và theo dõi hiệu suất từng nhân viên
- **Giao diện Sáng / Tối** - bảng màu và bộ thành phần thống nhất, thanh điều hướng gọn với nhóm "Công cụ"
- **Proxy per-account** - gán Proxy riêng cho từng tài khoản, thêm / đổi / bỏ lúc nào cũng được, không cần đăng nhập lại
- **Dữ liệu lưu cục bộ** - ưu tiên quyền kiểm soát dữ liệu và bảo mật trên máy người dùng

## 🎯 Phù hợp với ai?

Deplao phù hợp cho:

- Tự động hoá quy trình làm việc và chăm sóc khách hàng, gửi chiến dịch cho bạn bè và khách hàng đã nhắn tin
- Doanh nghiệp SME cần nhiều nhân viên xử lý inbox cùng lúc
- Marketing agency hoặc freelancer quản lý nhiều tài khoản khách hàng
- Spa, phòng khám, giáo dục, F&B và các mô hình cần chăm sóc khách hàng định kỳ
- Đội nhóm muốn kết hợp chat, CRM, workflow, AI và ERP trong một desktop app duy nhất
- Đội kỹ thuật muốn nối Zalo, Messenger, Facebook Page, WhatsApp, Instagram, Telegram vào hệ thống riêng qua API, webhook hoặc ứng dụng tự viết

<a id="tinh-nang"></a>

## 🧩 Các nhóm tính năng chính

### 1) Quản lý đa tài khoản & inbox tập trung
- Đăng nhập nhiều tài khoản Zalo (cá nhân / Business), Messenger, Facebook Page (chọn từ tài khoản Messenger quản trị Page, không phải đăng nhập thêm), WhatsApp (mã QR hoặc mã ghép nối), Instagram (tên đăng nhập và mật khẩu), Telegram bot, Telegram user
- Dashboard quản lý tài khoản trực quan, đăng nhập lại Messenger, WhatsApp, Instagram ngay tại chỗ khi hết phiên
- Gộp nhiều tài khoản vào một inbox hợp nhất
- Tìm kiếm không dấu theo tên, biệt danh, số điện thoại
- Lọc nhanh theo chưa đọc, chưa trả lời, cá nhân hoặc nhóm, bình luận, khách từ quảng cáo, được nhắc tên, có ghi chú, có lịch hẹn, nhãn (Local / Zalo) và kênh
- Dấu đã gửi, đã nhận, đã xem ngay ở danh sách hội thoại (Telegram, Messenger, Facebook Page, WhatsApp, Instagram)
- Thao tác nhanh: tạo nhóm, tham gia nhóm bằng link, thêm bạn, thêm lịch hẹn và ghi chú
- Đánh dấu đã đọc hàng loạt theo khoảng thời gian của tin cuối (chạy nền), đồng bộ lên Zalo, Telegram, Messenger, Facebook Page, WhatsApp, Instagram
- Đồng bộ tin nhắn cũ Zalo, WhatsApp từ điện thoại; đồng bộ lịch sử Messenger, Facebook Page, Instagram, Telegram cá nhân theo tài khoản và khoảng thời gian
- Gắn Proxy riêng cho từng tài khoản

### 2) Chat đầy đủ tính năng
- Gửi tin nhắn văn bản có định dạng, ảnh, album, video, file, tin thoại
- Gửi emoji, sticker, reply, tag thành viên, thả cảm xúc
- Gửi poll, ghi chú nhóm, nhắc nhở, gửi danh thiếp
- Gọi điện và gọi video
- Gửi quick messages để lưu mẫu tin và gọi nhanh bằng từ khóa
- Ghim tin nhắn không giới hạn, Tin đánh dấu, My Documents của Zalo, quản lý media và file đính kèm
- Chuyển tiếp đúng mọi loại tin Zalo, mốc ngày khi cuộn, xem bộ sưu tập ảnh
- Telegram: tạo và quản lý nhóm / kênh (quyền thành viên, quyền quản trị viên, link mời, yêu cầu tham gia, nhật ký quản trị), danh bạ, nhật ký cuộc gọi, bảng Sticker · GIF đồng bộ tài khoản
- Telegram Bot: soạn menu lệnh cho khách bấm, nhân viên trả lời khách qua bot
- Facebook Page: tin nhắn của khách và bình luận dưới bài viết; trả lời công khai, nhắn riêng, thả cảm xúc, ẩn, sửa hoặc xoá bình luận; cửa sổ xem các bài của Page và mọi bình luận dưới bài; thẻ quảng cáo hoặc bài viết mà khách bấm vào
- WhatsApp: bình chọn, vị trí, danh thiếp, ảnh / video xem một lần, tin tự huỷ, sửa và thu hồi, nhóm, cộng đồng và kênh, tin thoại có sóng âm
- Instagram: bài viết, reel và story được chia sẻ, ảnh / video xem một lần, tin thoại, tin nhắn chờ (chấp nhận, xoá hoặc chặn), chat nhóm, sửa và thu hồi

### 3) CRM & chăm sóc khách hàng
- Đồng bộ bạn bè, nhóm đã tham gia và hồ sơ liên hệ
- Lưu số điện thoại, giới tính, ngày sinh, ghi chú nội bộ
- Tạo và quản lý nhãn Zalo hai chiều, nhãn Local dùng chung nhiều tài khoản
- Lọc liên hệ theo nhiều tiêu chí để chăm sóc đúng nhóm khách hàng
- Gửi chiến dịch cho bạn bè và khách hàng đã nhắn tin (tin nhắn, mời vào nhóm) với tiến độ realtime; xem trước nội dung như khung chat, tuỳ chọn gửi ảnh trước / chữ trước hoặc gộp ảnh + chữ
- Chiến dịch chạy được cả trên WhatsApp, Instagram và Facebook Page (chỉ gửi cho khách đã nhắn Page): số WhatsApp được kiểm tra trước khi gửi, chiến dịch tự dừng khi nền tảng đòi xác minh hoặc giới hạn tài khoản

### 4) Workflow tự động hóa
- Workflow kéo-thả không cần code, sơ đồ có nút sắp xếp tự động
- AI copilot dạng chat để tạo và sửa workflow bằng câu lệnh (xem mục 7)
- Chế độ Mô phỏng chạy thử không gửi tin thật
- Hỗ trợ trigger từ tin nhắn, nhãn, react, lịch cron, sự kiện nhóm, thanh toán, đơn hàng từ phần mềm bán hàng, webhook...; lọc theo vai trò người gửi, chỉ khi được @nhắc
- Action gửi tin, gửi ảnh/file, tìm user, quản lý nhóm, mute, forward, recall...
- WhatsApp và Instagram có trigger và action riêng (gửi chữ, media, tin thoại, thả cảm xúc, đang nhập, đã đọc; WhatsApp thêm vị trí, bình chọn và thành viên nhóm)
- Facebook Page: chạy workflow khi có tin nhắn mới hoặc bình luận mới; trả lời, nhắn riêng, ẩn bình luận, thả cảm xúc; có mẫu dựng sẵn
- Tích hợp logic, Google Sheets, AI, Telegram, Email, Notion và HTTP Request
- Có lịch sử chạy để kiểm tra và debug dễ dàng

### 5) Tích hợp phục vụ bán hàng
- POS: KiotViet, Haravan, Sapo, Nhanh.vn, Pancake POS — tra cứu, tạo đơn ngay trong hội thoại; webhook đơn hàng / khách hàng (xác thực bằng khoá) tự chạy workflow
- Vận chuyển: Ship Nhanh (ship.nhanh.vn): tạo vận đơn ngay trong hội thoại, so cước nhiều hãng (SPX Express, GHN, J&T Express, Viettel Post...), báo khách khi đơn đổi trạng thái
- Thanh toán: Sepay, Casso
- AI Assistant gợi ý trả lời, hỏi đáp trực tiếp trong hội thoại (xem mục 7)
- Dễ kết hợp thành quy trình bán hàng và chăm sóc khách hàng khép kín

### 6) Báo cáo, ERP và nhân viên
- Báo cáo tin nhắn, liên hệ, chiến dịch, workflow, AI, nhân viên
- ERP nội bộ gồm Task, Calendar, Notes; báo việc cho nhân viên qua Zalo (giao việc, sắp đến hạn, nghỉ phép)
- Mô hình boss ↔ nhân viên và phân quyền module, nhân viên chỉ thấy tài khoản được giao
- Nhân viên kết nối qua LAN hoặc Internet, tự kết nối lại, đồng bộ realtime cả sửa / xoá / cảm xúc
- Hỗ trợ theo dõi hiệu suất làm việc theo từng người và từng giai đoạn

### 7) Trợ lý AI (AI Assistant)
- Gợi ý trả lời thông minh trong hội thoại
- Hỏi đáp trực tiếp với AI ngay trong khung chat
- Tạo và sửa workflow tự động bằng câu lệnh tiếng Việt qua AI copilot, không cần kéo-thả
- Dùng node AI trong workflow để xây dựng chatbot trả lời tự động 24/7
- Hỗ trợ đa nền tảng AI: OpenAI, Claude, Gemini, Deepseek, Grok,... và các AI gateway local như 9Router, OpenRouter, v.v.

### 8) Ứng dụng, Public API & Webhook
- Public API v1 hơn 300 thao tác, API key theo quyền / tài khoản / IP / hạn dùng, nhật ký request
- Sự kiện realtime và webhook gửi ra có chữ ký, trang tài liệu + OpenAPI
- Cài và tự viết ứng dụng chạy ngay trong Deplao, có SDK và CLI (xem mục [Public API](#public-api))

<a id="mcp"></a>

### 9) Kết nối AI Agent (MCP)
- Mở **Công cụ → Kết nối AI Agent (MCP)** với bốn tab: **Kết nối**, **Nhật ký**, **Cài đặt** và **Giới thiệu** (tab Giới thiệu có các tình huống dùng thực tế)
- Hỗ trợ các agent: Claude Desktop, Claude Code, ChatGPT (app và Codex CLI), Cursor, VS Code (GitHub Copilot), Gemini CLI, Antigravity, Windsurf, Cline, Zed, LM Studio, n8n và JetBrains; Deplao tự điền file cấu hình của agent khi có thể, nếu không sẽ hiện cấu hình để bạn sao chép
- Agent có thể làm: đọc, tìm và tóm tắt chat lẫn nhóm chat trên mọi kênh và tài khoản; soạn sẵn câu trả lời vào ô soạn hoặc gửi luôn; thả cảm xúc, đánh dấu đã đọc và gắn nhãn; tra cứu khách hàng và thêm ghi chú; tạo công việc và lịch hẹn
- Tra cứu bán hàng, chỉ xem: giá, tồn kho, đơn của khách trong Nhanh.vn, KiotViet, Haravan, Sapo, Pancake POS và tiền đã về trong Casso, SePay; agent mở được cả PDF, Word, Excel khách gửi
- Tự động hoá, chiến dịch và báo cáo: dựng workflow và chạy các workflow bạn đã tạo; soạn chiến dịch nháp, mỗi khách có thể nhận một nội dung riêng (ví dụ lấy từ bảng tính của bạn); làm báo cáo như số lượng tin nhắn, tốc độ trả lời của từng nhân viên, đơn giao hàng Ship Nhanh và tiền thu hộ (COD)
- Kiểm soát và an toàn: tắt sẵn và chỉ chạy trên máy này (máy khác trong mạng nội bộ phải bật riêng); mỗi agent có một token và một bộ quyền riêng, thu hồi một chạm
- Chế độ gửi: **Soạn nháp**, **Hỏi trước khi gửi** (có thẻ duyệt cho từng tin nhắn hoặc lần chạy workflow) hoặc **Gửi ngay**; workflow AI tạo ra luôn ở trạng thái tắt và chiến dịch luôn là bản nháp cho tới khi bạn kiểm tra và bật; nhật ký ghi mọi lời gọi nhưng không lưu nội dung tin nhắn; trong workspace nhân viên, agent không bao giờ có nhiều quyền hơn nhân viên đó

### 10) Internet & Cloud (Cloudflare · Google Drive)
- Một chỗ cấu hình địa chỉ Internet (địa chỉ tạm, Cloudflare tự động, ngrok, Cloudflare thủ công) cho nhân viên ở xa, webhook và thanh toán
- Chọn kho lưu: Cloudflare R2 hoặc Google Drive (Google One) — đăng nhập Google trên trình duyệt, Deplao chỉ thấy file do chính nó tạo
- Lưu media lên kho đã chọn, tự lấy lại khi file trên máy thiếu, tuỳ chọn giải phóng ổ đĩa
- Sao lưu & đồng bộ DB lên kho đã chọn, mã hoá ngay trên máy; khôi phục sang máy mới hoặc máy dự phòng
- Mức sử dụng & chi phí: % phần miễn phí và ngưỡng tính phí, phí ước tính tháng này (R2), giải thích Ghi / Đọc / Tải xuống

<a id="bao-mat"></a>

## 🔒 Bảo mật & dữ liệu

Deplao ưu tiên kiến trúc chạy cục bộ trên máy người dùng:

- Tất cả dữ liệu tin nhắn, danh bạ, CRM, cài đặt và media được lưu trên máy
- Đăng nhập Zalo bằng QR Code, không lưu mật khẩu; phiên đăng nhập (cookie, token) chỉ lưu trên máy và được mã hoá bằng khoá của hệ điều hành (phiên Zalo, WhatsApp, Instagram, Telegram, token bot, cookie Messenger)
- Người dùng có thể đổi thư mục lưu trữ dữ liệu sang ổ đĩa khác khi cần
- Đám mây là tuỳ chọn và dùng tài khoản Cloudflare / Google của chính bạn (với Google Drive, Deplao chỉ được quyền với file do chính nó tạo); bản sao lưu DB được mã hoá trên máy trước khi tải lên
- Public API tắt sẵn, API key giới hạn theo quyền, tài khoản, IP; ứng dụng chỉ chạy trong phạm vi quyền đã duyệt
- Kết nối AI Agent (MCP) tắt sẵn và chỉ chạy trên máy này (máy khác trong mạng nội bộ phải bật riêng); mỗi AI agent một token và một bộ quyền riêng, thu hồi được một chạm; nhật ký không lưu nội dung tin nhắn; nội dung chat agent đọc đi tới nhà cung cấp AI của chính agent đó
- Nhân viên chỉ truy cập được tài khoản được giao; khoá hoặc đổi mật khẩu nhân viên là thu hồi phiên ngay
- Phù hợp với đội nhóm muốn kiểm soát dữ liệu nội bộ chặt chẽ hơn
- Deplao là công cụ quản lý tài khoản của chính bạn: hãy tuân thủ điều khoản của Zalo, Facebook, WhatsApp, Instagram, Telegram và quy định về bảo vệ dữ liệu cá nhân, không dùng để gửi tin rác hay thu thập dữ liệu trái phép

## 💻 Yêu cầu vận hành

- Kết nối Internet 24/7 ổn định để đồng bộ hội thoại và automation
- Nên để app hoạt động liên tục nếu dùng workflow hoặc vận hành đội nhóm

---

<a id="cong-nghe"></a>

## 🛠️ Công nghệ & ngôn ngữ sử dụng

Deplao hiện được xây dựng trên các công nghệ chính sau:

- **Thư viện kênh nhắn tin:** zca-js (Zalo), fbchat-v2 (Messenger, bridge Go dựa trên mautrix-meta), phần kết nối Deplao tự viết (Facebook Page, TypeScript), whatsmeow (WhatsApp, bridge Go), instameow của mautrix-meta (Instagram, bridge Go), GramJS (Telegram User), Telegram Bot API
- **AI Gateway:** 9router, OpenRouter hoặc kết nối trực tiếp OpenAI, Claude, Gemini...
- **Ngôn ngữ:** TypeScript, JavaScript, Go, SQL, HTML, CSS
- **Ứng dụng desktop:** Electron, React, Vite
- **Giao diện:** Tailwind CSS, PostCSS
- **Lưu trữ dữ liệu cục bộ:** SQLite qua `better-sqlite3`
- **State & UI chuyên biệt:** Zustand, React Flow, Recharts, Quill
- **Realtime & API:** Socket.IO, REST API v1 + OpenAPI, Webhook
- **Đám mây (tuỳ chọn):** Cloudflare Tunnel, Cloudflare R2, Google Drive API (Google One)
- **Tích hợp & automation:** Axios, Google APIs / Google Sheets, node-cron, Telegram Bot API, v.v.

---


<a id="cai-dat"></a>

## 📦 Cài đặt

<details open>
<summary>Tự build từ source</summary>

### Yêu cầu

- Windows 10/11, macOS (Apple Silicon / Intel), hoặc Ubuntu 20.04+
- Node.js 22.12 trở lên
- npm 9+

### Cài đặt

```powershell
npm install --legacy-peer-deps
```

### Chạy development

```powershell
npm run dev
```

### Build app

```powershell
npm run production
```

### Dữ liệu cục bộ

- Dữ liệu app dùng SQLite cục bộ
- Có thể đổi thư mục lưu trữ trong phần `Cài đặt`

</details>

## 🗺️ Sơ đồ kiến trúc & luồng hoạt động

---

### 1) Luồng Build

```mermaid
flowchart LR
    subgraph SRC["Source Code"]
        E("electron/\n*.ts")
        S("services/\n*.ts")
        R("src/ui/\n*.tsx")
        G("bridge-*/\nGo")
    end

    subgraph COMPILE["Compile"]
        TSC("tsc\ntsconfig.electron")
        VITE("vite build\n+ Tailwind CSS")
        GO("go build\nMessenger · WhatsApp\nInstagram bridges")
    end

    subgraph OUT["Output"]
        DE("dist-electron/\nmain · services · ipc")
        D("dist/\nindex.html · assets")
        B("bridge-*/build/\nbridge binaries")
    end

    subgraph PKG["Đóng gói"]
        EB(("electron\nbuilder"))
        WIN("Windows\n.exe / dir")
        MAC("macOS\n.dmg arm64 · x64")
        LIN("Linux\n.AppImage · .deb")
    end

    E & S --> TSC --> DE
    R --> VITE --> D
    G --> GO --> B
    DE & D & B --> EB --> WIN & MAC & LIN
```

---

### 2) Kiến trúc Runtime

```mermaid
mindmap
  root((Deplao))
    Main Process
      IPC Handlers
        login · zalo · facebook · telegram
        facebook page · whatsapp · instagram
        crm · workflow · erp
        api · mcp · plugins · cloudflare
      Services
        DatabaseService
        WorkspaceManager
        WorkflowEngineService
        CRMQueueService
        HttpRelayService
        ApiRouter · Webhook
        PluginManager
        AIAssistantService
    Renderer
      React Pages
        Dashboard
        Chat & Inbox
        CRM & Campaign
        Workflow Editor
        Tích hợp · Ứng dụng
        ERP · Settings
      Zustand State
        accountStore
        chatStore
        workspaceStore
        employeeStore
    Kênh nhắn tin
      zca-js · Zalo
      fbchat-v2 · Messenger
      Kết nối tự viết · Facebook Page
      GramJS · Telegram User
      Bot API · Telegram Bot
      whatsmeow · WhatsApp
      instameow · Instagram
    External APIs
      OpenAI · Claude · Gemini
      Google Sheets
      Nhanh.vn · KiotViet · Haravan
      Sapo · Pancake POS
      Casso · SePay
      Ship Nhanh
      Cloudflare Tunnel · R2
      Google Drive
```

---

### 3) Mô hình Boss ↔ Nhân viên (REST API)

```mermaid
flowchart TB
    subgraph BOSS["Máy BOSS - Local Workspace"]
        BZ("Tài khoản Zalo · Messenger · Facebook Page\nWhatsApp · Instagram · Telegram")
        BSV("Services\nCRM · ERP · AI · Workflow · Library")
        BSD[("SQLite DB\n+ Media Files")]
        BRL("Relay Server\nHTTP REST + Socket.IO :9900")
        BRS("REST API Handlers\n/api/query | /api/command\n/api/library | /api/media")
    end

    subgraph NET["Kết nối"]
        LAN("LAN\n192.168.x.x:9900")
        WAN("Internet\nCloudflare Tunnel / ngrok")
    end

    subgraph EMP["Nhân Viên - Remote Workspace"]
        EA("Deplao App\nEmployee Mode")
        DA("DataAccessor\ntự động routing")
        RQ("RestQueryService\nHTTP REST client")
        EP("Permission Filter\nerp · crm · workflow · ...")
        EU("UI\nchỉ thấy TK được gán")
        MC("Media Cache\nworkspace → Boss → CDN")
        EC("Employee Cache\nconversations · messages · labels")
    end

    BZ --> BSV
    BSV <--> BSD
    BSV --> BRL
    BRL --> BRS
    BRL <-->|HTTP REST + Socket.IO| LAN & WAN
    LAN <-->|HTTP fetch| RQ
    WAN <-->|HTTP fetch| RQ
    RQ -->|/api/query · /api/command| BRS
    RQ -->|/api/media| MC
    RQ -->|/api/library| BSV
    EA --> DA -->|boss mode → IPC| EU
    DA -->|employee → REST| RQ
    EA --> EP --> EU
    EA --> EC
    EA --> MC
```

> Nhân viên gọi dữ liệu qua **REST API** (HTTP fetch → Boss) thay vì sync toàn bộ DB. DataAccessor tự động routing: standalone/boss → IPC trực tiếp, employee → RestQueryService → Boss. Socket.IO cho realtime event, tự kết nối lại và nhận bù sự kiện bị lỡ. Media được cache local với cascade workspace → Boss → CDN. Mọi thao tác của nhân viên trên tài khoản chat đều chạy qua máy Boss, ở mọi kênh. Nhân viên ở xa kết nối qua địa chỉ Internet cố định (Cloudflare Tunnel) hoặc ngrok.

---

### 4) Đa tài khoản & Lưu trữ

```mermaid
flowchart LR
    subgraph ACCS["Tài khoản"]
        Z1("Zalo #1\nzca-js")
        ZN("Zalo #N\nzca-js")
        FB("Messenger\nfbchat-v2 bridge")
        FP("Facebook Page\nkết nối tự viết")
        TG("Telegram\nUser · Bot")
        WH("WhatsApp\nwhatsmeow bridge")
        IG("Instagram\ninstameow bridge")
    end

    subgraph STORE["Lưu trữ cục bộ"]
        DB[("SQLite\ndeplao-tool.db\nmessages · contacts\ncrm · workflow · erp")]
        MED("FileStorage\n~/media/\nảnh · video · file")
        ES("electron-store\n+ tệp phiên mã hoá\ncookies · tokens · settings")
    end

    subgraph WS["Workspace Manager"]
        WA("Local WS\nDefault")
        WB("Remote WS\nBoss")
        WC("Custom WS\npath tuỳ chỉnh")
    end

    subgraph CLOUD["Cloudflare R2 / Google Drive (tuỳ chọn)"]
        R2M("Media")
        R2B("Sao lưu DB\nmã hoá trên máy")
    end

    Z1 & ZN & FB & FP & TG & WH & IG -->|"tin nhắn · danh bạ"| DB
    Z1 & ZN & FB & FP & TG & WH & IG -->|"ảnh · video · file"| MED
    ES -->|"phiên đăng nhập"| Z1 & ZN & FB & FP & TG & WH & IG
    DB & ES <-->|"path resolve\nswitch workspace"| WS
    WA & WB & WC -.-|"mỗi WS = DB riêng"| DB
    MED -.->|"tải lên nền"| R2M
    DB -.->|"theo giờ / realtime"| R2B
```

> Mỗi **Workspace** có DB + media folder độc lập - đổi hoặc di chuyển sang ổ đĩa khác không mất dữ liệu. Media và DB có thể sao lưu thêm lên Cloudflare R2 hoặc Google Drive (Google One) của chính bạn để khôi phục sang máy mới.

---


<a id="public-api"></a>

## 🌐 Public API & Ứng dụng mở rộng

Deplao có **Public API v1** với hơn 300 thao tác (tài khoản, chat Zalo / Messenger / Facebook Page / WhatsApp / Instagram / Telegram, bài viết và bình luận của Page, nhóm, nhãn, danh bạ, CRM, workflow, tích hợp, ERP, AI, báo cáo, media, nhân viên) để kết nối website, n8n, phần mềm bán hàng hay hệ thống riêng của bạn. API chạy **ngay trên máy cài Deplao** (cổng mặc định `9900`) và **tắt sẵn** cho tới khi bạn bật. Mọi lời gọi đi qua đúng luồng của app: tin gửi bằng API vẫn hiện trong khung chat, lưu DB, kích hoạt workflow như khi bạn tự gửi.

### Bắt đầu nhanh

1. Mở **Công cụ → Ứng dụng, API & Webhook → API**, bật **API server**.
2. Bấm **Tạo API key**, chọn quyền (scope) và tài khoản được phép. Key `dpk_...` chỉ hiện một lần.
3. Gọi thử:

```bash
curl -H "Authorization: Bearer dpk_xxx" http://127.0.0.1:9900/api/v1/accounts
```

- Tài liệu đầy đủ (hướng dẫn, danh sách endpoint, nút "Thử gọi", lệnh curl): `http://127.0.0.1:9900/docs`
- OpenAPI cho Postman / Insomnia / sinh SDK: `http://127.0.0.1:9900/api/v1/openapi.json`
- Sự kiện realtime (Socket.IO, SSE, polling) và **webhook gửi ra** có chữ ký HMAC, tự thử lại
- Gọi từ xa (nhân viên, webhook nhận vào, thanh toán): dùng địa chỉ Internet ở **Cài đặt → Internet & Cloud**

### Ứng dụng tự phát triển

Ứng dụng (plugin) chạy ngay trong Deplao: trang riêng, panel trong khung chat, nút ở ô soạn tin, cài đặt riêng, node workflow và lịch chạy. Cài từ file zip hoặc thư mục, duyệt quyền trước khi chạy; ứng dụng chỉ gọi được API trong phạm vi quyền đã duyệt và trên các tài khoản được cấp. Bộ công cụ nằm trong thư mục [`packages/`](./packages): SDK `@deplao/plugin-sdk` và CLI `deplao-plugin`.

```bash
node packages/plugin-cli/bin/deplao-plugin.js create my-app --runtime web
node packages/plugin-cli/bin/deplao-plugin.js validate my-app
node packages/plugin-cli/bin/deplao-plugin.js pack my-app --out my-app.zip
```


---------------------------------------------------------------------------------------------------------------------------------------------

<a id="lien-he"></a>

## 📣 Liên hệ

- Báo lỗi, góp ý hoặc cần hỗ trợ: [Tạo issue tại đây](https://github.com/babyvibe/deplao-builder/issues)

---

<a id="giay-phep"></a>

## 📝 Giấy phép

Deplao là mã nguồn công khai theo giấy phép [PolyForm Shield 1.0.0](LICENSE): bạn được dùng, sửa và chia sẻ cho mọi mục
đích, kể cả chạy cho việc kinh doanh của mình, nhưng không được làm hay cung cấp sản phẩm cạnh tranh với Deplao.

- Bridge Messenger và Instagram (`src/bridge-e2ee`, `src/bridge-instagram`) và phần kết nối Facebook Page
  (`src/services/facebookPage`) theo AGPL-3.0. Các phần của bên thứ ba khác ghi trong
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Giấy phép không bao gồm tên và logo Deplao: xem [TRADEMARKS.md](TRADEMARKS.md).

---
