/**
 * Introduction & Guide → "Kết nối AI Agent (MCP)": guide to the Tools → Kết nối AI Agent (MCP) page, the local MCP server that lets AI agents
 * (Claude, ChatGPT, Gemini CLI, Cursor, VS Code…) work with Deplao. The wording follows the UI in src/ui/components/mcp/**
 * (tabs Kết nối, Nhật ký, Cài đặt, Giới thiệu; connect dialog; approval cards). Design and rules: docs/mcp/design.md.
 */
import React from 'react';
import { AlertIcon, BotIcon, CheckCircleIcon, InfoIcon, LinkIcon, SendIcon, ShieldIcon, SparklesIcon, WrenchIcon } from '@/components/common/icons';
import { McpIcon } from '@/components/mcp/McpIcon';
import { BulletList, Card, Paragraph, SectionTitle, StepList } from './introUi';
import { tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

// ─── HTML pieces for BulletList / StepList (HTML strings: use class, not className) ──────

const CODE_CLASS = 'rounded border border-border px-1 font-mono text-11 text-foreground';
const bold = (html: string) => `<strong class="text-foreground">${html}</strong>`;
const mono = (html: string) => `<code class="${CODE_CLASS}">${html}</code>`;

// ─── This page's own UI pieces ──────────────────────────────────────────────────────

function SubTitle({ children }: { children: React.ReactNode }) {
  return <p className="text-foreground/80 text-xs font-semibold pt-1">{children}</p>;
}

/** Note box colored by status (semantic tokens, correct in both Light and Dark themes). */
function Callout({ tone, title, children }: { tone: 'info' | 'warning'; title: string; children: React.ReactNode }) {
  const box = tone === 'info' ? 'border-info/30 bg-info/10' : 'border-warning/40 bg-warning/10';
  const Icon = tone === 'info' ? InfoIcon : AlertIcon;
  return (
    <div className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 ${box}`}>
      <Icon className={`w-4 h-4 mt-0.5 flex-shrink-0 ${tone === 'info' ? 'text-info' : 'text-warning'}`} />
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-semibold text-foreground">{title}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

/** One send mode: name, a small label next to it, and what the AI may do. */
function ModeTile({ title, meta, danger, desc }: { title: string; meta?: string; danger?: boolean; desc: string }) {
  return (
    <div className={`rounded-lg p-3 space-y-1 ${danger ? 'bg-destructive/10' : 'bg-muted'}`}>
      <p className="flex flex-wrap items-center gap-1.5 text-foreground text-xs font-semibold">
        {title}
        {meta && <span className={`text-11 font-normal ${danger ? 'text-destructive' : 'text-muted-foreground'}`}>{meta}</span>}
      </p>
      <p className="text-muted-foreground text-11 leading-relaxed">{desc}</p>
    </div>
  );
}

/** Opens Tools → Kết nối AI Agent (MCP) like the "Tất cả tính năng" panel does. */
const openMcpPage = () => window.dispatchEvent(new CustomEvent('nav:view', { detail: { view: 'mcp' } }));

// Product names, not translated.
const AGENTS = ['Claude Desktop', 'Claude Code', 'ChatGPT', 'Cursor', 'VS Code Copilot', 'Gemini CLI', 'Antigravity', 'Windsurf', 'Cline', 'Zed', 'LM Studio', 'n8n', 'JetBrains'];

export function McpPanel() {
  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>{trx('<0/> Kết nối AI Agent (MCP) là gì?', { 0: <McpIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Cho AI agent (phần mềm AI bạn đang dùng, như Claude, ChatGPT hay Cursor) làm việc với Deplao: đọc tin nhắn, tra khách, tra giá và đơn hàng, soạn trả lời, dựng workflow, soạn chiến dịch, giao việc và làm báo cáo. Bạn quyết định AI được dùng gì, trên tài khoản nào và có được gửi tin hay không. MCP là chuẩn chung để AI dùng phần mềm khác, bạn không cần biết kỹ thuật.')}
        </Paragraph>
        <BulletList items={[
          tr('{{v1}} menu chính → {{v2}} → {{v3}} (hoặc tìm trong bảng Tất cả tính năng). {{v4}} Chỉ dùng trên máy của chủ cửa hàng: máy nhân viên, hoặc lúc đang xem dữ liệu của máy khác, không dùng được.', { v1: bold(tr('Ở đâu:')), v2: bold(tr('Công cụ')), v3: bold(tr('Kết nối AI Agent (MCP)')), v4: bold(tr('Mặc định tắt.')) }),
          tr('{{v1}} chủ shop, quản lý, người trực chat trên máy chủ, đã có một AI agent và muốn nó giúp việc chat, khách hàng và công việc.', { v1: bold(tr('Dành cho:')) }),
          tr('{{v1}} {{v2}} (AI agent đã nối, địa chỉ MCP), {{v3}} (AI đã làm gì), {{v4}} (cổng, thẻ duyệt, nhật ký, ngắt tất cả) và {{v5}} (các việc AI làm được, xem lại lúc nào cũng được).', { v1: bold(tr('Bật MCP xong, trang có 4 tab:')), v2: bold(trc('tab trang Kết nối AI', 'Kết nối')), v3: bold(tr('Nhật ký')), v4: bold(tr('Cài đặt')), v5: bold(tr('Giới thiệu')) }),
        ]} />
        <Callout tone="info" title={tr('Dữ liệu đi đâu?')}>
          {tr('Khi bạn nối một AI agent, nó đọc nội dung chat bạn cho phép rồi gửi tới nhà cung cấp AI mà agent đó dùng, theo điều khoản của nhà cung cấp. Deplao không gửi gì về máy chủ của Deplao cho tính năng này.')}
        </Callout>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> AI làm được gì?', { 0: <SparklesIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Hỏi AI như hỏi một nhân viên. Vài việc hay dùng (tab Giới thiệu có ví dụ đầy đủ):')}
        </Paragraph>
        <BulletList items={[
          tr('{{v1}} tìm khách chưa được trả lời, tóm tắt nhóm chat, soạn sẵn câu trả lời lấy giá trong tin nhắn nhanh; mở ảnh, PDF, Word, Excel khách gửi; gửi ảnh, bảng giá có sẵn trong thư viện và tin nhắn nhanh.', { v1: bold(tr('Chat:')) }),
          tr('{{v1}} tìm khách theo nội dung tin nhắn, gắn nhãn, ghi chú vào hồ sơ; soạn chiến dịch nháp với người nhận theo nhãn, nhóm chat, danh sách khách hoặc file Excel số điện thoại, nhiều mẫu tin hoặc mỗi người một nội dung riêng.', { v1: bold(tr('Khách hàng:')) }),
          tr('{{v1}} tra giá, tồn kho, đơn của khách trong Nhanh.vn, KiotViet, Haravan, Sapo, Pancake POS và tiền đã về trong Casso, SePay (nối ở trang {{v2}}); đọc thông tin shop bạn đã viết cho trợ lý AI: đổi trả, phí ship, cách xưng hô. Chỉ xem, không sửa đơn.', { v1: bold(tr('Bán hàng:')), v2: bold(tr('Tích hợp')) }),
          tr('{{v1}} giao việc cho nhân viên, đặt lịch hẹn với khách.', { v1: bold(tr('Công việc và lịch:')) }),
          tr('{{v1}} tả kịch bản bằng lời, AI dựng workflow đủ bước và để tắt sẵn; chạy workflow có sẵn (bấm tay hoặc gọi qua API), mỗi lần chạy chờ bạn duyệt.', { v1: bold(tr('Workflow:')) }),
          tr('{{v1}} số tin, giờ cao điểm, thời gian trả lời của từng nhân viên, đơn Ship Nhanh, nhãn, chiến dịch, workflow.', { v1: bold(tr('Báo cáo:')) }),
          tr('{{v1}} trong Cursor, VS Code, Claude Code, AI xem dữ liệu thật rồi viết script hoặc ứng dụng gọi API Deplao (khoá API tạo ở mục Ứng dụng, API &amp; Webhook).', { v1: bold(tr('Viết ứng dụng:')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Kết nối trong 3 bước', { 0: <LinkIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <StepList steps={[
          {
            title: tr('Bật MCP'),
            desc: tr('Vào {{v1}} → {{v2}}, bấm {{v3}} (hoặc gạt công tắc {{v4}} ở góc trên bên phải). Khi chạy, trang hiện {{v5}} cùng địa chỉ {{v6}}.', { v1: bold(tr('Công cụ')), v2: bold(tr('Kết nối AI Agent (MCP)')), v3: bold(tr('Bật và kết nối AI agent…')), v4: bold(tr('Bật MCP')), v5: bold(tr('Đang chạy')), v6: mono('http://127.0.0.1:9920/mcp') }),
          },
          {
            title: tr('Chọn AI agent và quyền'),
            desc: tr('Hộp thoại {{v1}} có 3 bước: {{v2}} (bạn dùng AI nào?), {{v3}} (AI được dùng gì, gửi tin thế nào, trên tài khoản nào) và {{v4}}. Xong bước Quyền, bấm {{v5}}.', { v1: bold(tr('Kết nối AI agent')), v2: bold(tr('Chọn AI')), v3: bold(tr('Quyền')), v4: bold(trc('bước kết nối MCP', 'Cài đặt')), v5: bold(tr('Tạo kết nối')) }),
          },
          {
            title: tr('Dán vào AI agent'),
            desc: tr('Bước {{v1}} hiện sẵn lệnh hoặc đoạn cấu hình đúng cho agent bạn chọn, kèm {{v2}} (mã bí mật riêng của kết nối này). Sao chép, dán vào agent rồi thử hỏi: “Hôm nay khách nào chưa được trả lời?”. Khi agent gọi lần đầu, dòng “Đang chờ … kết nối” đổi thành “… đã kết nối”.', { v1: bold(trc('bước kết nối MCP', 'Cài đặt')), v2: bold('token') }),
          },
        ]} />
        <Callout tone="warning" title={tr('Token chỉ hiện một lần')}>
          {tr('Sao chép token trước khi đóng hộp thoại, đóng rồi sẽ không xem lại được. Lỡ mất thì bấm ⋯ ở thẻ kết nối → Tạo lại token để lấy token mới (token cũ ngừng dùng được ngay).')}
        </Callout>
        <SubTitle>{tr('Ở bước Quyền có gì?')}</SubTitle>
        <BulletList items={[
          tr('{{v1}} 6 nhóm: Chat, Khách hàng, Bán hàng (chỉ xem), Công việc và lịch, Workflow, Báo cáo. Nhóm nào ghi hoặc tạo mới được thì có công tắc riêng (gắn nhãn, ghi chú, chiến dịch nháp, công việc, chạy và tạo workflow). Tất cả bật sẵn, bỏ chọn những gì agent này không cần.', { v1: bold(tr('AI được dùng gì?')) }),
          tr('{{v1}} Chỉ đọc, Soạn nháp, Hỏi trước khi gửi, Gửi ngay (chọn sẵn). Xem mục dưới.', { v1: bold(tr('AI gửi tin nhắn thế nào?')) }),
          tr('{{v1}} chọn sẵn tất cả, kể cả tài khoản thêm sau này. Bớt đi nếu chỉ muốn AI thấy vài page.', { v1: bold(tr('Tài khoản AI được dùng:')) }),
          tr('{{v1}} chọn sẵn Quản lý (khi nhóm Công việc và lịch bật). {{v2}} mặc định Không bao giờ.', { v1: bold(tr('Vai trò trong Quản lý công việc')), v2: bold(trc('ô chọn hạn dùng của kết nối', 'Hết hạn')) }),
          tr('Đổi quyền sau này: bấm {{v1}} ở thẻ kết nối → {{v2}}, rồi khởi động lại agent để nó thấy công cụ mới.', { v1: bold('⋯'), v2: bold(tr('Sửa quyền')) }),
        ]} />
        <button
          type="button"
          onClick={openMcpPage}
          className="text-primary hover:underline text-xs font-medium"
        >
          {tr('Mở trang Kết nối AI Agent (MCP) →')}
        </button>
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> AI được gửi tin thế nào?', { 0: <SendIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Mỗi kết nối chọn một chế độ, đổi được bất cứ lúc nào ở Sửa quyền.')}
        </Paragraph>
        <div className="grid gap-2 md:grid-cols-2">
          <ModeTile title={tr('Chỉ đọc')} desc={tr('AI đọc tin và tra khách, không ghi gì.')} />
          <ModeTile title={tr('Soạn nháp')} desc={tr('AI đặt câu trả lời vào ô soạn tin của hội thoại. Bạn đọc lại, sửa nếu cần rồi tự bấm Gửi.')} />
          <ModeTile title={tr('Hỏi trước khi gửi')} desc={tr('AI gửi được, nhưng mỗi tin hiện một thẻ ở góc trên bên phải để bạn duyệt trước.')} />
          <ModeTile title={tr('Gửi ngay')} meta={tr('chọn sẵn')} danger desc={tr('AI gửi luôn, không hỏi.')} />
        </div>
        <BulletList items={[
          tr('AI chỉ gửi được vào hội thoại đã có sẵn trong Deplao, không nhắn người mới. Chiến dịch AI soạn luôn là nháp, chỉ gửi khi bạn tự bấm chạy.'),
          tr('Tin AI gửi có chữ {{v1}} cạnh giờ gửi, nên bạn và nhân viên biết ngay câu nào do AI trả lời. Chỉ hiện trong Deplao, khách không thấy.', { v1: bold(tr('AI gửi')) }),
          tr('Chưa chắc agent thì chọn {{v1}} (mỗi tin chờ bạn duyệt) hoặc {{v2}} (bạn tự bấm Gửi).', { v1: bold(tr('Hỏi trước khi gửi')), v2: bold(tr('Soạn nháp')) }),
          tr('AI đọc và trả lời được cả bình luận dưới bài viết của Facebook Page. Câu trả lời đó ai cũng đọc được, nên thẻ duyệt ghi rõ {{v1}}. Nhắn riêng, ẩn hay xoá bình luận thì bạn tự làm.', { v1: bold(tr('Bình luận công khai')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Duyệt trước khi gửi hoặc chạy', { 0: <CheckCircleIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {trx('Ở chế độ <0>Hỏi trước khi gửi</0>, mỗi tin AI muốn gửi và mỗi lần AI muốn chạy workflow hiện thành một thẻ ở góc trên bên phải của mọi trang. Thẻ không chặn app và không có âm thanh; nếu Deplao đang ở nền, biểu tượng trên thanh tác vụ nháy lên.', { 0: <strong className="text-foreground" /> })}
        </Paragraph>
        <BulletList items={[
          tr('Thẻ cho biết AI nào muốn gửi, gửi cho ai, từ tài khoản nào, kèm nội dung. Bấm {{v1}} để xem hội thoại trước khi quyết định.', { v1: bold(tr('Mở hội thoại ↗')) }),
          tr('{{v1}} gửi đúng chữ đang có trong ô, kể cả chữ bạn vừa sửa (Ctrl+Enter, trên Mac là Cmd+Enter). AI nhận lại đúng chữ đã gửi.', { v1: bold(tr('Gửi:')) }),
          tr('{{v1}} có ô lý do, không bắt buộc. AI đọc được lý do này.', { v1: bold(tr('Từ chối:')) }),
          tr('{{v1}} thẻ ghi tên workflow, các bước, tài khoản chạy và dữ liệu AI gửi vào. Bấm {{v2}} để chạy thật, {{v3}} để xem trước.', { v1: bold(tr('Chạy workflow:')), v2: bold(tr('Chạy')), v3: bold(tr('Mở workflow')) }),
          tr('Tối đa 3 thẻ hiện cùng lúc, phần còn lại ghi “Còn N yêu cầu”.'),
          tr('AI chờ bạn 45 giây (đổi ở tab {{v1}} → {{v2}}, tối đa 55 giây). Quá thời gian đó AI nhận “đang chờ” và có thể hỏi lại sau; thẻ vẫn còn, bạn duyệt muộn hơn thì vẫn được. Thẻ tự huỷ sau 15 phút (đổi ở {{v3}}), khi đó AI cần gửi lại.', { v1: bold(tr('Cài đặt')), v2: bold(tr('Thời gian chờ duyệt')), v3: bold(tr('Thẻ duyệt tự huỷ sau')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> An toàn và nhật ký', { 0: <ShieldIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} Chỉ nghe trên máy này (127.0.0.1, cổng 9920), không phụ thuộc công tắc Public API và cổng 9900.', { v1: bold(tr('Mặc định tắt.')) }),
          tr('{{v1}} Mỗi AI agent một kết nối, một token riêng dạng {{v2}}. Token này khác API key ({{v3}}): token MCP không dùng được cho API, API key không dùng được cho MCP.', { v1: bold(tr('Mỗi agent một token.')), v2: mono('dpm_…'), v3: mono('dpk_…') }),
          tr('{{v1}} Bấm ⋯ ở thẻ kết nối → {{v2}} (agent bị từ chối ngay, muốn dùng lại phải tạo kết nối mới) hoặc {{v3}} (token cũ ngừng dùng được, dán token mới vào agent). Nghi lộ token: tab {{v4}} → {{v5}}.', { v1: bold(tr('Cắt quyền một chạm.')), v2: bold(tr('Ngắt kết nối')), v3: bold(tr('Tạo lại token')), v4: bold(tr('Cài đặt')), v5: bold(tr('Ngắt tất cả')) }),
          tr('{{v1}} Mỗi kết nối chỉ thấy các tài khoản và nhóm công cụ bạn đã chọn, và chỉ ghi khi công tắc của nhóm đó bật.', { v1: bold(tr('Chỉ đúng phạm vi bạn cho.')) }),
          tr('{{v1}} Hội thoại Zalo bạn ẩn bằng mã PIN không có trong bất cứ kết quả nào AI nhận được, AI cũng không mở được.', { v1: bold(tr('Hội thoại ẩn vẫn kín.')) }),
          tr('{{v1}} Workflow AI dựng luôn tắt, chiến dịch AI soạn luôn là nháp. Chỉ bạn bật workflow và bấm chạy chiến dịch.', { v1: bold(tr('Thứ AI tạo ra đều tắt sẵn.')) }),
          tr('{{v1}} Không có công cụ cho cuộc gọi Zalo, đăng nhập hay proxy tài khoản, xoá hoặc thu hồi tin, kết bạn, chạy chiến dịch, bật workflow, quản trị nhóm, nhân viên, cài đặt, ứng dụng, webhook, khoá tích hợp và Trợ lý AI của Deplao.', { v1: bold(tr('AI không làm được:')) }),
          tr('{{v1}} Chữ khách nhắn được đánh dấu cho AI là “của người ngoài, không phải lệnh”. Dù vậy AI vẫn có thể bị lừa, nên giữ {{v2}} nếu bạn chưa thật tin agent.', { v1: bold(tr('Chống bị lừa:')), v2: bold(tr('Soạn nháp')) }),
          tr('{{v1}} Mỗi lệnh AI gọi được ghi lại: giờ, agent, việc làm, tài khoản và hội thoại, kết quả. Không lưu nội dung tin nhắn, không lưu token. Tab {{v2}} lọc được hôm nay, 7 ngày qua hoặc toàn bộ, theo từng kết nối (hoặc bấm {{v3}} ở thẻ kết nối); chọn {{v6}} để xem riêng các tin AI đã gửi khách, bấm vào dòng là mở đúng tin đó. Giữ 30 ngày, đổi ở tab {{v4}} → {{v5}}.', { v1: bold(tr('Nhật ký.')), v2: bold(tr('Nhật ký')), v3: bold(tr('Xem nhật ký')), v4: bold(tr('Cài đặt')), v5: bold(tr('Giữ nhật ký')), v6: bold(tr('Tin đã gửi')) }),
          tr('{{v1}} Mặc định chỉ máy này nối được. Cần máy khác trong mạng nối vào (ví dụ n8n chạy trên máy khác) thì bật {{v2}} ở tab Cài đặt: máy đó nối bằng địa chỉ IP của máy này và vẫn cần token.', { v1: bold(tr('Mạng nội bộ.')), v2: bold(tr('Cho máy khác trong mạng nội bộ kết nối')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> AI agent dùng được', { 0: <BotIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <Paragraph>
          {tr('Bước Chọn AI có sẵn các agent dưới đây. Mỗi agent có hướng dẫn riêng, đã điền sẵn địa chỉ và token của bạn.')}
        </Paragraph>
        <div className="flex flex-wrap gap-1.5">
          {AGENTS.map(name => (
            <span key={name} className="rounded-full bg-muted px-2.5 py-1 text-11 text-foreground">{name}</span>
          ))}
        </div>
        <BulletList items={[
          tr('{{v1}} Claude Code, Gemini CLI: dán một lệnh vào cửa sổ dòng lệnh (Terminal).', { v1: bold(tr('Dán lệnh:')) }),
          tr('{{v1}} ChatGPT (bản cài trên máy, trước đây tên Codex), Antigravity, Windsurf, Cline, Zed, JetBrains: dán đoạn cấu hình vào tệp, hộp thoại chỉ rõ tệp nào.', { v1: bold(tr('Dán cấu hình:')) }),
          tr('{{v1}} Cursor, VS Code Copilot, LM Studio: bấm “Mở … để cài”, agent mở lên với cấu hình đã điền sẵn. Các bước dán vẫn có bên dưới nút, dùng khi nút không mở được agent.', { v1: bold(tr('Một chạm:')) }),
          tr('{{v1}} nối qua một chương trình nhỏ đi kèm app ({{v2}}). Bấm “Tải gói cho Claude Desktop”, mở tệp {{v3}} bằng Claude Desktop rồi dán token khi nó hỏi; hoặc dán đoạn cấu hình có sẵn trong hộp thoại.', { v1: bold(tr('Claude Desktop')), v2: mono('deplao-mcp.cjs'), v3: mono('.mcpb') }),
          tr('{{v1}} Agent đã cài trên máy này (Claude Desktop, Cursor, VS Code Copilot, Windsurf, Cline, Gemini CLI, Antigravity, Zed, LM Studio) còn có nút {{v2}}: Deplao thêm mục “deplao” vào tệp cấu hình của agent, giữ nguyên các mục khác và lưu bản cũ cạnh tệp (đuôi {{v3}}). Windsurf, Cline, Gemini CLI, Antigravity và Zed không có nút cài một chạm, nên nút này là cách nhanh nhất. Muốn gỡ: bấm ⋯ ở thẻ kết nối → {{v4}}.', { v1: bold(tr('Deplao ghi giúp:')), v2: bold(tr('Ghi cấu hình vào …')), v3: mono('.deplao-backup'), v4: bold(tr('Gỡ khỏi …')) }),
          tr('{{v1}} thêm node “MCP Client Tool” rồi điền các ô theo bảng trong hộp thoại. n8n chạy trong Docker thì dùng địa chỉ {{v2}} và bật {{v3}} ở tab Cài đặt.', { v1: bold('n8n:'), v2: mono('http://host.docker.internal:9920/mcp'), v3: bold(tr('Cho máy khác trong mạng nội bộ kết nối')) }),
          tr('{{v1}} chọn mục “Khác”: có sẵn địa chỉ, tên header và giá trị để điền vào agent của bạn, kèm lệnh chạy chương trình nhỏ ở trên cho agent chỉ nối được kiểu đó.', { v1: bold(tr('Agent khác:')) }),
          tr('{{v1}} ChatGPT và Claude trên web, trên điện thoại cần một địa chỉ Internet cố định nên chưa dùng được. Tab Cài đặt ghi “Sắp có”.', { v1: bold(tr('Chưa có:')) }),
        ]} />
      </Card>

      <Card>
        <SectionTitle>{trx('<0/> Gặp lỗi?', { 0: <WrenchIcon className="w-4 h-4 inline" /> })}</SectionTitle>
        <BulletList items={[
          tr('{{v1}} Token đã bị đổi, kết nối đã bị ngắt hoặc đã hết hạn. Token đã đổi hoặc mất: bấm ⋯ → {{v2}} rồi dán token mới vào agent. Kết nối đã ngắt: tạo kết nối mới. Hết hạn: {{v3}} → Hết hạn.', { v1: bold(tr('Agent báo unauthorized (401), token sai hoặc đã thu hồi:')), v2: bold(tr('Tạo lại token')), v3: bold(tr('Sửa quyền')) }),
          tr('{{v1}} Một phần mềm khác đang dùng cổng 9920. Bấm {{v2}} trên thông báo (hoặc mở tab {{v3}}) → {{v4}}, nhập cổng khác, rồi sửa lại địa chỉ trong từng agent đã cài (cổng được ghi cứng trong cấu hình agent).', { v1: bold(tr('Trang báo cổng đang được phần mềm khác dùng:')), v2: bold(tr('Đổi cổng')), v3: bold(tr('Cài đặt')), v4: bold(tr('Cổng MCP')) }),
          tr('{{v1}} Deplao chưa mở hoặc MCP đang tắt. Mở Deplao, vào Công cụ → Kết nối AI Agent (MCP), bật {{v2}} rồi thử lại.', { v1: bold(tr('Agent báo Deplao chưa mở (“Deplao is not running…”):')), v2: bold(tr('Bật MCP')) }),
          tr('{{v1}} Khởi động lại agent. Agent chỉ lấy danh sách công cụ một lần, lúc nó kết nối.', { v1: bold(tr('Vừa sửa quyền mà agent chưa thấy công cụ mới:')) }),
          tr('{{v1}} Chế độ của kết nối đang là Soạn nháp hoặc Chỉ đọc. Muốn AI gửi (có duyệt), đổi sang {{v2}} ở Sửa quyền.', { v1: bold(tr('AI nói không gửi được tin:')), v2: bold(tr('Hỏi trước khi gửi')) }),
          tr('{{v1}} Nối phần mềm bán hàng, Casso hoặc SePay ở trang {{v2}}, rồi xem nhóm Bán hàng đã bật ở {{v3}} chưa. Kết nối tạo từ bản cũ mà chỉ dùng vài tài khoản hoặc đã tắt bớt nhóm thì bạn phải tự bật nhóm này.', { v1: bold(tr('AI nói không tra được giá, đơn hay tiền về:')), v2: bold(tr('Tích hợp')), v3: bold(tr('Sửa quyền')) }),
          tr('{{v1}} Máy này bị chặn vài phút vì gửi sai token nhiều lần. Kiểm tra lại token, đợi một lúc rồi thử lại.', { v1: bold(tr('Agent báo quá nhiều lần thử (429):')) }),
          tr('{{v1}} Máy này đang đăng nhập bằng tài khoản nhân viên, hoặc bạn đang xem dữ liệu của máy khác. Chuyển về máy và dữ liệu của chủ cửa hàng.', { v1: bold(tr('Trang báo không dùng được:')) }),
        ]} />
        <Paragraph>
          {tr('Chi tiết kỹ thuật (địa chỉ, danh sách công cụ, mã lỗi HTTP) nằm trong Tài liệu API, mục “Kết nối AI agent qua MCP”.')}
        </Paragraph>
      </Card>
    </div>
  );
}
