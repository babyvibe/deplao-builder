/**
 * "Chèn biến" help: the `?` button next to the variable chips explains where each value comes from —
 * the answer depends on the channel and on what the CRM / platform API actually has, which is not obvious
 * from the four chips (a Telegram contact has no Zalo gender, a phone number may exist only in the file…).
 *
 * `TemplateVarsHelpContent` is pure so the campaign render tests can assert the text without a DOM.
 */
import React from 'react';
import { tr } from '../../../../shared/i18n';
import { getChannelLabel, type Channel } from '../../../../configs/channels/channelConfig';
import { Dialog, DialogBody } from '@/components/ui';

const OK = '✓';
const NO = '—';

/** One short availability cell: ✓ + where it comes from, or — + why it is missing. */
interface Cell {
  mark: string;
  text: string;
}

function cell(available: boolean, text: string): Cell {
  return { mark: available ? OK : NO, text };
}

function CellView({ value }: { value: Cell }) {
  const available = value.mark === OK;
  return (
    <span className={`text-10 leading-4 ${available ? 'text-foreground/80' : 'text-subtle-foreground'}`}>
      <span className={`mr-1 font-bold ${available ? 'text-emerald-400' : 'text-muted-foreground'}`}>{value.mark}</span>
      {value.text}
    </span>
  );
}

