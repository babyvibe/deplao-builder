/**
 * The use cases of the MCP intro ("Một ngày với AI agent"): what a person asks an AI agent, which Deplao tools the agent
 * calls, and what happens in Deplao. Pure data so a test can check that every tool named here is a real tool of the MCP
 * server: the intro never promises what the tools cannot do.
 */
import { tr } from '../../../shared/i18n';

export interface McpUseCase {
  id: string;
  /** Time of day on the pill, like the "Một ngày làm việc" section of deplaoapp.com. */
  time: string;
  title: string;
  /** One sentence under the title. */
  summary: string;
  /** Catalog id of the agent shown in the mock window (src/shared/mcp/clientCatalog.ts). */
  agentId: string;
  /** What the person types to the agent. */
  prompt: string;
  /** MCP tools the agent calls, in order (names of the server catalog). */
  tools: string[];
  /** The answer of the agent. */
  reply: string;
  /** What Deplao does, two short points. */
  points: string[];
  /** Why the person stays in control. */
  control: string;
  /** Permission groups this needs (all on by default). */
  needs: string;
}

export function mcpUseCases(): McpUseCase[] {
  return [
    {
      id: 'unreplied',
      time: '08:00',
      title: tr('Khách nào chưa được trả lời?'),
      summary: tr('AI đọc hết hội thoại mới trên mọi tài khoản và soạn sẵn câu trả lời cho từng khách.'),
      agentId: 'claude-desktop',
      prompt: tr('Sáng nay khách nào nhắn mà chưa được trả lời? Soạn sẵn câu trả lời cho từng người, giá lấy trong tin nhắn nhanh.'),
      tools: ['list_conversations', 'get_conversation', 'list_quick_replies', 'draft_reply'],
      reply: tr('Có 6 khách chưa được trả lời. Mình đã soạn sẵn 6 câu trả lời vào ô soạn tin, bạn xem lại rồi bấm Gửi nhé.'),
      points: [tr('Lọc hội thoại chưa trả lời trên Zalo, Messenger, Telegram…'), tr('Câu trả lời nằm sẵn trong ô soạn tin của từng khách')],
      control: tr('AI chỉ soạn nháp. Bạn tự bấm Gửi.'),
      needs: tr('Chat, chế độ Soạn nháp'),
    },
    {
      id: 'customers',
      time: '09:00',
      title: tr('Phân tích khách hàng'),
      summary: tr('Hỏi bằng lời thường, AI tìm trong toàn bộ tin nhắn rồi gắn nhãn, ghi chú cho đúng khách.'),
      agentId: 'codex',
      prompt: tr('Tuần này khách nào hỏi giá mà mình chưa báo giá? Gắn nhãn "Cần báo giá" và ghi chú vào hồ sơ từng người.'),
      tools: ['search_messages', 'get_conversation', 'update_conversation_labels', 'add_contact_note'],
      reply: tr('Có 9 khách hỏi giá mà chưa được báo giá. Mình đã gắn nhãn "Cần báo giá" và ghi chú cho từng người.'),
      points: [tr('Tìm theo nội dung trên mọi kênh, mọi tài khoản'), tr('Gắn nhãn, ghi chú thẳng vào hồ sơ khách')],
      control: tr('Gắn nhãn và ghi chú chỉ làm được khi bạn cho phép.'),
      needs: tr('Chat, Khách hàng, sửa hội thoại, ghi chú khách'),
    },
    {
      id: 'shop',
      time: '09:30',
      title: tr('Tra giá, tra đơn, tiền về'),
      summary: tr('Khách hỏi còn hàng không, đơn tới đâu, nhận được tiền chưa: AI tra ngay trong phần mềm bán hàng rồi soạn câu trả lời.'),
      agentId: 'gemini-cli',
      prompt: tr('Chị Lan hỏi đơn của chị tới đâu và áo thun đen size M còn không. Tra giúp mình rồi soạn câu trả lời.'),
      tools: ['list_conversations', 'shop_lookup', 'draft_reply'],
      reply: tr('Đơn của chị Lan đang giao. Áo thun đen size M còn 12 cái, giá 159.000đ. Mình đã soạn câu trả lời vào ô soạn tin, bạn xem lại rồi bấm Gửi nhé.'),
      points: [tr('Tra trong Nhanh.vn, KiotViet, Haravan, Sapo, Pancake POS; tiền về qua Casso, SePay'), tr('Theo đúng đổi trả, phí ship, cách xưng hô bạn đã viết cho trợ lý AI')],
      control: tr('AI chỉ xem, không sửa đơn, không đổi giá.'),
      needs: tr('Bán hàng, Chat'),
    },
    {
      id: 'workflow',
      time: '10:00',
      title: tr('Tạo kịch bản tự động'),
      summary: tr('Tả kịch bản bằng lời, AI dựng workflow đủ bước như bạn tự kéo thả.'),
      agentId: 'claude-desktop',
      prompt: tr('Tạo workflow cho Zalo shop: khách nhắn "giá" thì gửi bảng giá, khách nhắn "ship" thì báo phí giao hàng.'),
      tools: ['list_workflow_node_types', 'create_workflow'],
      reply: tr('Đã tạo workflow "Trả lời hỏi giá, hỏi ship" và để tắt sẵn. Bạn mở trang Workflow xem lại rồi bật nhé.'),
      points: [tr('Đủ bước: khi nhận tin, rẽ nhánh theo từ khoá, gửi tin'), tr('Mở trong trình soạn workflow như workflow bạn tự làm')],
      control: tr('Workflow AI tạo luôn tắt. Chỉ chạy khi bạn bật.'),
      needs: tr('Workflow, tạo workflow mới'),
    },
    {
      id: 'campaign',
      time: '11:00',
      title: tr('Lên chiến dịch'),
      summary: tr('AI chọn người nhận và viết nhiều mẫu tin, bạn chỉ việc xem lại rồi bấm chạy.'),
      agentId: 'codex',
      prompt: tr('Soạn chiến dịch tri ân khách có nhãn VIP: 3 mẫu tin khác nhau, có gọi tên khách, mỗi tin cách nhau 1 phút.'),
      tools: ['list_labels', 'create_campaign'],
      reply: tr('Đã tạo chiến dịch nháp "Tri ân khách VIP": 48 người nhận, 3 mẫu tin. Bạn vào CRM, tab Chiến dịch để xem rồi bấm chạy.'),
      points: [tr('Người nhận theo nhãn, nhóm chat, danh sách khách hoặc file Excel số điện thoại'), tr('Mỗi khách nhận một mẫu tin có tên riêng, hoặc nội dung riêng từng người')],
      control: tr('Chiến dịch AI soạn luôn là nháp. Không gửi tin nào cho tới khi bạn bấm chạy.'),
      needs: tr('Khách hàng, tạo chiến dịch nháp'),
    },
    {
      id: 'groups',
      time: '13:30',
      title: tr('Đọc nhóm chat'),
      summary: tr('Nhóm vài trăm tin mỗi ngày? AI đọc và tóm tắt theo người, theo việc.'),
      agentId: 'gemini-cli',
      prompt: tr('Tóm tắt nhóm "Đại lý sỉ" hôm nay: ai đặt hàng, ai phàn nàn, việc gì mình phải làm.'),
      tools: ['list_conversations', 'get_conversation', 'search_messages'],
      reply: tr('Hôm nay 4 đại lý đặt hàng, 1 người phàn nàn giao chậm. Việc cần làm: gọi lại anh Tùng trước 15h.'),
      points: [tr('Đọc nhóm Zalo, Telegram, Messenger…'), tr('Tóm tắt, tìm lại tin cũ chỉ bằng một câu hỏi')],
      control: tr('AI chỉ đọc. Không gửi gì vào nhóm.'),
      needs: tr('Chat'),
    },
    {
      id: 'files',
      time: '14:30',
      title: tr('Đọc file khách gửi'),
      summary: tr('Bảng đặt hàng Excel, báo giá PDF, hợp đồng Word hay ảnh chụp: AI mở ra đọc rồi trả lời bạn.'),
      agentId: 'claude-desktop',
      prompt: tr('Anh Minh vừa gửi file Excel đặt hàng. Anh đặt những gì, món nào shop đang hết?'),
      tools: ['list_conversations', 'get_conversation', 'get_attachment', 'shop_lookup'],
      reply: tr('Anh Minh đặt 14 món, tổng 230 cái. Shop đang hết 2 món: áo khoác xanh size L và nón đen.'),
      points: [tr('Đọc được PDF, Word, Excel, tệp chữ và ảnh, kể cả giấy tờ quét'), tr('File dài thì AI đọc lần lượt từng phần')],
      control: tr('AI chỉ đọc. File trong hội thoại giữ nguyên.'),
      needs: tr('Chat, Bán hàng'),
    },
    {
      id: 'tasks',
      time: '15:00',
      title: tr('Giao việc, hẹn lịch'),
      summary: tr('Nói một câu, AI tạo công việc cho nhân viên và đặt lịch hẹn với khách.'),
      agentId: 'claude-desktop',
      prompt: tr('Tạo việc cho Hoa gọi lại chị Lan lúc 3 giờ chiều, và hẹn anh Tuấn 9 giờ sáng mai qua xem hàng.'),
      tools: ['create_task', 'create_calendar_event'],
      reply: tr('Đã giao việc cho Hoa, hạn 15:00 hôm nay, và đặt lịch hẹn 9:00 sáng mai với anh Tuấn.'),
      points: [tr('Việc và lịch hiện ngay trong Quản lý công việc'), tr('Deplao nhắc trước giờ hẹn')],
      control: tr('AI làm theo vai trò bạn chọn trong Quản lý công việc.'),
      needs: tr('Công việc và lịch, quyền ghi'),
    },
    {
      id: 'report',
      time: '17:00',
      title: tr('Báo cáo cuối ngày'),
      summary: tr('Hỏi số liệu như hỏi một trợ lý: tin nhắn, nhân viên nào trả lời nhanh, đơn giao hàng, chiến dịch.'),
      agentId: 'codex',
      prompt: tr('Làm báo cáo hôm nay: bao nhiêu tin nhắn, nhân viên nào trả lời nhanh, ai lên nhiều đơn nhất.'),
      tools: ['get_report'],
      reply: tr('Hôm nay có 1.240 tin. Hoa trả lời nhanh nhất, thường chỉ sau 2 phút, còn 3 khách đang chờ. Hoa lên 12 đơn giao hàng, tiền thu hộ 8,4 triệu.'),
      points: [tr('Số tin, thời gian trả lời của từng nhân viên, đơn Ship Nhanh và tiền thu hộ'), tr('Hỏi tiếp bằng lời để xem chi tiết')],
      control: tr('Chỉ đọc số liệu, không đổi gì.'),
      needs: tr('Báo cáo'),
    },
    {
      id: 'run',
      time: '18:00',
      title: tr('Chạy workflow có duyệt'),
      summary: tr('AI chạy workflow bạn đã làm sẵn, mỗi lần chạy đều chờ bạn bấm duyệt.'),
      agentId: 'claude-desktop',
      prompt: tr('Chạy workflow "Tổng kết đơn hôm nay" giúp mình.'),
      tools: ['list_workflows', 'run_workflow', 'get_workflow_run_status'],
      reply: tr('Mình đã gửi yêu cầu chạy. Bạn bấm Chạy trên thẻ duyệt hiện trong Deplao là workflow chạy ngay.'),
      points: [tr('Chạy được workflow bấm tay hoặc gọi qua API'), tr('Thẻ duyệt hiện đủ tên workflow và các bước')],
      control: tr('Mỗi lần chạy chờ bạn duyệt trên thẻ, trừ khi kết nối để chế độ Gửi ngay.'),
      needs: tr('Workflow, chạy workflow'),
    },
    {
      id: 'code',
      time: '20:00',
      title: tr('Viết ứng dụng'),
      summary: tr('Trong Cursor, VS Code, Claude Code: AI xem dữ liệu thật rồi viết script, ứng dụng cho Deplao.'),
      agentId: 'cursor',
      prompt: tr('Viết script mỗi sáng lấy khách mới hôm qua từ Deplao rồi ghi vào Google Sheets.'),
      tools: ['list_accounts', 'search_contacts'],
      reply: tr('Mình đã xem dữ liệu khách thật để viết đúng các trường. Script gọi API của Deplao, bạn tạo khoá API rồi chạy thử nhé.'),
      points: [tr('Viết script, ứng dụng Deplao, nối phần mềm khác'), tr('Dữ liệu mẫu lấy thật, không phải đoán')],
      control: tr('Khoá API do bạn tạo ở mục Ứng dụng, API & Webhook, thu hồi lúc nào cũng được.'),
      needs: tr('Khách hàng'),
    },
  ];
}
