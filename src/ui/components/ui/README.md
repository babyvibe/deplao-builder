# Deplao UI kit: token và component

Mục tiêu: mọi màn dùng chung **một bảng màu ngữ nghĩa** (đổi theme chỉ đổi biến CSS), **một bộ số đo** và
**một bộ component**. Không viết `bg-gray-800`, `text-white`, mã hex, `px` hay `<select>` / `<input>` trần trong màn mới.

Nguồn chuẩn:

- Quy tắc form, số đo, nút, phản hồi: `docs/skills/form-kit/SKILL.md`.
- Chuyển động và cảm giác bấm: `docs/skills/ui-motion/SKILL.md`.
- Mẫu sống: `docs/design/form-kit-demo.html` (mở trong trình duyệt). Trang trong app: Cài đặt → Giao diện → Hệ thống giao diện (`DesignSystemPage.tsx`).
- Import từ barrel: `import { Button, Input, Select } from '@/components/ui';`

Khi mẫu và README khác nhau, theo mẫu demo.

## 1. Token màu (Tailwind class → biến CSS trong `src/ui/index.css`)

| Vai trò | Class | Dùng cho |
| --- | --- | --- |
| Nền app | `bg-background` | khung app, vùng nội dung |
| Panel / card / dòng danh sách | `bg-card` (+ `border-border shadow-card` khi nằm trên `bg-background`) | card, panel, hàng trong list; `shadow-card` nổi nhẹ ở sáng, tắt ở tối |
| Menu / dialog | `bg-popover` | dropdown, dialog, popup |
| Nền ô nhập | `bg-field` | ô nhập, ô chọn, ô tích chưa bật, nút viền (outline) |
| Fill nhẹ, hover dòng | `bg-muted` | hover row, badge nền, chip |
| Fill đậm hơn / nút phụ | `bg-accent` | nút secondary, dòng đang chọn trong thẻ |
| Nút phụ khi rê chuột | `bg-secondary-hover` | hover của `secondary` (#d6dae2 sáng, #424b57 tối) |
| Dòng đang chọn | `bg-selected hover:bg-selected` | hội thoại đang mở, item đang chọn trong list |
| Viền thường | `border-border` (hoặc chỉ `border`) | mọi đường kẻ |
| Viền ô nhập | `border-input` | input, select, textarea |
| Viền đậm | `border-border-strong` | hover viền, chia vùng rõ |
| Chữ chính | `text-foreground` | tiêu đề, nội dung |
| Chữ phụ | `text-muted-foreground` | mô tả, nhãn |
| Chữ mờ | `text-subtle-foreground` | thời gian, placeholder, đếm |
| Màu nhấn | `bg-primary text-primary-foreground`, `hover:bg-primary-hover`, `text-primary` | nút chính, link, trạng thái chọn |
| Nguy hiểm | `bg-destructive/10 text-destructive`, `text-destructive` | xoá (nền nhạt), lỗi |
| Trạng thái | `text-success` / `text-warning` / `text-info` (+ `bg-success/10` …) | badge, thông báo |
| Focus ring | `ring-ring` (hoặc chỉ `ring-2`) | focus-visible |
| Sidebar | `bg-sidebar`, `hover:bg-sidebar-hover`, đang chọn `bg-sidebar-active text-sidebar-active-foreground` | rail trái |
| Bong bóng tin nhắn | `bg-bubble-in border-bubble-in-border` (nhận) / `bg-bubble-out border-bubble-out-border` (gửi) | khung chat |

Mọi token hỗ trợ opacity: `bg-primary/10`, `bg-foreground/5`, `border-border/50`. Backdrop dùng `bg-black/60` ở cả hai theme.

Ghi chú về `field`: sáng là trắng đặc; tối là trắng 4 % nên trong suốt trên nền card và dialog. Không viết
`bg-field/50` (token này không nhận opacity). Nền nút phụ dùng `bg-accent`, không dùng `bg-muted`.

Quy đổi từ class cũ (codemod `scripts/ui-codemod-tokens.js`):

| Cũ | Mới |
| --- | --- |
| `bg-gray-950`, `bg-gray-900` | `bg-background` |
| `bg-gray-800` | `bg-card` |
| `bg-gray-750`, `bg-gray-700` | `bg-muted` |
| `bg-gray-600`, `bg-gray-500` | `bg-accent` |
| `text-white`, `text-gray-50/100/200` | `text-foreground` (giữ `text-white` khi nền là màu đặc: `bg-primary`, `bg-red-500`) |
| `text-gray-300` | `text-foreground/80` |
| `text-gray-400` | `text-muted-foreground` |
| `text-gray-500`, `text-gray-600` | `text-subtle-foreground` |
| `border-gray-800/700`, `divide-gray-*`, `ring-gray-700` | `border-border`, `divide-border`, `ring-border` |
| `border-gray-600` | `border-input` |
| `border-gray-500/400` | `border-border-strong` |
| `bg-white/N`, `text-white/N`, `border-white/N` (N ≤ 30) | `bg-foreground/N` … |

Class có tiền tố `dark:` không đổi. Hậu tố opacity và tiền tố biến thể (`hover:`, `focus:`, `disabled:`) giữ nguyên.

## 2. Chuyển động (token)

| Token | Giá trị | Class Tailwind | Dùng cho |
| --- | --- | --- | --- |
| `--ease-out` | `cubic-bezier(.23, 1, .32, 1)` | `ease-snappy` | vào, ra, bấm, menu, hộp thoại, thông báo |
| `--ease-drawer` | `cubic-bezier(.32, .72, 0, 1)` | `ease-drawer` | ngăn kéo, bảng trượt từ cạnh |
| `--ease-in-out` | `cubic-bezier(.77, 0, .175, 1)` | `ease-in-out-strong` | vật đang trên màn chuyển chỗ |
| `--mv` | 1 (0 khi giảm chuyển động) | dùng trong `calc()` | hệ số độ trượt và phóng nhẹ |

- Không dùng `ease-in` cho giao diện. Không ghi đè `ease-out` của Tailwind.
- `--mv` đổi về 0 khi người dùng bật giảm chuyển động, nên `calc(-0.5rem * var(--mv, 1))` tự tắt trượt.
- Thời gian: bấm 120-160 ms, menu 180 / 120 ms, hộp thoại 220 / 150 ms, thông báo 300 / 200 ms, chú thích chờ 450 ms rồi hiện 125 ms.
- Chỉ chuyển động `transform` và `opacity`. Không `transition-all`. Chi tiết và lý do: `docs/skills/ui-motion/SKILL.md`.

## 3. Số đo

`1rem = 16px` ở cỡ chữ gốc. Kích thước viết bằng thang Tailwind hoặc rem; không viết `px` (trừ đường kẻ 1px,
bóng, bo tròn 9999px, media query; dòng cố ý giữ px thêm comment `px-ok`).

| Việc | Giá trị |
| --- | --- |
| Ô nhập, ô chọn, nút (md, mặc định) | 2.5rem (`h-10`), đệm ngang 1rem |
| Ô và nút cỡ `sm` | 2.25rem (`h-9`): bảng, bộ lọc |
| Ô và nút cỡ `lg` | 2.75rem (`h-11`): màn đăng nhập, khoá màn hình |
| Nút biểu tượng | `icon` 2.5rem, `icon-sm` 2.25rem |
| Nhãn trên ô | khoảng cách 0.5rem |
| Các trường trong form | khoảng cách 1.375rem |
| Chữ phụ | không nhỏ hơn 0.8125rem (`text-13`) |
| Biểu tượng | `size-4` (1rem), `size-3.5`, `size-5`, `size-6`; luôn có `viewBox` |

Ô trong hàng ngang luôn có `min-w-0`. Cỡ chữ: `text-xs`, `text-sm`… hoặc `text-6` … `text-15`, không `text-[11px]`.

## 4. Nút bấm (press)

Nút của kit (`Button`) đã có phản hồi bấm: nhấn xuống thu về 0.97 (nút biểu tượng 0.95) trong 150 ms `--ease-out`.
Class dùng cho phần tử tự viết:

| Class | Thu khi nhấn | Dùng cho |
| --- | --- | --- |
| `press` | 0.97 | nút chữ tự viết |
| `press-sm` | 0.95 | nút biểu tượng nhỏ |
| `press-lg` | 0.985 | thẻ chọn lớn, ô bấm cỡ lớn |

```tsx
<button type="button" className="press h-10 rounded-lg bg-primary px-5 text-sm text-white">Lưu</button>
```

Không dùng cho: ô nhập, dòng trong danh sách và menu (đổi màu ngay, không thu), nút dính nhau (nhóm nút),
nút dạng chữ `link`, nút đang tắt (`disabled`) hay đang lưu (`aria-busy`). Class đã tự tắt trong các trạng thái đó
và khi bật giảm chuyển động.

## 5. Component

### Button (`button.tsx`)

- `variant`: `primary` (mặc định) · `secondary` (nền `bg-accent`) · `outline` (nền `bg-field`, viền) · `ghost` · `destructive` (nền đỏ nhạt) · `link`.
- `size`: `sm` · `md` (mặc định) · `lg` · `icon` (vuông 2.5rem) · `icon-sm` (vuông 2.25rem). Nút biểu tượng có `aria-label`.
- `loading`: hiện vòng quay, giữ chữ, chặn bấm lần hai. `leftIcon` / `rightIcon`: biểu tượng hai bên.
- Dùng `buttonVariants({ variant, size })` để gắn kiểu cho thẻ `<a>`.

```tsx
<Button variant="secondary" onClick={cancel}>Huỷ</Button>
<Button loading leftIcon={<SendIcon className="size-4" />}>Gửi</Button>
<Button variant="destructive">Xoá…</Button>
<Button size="icon-sm" variant="ghost" aria-label="Xoá"><TrashIcon className="size-4" /></Button>
```

Một nút chính mỗi vùng. Huỷ là nút xám bên trái, Xoá là chữ đỏ trên nền đỏ nhạt. Nút mở bước khác có dấu "…".

### Input, Textarea (`input.tsx`)

- `controlSize`: `sm` · `md` (mặc định) · `lg`. `invalid`: viền đỏ, `aria-invalid`.
- `leftIcon`: biểu tượng trong ô bên trái. `rightSlot`: đơn vị hoặc nút bên phải.
- `limit`: đếm `n/limit` từ 80 % giới hạn. Không đặt `maxLength`: vượt vẫn gõ được, số đếm đỏ và lúc lưu có kiểm tra.
- `readOnly` hiện nền `bg-muted`; `disabled` mờ đi.
- `Textarea`: mặc định cao 5rem, kéo dọc được; `autoResize`, `maxRows`, `limit`.

```tsx
<FormField label="Tên chiến dịch" htmlFor="campaign" required>
  <Input id="campaign" limit={40} value={name} onChange={(e) => setName(e.target.value)} />
</FormField>
<Input controlSize="lg" leftIcon={<SearchIcon className="size-4" />} placeholder="Tìm…" />
<Input rightSlot={<span className="text-sm text-muted-foreground">đ</span>} />
<Textarea rows={3} limit={100} />
```

### RichTextInput (`rich-text-input.tsx`, model `rich-text-model.ts`)

Ô soạn tin có định dạng (đậm, nghiêng, gạch chân, gạch ngang, 4 màu, cỡ lớn / nhỏ): hiện chữ đã định dạng như khung chat,
không hiện thẻ. Giá trị là chuỗi thẻ `[b]…[/b]`, `[red]…[/red]`, `[big]…[/big]` (đọc bằng `parseMarkup`, ghi bằng
`serializeMarkup` ở `services/crm/message-markup.ts`), lưu và gửi như cũ.

- Thanh định dạng nằm sẵn trên ô (`role=toolbar`, nút có `aria-pressed`). Có vùng chọn: bật / tắt kiểu cho vùng đó.
  Không chọn: kiểu áp cho chữ gõ tiếp, bỏ khi dời con trỏ. Ctrl+B / I / U cũng được.
- `formatting={false}`: thành `Textarea` thường, dấu ngoặc giữ nguyên (kênh không hỗ trợ định dạng).
- `ref`: `focus()`, `insertText(text)` chèn ở con trỏ (cuối ô nếu chưa bấm vào), mang kiểu ở con trỏ.
- Enter / Shift+Enter xuống dòng (không gửi form); dán chỉ lấy chữ thường; Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z hoàn tác riêng.
- `maxHeight` (px ở cỡ gốc 16, tự đổi rem) thì cuộn bên trong; cao tối thiểu đặt bằng `editorClassName` (`min-h-40`).
- Giới hạn: không có cú pháp thoát, nên gõ tay `[b]` trong ô sẽ thành thẻ khi đọc lại.

```tsx
const ref = useRef<RichTextInputHandle>(null);
<RichTextInput ref={ref} value={text} onChange={setText} placeholder={tr('Soạn nội dung…')} maxHeight={320} />
<button onClick={() => ref.current?.insertText('{name}')}>{'{name}'}</button>
```

### NumberInput (`number-input.tsx`, default export)

Thay cho `<input type="number">`. Giá trị là chuỗi chữ số; `onChange` nhận chuỗi đã bỏ dấu phân cách.

- `value` (chuỗi), `onChange(digits)`, `maxDigits` (mặc định 15), `suffix` (đơn vị bên phải), `group` (mặc định `true`: 1.250.000 theo `appLocale()`), `controlSize`, `invalid`.

```tsx
<NumberInput value={amount} onChange={setAmount} suffix="đ" />
<NumberInput value={pct} onChange={setPct} suffix="%" group={false} />
```

### DateInput (`date-input.tsx`)

Ô ngày, giờ, tháng, ngày-giờ theo bộ chọn của trình duyệt. `type`: `date` (mặc định) · `time` · `datetime-local` · `month`.
Nhận `controlSize` và `invalid` như `Input`.

```tsx
<DateInput value={day} onChange={(e) => setDay(e.target.value)} />
<DateInput type="time" value={hm} onChange={(e) => setHm(e.target.value)} />
```

### Select (`select.tsx`)

Danh sách tự vẽ, không phải `<select>` gốc. API giống `<select>`: children là `<option>` và `<optgroup>`;
`onChange(e)` đọc `e.target.value`. Ref trỏ vào nút (role combobox). Có `<input type="hidden" name>` nên form vẫn gửi giá trị.

- `placeholder` khi chưa chọn. `searchable` mặc định bật khi trên 7 mục (tìm không dấu).
- `controlSize`, `invalid`, `wrapperClassName`. Mục `disabled` hiện mờ và không chọn được.
- Phím: ↑ ↓ di chuyển, Enter chọn, Esc đóng, gõ để nhảy tới mục.

```tsx
<FormField label="Kênh mặc định" htmlFor="channel">
  <Select id="channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
    <option value="zalo">Zalo</option>
    <option value="facebook">Facebook</option>
  </Select>
</FormField>

<Select controlSize="lg" placeholder="Chọn gói">
  <optgroup label="Phổ biến"><option value="free">Miễn phí</option></optgroup>
  <option value="pro" disabled>Chuyên nghiệp (hết hạn)</option>
</Select>
```

### SearchSelect (`search-select.tsx`, default export)

Chọn một mục từ danh sách có ô tìm, dành cho tài khoản, khách, kho. Mục có `id`, `name`, `otherName?` (tên không dấu để tìm).

- `value` (`id` hoặc `null`), `items`, `onChange(id)`, `placeholder`, `searchPlaceholder`, `disabled`, `compact` (cao 2.25rem).
- Tìm bỏ dấu: "hoa" khớp "Hoa Tươi". Mục đang chọn luôn còn trong danh sách khi tìm.

```tsx
<SearchSelect value={accountId} items={accounts} onChange={setAccountId} placeholder="Chọn tài khoản" />
```

### MultiSelect (`multi-select.tsx`)

Chọn nhiều mục. Ô luôn một dòng, cao bằng ô thường, không chip, không xuống dòng: chưa chọn hiện `placeholder`; chọn 1 hiện icon + tên; chọn từ 2 hiện `summary(count)` (mặc định "Đã chọn N", nên truyền loại mục: "Đã chọn N nhãn"); chọn hết và có `allLabel` thì hiện `allLabel`. Rê chuột lên ô thấy tên các mục đã chọn (tối đa 15, rồi "…"). Dùng cho page, kênh, nhãn, người nhận.

- `items`: `{ value, label, description?, icon?, group?, disabled?, disabledReason?, mixed?, meta? }`. `group` gom mục dưới một tiêu đề; `mixed` = mới chọn một phần của dòng (ô vuông hiện dấu gạch, bấm sẽ chọn, dòng chưa nằm trong `value`); `meta` = chữ phụ mờ ở cuối dòng, trước "Chỉ chọn".
- `value` (mảng), `onChange(values)`, `min` (số mục tối thiểu, bỏ dưới mức này bị từ chối), `allLabel` (chữ khi chọn hết), `summary` (chữ trên ô khi chọn từ 2 mục), `placeholder`, `searchable`, `controlSize`, `invalid`, `disabled`, `id`.
- `header`: nội dung vẽ ở đầu danh sách, trên ô tìm (ví dụ tab). `selected`: `{ key, label, icon? }[]` cho ô và số "N đã chọn" khi các dòng không khớp 1-1 với `value` (mặc định lấy các mục đã chọn). `popoverClassName`: class thêm cho danh sách (ví dụ `min-w-[18rem]` khi ô hẹp). `onOpenChange(open)`: gọi khi danh sách mở hoặc đóng.
- Có "Chọn tất cả" trong danh sách. Mục khoá hiện lý do dưới tên.

```tsx
<MultiSelect
  id="pages"
  items={pages.map((p) => ({ value: p.id, label: p.name, group: p.channel }))}
  value={pageIds}
  onChange={setPageIds}
  min={1}
  allLabel="Tất cả page"
/>
```

Chỉ chọn một thì dùng `Select` hoặc `SearchSelect`. Không dùng ô tích hay thẻ có ô tích cho từng page.

### LabelMultiSelect (`common/labels/LabelMultiSelect.tsx`)

Ô chọn nhãn dùng chung cho mọi bộ lọc theo nhãn Deplao + Zalo (CRM → Liên hệ, chiến dịch "Theo nhãn"). Dựng trên `MultiSelect`: một dòng, chọn 1 hiện chấm màu + tên, chọn từ 2 ghi "Đã chọn N nhãn" (đếm theo tên).

- Props: `deplaoLabels`, `zaloLabels?` (`{ id, name, color?, emoji? }[]`, bỏ trống khi kênh không có nhãn Zalo), `value` `{ deplao: number[]; zalo: number[] }`, `onChange(next)`, `placeholder`, `controlSize`, `wrapperClassName`, `className`, `disabled`, `id`.
- Trong danh sách có 3 tab Tất cả / Deplao / Zalo, mỗi lần mở là Tất cả. Ở Tất cả, nhãn trùng tên (Deplao + Zalo) gom một dòng, chữ phụ bên phải ghi nguồn; chọn dòng đó là chọn cả hai. Chỉ có một nguồn nhãn thì không hiện tab.
- Lọc: giữa các tên khác nhau là "phải có đủ", trong một tên là "Deplao HOẶC Zalo" (`groupChosenLabels` trong `shared/crm/labelGroups.ts`).

### Checkbox, Switch (`checkbox.tsx`)

- `Checkbox`: `checked`, `onCheckedChange(next)`, `label`, `description`, `disabled`, `indeterminate` (dấu gạch, `aria-checked="mixed"`; bấm sẽ chọn hết). Cả dòng bấm được.
- `Switch`: bật tắt ngay có hiệu lực, `size` `md` (mặc định) hoặc `sm`. Dùng khi tuỳ chọn có hiệu lực tức thì.

```tsx
<Checkbox
  checked={all}
  indeterminate={some && !all}
  onCheckedChange={(next) => setIds(next ? allIds : [])}
  label="Tất cả"
/>
<Switch checked={notify} onCheckedChange={setNotify} label="Thông báo" description="Hiện trong app." />
```

### RadioGroup (`radio.tsx`)

Chọn một trong vài lựa chọn, cả dòng bấm được; mũi tên di chuyển và chọn luôn.

- `value`, `onChange(value)`, `options` (`{ value, label, description?, disabled? }`), `name`, `orientation` (`vertical` mặc định, hoặc `horizontal`).

```tsx
<RadioGroup
  name="send-at"
  value={sendAt}
  onChange={setSendAt}
  options={[
    { value: 'now', label: 'Gửi ngay' },
    { value: 'later', label: 'Hẹn giờ', description: 'Chọn ngày và giờ gửi.' },
  ]}
/>
```

### ChoiceCard, ChoiceCardGroup (`choice-card.tsx`)

Thẻ chọn lớn (gói, kiểu gửi). Radio là mặc định; `multiple` trên group cho thẻ có ô tích.

- `ChoiceCard`: `selected`, `onSelect`, `title`, `description?`, `badge?` (nhãn nhỏ sau tiêu đề), `icon?`, `disabled?`.
- `ChoiceCardGroup`: `aria-label` (bắt buộc cho đọc màn hình), `multiple?`. Mũi tên di chuyển giữa các thẻ.

```tsx
<ChoiceCardGroup aria-label="Gói dịch vụ" className="grid gap-3 sm:grid-cols-2">
  <ChoiceCard title="Miễn phí" description="1 tài khoản." selected={plan === 'free'} onSelect={() => setPlan('free')} />
  <ChoiceCard title="Chuyên nghiệp" badge="Nên dùng" selected={plan === 'pro'} onSelect={() => setPlan('pro')} />
</ChoiceCardGroup>
```

### FilterChip (`filter-chip.tsx`)

Chip bộ lọc. `selected`, `onClick`, `count?` (số dòng còn lại), `icon?`.

```tsx
<FilterChip selected={tab === 'unread'} onClick={() => setTab('unread')} count={9}>Chưa đọc</FilterChip>
```

`ActiveFilterChip` (cùng tệp): bộ lọc đang bật, chọn từ một menu khác, có nút ✕ để bỏ. Dùng cho hàng hẹp ngay trên danh sách; từ 2 bộ lọc thì thêm nút "Bỏ lọc tất cả" (mẫu: `chat/conversations/ActiveFiltersBar.tsx`). `onRemove`, `removeLabel` (chú thích của ✕), `icon?` (`size-3.5`), `title?`, `tone?`.

```tsx
<ActiveFilterChip onRemove={() => setUnreplied(false)} removeLabel="Bỏ lọc Chưa trả lời">Chưa trả lời</ActiveFilterChip>
```

### SegmentedControl (`segmented.tsx`)

Nút nhóm: chọn một trong 2 đến 5 chế độ đặt cạnh nhau (xem theo ngày, tuần, tháng; lọc nhanh). `value`, `onValueChange`, `items` (`value`, `label`, `icon?`, `title?`, `disabled?`), `size` (`md` 2.5rem mặc định, `sm` 2.25rem cho thanh lọc), `iconOnly?` (chỉ còn biểu tượng, tên đặt vào `title` và `aria-label`), `aria-label` của nhóm. Phím ← → di chuyển tiêu điểm, Enter hoặc Space chọn.

Dùng nút nhóm khi số mục ít và cố định. Dùng `Select` khi có từ 6 mục, mục có thể thêm mới, hoặc ô nằm trong form.

```tsx
<SegmentedControl aria-label="Xem theo" value={view} onValueChange={setView}
  items={[{ value: 'day', label: 'Ngày' }, { value: 'week', label: 'Tuần' }, { value: 'month', label: 'Tháng' }]} />
```

### FormField, Label (`label.tsx`)

Xếp dọc: nhãn, ô, rồi lỗi hoặc gợi ý. `label`, `hint?`, `error?` (thay cho `hint`), `required?`, `htmlFor` (trùng `id` của ô).
Ô bên trong nhận `aria-invalid` và `aria-describedby` qua context.

```tsx
<FormField label="Số điện thoại" htmlFor="phone" error="Số điện thoại không hợp lệ.">
  <Input id="phone" invalid defaultValue="09xx" />
</FormField>
```

Kiểm tra khi rời ô và khi bấm Lưu, không báo lỗi lúc đang gõ. Nút Lưu không khoá sẵn; còn lỗi thì đưa con trỏ về ô lỗi đầu tiên.

### Dialog (`dialog.tsx`)

`Dialog({ open, onOpenChange, size, closeOnOverlay?, closeOnEscape?, dirty? })`.

- `size`: `sm` · `md` · `lg` · `xl` · `full`. Portal vào `body`, nền tối `rgb(0 0 0 / .55)` (sáng `rgb(15 31 61 / .35)`), `z-[9999]`, khoá cuộn, trả focus khi đóng.
- Hộp thoại bung từ giữa, vào 220 ms, ra 150 ms; nền mờ dần cùng lúc.
- `dirty`: khi người dùng đã gõ, Esc, bấm nền và nút X hỏi "Bỏ thông tin đang nhập?" trước khi đóng. Nút Huỷ và nút Lưu đóng ngay.
- Thêm mới bằng form (nhãn, ghi chú, mẫu tin): nút tạo mở hộp thoại, không bung form trong trang.

```tsx
<Dialog open={open} onOpenChange={setOpen} size="md" dirty={name.trim() !== ''}>
  <DialogHeader>
    <div>
      <DialogTitle>Thêm nhãn mới</DialogTitle>
      <DialogDescription>Nhãn dùng để phân loại khách hàng.</DialogDescription>
    </div>
    <DialogClose />
  </DialogHeader>
  <DialogBody className="space-y-4">{/* FormField ... */}</DialogBody>
  <DialogFooter>
    <Button variant="secondary" onClick={() => setOpen(false)}>Huỷ</Button>
    <Button onClick={save}>Tạo nhãn</Button>
  </DialogFooter>
</Dialog>
```

Xác nhận xoá: `size="sm"`, nút Huỷ xám bên trái, nút Xoá `variant="destructive"`.

Lớp phủ tự viết (ngăn kéo, menu tự đặt vị trí, hộp thoại Workflow) chưa chuyển sang `Dialog` thì dùng `useOverlayMotion(kind, ref?)` từ `dialog.tsx`: `kind` là `dialog` · `drawer-right` · `drawer-left` · `popover`. Đánh dấu `data-overlay-panel` (phần trượt) và `data-overlay-backdrop` (nền mờ dần). Khi caller gỡ lớp phủ, hook vẫn chạy phần ra trên bản sao.

```tsx
const motionRef = useOverlayMotion('drawer-right', overlayRef); // overlayRef: nút bắt click ngoài
<div ref={motionRef} className="fixed inset-0 z-[9999]">…</div>
```

Bảng hoặc menu nổi tự viết mà tự đóng khi bấm ra ngoài (`document.addEventListener('mousedown', …)`): hộp thoại, lịch, danh sách chọn mở từ nó được vẽ trong `body`, nên phải hỏi `isInLayerAbove(e.target, panelRef.current)` (`layers.ts`) trước khi đóng, nếu không chọn một ngày hay bấm Xoá là cả bảng biến mất.

### DropdownMenu (`dropdown-menu.tsx`)

`DropdownMenu({ trigger, align?: 'start' | 'end', side?: 'bottom' | 'top', open?, onOpenChange?, className?, triggerClassName? })`.

- Menu bung từ nút, vào 180 ms, ra 120 ms. Lật lên khi thiếu chỗ bên dưới. Phím ↑ ↓ Enter Esc.
- `DropdownMenuItem({ onSelect, icon?, destructive?, disabled?, shortcut? })`: `shortcut` là gợi ý bên phải. `DropdownMenuLabel`, `DropdownMenuSeparator` chia nhóm.

```tsx
<DropdownMenu align="start" trigger={<Button variant="outline">Thao tác</Button>}>
  <DropdownMenuLabel>Hội thoại</DropdownMenuLabel>
  <DropdownMenuItem icon={<EditIcon className="size-4" />} shortcut="F2" onSelect={rename}>Đổi tên</DropdownMenuItem>
  <DropdownMenuSeparator />
  <DropdownMenuItem destructive icon={<TrashIcon className="size-4" />} onSelect={remove}>Xoá hội thoại</DropdownMenuItem>
</DropdownMenu>
```

### Tooltip (`tooltip.tsx`)

`Tooltip({ content, side?: 'top' | 'bottom' | 'left' | 'right', delay?, className?, wrapperClassName?, children })`.
Lần đầu chờ 450 ms; khi vừa có chú thích hiện (dưới 0.5 s) thì chú thích kế bên hiện ngay. Focus bằng phím hiện ngay.
Nút chỉ có biểu tượng cần `Tooltip` và `aria-label`.

```tsx
<Tooltip content="Gửi tin nhắn (Enter)">
  <Button size="icon-sm" aria-label="Gửi"><SendIcon className="size-4" /></Button>
</Tooltip>
```

### Tabs (`tabs.tsx`)

`Tabs({ value, onValueChange, variant?: 'underline' | 'pills' })`. `TabsTrigger({ value, icon?, count?, disabled? })`.
`TabsContent({ value })` chỉ hiện khi đang chọn. Gạch chân cho điều hướng trong trang; viên thuốc cho bộ lọc nhỏ.

```tsx
<Tabs value={tab} onValueChange={setTab}>
  <TabsList>
    <TabsTrigger value="all" count={24}>Tất cả</TabsTrigger>
    <TabsTrigger value="unread" count={3}>Chưa đọc</TabsTrigger>
  </TabsList>
</Tabs>
```

### Badge (`badge.tsx`)

`variant`: `default` · `primary` · `success` · `warning` · `destructive` · `info` · `outline`. `dot` thêm chấm tròn.
`size`: `md` (mặc định) hoặc `sm`. Nền nhạt (`/10` hoặc `/15`), không nền đặc.

Dùng một bảng nhãn trạng thái chung cho mọi màn: cùng chữ, cùng màu.

### Card (`card.tsx`)

`Card`, `CardHeader` (`actions?`), `CardTitle`, `CardDescription`, `CardContent` (`padding?: 'none' | 'sm' | 'md'`), `CardFooter`.
Thẻ có viền, không bóng, bo `rounded-xl`, không đệm riêng. `CardHeader` và `CardFooter` đệm 1rem (`p-4`); `CardContent` theo `padding` (`md` 1rem mặc định).

### EmptyState (`empty-state.tsx`)

`EmptyState({ icon?, title, description?, action?, compact? })`. Trống thì nói việc nên làm tiếp và có nút làm việc đó.
`compact` cho khung nhỏ (py-6).

## 6. Không làm

- Không `<select>`, `<input>`, `<textarea>` trần trong màn hình. Dùng `Select`, `SearchSelect`, `MultiSelect`, `Input`, `Textarea`, `NumberInput`, `DateInput`.
- Không `transition-all`. Liệt kê thuộc tính: `transition-[color,background-color,border-color,transform]`, hoặc dùng `press`.
- Không `maxLength`: dùng `limit` (chỉ đếm và báo khi lưu).
- Không `type="number"`: dùng `NumberInput`.
- Không `px` cho kích thước, không `text-[11px]`, không `w-[280px]`. Dùng rem, `rem()` trong style JS, hoặc thang Tailwind.
- Không hộp thoại tự chế bằng `div` cố định: dùng `Dialog`.
- Không form thêm mới bung ngay trong trang: nút tạo mở `Dialog`.
- Không `ease-in`, không mờ dần lúc nút đang lưu (dùng `loading`).
- Không màu cứng (`bg-gray-*`, `text-white` trên nền không đặc, hex), không `dark:` trong component mới.
- Không `bg-field/50`. Không nền đỏ đặc cho nút xoá.
- Chữ hiển thị bọc `tr()` từ `src/shared/i18n`; thêm chữ mới rồi chạy quy trình trong `docs/i18n/README.md`.

## 7. Kiểm tra

- Kích thước: `node scripts/ui/px-to-rem.mjs --check <tệp hoặc thư mục>` (phải sạch; `--write` tự đổi phần an toàn).
- Thử ở 100 %, 150 %, 200 % và cả hai theme; đi bằng phím (Tab, Enter, Esc, mũi tên).
- Type-check: `npx tsc --noEmit` (renderer), chạy một lệnh một lúc.
