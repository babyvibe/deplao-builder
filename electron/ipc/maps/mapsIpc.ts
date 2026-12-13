/**
 * maps:* IPC (local to this machine, never relayed): the in-app Google Maps picker and map link resolution.
 * Used to locate warehouses and customers for same-day (hoả tốc) Ship Nhanh orders.
 */
import { BrowserWindow, ipcMain } from 'electron';
import Logger from '../../../src/utils/Logger';
import { tr } from '../../../src/shared/i18n';
import { openMapsPicker } from '../../app/maps/mapsPicker';
import { resolveMapsLink } from '../../../src/services/maps/mapsLinkResolver';
import { pointOf } from '../../../src/shared/maps/googleMapsLink';

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

export function registerMapsIpc(): void {
  ipcMain.handle('maps:pickLocation', async (event, raw: unknown) => {
    const opts = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
    const parent = event?.sender ? BrowserWindow.fromWebContents(event.sender) : null;
    try {
      const result = await openMapsPicker({
        parent,
        query: text(opts.query, 300),
        point: opts.point ? pointOf(opts.point.latitude, opts.point.longitude) : null,
        url: text(opts.url, 2000),
        title: text(opts.title, 120),
        lang: text(opts.lang, 10),
        uiScale: typeof opts.uiScale === 'number' ? opts.uiScale : undefined,
        theme: opts.theme === 'dark' ? 'dark' : 'light',
      });
      return { success: true, point: result?.point ?? null, ...(result?.name ? { name: result.name } : {}) };
    } catch (err: any) {
      Logger.warn(`[Maps] Không mở được cửa sổ bản đồ: ${err?.message || err}`);
      return { success: false, error: tr('Không mở được bản đồ') };
    }
  });

  ipcMain.handle('maps:resolveLink', async (_event, raw: unknown) => {
    const url = text((raw as { url?: unknown } | null)?.url, 2000);
    if (!url) return { success: false, code: 'NOT_MAPS_LINK' };
    const result = await resolveMapsLink(url);
    return result.ok ? { success: true, ...result } : { success: false, ...result };
  });
}
