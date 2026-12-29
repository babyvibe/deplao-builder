# Khung chat (`src/ui/components/chat/window`)

Khung chat của hội thoại đang mở: danh sách tin, thanh ghim, mời kết bạn, nút về tin mới nhất, chọn nhiều tin,
"đang nhập" / "đã xem" và các popup. `App.tsx` dùng thẳng `window/ChatWindow.tsx`. Các phần khác của màn chat (danh sách
hội thoại, ô soạn tin, panel thông tin…) xem `../README.md`.

## Cấu trúc

| Thư mục / file | Nội dung |
| --- | --- |
| `ChatWindow.tsx` | Ghép phần: gọi các hook theo thứ tự, dựng dữ liệu cho hàng tin (`rowCtx`), bố cục khung |
| `hooks/` | Logic, mỗi việc một hook (xem bảng dưới) |
| `rows/` | Một hàng tin: `MessageRow.tsx` (bố cục bong bóng) + từng phần của hàng |
| `parts/` | Phần giao diện nhỏ của khung (nút cuộn, thanh chọn nhiều tin, đang nhập, đã xem, popup) |
| `channels/` | Phần riêng từng kênh (Telegram, Zalo, Facebook, Facebook Page, WhatsApp, Instagram) |

Logic thuần dùng chung nằm ở `src/ui/lib/chat/`: `messages/messageGrouping.ts` (album, chuỗi sticker, bình chọn trùng,
loại tin), `forward/forwardSend.ts` (chuyển tiếp / Lưu vào My Documents).

### hooks/

| Hook | Việc |
| --- | --- |
| `useOpenThread` | Phần store của hội thoại đang mở (luôn có selector) |
| `useMessageListState` | Ref / state dùng chung của danh sách tin (khung cuộn, cờ sẵn sàng, phân trang) |
| `useThreadLifecycle` | Đổi hội thoại: đặt lại trạng thái, cổng "sẵn sàng", vị trí lần đầu (vạch "Tin nhắn chưa đọc" hoặc đáy) |
| `useOlderMessages` | Tải tin cũ khi cuộn gần đỉnh (DB, hết thì hỏi server của kênh); quá 300 dòng thì bỏ tin mới nhất |
| `useNewerMessages` | Khung chưa tới tin mới nhất (`hasNewer`): tải tin mới hơn khi cuộn gần đáy, quá 300 dòng thì bỏ tin cũ nhất |
| `useReadProgress` | Đọc dần như Telegram: đọc tới tin đang hiện, đọc hết khi tin mới nhất hiện |
| `useScrollFollow` | Bám đáy, theo dõi vị trí cuộn, giữ chỗ đang xem khi chèn tin cũ |
| `useJumpToMessage` | Nhảy tới tin (ghim, trích dẫn, tìm kiếm, tin đánh dấu), về tin mới nhất |
| `useMessageGrouping` | Memo gom tin để vẽ |
| `useSenderDirectory` | Tra người gửi, tên người được trích dẫn, quyền quản trị nhóm |
| `useGroupMembers` | Thành viên nhóm + người gửi chưa biết tên / ảnh |
| `useMessageActions` | Thu hồi, xoá, cảm xúc, chuyển tiếp, ghim, đánh dấu |
| `useMessageSelection` | Chọn nhiều tin (bấm, kéo qua, ESC) |
| `useChatWindowDialogs` | Trạng thái menu / popup / hộp thoại |
| `useMediaViewers`, `useFileDrop`, `useTypingTicker`, `useRowDisplayState`, `useThreadMediaMaintenance` | Trình xem media, kéo thả file, "đang nhập", trạng thái hàng, ảnh hỏng / nạp sẵn media |

## Quy tắc khi sửa

- **Thứ tự gọi hook trong `ChatWindow.tsx` là thứ tự chạy effect.** Layout effect phải giữ: đặt lại khi đổi hội thoại
  (`useThreadLifecycle`) rồi thanh ghim, rồi khôi phục vị trí cuộn khi chèn tin cũ (cả hai trong `useScrollFollow`).
  `useOlderMessages` rồi `useNewerMessages` gọi trước `useScrollFollow` (cần `maybeLoadOlder` / `maybeLoadNewer`).
- Hook đọc store luôn dùng selector (không `useChatStore()` trống): khung chat vẽ lại cả danh sách tin.
- Hàng tin không tự subscribe store: mọi thứ hàng cần đi qua `MessageRowContext` (`rows/rowContext.ts`). Hàng cần thêm
  dữ liệu: thêm tên vào nhóm tương ứng trong `rowContext.ts` rồi thêm vào `rowCtx` ở `ChatWindow.tsx`.
