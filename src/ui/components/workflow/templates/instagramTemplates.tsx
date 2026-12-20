import { DEFAULT_CONFIGS } from '../nodes/workflowConfig';
import type { WorkflowTemplate } from './workflowTemplates';
import { BellIcon, BotIcon, ChatIcon, HeartIcon, KeyIcon, MoonIcon, PhoneIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';


// ── Instagram templates ────────────────────────────────────────────────────────
// Workflows for an Instagram account (channel 'instagram'), checked by src/__tests__/workflow/workflowTemplates.test.ts:
//  - replies go to {{ $trigger.chatId }}, the Direct chat that triggered the workflow;
//  - a step that needs the shop's own data (image, spreadsheet) starts empty and the description names that step;
//  - trigger keywords match what customers type, so they stay Vietnamese (not translated).
// ──────────────────────────────────────────────────────────────────────────────

const GREETING = tr('Cảm ơn bạn đã nhắn tin! Mình sẽ phản hồi trong thời gian sớm nhất 🙏');
const PRICE_LIST = tr('💰 Dạ đây là bảng giá của shop:\n• Sản phẩm A: 199k\n• Sản phẩm B: 299k\nBạn quan tâm sản phẩm nào ạ?');
const OFF_HOURS = tr('🌙 Xin chào! Hiện tại đã ngoài giờ làm việc.\n\n⏰ Giờ hỗ trợ: 8h - 18h (T2 - T7)\n\nMình sẽ phản hồi bạn sớm nhất vào ngày làm việc tiếp theo nhé! 🙏');

/** Message trigger for private Direct chats only (group chats stay quiet). */
function privateChats(extra: Record<string, any> = {}) {
  return { ...DEFAULT_CONFIGS['ig.trigger.message'], chatType: 'user', ...extra };
}

/** Text message to the chat that started the workflow. */
function send(message: string) {
  return { ...DEFAULT_CONFIGS['ig.action.sendMessage'], message };
}

/** Prompts are not translated: the AI answers in the customer's language. */
const AI_PROMPT = 'Bạn là nhân viên tư vấn bán hàng của shop, đang trả lời khách trên Instagram Direct. Trả lời ngắn gọn, thân thiện, đúng ngôn ngữ khách dùng. Nếu khách hỏi giá hoặc size, gợi ý sản phẩm phù hợp. Không bịa thông tin shop không có.\n\nTin nhắn của khách: {{ $trigger.content }}';

/** Vietnamese phone number somewhere in the text: 0 or +84, then 9 digits, spaces / dots / dashes allowed between them. */
const PHONE_PATTERN = '(?:\\+84|0)(?:[\\s.-]?\\d){9}';

export const INSTAGRAM_TEMPLATES: WorkflowTemplate[] = [

  // ━━━━━ 1. Greeting reply ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-ig-auto-reply',
    name: tr('Trả lời tự động khi khách nhắn tin'),
    description: tr('Khách nhắn Direct → hiện "đang gõ" rồi gửi lời chào. Mỗi hội thoại chỉ được trả lời 1 lần mỗi giờ để không làm phiền khách.'),
    category: 'ban-hang',
    tags: ['instagram', tr('trả lời'), tr('tự động'), tr('cơ bản')],
    icon: <ChatIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'instagram',
    nodes: [
      { id: 'n1', type: 'ig.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 300, y: 60 },
        config: privateChats({ cooldownMinutes: 60 }) },
      { id: 'n2', type: 'ig.action.sendTyping', label: tr('Hiện "đang gõ"'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['ig.action.sendTyping'] } },
      { id: 'n3', type: 'logic.wait', label: tr('Chờ 2 giây'), position: { x: 300, y: 360 },
        config: { delaySeconds: 2 } },
      { id: 'n4', type: 'ig.action.sendMessage', label: tr('Gửi lời chào'), position: { x: 300, y: 510 },
        config: send(GREETING) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
    ],
  },

  // ━━━━━ 2. Keyword replies: price list, size chart ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-ig-keyword-reply',
    name: tr('Trả lời theo từ khoá: giá, size'),
    description: tr('Khách hỏi giá → gửi bảng giá. Hỏi size → gửi ảnh bảng size. Câu khác → trả lời mặc định. Chọn ảnh ở bước "Gửi ảnh bảng size".'),
    category: 'ban-hang',
    tags: ['instagram', tr('từ khoá'), 'size', 'CSKH'],
    icon: <KeyIcon className="w-4 h-4" />,
    difficulty: 'medium',
    channel: 'instagram',
    nodes: [
      { id: 'n1', type: 'ig.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 350, y: 40 },
        config: privateChats() },
      { id: 'n2', type: 'logic.if', label: tr('Hỏi giá?'), position: { x: 350, y: 190 },
        config: { left: '{{ $trigger.content }}', operator: 'contains_any', right: 'giá, bao nhiêu, báo giá, price' } },
      { id: 'n3', type: 'ig.action.sendMessage', label: tr('Gửi bảng giá'), position: { x: 80, y: 360 },
        config: send(PRICE_LIST) },
      { id: 'n4', type: 'logic.if', label: tr('Hỏi size?'), position: { x: 600, y: 360 },
        config: { left: '{{ $trigger.content }}', operator: 'contains_any', right: 'size, kích thước, số đo, mặc vừa' } },
      { id: 'n5', type: 'ig.action.sendImage', label: tr('Gửi ảnh bảng size'), position: { x: 400, y: 530 },
        config: { ...DEFAULT_CONFIGS['ig.action.sendImage'], filePath: '' } },
      { id: 'n6', type: 'ig.action.sendMessage', label: tr('Hỏi chiều cao, cân nặng'), position: { x: 400, y: 680 },
        config: send(tr('📏 Bạn gửi giúp shop chiều cao và cân nặng, shop tư vấn size vừa nhất cho bạn nhé!')) },
      { id: 'n7', type: 'ig.action.sendMessage', label: tr('Trả lời mặc định'), position: { x: 800, y: 530 },
        config: send(tr('Cảm ơn bạn đã nhắn shop! Nhắn "giá" để xem bảng giá hoặc "size" để xem bảng size nhé 😊')) },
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

  // ━━━━━ 3. Heart + thanks ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-ig-heart-thanks',
    name: tr('Thả tim và cảm ơn khách'),
    description: tr('Khách nhắn tin → thả ❤️ vào tin của khách và gửi một câu cảm ơn ngẫu nhiên. Mỗi hội thoại tối đa 1 lần trong 24 giờ.'),
    category: 'marketing',
    tags: ['instagram', 'react', tr('cảm ơn'), tr('tương tác')],
    icon: <HeartIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'instagram',
    nodes: [
      { id: 'n1', type: 'ig.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 300, y: 60 },
        config: privateChats({ cooldownMinutes: 1440 }) },
      { id: 'n2', type: 'ig.action.react', label: tr('Thả ❤️ vào tin của khách'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['ig.action.react'], emoji: '❤️' } },
      { id: 'n3', type: 'data.randomPick', label: tr('Chọn câu cảm ơn'), position: { x: 300, y: 360 },
        config: { options: tr('Cảm ơn bạn nhé! 😊\nThank you! 🙏\nVui quá, cảm ơn bạn! ❤️\nCảm ơn bạn đã quan tâm! 🌟') } },
      { id: 'n4', type: 'ig.action.sendMessage', label: tr('Gửi lời cảm ơn'), position: { x: 300, y: 510 },
        config: send('{{ $node.n3.result }}') },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
    ],
  },

  // ━━━━━ 4. AI reply ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-ig-ai-reply',
    name: tr('AI trả lời tin nhắn khách'),
    description: tr('Gom các tin khách nhắn liên tiếp trong 8 giây, đánh dấu đã đọc, hiện "đang gõ" rồi để AI soạn câu trả lời và gửi. Chọn trợ lý AI ở bước "AI soạn câu trả lời".'),
    category: 'ai',
    tags: ['instagram', 'AI', tr('tư vấn'), tr('bán hàng')],
    icon: <BotIcon className="w-4 h-4" />,
    difficulty: 'medium',
    channel: 'instagram',
    nodes: [
      { id: 'n1', type: 'ig.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 300, y: 40 },
        config: privateChats({ debounceSeconds: 8 }) },
      { id: 'n2', type: 'ig.action.markAsRead', label: tr('Đánh dấu đã đọc'), position: { x: 300, y: 180 },
        config: { ...DEFAULT_CONFIGS['ig.action.markAsRead'] } },
      { id: 'n3', type: 'ig.action.sendTyping', label: tr('Hiện "đang gõ"'), position: { x: 300, y: 320 },
        config: { ...DEFAULT_CONFIGS['ig.action.sendTyping'] } },
      { id: 'n4', type: 'ai.generateText', label: tr('AI soạn câu trả lời'), position: { x: 300, y: 460 },
        config: { ...DEFAULT_CONFIGS['ai.generateText'], prompt: AI_PROMPT } },
      { id: 'n5', type: 'ig.action.sendMessage', label: tr('Gửi câu trả lời của AI'), position: { x: 300, y: 600 },
        config: send('{{ $node.n4.result }}') },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
      { id: 'e4', source: 'n4', target: 'n5' },
    ],
  },

  // ━━━━━ 5. New message → Telegram ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-ig-new-message-telegram',
    name: tr('Báo tin nhắn mới qua Telegram'),
    description: tr('Khách nhắn Instagram → gửi tên khách và nội dung tin vào Telegram để nhân viên trả lời kịp. Mỗi hội thoại báo tối đa 1 lần trong 10 phút.'),
    category: 'thong-bao',
    tags: ['instagram', 'Telegram', tr('thông báo')],
    icon: <BellIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'instagram',
    nodes: [
      { id: 'n1', type: 'ig.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 300, y: 80 },
        config: privateChats({ cooldownMinutes: 10 }) },
      { id: 'n2', type: 'notify.telegram', label: tr('Báo nhân viên qua Telegram'), position: { x: 300, y: 250 },
        config: { ...DEFAULT_CONFIGS['notify.telegram'], message: tr('📸 Instagram - {{ $trigger.fromName }}:\n{{ $trigger.content }}') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  },

  // ━━━━━ 6. Phone number → Google Sheets ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-ig-lead-sheets',
    name: tr('Lưu khách để lại số điện thoại vào Google Sheets'),
    description: tr('Tin của khách có số điện thoại → ghi thời gian, tên khách và nội dung tin vào Google Sheets rồi cảm ơn khách. Điền bảng tính ở bước "Ghi vào Google Sheets".'),
    category: 'quan-ly',
    tags: ['instagram', 'Google Sheets', tr('số điện thoại'), 'CRM'],
    icon: <PhoneIcon className="w-4 h-4" />,
    brand: 'google-sheets',
    difficulty: 'medium',
    channel: 'instagram',
    nodes: [
      { id: 'n1', type: 'ig.trigger.message', label: tr('Khách nhắn tin riêng'), position: { x: 300, y: 40 },
        config: privateChats() },
      { id: 'n2', type: 'logic.if', label: tr('Tin có số điện thoại?'), position: { x: 300, y: 190 },
        config: { left: '{{ $trigger.content }}', operator: 'regex', right: PHONE_PATTERN } },
      { id: 'n3', type: 'sheets.appendRow', label: tr('Ghi vào Google Sheets'), position: { x: 300, y: 350 },
        config: {
          ...DEFAULT_CONFIGS['sheets.appendRow'], sheetName: tr('Khách hàng'),
          values: '["{{ $date.now }}", "{{ $trigger.fromName }}", "{{ $trigger.content }}"]',
        } },
      { id: 'n4', type: 'ig.action.sendMessage', label: tr('Cảm ơn khách'), position: { x: 300, y: 510 },
        config: send(tr('Cảm ơn bạn! Shop đã lưu số điện thoại và sẽ liên hệ tư vấn sớm nhất nhé 📞')) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', sourceHandle: 'true', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
    ],
  },

  // ━━━━━ 7. Outside working hours ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-ig-off-hours',
    name: tr('Trả lời ngoài giờ làm việc'),
    description: tr('Khách nhắn ngoài giờ 8h-18h (thứ 2 đến thứ 7) hoặc vào Chủ nhật → hẹn phản hồi vào giờ làm việc. Mỗi hội thoại nhận tối đa 1 lần trong 2 giờ. Đổi khung giờ ở bước kích hoạt.'),
    category: 'ban-hang',
    tags: ['instagram', tr('ngoài giờ'), 'CSKH', tr('tự động')],
    icon: <MoonIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'instagram',
    nodes: [
      { id: 'n1', type: 'ig.trigger.message', label: tr('Khách nhắn ngoài giờ'), position: { x: 300, y: 80 },
        config: privateChats({
          activeHours: { mode: 'outside', start: '08:00', end: '18:00', days: [1, 2, 3, 4, 5, 6] },
          cooldownMinutes: 120,
        }) },
      { id: 'n2', type: 'ig.action.sendMessage', label: tr('Hẹn phản hồi'), position: { x: 300, y: 250 },
        config: send(OFF_HOURS) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  },
];
