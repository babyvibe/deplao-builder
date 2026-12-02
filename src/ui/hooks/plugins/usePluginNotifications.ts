import { useEffect } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';

/** Payload of the `plugins:notify` renderer event (PluginsPlatform emits it for deplao.ui.notify in an app backend). */
export interface PluginNotifyPayload {
  pluginId: string;
  pluginName?: string;
  title?: string;
  body?: string;
  level?: string;
  at?: number;
}

export type PluginToastKind = 'info' | 'warning' | 'error';

/** The toast is one line of text: a runaway notification must not cover the screen. */
const MAX_TOAST_LENGTH = 400;

/**
 * Text and style of the toast for one app notification: "<app name>: <title> - <body>", the level picks the style.
 * Returns null when there is nothing to show.
 */
export function pluginNotifyToast(payload: PluginNotifyPayload | null | undefined): { message: string; type: PluginToastKind } | null {
  const title = String(payload?.title ?? '').trim();
  const body = String(payload?.body ?? '').trim();
  const text = title && body ? `${title} - ${body}` : title || body;
  if (!text) return null;
  const name = String(payload?.pluginName || payload?.pluginId || '').trim();
  const type: PluginToastKind = payload?.level === 'error' ? 'error' : payload?.level === 'warning' ? 'warning' : 'info';
  return { message: (name ? `${name}: ${text}` : text).slice(0, MAX_TOAST_LENGTH), type };
}

/** Shows what an app's backend sends with deplao.ui.notify as a toast. Mounted once, in App. */
export function usePluginNotifications(): void {
  useEffect(() => {
    const off = ipc.on?.('plugins:notify', (payload: PluginNotifyPayload) => {
      const toast = pluginNotifyToast(payload);
      if (toast) useAppStore.getState().showNotification(toast.message, toast.type);
    });
    return () => off?.();
  }, []);
}