- Mỗi hàng là `MessageRowItem` (`rows/MessageRowItem.tsx`, React.memo): chỉ vẽ lại khi đầu vào của nó đổi. Thứ hàng **hiển
  thị** phải nằm trong `rowThreadDeps` (`ChatWindow.tsx`, chung mọi hàng) hoặc `messageRowDeps` (riêng một hàng), nếu không
  hàng giữ giá trị cũ. `ctx` của hàng là bản xem ổn định (`latestRowContext`): đọc giá trị lúc dùng, hàm luôn gọi bản mới nhất.
- Key của hàng là id tin (`messageRowKeys`), không dùng chỉ số: tải tin cũ phía trên không dựng lại các hàng đang có.
- Danh sách tin không dùng `space-y-*` / `divide-*` của Tailwind (bộ chọn `~` làm Chromium tính lại CSS cả danh sách mỗi khi
  thêm tin): dùng `.chat-msg-stack` (`index.css`).
- `renderMessageRow`, `renderSystemNoticeRow`, `renderRecalledRow` là **hàm vẽ** (MessageRowItem gọi), không phải component:
  giữ nguyên cây phần tử của hàng (tin đổi loại, vd. bị thu hồi, vẫn dùng lại phần tử ngoài cùng của hàng). Phần bên trong
  hàng (trích dẫn, video, chữ, cảm xúc…) là component bình thường.
- Giá trị tính cho một hàng truyền xuống các phần bằng `Pick<RowLocals, ...>` (`rows/rowContext.ts`).

## Mở ở tin chưa đọc, khung tin, đọc dần

Như Telegram, cho Zalo / Telegram / Facebook (trừ topic forum, cửa sổ QuickChat, hội thoại đổi tài khoản tự mở lại).

- **Mở:** mọi đường mở (bấm danh sách, Tab, thông báo, nhắc lịch, cuộc gọi Telegram) đi qua
  `ConversationList.handleSelect` (`openConversation`). `lib/chat/messages/openThreadPage.ts`: còn tin chưa đọc thì lấy
  khung quanh tin chưa đọc đầu tiên (`DataAccessor.getUnreadWindow`: 10 tin trước, 30 tin từ mốc; mốc = tin thứ N tính từ
  mới nhất trên `idx_messages_thread_cursor`), không thì trang mới nhất. Lúc mở không đánh dấu đã đọc.
- **Khung tin** (`lib/chat/messages/messageWindow.ts`, `chatStore.messageWindows`): `hasNewer` = khung chưa tới tin mới
  nhất ("tách"). Khung tách thì tin mới tới không chèn vào (`addMessage`, nút ↓ đếm), các chỗ tải lại trang mới nhất bỏ qua
  (`isMessageWindowDetached`), gửi tin thì về tin mới nhất trước. Hai đầu giới hạn `MESSAGE_WINDOW_MAX` (300) dòng.
- **Vạch:** `rows/UnreadDivider.tsx` trên dòng mốc (album / dòng ẩn: `displayedAnchorId`). Vị trí đầu đặt vạch cách mép
  trên 8 px và giữ ở đó 4 s khi ảnh tải (`useMessageListState.positionUnreadDivider`); lăn chuột, bấm, chạm hoặc vạch bị
  dời thì thả.
- **Đọc dần** (`hooks/useReadProgress.ts`, quy tắc thuần `lib/chat/read/readProgress.ts`): tin mới nhất đang hiện thì đọc hết
  như cũ (DB, cờ @, `liveReadSync`); chưa tới thì số chưa đọc = số tin sau tin cuối đã hiện (`DataAccessor.markReadUpTo`),
  Telegram báo `readChatHistory({ maxId })`, Zalo / Facebook chờ tới tin mới nhất ("Đã xem" tính cả hội thoại). Ghi sau
  0,7 s và ngay khi rời hội thoại / cửa sổ.
- **Tin mới tới hội thoại đang mở** (`useZaloEvents`, `useChatEvents`): chỉ đọc luôn khi `isLatestOnScreen`; đang đọc tin
  cũ hơn thì tính chưa đọc, không kêu khi cửa sổ đang dùng.
