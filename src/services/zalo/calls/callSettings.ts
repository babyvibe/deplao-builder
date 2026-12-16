/**
 * Settings of Zalo calls (Settings → Cuộc gọi), kept in the DB of the Boss machine: recording (delegated to
 * callRecordingSettings), ringtone, incoming call notification and the employee call policy.
 */
import * as fs from 'fs';
import DatabaseService from '../../database/DatabaseService';
import { getZaloCallRecordingSettings, setZaloCallRecordingSettings } from './callRecordingSettings';
import { encodedLocalMediaUrl } from '../../../shared/media/localMediaUrl';
import { ZALO_CALL_RINGTONE_PATTERNS, type ZaloCallRingtoneId } from '../../../shared/zalo/zaloCallRingtones';
import type { ZaloCallEmployeeRingMode, ZaloCallRingtoneView, ZaloCallSettings, ZaloCallSettingsPatch } from '../../../shared/zalo/zaloCallSettings';

const RINGTONE_KEY = 'zalo_call_ringtone';
const CUSTOM_RINGTONE_KEY = 'zalo_call_custom_ringtone';
const RECORDING_POLICY_ACCEPTED_KEY = 'zalo_call_recording_policy_accepted';
const CORNER_NOTIFY_KEY = 'zalo_call_corner_notify';
const RING_ON_BOSS_KEY = 'zalo_call_ring_on_boss';
const EMPLOYEE_RING_MODE_KEY = 'zalo_call_employee_ring_mode';
const EMPLOYEE_RING_IDS_KEY = 'zalo_call_employee_ring_ids';
const EMPLOYEE_CAN_CALL_KEY = 'zalo_call_employee_can_call';

const RINGTONE_IDS = new Set<string>([...ZALO_CALL_RINGTONE_PATTERNS.map((p) => p.id), 'custom']);

function db(): DatabaseService {
    return DatabaseService.getInstance();
}

function readBool(key: string, fallback: boolean): boolean {
    try {
        const v = db().getSetting(key);
        if (v === '1') return true;
        if (v === '0') return false;
    } catch { /* DB not ready → default */ }
    return fallback;
}

function writeBool(key: string, value: boolean): void {
    db().setSetting(key, value ? '1' : '0');
}

function readString(key: string): string | null {
    try {
        return db().getSetting(key);
    } catch {
        return null;
    }
}

export function getZaloCallSettings(): ZaloCallSettings {
    let ringtone: ZaloCallRingtoneId = 'default';
    const rt = readString(RINGTONE_KEY);
    if (rt && RINGTONE_IDS.has(rt)) ringtone = rt as ZaloCallRingtoneId;
    const customRingtonePath = (readString(CUSTOM_RINGTONE_KEY) || '').slice(0, 1000);
    const modeRaw = readString(EMPLOYEE_RING_MODE_KEY);
    const employeeRingMode: ZaloCallEmployeeRingMode = modeRaw === 'all' || modeRaw === 'selected' ? modeRaw : 'none';
    let employeeRingIds: string[] = [];
    const idsRaw = readString(EMPLOYEE_RING_IDS_KEY);
    if (idsRaw) {
        try {
            const parsed = JSON.parse(idsRaw);
            if (Array.isArray(parsed)) employeeRingIds = [...new Set(parsed.map(String).filter(Boolean))].slice(0, 500);
        } catch { /* ignore */ }
    }
    return {
        recording: getZaloCallRecordingSettings(),
        recordingPolicyAccepted: readBool(RECORDING_POLICY_ACCEPTED_KEY, false),
        ringtone,
        customRingtonePath,
        cornerNotify: readBool(CORNER_NOTIFY_KEY, true),
        ringOnBoss: readBool(RING_ON_BOSS_KEY, true),
        employeeRingMode,
        employeeRingIds,
        employeeCanCall: readBool(EMPLOYEE_CAN_CALL_KEY, true),
    };
}

export function setZaloCallSettings(patch: ZaloCallSettingsPatch): ZaloCallSettings {
    if (patch.recording && typeof patch.recording === 'object') {
        setZaloCallRecordingSettings(patch.recording);
    }
    const d = db();
    if (typeof patch.recordingPolicyAccepted === 'boolean') {
        writeBool(RECORDING_POLICY_ACCEPTED_KEY, patch.recordingPolicyAccepted);
    }
    if (typeof patch.ringtone === 'string' && RINGTONE_IDS.has(patch.ringtone)) d.setSetting(RINGTONE_KEY, patch.ringtone);
    if (typeof patch.customRingtonePath === 'string') d.setSetting(CUSTOM_RINGTONE_KEY, patch.customRingtonePath.slice(0, 1000));
    if (typeof patch.cornerNotify === 'boolean') writeBool(CORNER_NOTIFY_KEY, patch.cornerNotify);
    if (typeof patch.ringOnBoss === 'boolean') writeBool(RING_ON_BOSS_KEY, patch.ringOnBoss);
    if (patch.employeeRingMode === 'none' || patch.employeeRingMode === 'all' || patch.employeeRingMode === 'selected') {
        d.setSetting(EMPLOYEE_RING_MODE_KEY, patch.employeeRingMode);
    }
    if (Array.isArray(patch.employeeRingIds)) {
        const ids = [...new Set(patch.employeeRingIds.map(String).filter(Boolean))].slice(0, 500);
        d.setSetting(EMPLOYEE_RING_IDS_KEY, JSON.stringify(ids));
    }
    if (typeof patch.employeeCanCall === 'boolean') writeBool(EMPLOYEE_CAN_CALL_KEY, patch.employeeCanCall);
    return getZaloCallSettings();
}

/** Ringtone data for the call window (the custom file only when it exists on this machine). */
export function zaloCallRingtoneView(settings: ZaloCallSettings): ZaloCallRingtoneView {
    if (settings.ringtone === 'custom' && settings.customRingtonePath) {
        try {
            if (fs.existsSync(settings.customRingtonePath)) {
                return { id: 'custom', src: encodedLocalMediaUrl(settings.customRingtonePath) };
            }
        } catch { /* fall through */ }
        // Custom file not on this machine (e.g. an employee machine): play the built-in default.
        return { id: 'default' };
    }
    return { id: settings.ringtone };
}

export function customRingtoneExists(settings: ZaloCallSettings): boolean {
    try {
        return Boolean(settings.customRingtonePath) && fs.existsSync(settings.customRingtonePath);
    } catch {
        return false;
    }
}