export function TemplateVarsHelpContent({ channel, onClose }: { channel: string; onClose?: () => void }) {
  const zalo = channel === 'zalo';
  // A Page fills the variables from the same places as Messenger: one column for both, named after the one in use
  const page = channel === 'facebook_page';
  const facebookLabel = page ? getChannelLabel('facebook_page') : 'Facebook Messenger';
  const channelLabel = channel === 'facebook' || page
    ? facebookLabel
    : channel === 'telegram_user' || channel === 'telegram_bot' ? 'Telegram'
    : channel === 'whatsapp' || channel === 'instagram' ? getChannelLabel(channel) : 'Zalo';

  /** Value availability per channel: the same variable is not equally filled on every channel. */
  const rows: Array<{ variable: string; meaning: string; zalo: Cell; telegram: Cell; facebook: Cell; whatsapp: Cell; instagram: Cell }> = [
    {
      variable: '{name}',
      meaning: tr('Tên người nhận'),
      zalo: cell(true, tr('tên trong danh sách hội thoại (hoặc tên gợi nhớ)')),
      telegram: cell(true, tr('tên liên hệ đã lưu')),
      facebook: cell(true, tr('tên hội thoại')),
      whatsapp: cell(true, tr('tên danh bạ hoặc tên người dùng tự đặt')),
      instagram: cell(true, tr('tên hiển thị hoặc username')),
    },
    {
      variable: '{userId}',
      meaning: tr('ID hội thoại của kênh'),
      zalo: cell(true, tr('UID Zalo')),
      telegram: cell(true, tr('chat id')),
      facebook: cell(true, tr('thread id')),
      whatsapp: cell(true, tr('mã hội thoại WhatsApp')),
      instagram: cell(true, tr('mã hội thoại Instagram')),
    },
    {
      variable: '{gender}',
      meaning: tr('Giới tính (Nam / Nữ)'),
      zalo: cell(true, tr('từ hồ sơ Zalo, đồng bộ về CRM')),
      telegram: cell(false, tr('CRM không tự có — chỉ điền khi bạn nhập tay')),
      facebook: cell(false, tr('CRM không tự có — chỉ điền khi bạn nhập tay')),
      whatsapp: cell(false, tr('CRM không tự có — chỉ điền khi bạn nhập tay')),
      instagram: cell(false, tr('CRM không tự có — chỉ điền khi bạn nhập tay')),
    },
    {
      variable: '{phone}',
      meaning: tr('Số điện thoại'),
      zalo: cell(true, tr('tệp → CRM → hồ sơ Zalo')),
      telegram: cell(true, tr('tệp → CRM')),
      facebook: cell(true, tr('tệp → CRM')),
      whatsapp: cell(true, tr('tệp → CRM → số điện thoại của hội thoại')),
      instagram: cell(false, tr('Instagram không có số điện thoại, chỉ điền khi có trong tệp hoặc CRM')),
    },
  ];

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-foreground">{tr('Cách hoạt động của biến')}</p>
          <p className="text-11 leading-4 text-muted-foreground mt-0.5">
            {tr('Mỗi kênh và mỗi hồ sơ CRM có dữ liệu khác nhau. Bảng dưới đây là nguồn lấy giá trị khi gửi trên kênh đang chọn ({{channelLabel}}).', { channelLabel })}
          </p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} title={tr('Đóng')} aria-label={tr('Đóng')}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors flex-shrink-0 press-sm">
            <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[40rem] border-collapse text-left">
          <thead>
            <tr className="bg-muted/50">
              <th className="px-2 py-1.5 text-10 font-semibold text-muted-foreground">{tr('Biến')}</th>
              <th className={`px-2 py-1.5 text-10 font-semibold ${zalo ? 'text-blue-300' : 'text-muted-foreground'}`}>Zalo</th>
              <th className={`px-2 py-1.5 text-10 font-semibold ${channel === 'telegram_user' || channel === 'telegram_bot' ? 'text-blue-300' : 'text-muted-foreground'}`}>Telegram</th>
              <th className={`px-2 py-1.5 text-10 font-semibold ${channel === 'facebook' || page ? 'text-blue-300' : 'text-muted-foreground'}`}>{facebookLabel}</th>
              <th className={`px-2 py-1.5 text-10 font-semibold ${channel === 'whatsapp' ? 'text-blue-300' : 'text-muted-foreground'}`}>WhatsApp</th>
              <th className={`px-2 py-1.5 text-10 font-semibold ${channel === 'instagram' ? 'text-blue-300' : 'text-muted-foreground'}`}>Instagram</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.variable} className="border-t border-border/60 align-top">
                <td className="px-2 py-1.5 whitespace-nowrap">
                  <span className="block font-mono text-11 text-blue-400">{row.variable}</span>
                  <span className="block text-10 text-muted-foreground">{row.meaning}</span>
                </td>
                <td className="px-2 py-1.5"><CellView value={row.zalo} /></td>
                <td className="px-2 py-1.5"><CellView value={row.telegram} /></td>
                <td className="px-2 py-1.5"><CellView value={row.facebook} /></td>
                <td className="px-2 py-1.5"><CellView value={row.whatsapp} /></td>
                <td className="px-2 py-1.5"><CellView value={row.instagram} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="space-y-1.5 text-11 leading-4 text-muted-foreground">
        <p>
          <span className="font-mono text-11 text-blue-400">{'{phone}'}</span>{' '}
          {tr('lấy theo thứ tự: (1) số trong danh sách người nhận bạn thêm (tệp hoặc "Theo SĐT"), (2) số trong hồ sơ CRM, (3) số trong hồ sơ Zalo nếu lần gửi đó đã gọi getUserInfo — không gọi thêm API.')}
        </p>
        <p>
          <span className="font-mono text-11 text-blue-400">{'{gender}'}</span>{' '}
          {tr('lấy từ trường Giới tính của liên hệ trong CRM; riêng Zalo trường này được đồng bộ từ hồ sơ Zalo. Telegram và Facebook cần nhập tay trong CRM mới có.')}
        </p>
        <p>
          <span className="font-mono text-11 text-blue-400">{'{userId}'}</span>{' '}
          {tr('là ID hội thoại, không phải số điện thoại. Người nhận thêm bằng SĐT trên Zalo được tra ra UID lúc gửi nên biến này là UID; muốn hiện số thì dùng {phone}.')}
        </p>
        <p className="text-subtle-foreground">
          {tr('Biến không có dữ liệu được thay bằng chuỗi rỗng (tin nhắn không hiện tên biến). Tên biến viết đúng như chip: chữ thường, trong ngoặc nhọn.')}
        </p>
        {!zalo && (
          <p className="text-yellow-400/80">
            {tr('Kênh {{channelLabel}} không có hồ sơ giới tính / SĐT từ nền tảng: giá trị chỉ đến từ tệp người nhận và CRM.', { channelLabel })}
          </p>
        )}
      </div>
    </div>
  );
}

/** `?` next to the "Chèn biến:" chips. Opens the explanation as a centred dialog so it is never clipped by the editor's scroll area. */
export default function TemplateVarHelp({ channel }: { channel: string }) {
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        title={tr('Giải thích cách hoạt động của biến')} aria-label={tr('Giải thích cách hoạt động của biến')}
        className="w-4 h-4 rounded-full border border-blue-500/40 text-blue-400 text-10 font-bold leading-none flex items-center justify-center hover:bg-blue-500/15 transition-colors flex-shrink-0 press-sm">
        ?
      </button>
      <Dialog open={open} onOpenChange={setOpen} size="md" aria-label={tr('Cách hoạt động của biến')}>
        <DialogBody className="p-0">
          <TemplateVarsHelpContent channel={channel} onClose={() => setOpen(false)} />
        </DialogBody>
      </Dialog>
    </>
  );
}

/** Channel type re-export kept next to the help so callers do not import the config module for a prop type. */
export type TemplateVarHelpChannel = Channel;
