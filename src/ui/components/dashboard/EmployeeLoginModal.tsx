import React, { useState } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { useWorkspaceStore } from '@/store/app/workspaceStore';
import { UserIcon } from '@/components/common/icons';
import { tr } from '../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  Input,
} from '@/components/ui';


/** Build normalized Boss URL - handles both IP:Port and full tunnel URL */
function buildBossUrl(address: string, port: string): string {
    if (!address) return '';
    if (address.startsWith('http://') || address.startsWith('https://')) {
        return address.replace(/\/+$/, '');
    }
    return `http://${address}:${port || '9900'}`;
}

interface Props {
  onClose: () => void;
}

export default function EmployeeLoginModal({ onClose }: Props) {
  const { showNotification } = useAppStore();
  const [name, setName] = useState('');
  const [ip, setIp] = useState('');
  const [port, setPort] = useState('9900');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState<'idle' | 'logging-in' | 'connecting' | 'switching'>('idle');
  const [error, setError] = useState('');

  const handleLogin = async () => {
    if (!ip.trim() || !username.trim() || !password.trim()) {
      setError(tr('Vui lòng nhập đầy đủ thông tin'));
      return;
    }
    setLoading(true);
    setError('');
    const bossUrl = buildBossUrl(ip.trim(), port.trim() || '9900');

    try {
      // Step 1: Login to boss
      setStep('logging-in');
      const loginRes = await ipc.workspace?.loginRemote(bossUrl, username.trim(), password);
      if (!loginRes?.success) {
        setError(loginRes?.error || tr('Đăng nhập thất bại. Kiểm tra lại thông tin.'));
        setLoading(false);
        setStep('idle');
        return;
      }

      // Step 2: Create workspace
      setStep('connecting');
      const wsName = name.trim() || `NV - ${loginRes.employee?.display_name || username.trim()}`;
      const res = await ipc.workspace?.create({
        name: wsName,
        type: 'remote',
        icon: "User",
        bossUrl,
        token: loginRes.token,
        employeeId: loginRes.employee?.employee_id,
        employeeName: loginRes.employee?.display_name || username.trim(),
        employeeUsername: username.trim(),
        autoConnect: true,
      });

      if (!res?.success) {
        setError(res?.error || tr('Tạo workspace thất bại'));
        setLoading(false);
        setStep('idle');
        return;
      }

      // Step 3: Connect to Boss
      if (res.workspace?.id && loginRes.token) {
        await ipc.workspace?.connectRemote(res.workspace.id, bossUrl, loginRes.token);
      }

      // Step 4: Switch to the new workspace
      setStep('switching');
      if (res.workspace?.id) {
        await ipc.workspace?.switch(res.workspace.id);
      }

      // Reload workspace list
      const listRes = await ipc.workspace?.list();
      if (listRes?.success) {
        useWorkspaceStore.getState().setWorkspaces(listRes.workspaces);
      }

      showNotification(tr('Đã đăng nhập workspace "{{wsName}}"', { wsName }), 'success');
      onClose();
    } catch (err: any) {
      setError(err?.message || tr('Lỗi không xác định'));
    }
    setLoading(false);
    setStep('idle');
  };

  const stepLabel = step === 'logging-in' ? tr('Đang đăng nhập...')
    : step === 'connecting' ? tr('Đang kết nối...')
    : step === 'switching' ? tr('Đang chuyển workspace...')
    : tr('Đăng nhập');

  const dirty = !!(name || ip || username || password);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="md" dirty={dirty}>
      <DialogHeader>
        <DialogTitle>{trx('<0/> Đăng nhập nhân viên', { 0: <UserIcon className="size-4 inline" /> })}</DialogTitle>
        <DialogClose />
      </DialogHeader>

      <DialogBody className="space-y-4">
        <p className="text-muted-foreground text-sm">
          {tr('Nhập thông tin kết nối tới máy Boss để đăng nhập dưới vai trò nhân viên.')}
        </p>

        <FormField label={tr('Tên workspace (tùy chọn)')} htmlFor="employee-workspace-name">
          <Input
            id="employee-workspace-name"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder={tr('VD: NV Công ty ABC')}
          />
        </FormField>

        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <FormField label={tr('Địa chỉ BOSS')} htmlFor="employee-boss-address">
              <Input
                id="employee-boss-address"
                value={ip}
                onChange={e => setIp(e.target.value)}
                placeholder={tr('192.168.1.100 hoặc https://xxxx.loca.lt')}
              />
            </FormField>
          </div>
          {!ip.startsWith('http') && (
          <div className="w-20 flex-shrink-0">
            <FormField label={tr('Port')} htmlFor="employee-boss-port">
              <Input
                id="employee-boss-port"
                value={port}
                onChange={e => setPort(e.target.value)}
                placeholder="9900"
              />
            </FormField>
          </div>
          )}
        </div>

        <FormField label={tr('Tên đăng nhập')} htmlFor="employee-username">
          <Input
            id="employee-username"
            value={username}
            onChange={e => setUsername(e.target.value)}
            placeholder={tr('username')}
            spellCheck={false}
          />
        </FormField>

        <FormField label={tr('Mật khẩu')} htmlFor="employee-password">
          <Input
            id="employee-password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleLogin(); }}
            placeholder="••••••••"
            type="password"
          />
        </FormField>

        {error && (
          <div className="bg-red-900/30 border border-red-700 rounded-lg p-2.5 text-red-400 text-xs">
            {error}
          </div>
        )}
      </DialogBody>

      <DialogFooter>
        <Button
          onClick={handleLogin}
          loading={loading}
          className="w-full"
        >
          {stepLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
