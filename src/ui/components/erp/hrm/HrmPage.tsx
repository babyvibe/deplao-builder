/**
 * HRM page (Nhân sự): header + sub tabs Employees · Departments · Positions · Attendance · Leave.
 * Each tab lives in its own file in this folder.
 */
import React, { useEffect, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui';
import { UsersIcon } from '@/components/common/icons';
import { tr, trc } from '../../../../shared/i18n';
import { HrmHeader } from './hrmShared';
import HrmEmployeesTab from './HrmEmployeesTab';
import HrmAttendanceTab from './HrmAttendanceTab';
import HrmLeaveTab from './HrmLeaveTab';
import { DepartmentsTab, PositionsTab } from './HrmOrgTabs';

type HrmTab = 'departments' | 'positions' | 'employees' | 'attendance' | 'leave';

interface HrmPageProps {
  /** `create` opens the "add employee" dialog (quick action from another screen). */
  initialAction?: 'create';
  onActionConsumed?: () => void;
}

export default function HrmPage({ initialAction, onActionConsumed }: HrmPageProps = {}) {
  const [tab, setTab] = useState<HrmTab>('employees');
  const [createRequested, setCreateRequested] = useState(false);

  useEffect(() => {
    if (initialAction !== 'create') return;
    setTab('employees');
    setCreateRequested(true);
    onActionConsumed?.();
  }, [initialAction]);

  const consumeCreate = () => setCreateRequested(false);

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="shrink-0 space-y-4 px-6 pt-6">
        <HrmHeader
          icon={<UsersIcon className="size-4" />}
          title={tr('Nhân sự')}
          subtitle={tr('Hồ sơ, phòng ban, chấm công và nghỉ phép')}
        />
        <Tabs value={tab} onValueChange={(next) => setTab(next as HrmTab)}>
          <TabsList>
            <TabsTrigger value="employees">{trc('tên mục', 'Nhân viên')}</TabsTrigger>
            <TabsTrigger value="departments">{tr('Phòng ban')}</TabsTrigger>
            <TabsTrigger value="positions">{tr('Chức vụ')}</TabsTrigger>
            <TabsTrigger value="attendance">{tr('Chấm công')}</TabsTrigger>
            <TabsTrigger value="leave">{tr('Nghỉ phép')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="flex-1 overflow-auto p-6">
        {tab === 'employees' && <HrmEmployeesTab openCreate={createRequested} onCreateConsumed={consumeCreate} />}
        {tab === 'departments' && <DepartmentsTab />}
        {tab === 'positions' && <PositionsTab />}
        {tab === 'attendance' && <HrmAttendanceTab />}
        {tab === 'leave' && <HrmLeaveTab />}
      </div>
    </div>
  );
}
