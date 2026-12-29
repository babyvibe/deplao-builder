import { DEFAULT_CONFIGS } from '../nodes/workflowConfig';
import type { WorkflowTemplate } from './workflowTemplates';
import { BellIcon, BotIcon, ChatIcon, CommentIcon, EyeOffIcon, KeyIcon, LightningIcon, MoonIcon, PhoneIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';


// ── Facebook Page templates ────────────────────────────────────────────────────
// Workflows for a Facebook Page (channel 'facebook_page'), checked by src/__tests__/workflow/workflowTemplates.test.ts:
//  - replies go to {{ $trigger.chatId }}, the customer whose message started the workflow; a Page has no groups and no "typing";
//  - the automatic answers take only what the customer typed: whoever sent a card with buttons (a chatbot, the shop's own
//    system) answers the presses, and the customer must not get two answers;
//  - a comment is answered under the post (public) or with one private message per comment, never with the message steps;
//  - a step that needs the shop's own data (image, spreadsheet) starts empty and the description names that step;
//  - trigger keywords match what customers type, so they stay Vietnamese (not translated).
// ──────────────────────────────────────────────────────────────────────────────

const GREETING = tr('Cảm ơn bạn đã nhắn tin cho shop! Shop sẽ trả lời bạn trong ít phút nữa 🙏');
const PRICE_LIST = tr('💰 Dạ đây là bảng giá của shop:\n• Sản phẩm A: 199k\n• Sản phẩm B: 299k\nBạn quan tâm sản phẩm nào ạ?');
const OFF_HOURS = tr('🌙 Xin chào! Hiện tại đã ngoài giờ làm việc.\n\n⏰ Giờ hỗ trợ: 8h - 18h (T2 - T7)\n\nMình sẽ phản hồi bạn sớm nhất vào ngày làm việc tiếp theo nhé! 🙏');

/** Message trigger that leaves the pressed buttons to whoever sent them. */
function typed(extra: Record<string, any> = {}) {
  return { ...DEFAULT_CONFIGS['fbp.trigger.message'], pressed: 'typed', ...extra };
}

/** Text message to the customer who started the workflow. */
function send(message: string) {
  return { ...DEFAULT_CONFIGS['fbp.action.sendMessage'], message };
}

/** Prompts are not translated: the AI answers in the customer's language. */
const AI_PROMPT = 'Bạn là nhân viên tư vấn bán hàng của shop, đang trả lời khách nhắn tin cho Facebook Page của shop. Trả lời ngắn gọn, thân thiện, đúng ngôn ngữ khách dùng. Nếu khách hỏi giá hoặc size, gợi ý sản phẩm phù hợp. Không bịa thông tin shop không có.\n\nTin nhắn của khách: {{ $trigger.content }}';

/** The post tells which product the comment is about; the answer stands there for everybody. */
const AI_COMMENT_PROMPT = 'Bạn là nhân viên tư vấn bán hàng của shop, đang trả lời bình luận dưới một bài viết của Facebook Page. Trả lời công khai trong 1-2 câu, thân thiện, đúng ngôn ngữ khách dùng. Không nhắc lại số điện thoại, địa chỉ hay đơn hàng của khách; cần thông tin riêng thì mời khách nhắn tin cho Page. Không bịa thông tin shop không có.\n\nBài viết: {{ $trigger.postText }}\n\nBình luận của {{ $trigger.fromName }}: {{ $trigger.content }}';

/** Vietnamese phone number somewhere in the text: 0 or +84, then 9 digits, spaces / dots / dashes allowed between them. */
const PHONE_PATTERN = '(?:\\+84|0)(?:[\\s.-]?\\d){9}';

export const FACEBOOK_PAGE_TEMPLATES: WorkflowTemplate[] = [

  // ━━━━━ 1. Greeting reply ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-auto-reply',
    name: tr('Page chào khách khi khách nhắn tin'),
    description: tr('Khách nhắn cho Page → gửi lời chào. Mỗi khách nhận tối đa 1 lần mỗi giờ để không bị làm phiền.'),
    category: 'ban-hang',
    tags: ['facebook page', tr('trả lời'), tr('tự động'), tr('cơ bản')],
    icon: <ChatIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.message', label: tr('Khách nhắn cho Page'), position: { x: 300, y: 60 },
        config: typed({ cooldownMinutes: 60 }) },
      { id: 'n2', type: 'logic.wait', label: tr('Chờ 2 giây'), position: { x: 300, y: 210 },
        config: { delaySeconds: 2 } },
      { id: 'n3', type: 'fbp.action.sendMessage', label: tr('Gửi lời chào'), position: { x: 300, y: 360 },
        config: send(GREETING) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
    ],
  },

  // ━━━━━ 2. Keyword replies: price list, size chart ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-keyword-reply',
    name: tr('Page trả lời theo từ khoá: giá, size'),
    description: tr('Khách hỏi giá → gửi bảng giá. Hỏi size → gửi ảnh bảng size. Câu khác → trả lời mặc định. Chọn ảnh ở bước "Gửi ảnh bảng size".'),
    category: 'ban-hang',
    tags: ['facebook page', tr('từ khoá'), 'size', 'CSKH'],
    icon: <KeyIcon className="w-4 h-4" />,
    difficulty: 'medium',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.message', label: tr('Khách nhắn cho Page'), position: { x: 350, y: 40 },
        config: typed() },
      { id: 'n2', type: 'logic.if', label: tr('Hỏi giá?'), position: { x: 350, y: 190 },
        config: { left: '{{ $trigger.content }}', operator: 'contains_any', right: 'giá, bao nhiêu, báo giá, price' } },
      { id: 'n3', type: 'fbp.action.sendMessage', label: tr('Gửi bảng giá'), position: { x: 80, y: 360 },
        config: send(PRICE_LIST) },
      { id: 'n4', type: 'logic.if', label: tr('Hỏi size?'), position: { x: 600, y: 360 },
        config: { left: '{{ $trigger.content }}', operator: 'contains_any', right: 'size, kích thước, số đo, mặc vừa' } },
      { id: 'n5', type: 'fbp.action.sendImage', label: tr('Gửi ảnh bảng size'), position: { x: 400, y: 530 },
        config: { ...DEFAULT_CONFIGS['fbp.action.sendImage'], filePath: '' } },
      { id: 'n6', type: 'fbp.action.sendMessage', label: tr('Hỏi chiều cao, cân nặng'), position: { x: 400, y: 680 },
        config: send(tr('📏 Bạn gửi giúp shop chiều cao và cân nặng, shop tư vấn size vừa nhất cho bạn nhé!')) },
      { id: 'n7', type: 'fbp.action.sendMessage', label: tr('Trả lời mặc định'), position: { x: 800, y: 530 },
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

  // ━━━━━ 3. AI reply ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-ai-reply',
    name: tr('AI trả lời khách nhắn cho Page'),
    description: tr('Gom các tin khách nhắn liên tiếp trong 8 giây, đánh dấu đã đọc rồi để AI soạn câu trả lời và gửi. Chọn trợ lý AI ở bước "AI soạn câu trả lời".'),
    category: 'ai',
    tags: ['facebook page', 'AI', tr('tư vấn'), tr('bán hàng')],
    icon: <BotIcon className="w-4 h-4" />,
    difficulty: 'medium',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.message', label: tr('Khách nhắn cho Page'), position: { x: 300, y: 40 },
        config: typed({ debounceSeconds: 8 }) },
      { id: 'n2', type: 'fbp.action.markAsRead', label: tr('Đánh dấu đã đọc'), position: { x: 300, y: 180 },
        config: { ...DEFAULT_CONFIGS['fbp.action.markAsRead'] } },
      { id: 'n3', type: 'ai.generateText', label: tr('AI soạn câu trả lời'), position: { x: 300, y: 320 },
        config: { ...DEFAULT_CONFIGS['ai.generateText'], prompt: AI_PROMPT } },
      { id: 'n4', type: 'fbp.action.sendMessage', label: tr('Gửi câu trả lời của AI'), position: { x: 300, y: 460 },
        config: send('{{ $node.n3.result }}') },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n4' },
    ],
  },

  // ━━━━━ 4. Pressed button → Telegram ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-button-telegram',
    name: tr('Báo nhân viên khi khách bấm nút trên tin của Page'),
    description: tr('Khách bấm nút trên tin quảng bá, tin chatbot hoặc câu trả lời nhanh của Page → gửi tên khách và chữ trên nút vào Telegram để nhân viên vào tư vấn ngay.'),
    category: 'thong-bao',
    tags: ['facebook page', 'Telegram', tr('nút bấm'), tr('thông báo')],
    icon: <LightningIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.message', label: tr('Khách bấm nút'), position: { x: 300, y: 80 },
        config: { ...DEFAULT_CONFIGS['fbp.trigger.message'], pressed: 'button' } },
      { id: 'n2', type: 'notify.telegram', label: tr('Báo nhân viên qua Telegram'), position: { x: 300, y: 250 },
        config: { ...DEFAULT_CONFIGS['notify.telegram'], message: tr('👆 {{ $trigger.fromName }} vừa bấm nút trên Page: {{ $trigger.content }}') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  },

  // ━━━━━ 5. New message → Telegram ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-new-message-telegram',
    name: tr('Báo tin nhắn mới của Page qua Telegram'),
    description: tr('Khách nhắn cho Page → gửi tên khách và nội dung tin vào Telegram để nhân viên trả lời kịp. Mỗi khách báo tối đa 1 lần trong 10 phút.'),
    category: 'thong-bao',
    tags: ['facebook page', 'Telegram', tr('thông báo')],
    icon: <BellIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.message', label: tr('Khách nhắn cho Page'), position: { x: 300, y: 80 },
        config: { ...DEFAULT_CONFIGS['fbp.trigger.message'], cooldownMinutes: 10 } },
      { id: 'n2', type: 'notify.telegram', label: tr('Báo nhân viên qua Telegram'), position: { x: 300, y: 250 },
        config: { ...DEFAULT_CONFIGS['notify.telegram'], message: tr('💬 Page - {{ $trigger.fromName }}:\n{{ $trigger.content }}') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  },

  // ━━━━━ 6. Phone number → Google Sheets ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-lead-sheets',
    name: tr('Lưu số điện thoại khách để lại cho Page vào Google Sheets'),
    description: tr('Tin của khách có số điện thoại → ghi thời gian, tên khách và nội dung tin vào Google Sheets rồi cảm ơn khách. Điền bảng tính ở bước "Ghi vào Google Sheets".'),
    category: 'quan-ly',
    tags: ['facebook page', 'Google Sheets', tr('số điện thoại'), 'CRM'],
    icon: <PhoneIcon className="w-4 h-4" />,
    brand: 'google-sheets',
    difficulty: 'medium',
    channel: 'facebook_page',
    nodes: [
      // Every message, pressed ones too: a quick reply that shares the phone number arrives as a press
      { id: 'n1', type: 'fbp.trigger.message', label: tr('Khách nhắn cho Page'), position: { x: 300, y: 40 },
        config: { ...DEFAULT_CONFIGS['fbp.trigger.message'] } },
      { id: 'n2', type: 'logic.if', label: tr('Tin có số điện thoại?'), position: { x: 300, y: 190 },
        config: { left: '{{ $trigger.content }}', operator: 'regex', right: PHONE_PATTERN } },
      { id: 'n3', type: 'sheets.appendRow', label: tr('Ghi vào Google Sheets'), position: { x: 300, y: 350 },
        config: {
          ...DEFAULT_CONFIGS['sheets.appendRow'], sheetName: tr('Khách hàng'),
          values: '["{{ $date.now }}", "{{ $trigger.fromName }}", "{{ $trigger.content }}"]',
        } },
      { id: 'n4', type: 'fbp.action.sendMessage', label: tr('Cảm ơn khách'), position: { x: 300, y: 510 },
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
    id: 'tpl-fbp-off-hours',
    name: tr('Page trả lời ngoài giờ làm việc'),
    description: tr('Khách nhắn ngoài giờ 8h-18h (thứ 2 đến thứ 7) hoặc vào Chủ nhật → hẹn phản hồi vào giờ làm việc. Mỗi hội thoại nhận tối đa 1 lần trong 2 giờ. Đổi khung giờ ở bước kích hoạt.'),
    category: 'ban-hang',
    tags: ['facebook page', tr('ngoài giờ'), 'CSKH', tr('tự động')],
    icon: <MoonIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.message', label: tr('Khách nhắn ngoài giờ'), position: { x: 300, y: 80 },
        config: typed({
          activeHours: { mode: 'outside', start: '08:00', end: '18:00', days: [1, 2, 3, 4, 5, 6] },
          cooldownMinutes: 120,
        }) },
      { id: 'n2', type: 'fbp.action.sendMessage', label: tr('Hẹn phản hồi'), position: { x: 300, y: 250 },
        config: send(OFF_HOURS) },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  },

  // ━━━━━ 8. Comment with a phone number → hidden, answered in private ━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-comment-hide-phone',
    name: tr('Ẩn bình luận có số điện thoại của khách'),
    description: tr('Khách để số điện thoại dưới bài viết → ẩn bình luận để người khác không lấy số, rồi nhắn riêng cho khách là shop đã nhận.'),
    category: 'ban-hang',
    tags: ['facebook page', tr('bình luận'), tr('số điện thoại'), tr('ẩn bình luận')],
    icon: <EyeOffIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.comment', label: tr('Bình luận có số điện thoại'), position: { x: 300, y: 60 },
        config: { ...DEFAULT_CONFIGS['fbp.trigger.comment'], phone: 'has' } },
      { id: 'n2', type: 'fbp.action.hideComment', label: tr('Ẩn bình luận'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['fbp.action.hideComment'] } },
      { id: 'n3', type: 'fbp.action.privateReply', label: tr('Nhắn riêng cho khách'), position: { x: 300, y: 360 },
        config: { ...DEFAULT_CONFIGS['fbp.action.privateReply'], message: tr('Chào {{ $trigger.fromName }}, shop đã nhận số điện thoại của bạn và sẽ gọi lại sớm nhất nhé!') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
    ],
  },

  // ━━━━━ 9. First comment → private message, then a public answer ━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-comment-private',
    name: tr('Nhắn riêng khách bình luận rồi trả lời dưới bài'),
    description: tr('Khách bình luận lần đầu dưới một bài viết → Page nhắn riêng cho khách, rồi trả lời công khai để khách biết mà mở tin nhắn. Mỗi khách một lần cho mỗi bài.'),
    category: 'ban-hang',
    tags: ['facebook page', tr('bình luận'), tr('nhắn riêng'), tr('tự động')],
    icon: <CommentIcon className="w-4 h-4" />,
    difficulty: 'easy',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.comment', label: tr('Khách bình luận lần đầu'), position: { x: 300, y: 60 },
        config: { ...DEFAULT_CONFIGS['fbp.trigger.comment'], level: 'root', firstOnly: true } },
      // The private message first: when Facebook refuses it, nobody is told that it was sent
      { id: 'n2', type: 'fbp.action.privateReply', label: tr('Nhắn riêng cho khách'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['fbp.action.privateReply'], message: tr('Chào {{ $trigger.fromName }}, cảm ơn bạn đã quan tâm sản phẩm của shop! Bạn cần tư vấn thêm về giá, màu hay size ạ?') } },
      { id: 'n3', type: 'fbp.action.replyComment', label: tr('Trả lời dưới bài viết'), position: { x: 300, y: 360 },
        config: { ...DEFAULT_CONFIGS['fbp.action.replyComment'], message: tr('Shop đã nhắn riêng cho bạn rồi, bạn mở tin nhắn giúp shop nhé!') } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
    ],
  },

  // ━━━━━ 10. AI answers comments ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  {
    id: 'tpl-fbp-comment-ai',
    name: tr('AI trả lời bình luận dưới bài viết'),
    description: tr('Khách bình luận → AI đọc bài viết và bình luận rồi trả lời công khai ngay bên dưới. Chọn trợ lý AI ở bước "AI soạn câu trả lời".'),
    category: 'ai',
    tags: ['facebook page', 'AI', tr('bình luận'), tr('tư vấn')],
    icon: <BotIcon className="w-4 h-4" />,
    difficulty: 'medium',
    channel: 'facebook_page',
    nodes: [
      { id: 'n1', type: 'fbp.trigger.comment', label: tr('Khách bình luận'), position: { x: 300, y: 60 },
        config: { ...DEFAULT_CONFIGS['fbp.trigger.comment'] } },
      { id: 'n2', type: 'ai.generateText', label: tr('AI soạn câu trả lời'), position: { x: 300, y: 210 },
        config: { ...DEFAULT_CONFIGS['ai.generateText'], prompt: AI_COMMENT_PROMPT } },
      { id: 'n3', type: 'fbp.action.replyComment', label: tr('Trả lời dưới bài viết'), position: { x: 300, y: 360 },
        config: { ...DEFAULT_CONFIGS['fbp.action.replyComment'], message: '{{ $node.n2.result }}' } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
    ],
  },
];
