/**
 * The "Cài đặt" tab of the AI agents (MCP) page: port and LAN access, approval cards, log retention, remote access (coming)
 * and "Ngắt tất cả AI agent".
 * Every row saves at once, shows "Đã lưu" in grey for 2 seconds, and a failed save shows "Chưa lưu được · Thử lại".
 */
import React, { useId, useState } from 'react';
import { Badge, Button, NumberInput, Switch } from '@/components/ui';
import { SettingsRow, SettingsSection } from '@/components/settings/settingsUi';
import ipc from '@/lib/ipc';
import type { McpSettingKey, McpStatus } from '../../../shared/mcp/types';
import { tr } from '../../../shared/i18n';
import { SaveMark, useSaveMark } from './McpUi';
import { revokeAllConnections } from './connect/connectionActions';

/** Sends one setting and hands back the new status. False when the answer was an error. */
async function saveSetting(key: McpSettingKey, value: string, onStatus: (status: McpStatus) => void): Promise<boolean> {
  if (!ipc.mcp) return false;
  const res = await ipc.mcp.setSetting(key, value);
  if (!res.success) return false;
  onStatus(res.status);
  return true;
}

/** A whole-number setting (port, seconds, minutes, days): checked when the field loses focus, saved at once when it is valid. */
function NumberSettingRow({ settingKey, title, description, unit, min, max, status, onStatus, group }: {
  settingKey: McpSettingKey;
  title: string;
  description: string;
  unit?: string;
  min: number;
  max: number;
  status: McpStatus;
  onStatus: (status: McpStatus) => void;
  /** Thousands separators (off for the port number). */
  group?: boolean;
}) {
  const serverValue = status.settings[settingKey];
  // null = the field shows the saved value; a string = the person is editing or the last save failed.
  const [draft, setDraft] = useState<string | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const { state, run } = useSaveMark();
  const inputId = useId();

  const commit = async (text: string) => {
    const n = Number(text);
    if (!text || !Number.isInteger(n) || n < min || n > max) {
      setRangeError(tr('Nhập số từ {{min}} đến {{max}}.', { min, max }));
      return;
    }
    setRangeError(null);
    if (String(n) === String(serverValue)) {
      setDraft(null);
      return;
    }
    const ok = await run(() => saveSetting(settingKey, String(n), onStatus));
    if (ok) setDraft(null);
  };

  const shown = draft ?? serverValue;
  return (
    <SettingsRow
      title={<label htmlFor={inputId}>{title}</label>}
      description={rangeError ? <span className="text-destructive">{rangeError}</span> : description}
      control={(
        <>
          <SaveMark state={state} onRetry={() => { void commit(shown); }} />
          <div className="w-36">
            <NumberInput
              id={inputId}
              value={shown}
              group={group}
              suffix={unit}
              invalid={!!rangeError}
              onChange={(digits) => { setDraft(digits); if (rangeError) setRangeError(null); }}
              onBlur={() => { if (draft !== null) void commit(draft); }}
            />
          </div>
        </>
      )}
    />
  );
}

export default function McpSettingsPanel({ status, onStatus, onRevokedAll }: {
  status: McpStatus;
  onStatus: (status: McpStatus) => void;
  /** Every connection was cut: the list should refresh. */
  onRevokedAll: () => void;
}) {
  const lan = useSaveMark();
  const [cutting, setCutting] = useState(false);

  const setLan = (next: boolean) => { void lan.run(() => saveSetting('mcp_allow_lan', next ? '1' : '0', onStatus)); };

  const cutAll = async () => {
    if (cutting) return;
    setCutting(true);
    try {
      const count = await revokeAllConnections(status.connections);
      if (count !== null) onRevokedAll();
    } finally {
      setCutting(false);
    }
  };

  return (
    <div className="space-y-6">
      <SettingsSection title={tr('Kết nối trên máy này')}>
        <NumberSettingRow
          settingKey="mcp_port"
          title={tr('Cổng MCP')}
          description={tr('Mặc định 9920. Đổi cổng thì phải cập nhật lại cấu hình trong các AI agent đã cài.')}
          min={1024}
          max={65535}
          group={false}
          status={status}
          onStatus={onStatus}
        />
        <SettingsRow
          title={tr('Cho máy khác trong mạng nội bộ kết nối')}
          description={tr('Mặc định chỉ máy này nối được.')}
          control={(
            <>
              <SaveMark state={lan.state} onRetry={() => setLan(!status.allowLan)} />
              <Switch checked={status.allowLan} onCheckedChange={setLan} aria-label={tr('Cho máy khác trong mạng nội bộ kết nối')} />
            </>
          )}
        >
          {status.allowLan && (
            <p className="text-13 text-warning">
              {tr('Máy khác nối được bằng địa chỉ IP của máy này (thay 127.0.0.1 trong cấu hình) và vẫn cần token. Tường lửa có thể hỏi bạn cho phép.')}
            </p>
          )}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={tr('Thẻ duyệt')}
        description={tr('Ở chế độ Hỏi trước khi gửi, tin AI gửi và mỗi lần AI chạy workflow đều chờ bạn bấm duyệt.')}
      >
        <NumberSettingRow
          settingKey="mcp_approval_wait_s"
          title={tr('Thời gian chờ duyệt')}
          description={tr('AI chờ bạn duyệt tối đa bấy nhiêu giây rồi nhận trạng thái đang chờ.')}
          unit={tr('giây')}
          min={5}
          max={55}
          status={status}
          onStatus={onStatus}
        />
        <NumberSettingRow
          settingKey="mcp_approval_expire_min"
          title={tr('Thẻ duyệt tự huỷ sau')}
          description={tr('Thẻ chưa được duyệt sau bấy nhiêu phút thì tự huỷ: tin không được gửi, workflow không chạy.')}
          unit={tr('phút')}
          min={1}
          max={1440}
          status={status}
          onStatus={onStatus}
        />
      </SettingsSection>

      <SettingsSection title={tr('Nhật ký')}>
        <NumberSettingRow
          settingKey="mcp_log_retention_days"
          title={tr('Giữ nhật ký')}
          description={tr('Nhật ký cũ hơn số ngày này được xoá tự động.')}
          unit={tr('ngày')}
          min={1}
          max={365}
          status={status}
          onStatus={onStatus}
        />
      </SettingsSection>

      <SettingsSection title={tr('Truy cập từ xa')}>
        <SettingsRow
          title={tr('ChatGPT, Claude trên web và điện thoại')}
          description={tr('Cần một địa chỉ Internet cố định để các AI chạy trên mạng nối được vào Deplao. Sẽ có ở bản cập nhật sau.')}
          control={<Badge size="sm" variant="info">{tr('Sắp có')}</Badge>}
        />
      </SettingsSection>

      <SettingsSection title={tr('Khi cần ngắt gấp')}>
        <SettingsRow
          title={tr('Ngắt tất cả AI agent')}
          description={tr('Mọi AI agent bị ngắt ngay. Dùng khi nghi ngờ token bị lộ.')}
          control={(
            <Button variant="destructive" loading={cutting} disabled={status.connections === 0} onClick={() => { void cutAll(); }}>
              {tr('Ngắt tất cả')}
            </Button>
          )}
        />
      </SettingsSection>
    </div>
  );
}
