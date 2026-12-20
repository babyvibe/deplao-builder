import { DEFAULT_CONFIGS } from '../nodes/workflowConfig';
import type { WorkflowTemplate } from './workflowTemplates';
import { BarChartIcon, BellIcon, BotIcon, BrainIcon, ChatIcon, FileTextIcon, KeyIcon, MoonIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';


// ── WhatsApp templates ─────────────────────────────────────────────────────────
// Workflows for a personal WhatsApp account (channel 'whatsapp'), checked by src/__tests__/workflow/workflowTemplates.test.ts:
//  - replies go to {{ $trigger.chatId }}; a schedule trigger has no chat, so its send nodes keep threadId empty and the user
//    picks a group;
//  - a step that needs the shop's own data (file, spreadsheet, group) starts empty and the description names that step;
//  - trigger keywords match what customers type, so they stay Vietnamese (not translated).
// ──────────────────────────────────────────────────────────────────────────────

const GREETING = tr('Cảm ơn bạn đã nhắn tin! Mình sẽ phản hồi trong thời gian sớm nhất 🙏');
const PRICE_LIST = tr('💰 Dạ đây là bảng giá của shop:\n• Sản phẩm A: 199k\n• Sản phẩm B: 299k\nBạn quan tâm sản phẩm nào ạ?');
const OFF_HOURS = tr('🌙 Xin chào! Hiện tại đã ngoài giờ làm việc.\n\n⏰ Giờ hỗ trợ: 8h - 18h (T2 - T7)\n\nMình sẽ phản hồi bạn sớm nhất vào ngày làm việc tiếp theo nhé! 🙏');

/** Message trigger for private chats only (a shop's customers write 1-1; groups stay quiet). */
function privateChats(extra: Record<string, any> = {}) {
  return { ...DEFAULT_CONFIGS['wa.trigger.message'], chatType: 'user', ...extra };
}

/** Text message to the chat that started the workflow. */
function send(message: string) {
  return { ...DEFAULT_CONFIGS['wa.action.sendMessage'], message };
}

/** Customer message + AI reply: the same instructions as the other channels' AI templates (prompts are not translated). */
const AI_PROMPT = 'Bạn là nhân viên tư vấn bán hàng của shop, đang trả lời khách trên WhatsApp. Trả lời ngắn gọn, thân thiện, đúng ngôn ngữ khách dùng. Nếu khách hỏi giá, gợi ý sản phẩm phù hợp. Không bịa thông tin shop không có.\n\nTin nhắn của khách: {{ $trigger.content }}';

export const WHATSAPP_TEMPLATES: WorkflowTemplate[] = [

  // ━━━━━ 1. Greeting reply ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-auto-reply',
    name: tr('Trả lời tự động khi khách nhắn tin'),
    description: tr('Khách nhắn tin riêng → hiện "đang gõ" rồi gửi lời chào. Mỗi hội thoại chỉ được trả lời 1 lần mỗi giờ để không làm phiền khách.'),
    category: 'ban-hang',
    tags: ['whatsapp', tr('trả lời'), tr('tự động'), tr('cơ bản')],
    icon: <ChatIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 300, y: 60 },
        config: privateChats({ cooldownMinutes: 60 }) },
      { id: 'n2', type: 'wa.action.sendTyping', label: tr('Hiện "đang gõ"'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['wa.action.sendTyping'] } },
      { id: 'n3', type: 'logic.wait', label: tr('Chờ 2 giây'), position: { x: 300, y: 360 },
        config: { delaySeconds: 2 } },
      { id: 'n4', type: 'wa.action.sendMessage', label: tr('Gửi lời chào'), position: { x: 300, y: 510 },
        config: send(GREETING) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
    ],
  },

  // ━━━━━ 2. Keyword replies: price list, store location ━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-keyword-reply',
    name: tr('Trả lời theo từ khoá: giá, địa chỉ'),
    description: tr('Khách hỏi giá → gửi bảng giá. Hỏi địa chỉ → gửi vị trí cửa hàng trên bản đồ kèm giờ mở cửa. Câu khác → trả lời mặc định. Sửa vị trí ở bước "Gửi vị trí cửa hàng" trước khi bật.'),
    category: 'ban-hang',
    tags: ['whatsapp', tr('từ khoá'), tr('vị trí'), 'CSKH'],
    icon: <KeyIcon className="w-4 h-4" />,
    difficulty: 'medium',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 350, y: 40 },
        config: privateChats() },
      { id: 'n2', type: 'logic.if', label: tr('Hỏi giá?'), position: { x: 350, y: 190 },
        config: { left: '{{ $trigger.content }}', operator: 'contains_any', right: 'giá, bao nhiêu, báo giá, price' } },
      { id: 'n3', type: 'wa.action.sendMessage', label: tr('Gửi bảng giá'), position: { x: 80, y: 360 },
        config: send(PRICE_LIST) },
      { id: 'n4', type: 'logic.if', label: tr('Hỏi địa chỉ?'), position: { x: 600, y: 360 },
        config: { left: '{{ $trigger.content }}', operator: 'contains_any', right: 'địa chỉ, ở đâu, chỉ đường, address' } },
      { id: 'n5', type: 'wa.action.sendLocation', label: tr('Gửi vị trí cửa hàng'), position: { x: 400, y: 530 },
        config: {
          ...DEFAULT_CONFIGS['wa.action.sendLocation'],
          latitude: '10.7769', longitude: '106.7009', name: tr('Cửa hàng'), address: tr('123 Nguyễn Huệ, Q.1, TP.HCM'),
        } },
      { id: 'n6', type: 'wa.action.sendMessage', label: tr('Gửi giờ mở cửa'), position: { x: 400, y: 680 },
        config: send(tr('📍 Địa chỉ cửa hàng:\n123 Nguyễn Huệ, Q.1, TP.HCM\n\n⏰ Giờ mở cửa: 8h - 21h hàng ngày')) },
      { id: 'n7', type: 'wa.action.sendMessage', label: tr('Trả lời mặc định'), position: { x: 800, y: 530 },
        config: send(tr('Cảm ơn bạn đã liên hệ! Nhắn "giá" để xem bảng giá, hoặc "địa chỉ" để biết nơi mua hàng nhé 😊')) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', sourceHandle: 'true', target: 'n3' },
      { id: 'e3', source: 'n2', sourceHandle: 'false', target: 'n4' },
      { id: 'e4', source: 'n4', sourceHandle: 'true', target: 'n5' },
      { id: 'e5', source: 'n5', target: 'n6' },
      { id: 'e6', source: 'n4', sourceHandle: 'false', target: 'n7' },
    ],
  },

  // ━━━━━ 3. Outside working hours ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-off-hours',
    name: tr('Trả lời ngoài giờ làm việc'),
    description: tr('Khách nhắn ngoài giờ 8h-18h (thứ 2 đến thứ 7) hoặc vào Chủ nhật → hẹn phản hồi vào giờ làm việc. Mỗi hội thoại nhận tối đa 1 lần trong 2 giờ. Đổi khung giờ ở bước kích hoạt.'),
    category: 'ban-hang',
    tags: ['whatsapp', tr('ngoài giờ'), 'CSKH', tr('tự động')],
    icon: <MoonIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Khách nhắn ngoài giờ'), position: { x: 300, y: 80 },
        config: privateChats({
          activeHours: { mode: 'outside', start: '08:00', end: '18:00', days: [1, 2, 3, 4, 5, 6] },
          cooldownMinutes: 120,
        }) },
      { id: 'n2', type: 'wa.action.sendMessage', label: tr('Hẹn phản hồi'), position: { x: 300, y: 250 },
        config: send(OFF_HOURS) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  },

  // ━━━━━ 4. AI reply ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-ai-reply',
    name: tr('AI trả lời tin nhắn khách'),
    description: tr('Gom các tin khách nhắn liên tiếp trong 8 giây, đánh dấu đã đọc, hiện "đang gõ" rồi để AI soạn câu trả lời và gửi. Chọn trợ lý AI ở bước "AI soạn câu trả lời".'),
    category: 'ai',
    tags: ['whatsapp', 'AI', tr('tư vấn'), tr('bán hàng')],
    icon: <BotIcon className="w-4 h-4" />,
    difficulty: 'medium',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 300, y: 40 },
        config: privateChats({ debounceSeconds: 8 }) },
      { id: 'n2', type: 'wa.action.markAsRead', label: tr('Đánh dấu đã đọc'), position: { x: 300, y: 180 },
        config: { ...DEFAULT_CONFIGS['wa.action.markAsRead'] } },
      { id: 'n3', type: 'wa.action.sendTyping', label: tr('Hiện "đang gõ"'), position: { x: 300, y: 320 },
        config: { ...DEFAULT_CONFIGS['wa.action.sendTyping'] } },
      { id: 'n4', type: 'ai.generateText', label: tr('AI soạn câu trả lời'), position: { x: 300, y: 460 },
        config: { ...DEFAULT_CONFIGS['ai.generateText'], prompt: AI_PROMPT } },
      { id: 'n5', type: 'wa.action.sendMessage', label: tr('Gửi câu trả lời của AI'), position: { x: 300, y: 600 },
        config: send('{{ $node.n4.result }}') },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
      { id: 'e4', source: 'n4', target: 'n5' },
    ],
  },

  // ━━━━━ 5. AI classification → reply by type, staff alert ━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-ai-classify',
    name: tr('AI phân loại tin nhắn, trả lời theo loại'),
    description: tr('AI xếp tin của khách vào hỏi giá, đặt hàng, khiếu nại hoặc khác. Hỏi giá → gửi bảng giá. Đặt hàng, khiếu nại → trả lời khách và báo ngay cho nhân viên qua Telegram.'),
    category: 'ai',
    tags: ['whatsapp', 'AI', tr('phân loại'), 'Telegram'],
    icon: <BrainIcon className="w-4 h-4" />,
    difficulty: 'advanced',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 450, y: 40 },
        config: privateChats({ debounceSeconds: 5 }) },
      { id: 'n2', type: 'ai.classify', label: tr('AI phân loại'), position: { x: 450, y: 190 },
        config: { ...DEFAULT_CONFIGS['ai.classify'], input: '{{ $trigger.content }}', categories: [tr('hỏi giá'), tr('đặt hàng'), tr('khiếu nại'), tr('khác')].join(', ') } },
      { id: 'n3', type: 'logic.switch', label: tr('Xử lý theo loại'), position: { x: 450, y: 340 },
        config: {
          value: '{{ $node.n2.category }}',
          cases: [
            { match: tr('hỏi giá'), label: tr('hỏi giá') },
            { match: tr('đặt hàng'), label: tr('đặt hàng') },
            { match: tr('khiếu nại'), label: tr('khiếu nại') },
          ],
          defaultLabel: tr('khác'),
        } },
      { id: 'n4', type: 'wa.action.sendMessage', label: tr('Trả lời hỏi giá'), position: { x: 0, y: 520 },
        config: send(PRICE_LIST) },
      { id: 'n5', type: 'wa.action.sendMessage', label: tr('Trả lời đặt hàng'), position: { x: 300, y: 520 },
        config: send(tr('🛒 Dạ shop đã ghi nhận yêu cầu đặt hàng. Bạn vui lòng cung cấp:\n1. Tên sản phẩm\n2. Số lượng\n3. Địa chỉ giao hàng')) },
      { id: 'n6', type: 'notify.telegram', label: tr('Báo đơn mới qua Telegram'), position: { x: 300, y: 670 },
        config: { ...DEFAULT_CONFIGS['notify.telegram'], message: tr('🛒 Đơn mới trên WhatsApp\n👤 {{ $trigger.fromName }}\n💬 {{ $trigger.content }}') } },
      { id: 'n7', type: 'wa.action.sendMessage', label: tr('Trả lời khiếu nại'), position: { x: 600, y: 520 },
        config: send(tr('😔 Dạ shop rất tiếc về trải nghiệm của bạn. Vui lòng mô tả chi tiết vấn đề để shop hỗ trợ kịp thời nhé!')) },
      { id: 'n8', type: 'notify.telegram', label: tr('Báo khiếu nại qua Telegram'), position: { x: 600, y: 670 },
        config: { ...DEFAULT_CONFIGS['notify.telegram'], message: tr('⚠️ Khiếu nại trên WhatsApp\n👤 {{ $trigger.fromName }}\n💬 {{ $trigger.content }}') } },
      { id: 'n9', type: 'wa.action.sendMessage', label: tr('Trả lời mặc định'), position: { x: 900, y: 520 },
        config: send(tr('Cảm ơn bạn đã liên hệ! Shop sẽ phản hồi trong thời gian sớm nhất 🙏')) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', sourceHandle: tr('hỏi giá'), target: 'n4' },
      { id: 'e4', source: 'n3', sourceHandle: tr('đặt hàng'), target: 'n5' },
      { id: 'e5', source: 'n5', target: 'n6' },
      { id: 'e6', source: 'n3', sourceHandle: tr('khiếu nại'), target: 'n7' },
      { id: 'e7', source: 'n7', target: 'n8' },
      { id: 'e8', source: 'n3', sourceHandle: tr('khác'), target: 'n9' },
    ],
  },

  // ━━━━━ 6. Urgent words → staff alert on Telegram ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-urgent-telegram',
    name: tr('Báo tin khẩn cho nhân viên qua Telegram'),
    description: tr('Tin của khách có từ "gấp", "khẩn", "khiếu nại" hoặc "hoàn tiền" → báo ngay vào Telegram của nhân viên, thả 🙏 vào tin của khách và trả lời đã nhận.'),
    category: 'thong-bao',
    tags: ['whatsapp', 'Telegram', tr('khẩn cấp'), tr('thông báo')],
    icon: <BellIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Tin có từ khẩn'), position: { x: 300, y: 60 },
        config: privateChats({ keyword: 'gấp, khẩn, khiếu nại, hoàn tiền', keywordMode: 'contains_any' }) },
      { id: 'n2', type: 'notify.telegram', label: tr('Báo nhân viên qua Telegram'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['notify.telegram'], message: tr('🚨 Tin khẩn trên WhatsApp\n👤 {{ $trigger.fromName }}\n💬 {{ $trigger.content }}') } },
      { id: 'n3', type: 'wa.action.react', label: tr('Thả 🙏 vào tin của khách'), position: { x: 300, y: 360 },
        config: { ...DEFAULT_CONFIGS['wa.action.react'], emoji: '🙏' } },
      { id: 'n4', type: 'wa.action.reply', label: tr('Trả lời đã nhận'), position: { x: 300, y: 510 },
        config: { ...DEFAULT_CONFIGS['wa.action.reply'], message: tr('Dạ shop đã nhận tin và đang chuyển cho nhân viên phụ trách. Bạn chờ mình một chút nhé 🙏') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
    ],
  },

  // ━━━━━ 7. Order message → Google Sheets ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-order-sheets',
    name: tr('Ghi đơn hàng vào Google Sheets'),
    description: tr('Khách nhắn "đặt hàng", "chốt đơn" hoặc "order" → ghi thời gian, tên khách và nội dung tin vào Google Sheets rồi trả lời xác nhận. Điền bảng tính ở bước "Ghi vào Google Sheets".'),
    category: 'quan-ly',
    tags: ['whatsapp', 'Google Sheets', tr('đơn hàng'), 'CRM'],
    icon: <FileTextIcon className="w-4 h-4" />,
    brand: 'google-sheets',
    difficulty: 'medium',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Khách nhắn "đặt hàng"'), position: { x: 300, y: 60 },
        config: privateChats({ keyword: 'đặt hàng, chốt đơn, order', keywordMode: 'contains_any' }) },
      { id: 'n2', type: 'sheets.appendRow', label: tr('Ghi vào Google Sheets'), position: { x: 300, y: 220 },
        config: {
          ...DEFAULT_CONFIGS['sheets.appendRow'], sheetName: tr('Đơn hàng'),
          values: '["{{ $date.now }}", "{{ $trigger.fromName }}", "{{ $trigger.chatId }}", "{{ $trigger.content }}"]',
        } },
      { id: 'n3', type: 'wa.action.reply', label: tr('Xác nhận đơn'), position: { x: 300, y: 380 },
        config: { ...DEFAULT_CONFIGS['wa.action.reply'], message: tr('✅ Đã nhận đơn hàng của bạn!\n\nMình sẽ xác nhận và liên hệ lại trong 15 phút nhé. Cảm ơn bạn! 🙏') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
    ],
  },

  // ━━━━━ 8. Weekly poll in a group ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-weekly-poll',
    name: tr('Bình chọn sản phẩm hằng tuần trong nhóm'),
    description: tr('9 giờ sáng thứ Hai hằng tuần, tạo bình chọn trong nhóm WhatsApp để khách chọn sản phẩm yêu thích. Chọn nhóm ở bước "Tạo bình chọn".'),
    category: 'marketing',
    tags: ['whatsapp', tr('bình chọn'), tr('nhóm'), tr('lịch hẹn')],
    icon: <BarChartIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'trigger.schedule', label: tr('9 giờ sáng thứ Hai'), position: { x: 300, y: 80 },
        config: { ...DEFAULT_CONFIGS['trigger.schedule'], cronExpression: '0 9 * * 1' } },
      { id: 'n2', type: 'wa.action.sendPoll', label: tr('Tạo bình chọn'), position: { x: 300, y: 250 },
        config: {
          ...DEFAULT_CONFIGS['wa.action.sendPoll'], threadId: '',
          question: tr('Bạn thích sản phẩm nào nhất tuần này?'), options: tr('Sản phẩm A\nSản phẩm B\nSản phẩm C'), multiple: false,
        } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  },

  // ━━━━━ 9. Catalog file on request ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-wa-send-catalog',
    name: tr('Gửi catalog PDF khi khách hỏi'),
    description: tr('Khách nhắn "catalog", "bảng giá" hoặc "báo giá" → hiện "đang gõ" rồi gửi file catalog. Chọn file ở bước "Gửi file catalog".'),
    category: 'ban-hang',
    tags: ['whatsapp', 'catalog', 'file', tr('bán hàng')],
    icon: <FileTextIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'whatsapp',
    nodes: [
      { id: 'n1', type: 'wa.trigger.message', label: tr('Khách hỏi catalog'), position: { x: 300, y: 60 },
        config: privateChats({ keyword: 'catalog, bảng giá, báo giá', keywordMode: 'contains_any' }) },
      { id: 'n2', type: 'wa.action.sendTyping', label: tr('Hiện "đang gõ"'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['wa.action.sendTyping'] } },
      { id: 'n3', type: 'wa.action.sendFile', label: tr('Gửi file catalog'), position: { x: 300, y: 360 },
        config: { ...DEFAULT_CONFIGS['wa.action.sendFile'], filePath: '', caption: tr('📦 Đây là catalog sản phẩm mới nhất của shop!') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
    ],
  },
];
