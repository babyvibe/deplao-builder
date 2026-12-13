/**
 * DesignSystemPage: gallery of the Deplao UI kit. Shows the tokens and every component in each state,
 * in both themes. Does not depend on store/electronAPI; mounted in Settings → Appearance →
 * "Hệ thống giao diện" and the ds-preview harness. Keep it in step with README.md when an API changes.
 */
import React, { useState } from 'react';
import { cn } from '@/lib/cn';
import {
  PlusIcon, TrashIcon, EditIcon, SearchIcon, SendIcon, InboxIcon, SettingsIcon, UserIcon,
  CopyIcon, DownloadIcon, MessageIcon, UsersIcon, BellIcon, RefreshIcon, ChevronDownIcon,
  CheckCircleIcon, AlertIcon, InfoIcon, ExternalLinkIcon, FilterIcon,
} from '@/components/common/icons';
import { Button } from './button';
import { Input, Textarea } from './input';
import { Select } from './select';
import SearchSelect from './search-select';
import type { SearchSelectItem } from './search-select';
import { MultiSelect } from './multi-select';
import type { MultiSelectItem } from './multi-select';
import { Checkbox, Switch } from './checkbox';
import { RadioGroup } from './radio';
import { ChoiceCard, ChoiceCardGroup } from './choice-card';
import { FilterChip } from './filter-chip';
import { SegmentedControl } from './segmented';
import { DateInput } from './date-input';
import NumberInput from './number-input';
import { Badge } from './badge';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from './card';
import { FormField } from './label';
import { EmptyState } from './empty-state';
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter, DialogClose } from './dialog';
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel } from './dropdown-menu';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './tabs';
import { Tooltip } from './tooltip';
import { tr } from '../../../shared/i18n';

// ─── helpers ─────────────────────────────────────────────────────────────────

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function Swatch({ cls, name, note, border }: { cls: string; name: string; note?: string; border?: boolean }) {
  return (
    <div className="min-w-0">
      <div className={cn('h-12 rounded-lg', border ? 'border-2' : 'border border-border', cls)} />
      <div className="mt-1.5 truncate text-xs font-medium text-foreground">{name}</div>
      <div className="truncate font-mono text-11 text-subtle-foreground">{note ?? cls}</div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="w-24 shrink-0 text-xs text-subtle-foreground">{label}</span>
      {children}
    </div>
  );
}

/** Adds or removes one value from a list (used by the checkbox and card examples). */
function toggleIn(list: string[], value: string, on: boolean): string[] {
  return on ? (list.includes(value) ? list : [...list, value]) : list.filter((item) => item !== value);
}

const PERMISSIONS = ['chat', 'read', 'manage'] as const;

// ─── page ────────────────────────────────────────────────────────────────────

