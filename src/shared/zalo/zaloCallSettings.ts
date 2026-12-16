/**
 * Zalo call settings (Settings → Cuộc gọi): the current call recording settings plus incoming-call behaviour, the
 * ringtone and the employee call policy. Shared by main and renderer (pure types, no Node/DOM).
 */
import { DEFAULT_ZALO_CALL_RECORDING_SETTINGS, type ZaloCallRecordingSettings } from './zaloCallRecording';
import type { ZaloCallRingtoneId } from './zaloCallRingtones';

/** Who receives an incoming call on employee machines: nobody, every eligible employee, or the chosen ones. */
export type ZaloCallEmployeeRingMode = 'none' | 'all' | 'selected';

export interface ZaloCallSettings {
    recording: ZaloCallRecordingSettings;
    /** The user accepted the call recording legal policy (asked the first time auto-recording is enabled). */
    recordingPolicyAccepted: boolean;
    /** Built-in original tone or the custom file chosen on this machine. */
    ringtone: ZaloCallRingtoneId;
    /** Absolute path of the copied custom ringtone file ('' when none). */
    customRingtonePath: string;
    /** Incoming call shows a small corner notification with answer/decline instead of the full call window. */
    cornerNotify: boolean;
    /** Ring the call window on the Boss machine. */
    ringOnBoss: boolean;
    employeeRingMode: ZaloCallEmployeeRingMode;
    /** Employee ids chosen when `employeeRingMode` is 'selected'. */
    employeeRingIds: string[];
    /** Let employee machines place outgoing calls through this Boss's Zalo session. */
    employeeCanCall: boolean;
}

export const DEFAULT_ZALO_CALL_SETTINGS: ZaloCallSettings = {
    recording: DEFAULT_ZALO_CALL_RECORDING_SETTINGS,
    recordingPolicyAccepted: false,
    ringtone: 'default',
    customRingtonePath: '',
    cornerNotify: true,
    ringOnBoss: true,
    employeeRingMode: 'none',
    employeeRingIds: [],
    employeeCanCall: true,
};

export interface ZaloCallSettingsPatch {
    recording?: Partial<ZaloCallRecordingSettings>;
    recordingPolicyAccepted?: boolean;
    ringtone?: ZaloCallRingtoneId;
    customRingtonePath?: string;
    cornerNotify?: boolean;
    ringOnBoss?: boolean;
    employeeRingMode?: ZaloCallEmployeeRingMode;
    employeeRingIds?: string[];
    employeeCanCall?: boolean;
}

/** What the call window needs to play the incoming ringtone. */
export interface ZaloCallRingtoneView {
    id: ZaloCallRingtoneId;
    /** local-media URL of the custom file when it exists on this machine (absent → the window falls back to default). */
    src?: string;
}