- **Telegram thiếu lịch sử:** `contacts.read_inbox_max_id` giữ mốc "đã đọc tới" của Telegram (ghi từ danh sách hội thoại,
  update đã đọc, `markAsRead`, `markReadUpTo`, cùng quy tắc với số chưa đọc). Mốc khung không vượt quá tin cuối đã đọc. DB
  thiếu tin chưa đọc thì lúc mở tải một trang quanh mốc từ Telegram (`loadMessagesAroundReadMark`: 10 + 50 tin, chờ tối
  đa 2,5 s, mỗi mốc một lần). Số còn thiếu ghi vào `lib/chat/messages/serverGaps.ts`; cuộn xuống thì
  `fetchNewerFromServer` hỏi Telegram trước trang DB (kênh / siêu nhóm: chỉ khi mã tin nhảy quá `TELEGRAM_ID_GAP`). Đọc
  dần trừ số tin nhận giữa mốc cũ và mốc mới, không đếm lại phần DB còn thiếu.

Test: `src/__tests__/database/unreadWindow.test.ts`, `src/__tests__/chat/messages/messageWindow.test.ts`,
`src/__tests__/chat/conversations/{readProgress,liveReadSync,incomingUnreadState}.test.ts`,
`src/__tests__/chat/chatWindowChannels.test.ts`,
`src/__tests__/telegram/{telegramReadMarkPage,telegramHistoryGaps,telegramReadHistory,telegramDialogUnreadKept}.test.ts`.

## Thêm kênh chat mới

1. `src/configs/channels/channelConfig.ts`: khả năng của kênh (cảm xúc, chuyển tiếp, ghim…).
2. `src/ui/lib/channels/adapters/`: adapter gửi tin, thu hồi, cảm xúc… rồi đăng ký trong `registry.ts`.
3. `channels/<kênh>/chatWindow.ts`: một `ChatWindowChannel` (`channels/types.ts`), chỉ khai báo những gì kênh làm khác
   khung chat chung, rồi đăng ký trong `channels/index.ts`:
   - `fetchOlderFromServer`: DB hết tin cũ thì xin server một trang (lỗi tạm thời ném ra để hiện "Lỗi - Thử lại")
   - `fetchNewerFromServer`: DB thiếu tin chưa đọc thì cuộn xuống xin server trang ngay sau tin mới nhất của khung
   - `ensureMessage`: tin không có trong DB khi nhảy tới (tin ghim, trích dẫn)
   - `fetchGroupMembers` / `membersNeedRefresh`: thành viên nhóm từ server
   - `resolveUnknownSenders`: tên + ảnh người gửi chưa biết

   Kênh không đăng ký: khung chat chỉ đọc DB (không mượn phần của Zalo).
4. Việc riêng khi mở hội thoại (nếu có): hook trong `channels/<kênh>/`, gọi trong `useChannelThreadSync`
   (`channels/index.ts`). Hook luôn được gọi và tự bỏ qua khi không phải kênh của mình. Facebook Page dùng chỗ này để tải tin mới nhất
   của hội thoại mở lần đầu (lần đồng bộ đầu chỉ có danh sách hội thoại).
5. Loại tin riêng của kênh: cờ trong `rows/messageKind.ts` + nhánh vẽ ở `SharedMessageContent` / `rows/MessageRow.tsx`.
6. Không viết nhánh "không phải Facebook / Telegram thì là Zalo" (hoặc ngược lại). Mỗi chỗ rẽ kênh dùng đúng một trong ba cách: cờ khả năng
   (`channelSupports`, `getCapability`), adapter (`getAdapter(kênh)`, `channelIpc`), hoặc kiểm tra kênh cụ thể (`isZalo`, `isFacebook`…) kèm
   nhánh cuối `return` / báo "Kênh này chưa hỗ trợ". Cờ phải ẩn được nút thật: `supportsAudio` (ghi âm), `supportsSticker`,
   `supportsTypingIndicator`, `supportsQuickMessages`, `supportsGroupLink` / `supportsGroupLock` / `supportsGroupReload` (khung nhóm).
   Bảng danh sách mở rộng của riêng kênh (cảm xúc, thao tác nhanh): `lib/chat/reactions/reactionChoices.ts`,
   `quick/quickActions.ts` (`SUPPORTED_CHANNELS`: kênh không có tên trong bảng = chưa hỗ trợ), `lib/chat/read/readSyncRules.ts`,
   `lib/chat/messages/messageStatus.ts` (`receiptSupport`), `lib/media/mediaResolver.ts` (`usesAttachmentJson`).
7. Test: thêm trường hợp vào `src/__tests__/chat/chatWindowChannels.test.ts` và `src/__tests__/chat/channelBranches.test.ts`
   (kênh mới không rơi vào hành vi Zalo / Facebook / Telegram).

## Kiểm tra

```bash
npx tsc --noEmit
npx jest src/__tests__/chat/chatWindowChannels.test.ts src/__tests__/chat/messages/chatWindowGrouping.test.ts --maxWorkers=2
```