export function DesignSystemPage() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dirtyDialogOpen, setDirtyDialogOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [tab, setTab] = useState('all');
  const [pillTab, setPillTab] = useState('day');
  const [notify, setNotify] = useState(true);
  const [sound, setSound] = useState(false);
  const [agree, setAgree] = useState(true);
  const [channel, setChannel] = useState('zalo');
  const [shipping, setShipping] = useState('spx');
  const [account, setAccount] = useState<string | number | null>('zl1');
  const [channels, setChannels] = useState<string[]>(['zalo', 'facebook']);
  const [perms, setPerms] = useState<string[]>(['chat', 'read']);
  const [sendAt, setSendAt] = useState('now');
  const [plan, setPlan] = useState('free');
  const [features, setFeatures] = useState<string[]>(['ai']);
  const [chip, setChip] = useState('unread');
  const [view, setView] = useState<'day' | 'week' | 'month'>('week');
  const [kind, setKind] = useState<'unread' | 'groups'>('unread');
  const [campaignName, setCampaignName] = useState('Khuyến mãi tháng 12');
  const [greeting, setGreeting] = useState('Chào anh chị, Shop có ưu đãi mới.');
  const [amount, setAmount] = useState('1250000');
  const [quantity, setQuantity] = useState('3');
  const [sendDate, setSendDate] = useState('2026-12-15');
  const [sendTime, setSendTime] = useState('09:00');

  const permLabel: Record<(typeof PERMISSIONS)[number], string> = {
    chat: tr('Chat với khách'),
    read: tr('Xem báo cáo'),
    manage: tr('Quản lý tài khoản'),
  };
  const allPerms = perms.length === PERMISSIONS.length;
  const somePerms = perms.length > 0 && !allPerms;

  const accounts: SearchSelectItem[] = [
    { id: 'zl1', name: 'Shop Hoa Tươi (Zalo)', otherName: 'shop hoa tuoi zalo' },
    { id: 'fb1', name: 'Fanpage Nội Thất Xinh', otherName: 'fanpage noi that xinh' },
    { id: 'tg1', name: 'Bot CSKH Telegram', otherName: 'bot cskh telegram' },
    { id: 'zl2', name: 'Zalo Kế toán', otherName: 'zalo ke toan' },
  ];

  const channelItems: MultiSelectItem<string>[] = [
    { value: 'zalo', label: 'Zalo', group: tr('Nhắn tin') },
    { value: 'facebook', label: 'Facebook', group: tr('Nhắn tin') },
    { value: 'telegram', label: 'Telegram', group: tr('Nhắn tin') },
    { value: 'email', label: 'Email', description: tr('Gửi qua máy chủ thư'), group: tr('Khác') },
    { value: 'sms', label: 'SMS', description: tr('Hết hạn gói tin nhắn'), group: tr('Khác'), disabled: true, disabledReason: tr('Chưa mở trong gói này') },
  ];

  const radioOptions = [
    { value: 'now', label: tr('Gửi ngay'), description: tr('Gửi khi bấm xác nhận.') },
    { value: 'later', label: tr('Hẹn giờ'), description: tr('Chọn ngày và giờ gửi.') },
    { value: 'auto', label: tr('Theo lịch'), description: tr('Chưa mở trong gói này.'), disabled: true },
  ];

  return (
    <div className="space-y-10 text-foreground">
      <p className="text-sm text-muted-foreground">
        {tr('Bộ kit dùng chung của Deplao. Mọi màn dùng các thành phần này; chi tiết và quy tắc xem README.md cùng thư mục.')}
      </p>

      {/* ── Tokens ── */}
      <Section title={tr('Màu nền và bề mặt')} description={tr('Lớp sau đặt trên lớp trước: background → card → popover. field cho ô nhập, muted và accent cho hover, đang chọn.')}>
        <div className="grid grid-cols-3 gap-4 sm:grid-cols-6">
          <Swatch cls="bg-background" name="background" />
          <Swatch cls="bg-card" name="card" />
          <Swatch cls="bg-popover" name="popover" />
          <Swatch cls="bg-muted" name="muted" />
          <Swatch cls="bg-accent" name="accent" />
          <Swatch cls="bg-field" name="field" note={tr('Nền ô nhập, nút viền')} />
        </div>
        <div className="grid grid-cols-3 gap-4">
          <Swatch cls="bg-accent" name="secondary" note={tr('Nền nút phụ')} />
          <Swatch cls="bg-secondary-hover" name="secondary-hover" note={tr('Rê chuột nút phụ')} />
          <Swatch cls="bg-selected" name="selected" note={tr('Dòng đang chọn')} />
        </div>
      </Section>

      <Section title={tr('Đường kẻ')}>
        <div className="grid grid-cols-3 gap-4">
          <Swatch cls="border-border bg-card" name="border" border />
          <Swatch cls="border-input bg-card" name="input" border />
          <Swatch cls="border-border-strong bg-card" name="border-strong" border />
        </div>
      </Section>

      <Section title={tr('Chữ')}>
        <Card>
          <CardContent className="space-y-1.5">
            <p className="text-base font-semibold text-foreground">{tr('Tiêu đề · text-foreground font-semibold')}</p>
            <p className="text-sm text-foreground">{tr('Nội dung chính · text-sm text-foreground')}</p>
            <p className="text-sm text-foreground/80">{tr('Nội dung phụ nhẹ · text-foreground/80')}</p>
            <p className="text-sm text-muted-foreground">{tr('Mô tả, nhãn · text-muted-foreground')}</p>
            <p className="text-xs text-subtle-foreground">{tr('Thời gian, placeholder, số đếm · text-xs text-subtle-foreground')}</p>
            <p className="text-sm text-primary">{tr('Link, đang chọn · text-primary')}</p>
          </CardContent>
        </Card>
      </Section>

      <Section title={tr('Màu nhấn và trạng thái')} description={tr('Nền đặc chỉ cho nút chính. Trạng thái dùng nền nhạt /10 hoặc /15 kèm chữ màu.')}>
        <div className="grid grid-cols-3 gap-4 sm:grid-cols-5">
          <Swatch cls="bg-primary" name="primary" />
          <Swatch cls="bg-destructive" name="destructive" />
          <Swatch cls="bg-success" name="success" />
          <Swatch cls="bg-warning" name="warning" />
          <Swatch cls="bg-info" name="info" />
          <Swatch cls="bg-primary/15" name="primary /15" note="bg-primary/15" />
          <Swatch cls="bg-destructive/15" name="destructive /15" note="bg-destructive/15" />
          <Swatch cls="bg-success/15" name="success /15" note="bg-success/15" />
          <Swatch cls="bg-warning/15" name="warning /15" note="bg-warning/15" />
          <Swatch cls="bg-info/15" name="info /15" note="bg-info/15" />
        </div>
      </Section>

      <Section title={tr('Đường cong và thời gian')} description={tr('Chỉ chuyển động transform và opacity. Không dùng transition-all, không ease-in.')}>
        <Card>
          <CardContent className="space-y-3 text-sm text-foreground/80">
            <Row label="ease-snappy">{tr('--ease-out: vào, ra, bấm, menu, hộp thoại, thông báo')}</Row>
            <Row label="ease-drawer">{tr('Ngăn kéo, bảng trượt ra từ cạnh (300 đến 400 ms)')}</Row>
            <Row label="in-out-strong">{tr('Vật đang trên màn chuyển sang chỗ khác')}</Row>
            <Row label="--mv">{tr('Hệ số cho độ trượt và phóng nhẹ. Bằng 0 khi bật giảm chuyển động.')}</Row>
          </CardContent>
        </Card>
      </Section>

      {/* ── Buttons ── */}
      <Section title={tr('Nút')} description={tr('Một nút chính mỗi vùng. Trong form chỉ có chữ; nút công cụ mới có biểu tượng.')}>
        <Card>
          <CardContent className="space-y-4">
            <Row label={tr('Kiểu')}>
              <Button>{tr('Lưu thay đổi')}</Button>
              <Button variant="secondary">{tr('Huỷ')}</Button>
              <Button variant="outline">{tr('Xuất Excel')}</Button>
              <Button variant="ghost">{tr('Bỏ qua')}</Button>
              <Button variant="destructive">{tr('Xoá…')}</Button>
              <Button variant="link">{tr('Xem chi tiết')}</Button>
            </Row>
            <Row label={tr('Cỡ')}>
              <Button size="sm">{tr('Nhỏ')}</Button>
              <Button size="md">{tr('Vừa')}</Button>
              <Button size="lg">{tr('Lớn')}</Button>
              <Button size="icon" aria-label={tr('Thêm')}><PlusIcon className="size-4" /></Button>
              <Button size="icon-sm" variant="outline" aria-label={tr('Cài đặt')}><SettingsIcon className="size-4" /></Button>
              <Button size="icon-sm" variant="ghost" aria-label={tr('Xoá')}><TrashIcon className="size-4" /></Button>
            </Row>
            <Row label={tr('Biểu tượng')}>
              <Button leftIcon={<PlusIcon className="size-4" />}>{tr('Thêm tài khoản')}</Button>
              <Button variant="secondary" leftIcon={<DownloadIcon className="size-4" />}>{tr('Tải xuống')}</Button>
              <Button variant="outline" rightIcon={<ExternalLinkIcon className="size-4" />}>{tr('Mở Zalo')}</Button>
              <Button variant="ghost" leftIcon={<RefreshIcon className="size-4" />}>{tr('Làm mới')}</Button>
            </Row>
            <Row label={tr('Trạng thái')}>
              <Button loading>{tr('Đang lưu')}</Button>
              <Button variant="secondary" loading>{tr('Đang tải')}</Button>
              <Button disabled>{tr('Vô hiệu')}</Button>
              <Button variant="outline" disabled>{tr('Vô hiệu')}</Button>
              <Button variant="destructive" loading>{tr('Đang xoá')}</Button>
            </Row>
            <Row label={tr('Bấm (press)')}>
              <button type="button" className="press h-10 rounded-lg bg-primary px-5 text-sm font-medium text-white hover:bg-primary-hover">
                {tr('Nút thường')}
              </button>
              <button type="button" className="press-sm h-9 w-9 rounded-lg bg-muted text-foreground" aria-label={tr('Nút nhỏ')}>
                <PlusIcon className="mx-auto size-4" />
              </button>
              <button type="button" className="press-lg h-11 rounded-lg bg-accent px-6 text-sm font-medium text-foreground">
                {tr('Thẻ lớn')}
              </button>
            </Row>
          </CardContent>
        </Card>
      </Section>

      {/* ── Form controls ── */}
      <Section title={tr('Ô nhập')} description={tr('Ô cao 2.5rem, đệm ngang 1rem. Nhãn trên ô, lỗi hoặc gợi ý dưới ô. Lỗi hiện khi rời ô hoặc khi bấm Lưu.')}>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{tr('Cỡ và trạng thái')}</CardTitle>
              <CardDescription>{tr('sm 2.25rem cho bảng và bộ lọc, md 2.5rem mặc định, lg 2.75rem cho màn đăng nhập.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={tr('Cỡ nhỏ (sm)')} htmlFor="ds-sm">
                <Input id="ds-sm" controlSize="sm" placeholder={tr('Tìm trong bảng')} />
              </FormField>
              <FormField label={tr('Cỡ vừa (md)')} htmlFor="ds-md" required hint={tr('Tên này hiện với khách hàng.')}>
                <Input id="ds-md" placeholder={tr('VD: Deplao Support')} defaultValue="Deplao Support" />
              </FormField>
              <FormField label={tr('Cỡ lớn (lg)')} htmlFor="ds-lg">
                <Input id="ds-lg" controlSize="lg" placeholder={tr('Email đăng nhập')} />
              </FormField>
              <FormField label={tr('Số điện thoại')} htmlFor="ds-phone" error={tr('Số điện thoại không hợp lệ.')}>
                <Input id="ds-phone" invalid defaultValue="09xx" />
              </FormField>
              <FormField label={tr('Mã tài khoản')} htmlFor="ds-ro">
                <Input id="ds-ro" readOnly defaultValue="zl_849201" />
              </FormField>
              <FormField label={tr('Tìm kiếm (khoá)')} htmlFor="ds-off">
                <Input id="ds-off" disabled placeholder={tr('Không khả dụng')} />
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Biểu tượng, đơn vị, đếm ký tự')}</CardTitle>
              <CardDescription>{tr('Biểu tượng nằm trong ô bên trái, đơn vị hoặc nút bên phải. Đếm từ 80 % giới hạn, không chặn gõ.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={tr('Tìm nhanh')} htmlFor="ds-search">
                <Input id="ds-search" leftIcon={<SearchIcon className="size-4" />} placeholder={tr('Tìm hội thoại, khách hàng…')} />
              </FormField>
              <FormField label={tr('Tên chiến dịch')} htmlFor="ds-limit">
                <Input
                  id="ds-limit"
                  limit={40}
                  value={campaignName}
                  onChange={(e) => setCampaignName(e.target.value)}
                />
              </FormField>
              <FormField label={tr('Giá trị đơn')} htmlFor="ds-suffix">
                <Input id="ds-suffix" rightSlot={<span className="text-sm text-muted-foreground">{tr('đ')}</span>} defaultValue="1.250.000" />
              </FormField>
              <FormField label={tr('Mã giảm giá')} htmlFor="ds-slot">
                <Input
                  id="ds-slot"
                  rightSlot={<Button size="sm" variant="ghost">{tr('Áp dụng')}</Button>}
                  placeholder={tr('Nhập mã')}
                />
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Nhiều dòng')}</CardTitle>
              <CardDescription>{tr('Ô nhiều dòng cao tối thiểu 5rem, kéo dọc được. Có đếm ký tự khi cần giới hạn.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={tr('Tin nhắn chào')} htmlFor="ds-textarea" hint={tr('Có thể chèn tên khách vào mẫu tin.')}>
                <Textarea
                  id="ds-textarea"
                  rows={3}
                  limit={100}
                  value={greeting}
                  onChange={(e) => setGreeting(e.target.value)}
                />
              </FormField>
              <FormField label={tr('Ghi chú nội bộ')} htmlFor="ds-note">
                <Textarea id="ds-note" rows={2} placeholder={tr('Chỉ nhân viên thấy')} />
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Số, ngày, giờ')}</CardTitle>
              <CardDescription>{tr('Số có dấu phân cách theo ngôn ngữ, chỉ nhận chữ số. Ngày và giờ dùng bộ chọn của trình duyệt.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <FormField label={tr('Số lượng')} htmlFor="ds-qty">
                  <NumberInput id="ds-qty" value={quantity} onChange={setQuantity} />
                </FormField>
                <FormField label={tr('Giảm giá')} htmlFor="ds-percent">
                  <NumberInput id="ds-percent" value="15" onChange={() => {}} suffix="%" group={false} />
                </FormField>
              </div>
              <FormField label={tr('Số tiền thu')} htmlFor="ds-money" hint={tr('Tối đa 15 chữ số.')}>
                <NumberInput id="ds-money" value={amount} onChange={setAmount} suffix={tr('đ')} />
              </FormField>
              <div className="grid grid-cols-2 gap-4">
                <FormField label={tr('Ngày gửi')} htmlFor="ds-date">
                  <DateInput id="ds-date" value={sendDate} onChange={(e) => setSendDate(e.target.value)} />
                </FormField>
                <FormField label={tr('Giờ gửi')} htmlFor="ds-time">
                  <DateInput id="ds-time" type="time" value={sendTime} onChange={(e) => setSendTime(e.target.value)} />
                </FormField>
              </div>
            </CardContent>
          </Card>
        </div>
      </Section>

      {/* ── Select family ── */}
      <Section title={tr('Ô chọn')} description={tr('Danh sách tự vẽ: mục cao 2.5rem, ô tìm khi có trên 7 mục, dùng ↑ ↓ Enter Esc. Không dùng select gốc của trình duyệt.')}>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{tr('Danh sách ngắn')}</CardTitle>
              <CardDescription>{tr('Ít mục thì không có ô tìm. Cỡ sm và lg khớp ô nhập.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={tr('Kênh mặc định')} htmlFor="ds-channel">
                <Select id="ds-channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
                  <option value="zalo">Zalo</option>
                  <option value="facebook">Facebook</option>
                  <option value="telegram">Telegram</option>
                </Select>
              </FormField>
              <FormField label={tr('Cỡ nhỏ (sm)')} htmlFor="ds-select-sm">
                <Select id="ds-select-sm" controlSize="sm" placeholder={tr('Chọn kênh')}>
                  <option value="zalo">Zalo</option>
                  <option value="facebook">Facebook</option>
                </Select>
              </FormField>
              <FormField label={tr('Cỡ lớn (lg)')} htmlFor="ds-select-lg">
                <Select id="ds-select-lg" controlSize="lg" defaultValue="" placeholder={tr('Chọn gói')}>
                  <option value="" disabled>{tr('Chọn gói')}</option>
                  <option value="free">{tr('Miễn phí')}</option>
                  <option value="pro" disabled>{tr('Chuyên nghiệp (hết hạn)')}</option>
                </Select>
              </FormField>
              <FormField label={tr('Lỗi')} htmlFor="ds-select-err" error={tr('Chọn một đơn vị vận chuyển.')}>
                <Select id="ds-select-err" invalid defaultValue="" placeholder={tr('Chưa chọn')}>
                  <option value="spx">SPX Express</option>
                  <option value="jt">J&T Express</option>
                </Select>
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Danh sách dài, có nhóm')}</CardTitle>
              <CardDescription>{tr('Trên 7 mục hiện ô tìm (không dấu). Nhóm là tiêu đề nhỏ trong danh sách.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={tr('Đơn vị vận chuyển')} htmlFor="ds-shipping">
                <Select id="ds-shipping" value={shipping} onChange={(e) => setShipping(e.target.value)}>
                  <optgroup label={tr('Phổ biến')}>
                    <option value="spx">SPX Express</option>
                    <option value="ghn">GHN</option>
                    <option value="jt">J&T Express</option>
                  </optgroup>
                  <optgroup label={tr('Khác')}>
                    <option value="vtp">Viettel Post</option>
                    <option value="vnpost">Vietnam Post</option>
                    <option value="best">Best Express</option>
                    <option value="ninja">Ninja Van</option>
                    <option value="ahamove">Ahamove</option>
                    <option value="grab">Grab Express</option>
                  </optgroup>
                </Select>
              </FormField>
              <FormField label={tr('Tài khoản áp dụng')} htmlFor="ds-account" hint={tr('Chỉ chọn một tài khoản.')}>
                <SearchSelect
                  value={account}
                  items={accounts}
                  onChange={setAccount}
                  placeholder={tr('Chọn tài khoản')}
                  searchPlaceholder={tr('Tìm tài khoản')}
                />
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Chọn nhiều')}</CardTitle>
              <CardDescription>{tr('Chọn nhiều kênh. Mục khoá hiện mờ kèm lý do. Tối thiểu 1 mục được giữ lại.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={tr('Kênh gửi')} htmlFor="ds-multi">
                <MultiSelect
                  id="ds-multi"
                  items={channelItems}
                  value={channels}
                  onChange={setChannels}
                  min={1}
                  allLabel={tr('Tất cả kênh')}
                  placeholder={tr('Chọn kênh')}
                  summary={(count) => tr('Đã chọn {{count}} kênh', { count })}
                />
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Lựa chọn một mục')}</CardTitle>
              <CardDescription>{tr('Danh sách nút radio: cả dòng bấm được. Mục khoá không chọn được.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <RadioGroup
                name="ds-send-at"
                value={sendAt}
                onChange={setSendAt}
                options={radioOptions}
              />
              <RadioGroup
                name="ds-send-h"
                orientation="horizontal"
                value={sendAt}
                onChange={setSendAt}
                options={radioOptions.slice(0, 2)}
              />
            </CardContent>
          </Card>
        </div>
      </Section>

      {/* ── Toggles and cards ── */}
      <Section title={tr('Ô tích, công tắc, thẻ chọn')} description={tr('Công tắc bật tắt ngay. Ô tích chọn trong form và có trạng thái lưng chừng khi chỉ một phần được chọn.')}>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{tr('Tuỳ chọn')}</CardTitle>
              <CardDescription>{tr('Công tắc cho tuỳ chọn có hiệu lực ngay khi bật.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Switch checked={notify} onCheckedChange={setNotify} label={tr('Thông báo tin nhắn mới')} description={tr('Hiện thông báo trong app khi có tin nhắn.')} />
              <Switch checked={sound} onCheckedChange={setSound} label={tr('Âm thanh')} />
              <Switch checked disabled onCheckedChange={() => {}} label={tr('Bắt buộc (khoá)')} size="sm" />
              <div className="h-px bg-border" />
              <Checkbox checked={agree} onCheckedChange={setAgree} label={tr('Đồng bộ tin nhắn cũ')} description={tr('Tải 30 ngày gần nhất khi thêm tài khoản.')} />
              <Checkbox checked={false} onCheckedChange={() => {}} label={tr('Ẩn hội thoại đã lưu trữ')} />
              <Checkbox checked disabled onCheckedChange={() => {}} label={tr('Khoá bởi quản trị')} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Quyền của nhân viên')}</CardTitle>
              <CardDescription>{tr('Ô tích cha bật hoặc tắt cả nhóm. Lưng chừng khi chỉ chọn một phần.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Checkbox
                checked={allPerms}
                indeterminate={somePerms}
                onCheckedChange={(next) => setPerms(next ? [...PERMISSIONS] : [])}
                label={tr('Tất cả quyền')}
              />
              <div className="ml-7 space-y-3">
                {PERMISSIONS.map((key) => (
                  <Checkbox
                    key={key}
                    checked={perms.includes(key)}
                    onCheckedChange={(on) => setPerms((list) => toggleIn(list, key, on))}
                    label={permLabel[key]}
                  />
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Gói dịch vụ')}</CardTitle>
              <CardDescription>{tr('Thẻ chọn một gói. Thẻ có ô tích thì chọn được nhiều.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ChoiceCardGroup aria-label={tr('Gói dịch vụ')} className="grid gap-3 sm:grid-cols-2">
                <ChoiceCard
                  title={tr('Miễn phí')}
                  description={tr('1 tài khoản, 500 tin mỗi ngày.')}
                  selected={plan === 'free'}
                  onSelect={() => setPlan('free')}
                />
                <ChoiceCard
                  title={tr('Chuyên nghiệp')}
                  description={tr('Không giới hạn tài khoản và chiến dịch.')}
                  badge={tr('Nên dùng')}
                  selected={plan === 'pro'}
                  onSelect={() => setPlan('pro')}
                />
              </ChoiceCardGroup>
              <ChoiceCardGroup aria-label={tr('Tính năng')} multiple className="grid gap-3 sm:grid-cols-2">
                <ChoiceCard
                  title={tr('Trợ lý AI')}
                  description={tr('Gợi ý trả lời khách.')}
                  selected={features.includes('ai')}
                  onSelect={() => setFeatures((list) => toggleIn(list, 'ai', !list.includes('ai')))}
                />
                <ChoiceCard
                  title={tr('Báo cáo tuần')}
                  description={tr('Gửi qua Zalo mỗi sáng thứ Hai.')}
                  selected={features.includes('report')}
                  onSelect={() => setFeatures((list) => toggleIn(list, 'report', !list.includes('report')))}
                />
              </ChoiceCardGroup>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Chip lọc')}</CardTitle>
              <CardDescription>{tr('Chip lọc một nhóm. Số đếm là số dòng còn lại sau khi lọc.')}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <FilterChip selected={chip === 'all'} onClick={() => setChip('all')} count={128}>{tr('Tất cả')}</FilterChip>
              <FilterChip selected={chip === 'unread'} onClick={() => setChip('unread')} count={9} icon={<MessageIcon className="size-4" />}>
                {tr('Chưa đọc')}
              </FilterChip>
              <FilterChip selected={chip === 'groups'} onClick={() => setChip('groups')} icon={<UsersIcon className="size-4" />}>
                {tr('Nhóm')}
              </FilterChip>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Nút nhóm')}</CardTitle>
              <CardDescription>{tr('Chọn một trong 2 đến 5 chế độ đặt cạnh nhau. Chỗ hẹp thì chỉ còn biểu tượng, rê chuột thấy tên.')}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <SegmentedControl<'day' | 'week' | 'month'>
                aria-label={tr('Xem theo')}
                value={view}
                onValueChange={setView}
                items={[
                  { value: 'day', label: tr('Ngày') },
                  { value: 'week', label: tr('Tuần') },
                  { value: 'month', label: tr('Tháng') },
                ]}
              />
              <SegmentedControl<'unread' | 'groups'>
                size="sm"
                iconOnly
                aria-label={tr('Lọc theo loại')}
                value={kind}
                onValueChange={setKind}
                items={[
                  { value: 'unread', label: tr('Chưa đọc'), icon: <MessageIcon className="size-4" /> },
                  { value: 'groups', label: tr('Nhóm'), icon: <UsersIcon className="size-4" /> },
                ]}
              />
            </CardContent>
          </Card>
        </div>
      </Section>

      {/* ── Badges ── */}
      <Section title={tr('Huy hiệu')} description={tr('Một bảng trạng thái dùng chung: cùng nhãn, cùng màu ở mọi màn.')}>
        <Card>
          <CardContent className="space-y-3">
            <Row label={tr('Kiểu')}>
              <Badge>{tr('Mặc định')}</Badge>
              <Badge variant="primary">{tr('Đang xử lý')}</Badge>
              <Badge variant="success">{tr('Hoàn tất')}</Badge>
              <Badge variant="warning">{tr('Chờ duyệt')}</Badge>
              <Badge variant="destructive">{tr('Thất bại')}</Badge>
              <Badge variant="info">{tr('Mới')}</Badge>
              <Badge variant="outline">{tr('Nhãn')}</Badge>
            </Row>
            <Row label={tr('Chấm')}>
              <Badge dot variant="success">{tr('Online')}</Badge>
              <Badge dot variant="warning">{tr('Bận')}</Badge>
              <Badge dot>{tr('Offline')}</Badge>
            </Row>
            <Row label={tr('Cỡ nhỏ')}>
              <Badge size="sm" variant="primary">Zalo</Badge>
              <Badge size="sm" variant="info">Facebook</Badge>
              <Badge size="sm" variant="outline">Telegram</Badge>
              <Badge size="sm">12</Badge>
            </Row>
          </CardContent>
        </Card>
      </Section>

      {/* ── Cards + list rows ── */}
      <Section title={tr('Thẻ và dòng danh sách')} description={tr('Thẻ có viền, không bóng. Dòng danh sách rê chuột bg-muted, đang chọn bg-accent.')}>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader actions={<Button size="sm" variant="outline" leftIcon={<FilterIcon className="size-4" />}>{tr('Lọc')}</Button>}>
              <CardTitle>{tr('Hội thoại gần đây')}</CardTitle>
              <CardDescription>{tr('3 hội thoại chưa đọc')}</CardDescription>
            </CardHeader>
            <CardContent padding="none" className="pt-3">
              {[
                { name: tr('Nguyễn Văn A'), msg: tr('Em gửi báo giá giúp anh nhé'), time: '09:41', unread: 2, active: true },
                { name: tr('Shop Hoa Tươi'), msg: tr('Đơn #1042 đã giao'), time: tr('Hôm qua'), unread: 0, active: false },
                { name: tr('Nhóm CSKH'), msg: tr('Lan: ok chị'), time: 'T2', unread: 5, active: false },
              ].map((r) => (
                <div key={r.name} className={cn('flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-muted', r.active && 'bg-accent')}>
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-medium text-primary">{r.name[0]}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-medium text-foreground">{r.name}</span>
                      <span className="shrink-0 text-11 text-subtle-foreground">{r.time}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs text-muted-foreground">{r.msg}</span>
                      {r.unread > 0 && <Badge size="sm" variant="primary">{r.unread}</Badge>}
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Thống kê hôm nay')}</CardTitle>
              <CardDescription>{tr('So với hôm qua')}</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-3 gap-3">
                {[
                  { label: tr('Tin nhắn'), value: '1.284', delta: '+12%', up: true },
                  { label: tr('Khách mới'), value: '37', delta: '+4', up: true },
                  { label: tr('Chưa trả lời'), value: '9', delta: '-3', up: false },
                ].map((s) => (
                  <div key={s.label} className="rounded-lg bg-muted p-3">
                    <div className="text-xs text-muted-foreground">{s.label}</div>
                    <div className="mt-1 text-xl font-semibold tabular-nums text-foreground">{s.value}</div>
                    <div className={cn('mt-0.5 text-xs', s.up ? 'text-success' : 'text-destructive')}>{s.delta}</div>
                  </div>
                ))}
              </div>
            </CardContent>
            <CardFooter>
              <Button variant="link" size="sm">{tr('Xem báo cáo đầy đủ')}</Button>
            </CardFooter>
          </Card>
        </div>
      </Section>

      {/* ── Tabs ── */}
      <Section title={tr('Thẻ chuyển (tabs)')} description={tr('Gạch chân cho điều hướng trong trang; viên thuốc cho bộ lọc nhỏ.')}>
        <Card>
          <CardContent className="space-y-6">
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="all" icon={<InboxIcon className="size-4" />} count={24}>{tr('Tất cả')}</TabsTrigger>
                <TabsTrigger value="unread" icon={<MessageIcon className="size-4" />} count={3}>{tr('Chưa đọc')}</TabsTrigger>
                <TabsTrigger value="groups" icon={<UsersIcon className="size-4" />}>{tr('Nhóm')}</TabsTrigger>
                <TabsTrigger value="archived" disabled>{tr('Lưu trữ')}</TabsTrigger>
              </TabsList>
              <TabsContent value="all" className="pt-3 text-sm text-muted-foreground">{tr('Danh sách tất cả hội thoại.')}</TabsContent>
              <TabsContent value="unread" className="pt-3 text-sm text-muted-foreground">{tr('Chỉ hội thoại chưa đọc.')}</TabsContent>
              <TabsContent value="groups" className="pt-3 text-sm text-muted-foreground">{tr('Chỉ nhóm.')}</TabsContent>
            </Tabs>
            <Tabs value={pillTab} onValueChange={setPillTab} variant="pills">
              <TabsList>
                <TabsTrigger value="day">{tr('Hôm nay')}</TabsTrigger>
                <TabsTrigger value="week">{tr('7 ngày')}</TabsTrigger>
                <TabsTrigger value="month">{tr('30 ngày')}</TabsTrigger>
              </TabsList>
            </Tabs>
          </CardContent>
        </Card>
      </Section>

      {/* ── Overlays ── */}
      <Section title={tr('Hộp thoại, menu, chú thích')} description={tr('Hộp thoại bung từ giữa, menu bung từ nút. Chú thích hiện sau 450 ms lần đầu, các chú thích kế bên hiện ngay.')}>
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3">
            <Button variant="outline" onClick={() => setDialogOpen(true)}>{tr('Hộp thoại xác nhận')}</Button>
            <Button variant="outline" onClick={() => setDirtyDialogOpen(true)}>{tr('Hộp thoại có nội dung nhập')}</Button>
            <DropdownMenu
              align="start"
              trigger={<Button variant="outline" rightIcon={<ChevronDownIcon className="size-4" />}>{tr('Thao tác')}</Button>}
            >
              <DropdownMenuLabel>{tr('Hội thoại')}</DropdownMenuLabel>
              <DropdownMenuItem icon={<EditIcon className="size-4" />} onSelect={() => {}} shortcut="F2">{tr('Đổi tên')}</DropdownMenuItem>
              <DropdownMenuItem icon={<CopyIcon className="size-4" />} onSelect={() => {}}>{tr('Sao chép link')}</DropdownMenuItem>
              <DropdownMenuItem icon={<BellIcon className="size-4" />} onSelect={() => {}} disabled>{tr('Tắt thông báo')}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem icon={<TrashIcon className="size-4" />} destructive onSelect={() => {}}>{tr('Xoá hội thoại')}</DropdownMenuItem>
            </DropdownMenu>
            <Tooltip content={tr('Gửi tin nhắn (Enter)')}>
              <Button size="icon-sm" aria-label={tr('Gửi')}><SendIcon className="size-4" /></Button>
            </Tooltip>
            <Tooltip content={tr('Hồ sơ khách hàng')} side="bottom">
              <Button size="icon-sm" variant="ghost" aria-label={tr('Hồ sơ')}><UserIcon className="size-4" /></Button>
            </Tooltip>
            <Tooltip content={tr('Thêm tài khoản')} side="bottom">
              <Button size="icon-sm" variant="ghost" aria-label={tr('Thêm')}><PlusIcon className="size-4" /></Button>
            </Tooltip>
            <Tooltip content={tr('Tải xuống')} side="bottom">
              <Button size="icon-sm" variant="ghost" aria-label={tr('Tải xuống')}><DownloadIcon className="size-4" /></Button>
            </Tooltip>
          </CardContent>
        </Card>

        <Dialog open={dialogOpen} onOpenChange={setDialogOpen} size="sm">
          <DialogHeader>
            <div>
              <DialogTitle>{tr('Xoá hội thoại?')}</DialogTitle>
              <DialogDescription>{tr('Tin nhắn sẽ bị xoá khỏi Deplao. Không thể hoàn tác.')}</DialogDescription>
            </div>
            <DialogClose />
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDialogOpen(false)}>{tr('Huỷ')}</Button>
            <Button variant="destructive" onClick={() => setDialogOpen(false)}>{tr('Xoá')}</Button>
          </DialogFooter>
        </Dialog>

        <Dialog
          open={dirtyDialogOpen}
          onOpenChange={setDirtyDialogOpen}
          size="md"
          dirty={draftName.trim().length > 0}
        >
          <DialogHeader>
            <div>
              <DialogTitle>{tr('Thêm nhãn mới')}</DialogTitle>
              <DialogDescription>{tr('Nhãn dùng để phân loại khách hàng trong CRM.')}</DialogDescription>
            </div>
            <DialogClose />
          </DialogHeader>
          <DialogBody className="space-y-4">
            <FormField label={tr('Tên nhãn')} htmlFor="ds-dialog-name" required>
              <Input
                id="ds-dialog-name"
                autoFocus
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder={tr('VD: Khách VIP')}
              />
            </FormField>
            <FormField label={tr('Mô tả')} htmlFor="ds-dialog-desc" hint={tr('Tuỳ chọn')}>
              <Textarea id="ds-dialog-desc" rows={3} placeholder={tr('Khách mua trên 10 triệu/tháng')} />
            </FormField>
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDirtyDialogOpen(false)}>{tr('Huỷ')}</Button>
            <Button onClick={() => { setDraftName(''); setDirtyDialogOpen(false); }}>{tr('Tạo nhãn')}</Button>
          </DialogFooter>
        </Dialog>
      </Section>

      {/* ── Feedback ── */}
      <Section title={tr('Trạng thái rỗng và thông báo')} description={tr('Danh sách trống nói việc nên làm tiếp và có nút làm việc đó.')}>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <EmptyState
              icon={<InboxIcon className="size-6" />}
              title={tr('Chưa có hội thoại')}
              description={tr('Khi khách nhắn tin qua Zalo, Facebook hoặc Telegram, hội thoại sẽ hiện ở đây.')}
              action={<Button leftIcon={<PlusIcon className="size-4" />}>{tr('Thêm tài khoản')}</Button>}
            />
          </Card>
          <Card>
            <EmptyState
              compact
              icon={<SearchIcon className="size-6" />}
              title={tr('Không có kết quả')}
              description={tr('Thử từ khoá khác hoặc bỏ bộ lọc.')}
              action={<Button variant="outline" size="sm">{tr('Bỏ bộ lọc')}</Button>}
            />
          </Card>
          <Card>
            <CardContent className="space-y-3">
              {[
                { icon: <CheckCircleIcon className="size-4" />, cls: 'border-success/30 bg-success/10 text-success', text: tr('Đã đồng bộ 1.284 tin nhắn.') },
                { icon: <AlertIcon className="size-4" />, cls: 'border-warning/30 bg-warning/10 text-warning', text: tr('Tài khoản Zalo sắp hết phiên đăng nhập.') },
                { icon: <AlertIcon className="size-4" />, cls: 'border-destructive/30 bg-destructive/10 text-destructive', text: tr('Không gửi được tin nhắn. Thử lại?') },
                { icon: <InfoIcon className="size-4" />, cls: 'border-info/30 bg-info/10 text-info', text: tr('Phiên bản 26.12.2 đã sẵn sàng cài đặt.') },
              ].map((n) => (
                <div key={n.text} className={cn('flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm', n.cls)}>
                  {n.icon}
                  <span className="text-foreground">{n.text}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </Section>
    </div>
  );
}

export default DesignSystemPage;
