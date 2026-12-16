/**
 * Settings of Zalo call recording (Cài đặt → Hội thoại → Cuộc gọi), kept in the DB of the machine that holds the
 * Zalo connection (app_settings; the call window and the recorder read them from main). Defaults: off everywhere.
 */
import DatabaseService from '../../database/DatabaseService';
import { DEFAULT_ZALO_CALL_RECORDING_SETTINGS, type ZaloCallRecordingSettings, type ZaloCallRecordingViewSettings } from '../../../shared/zalo/zaloCallRecording';

export const CALL_RECORDING_AUTO_KEY = 'zalo_call_recording_auto';
export const CALL_RECORDING_NOTICE_ENABLED_KEY = 'zalo_call_recording_notice_enabled';
export const CALL_RECORDING_NOTICE_TEXT_KEY = 'zalo_call_recording_notice_text';
export const CALL_RECORDING_AUTO_TRANSCRIBE_KEY = 'zalo_call_recording_auto_transcribe';
/** Max length of the notice sent to the peer (Zalo text message limit is generous; keep it short, it is a notice). */
export const CALL_RECORDING_NOTICE_MAX = 500;

function readBool(key: string, fallback: boolean): boolean {
    try {
        const v = DatabaseService.getInstance().getSetting(key);
        if (v === '1') return true;
        if (v === '0') return false;
    } catch { /* DB not ready (tests) → default */ }
    return fallback;
}

export function getZaloCallRecordingSettings(): ZaloCallRecordingSettings {
    let noticeText = DEFAULT_ZALO_CALL_RECORDING_SETTINGS.noticeText;
    try {
        const v = DatabaseService.getInstance().getSetting(CALL_RECORDING_NOTICE_TEXT_KEY);
        if (typeof v === 'string') noticeText = v.slice(0, CALL_RECORDING_NOTICE_MAX);
    } catch { /* default */ }
    return {
        autoRecord: readBool(CALL_RECORDING_AUTO_KEY, DEFAULT_ZALO_CALL_RECORDING_SETTINGS.autoRecord),
        noticeEnabled: readBool(CALL_RECORDING_NOTICE_ENABLED_KEY, DEFAULT_ZALO_CALL_RECORDING_SETTINGS.noticeEnabled),
        noticeText,
        autoTranscribe: readBool(CALL_RECORDING_AUTO_TRANSCRIBE_KEY, DEFAULT_ZALO_CALL_RECORDING_SETTINGS.autoTranscribe),
    };
}

export function setZaloCallRecordingSettings(patch: Partial<ZaloCallRecordingSettings>): ZaloCallRecordingSettings {
    const db = DatabaseService.getInstance();
    if (typeof patch.autoRecord === 'boolean') db.setSetting(CALL_RECORDING_AUTO_KEY, patch.autoRecord ? '1' : '0');
    if (typeof patch.noticeEnabled === 'boolean') db.setSetting(CALL_RECORDING_NOTICE_ENABLED_KEY, patch.noticeEnabled ? '1' : '0');
    if (typeof patch.noticeText === 'string') db.setSetting(CALL_RECORDING_NOTICE_TEXT_KEY, patch.noticeText.slice(0, CALL_RECORDING_NOTICE_MAX));
    if (typeof patch.autoTranscribe === 'boolean') db.setSetting(CALL_RECORDING_AUTO_TRANSCRIBE_KEY, patch.autoTranscribe ? '1' : '0');
    return getZaloCallRecordingSettings();
}

/** The part passed to the call window. */
export function zaloCallRecordingViewSettings(s: ZaloCallRecordingSettings = getZaloCallRecordingSettings()): ZaloCallRecordingViewSettings {
    return {
        auto: s.autoRecord,
        noticeEnabled: s.noticeEnabled,
        noticeText: s.noticeEnabled ? s.noticeText.trim() : '',
        autoTranscribe: s.autoTranscribe,
    };
}
