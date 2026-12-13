/**
 * whatsappRuntime.ts: ChannelRuntime of WhatsApp (registered by registerDefaultChannelRuntimes in electron/app/channelRuntimes.ts).
 *
 * Wraps WhatsAppService (one Go bridge per account). The service is created lazily: quit / resume / status checks never
 * create it just to do nothing. onQuit never writes the DB (it runs while the app is closing).
 */
import type { ChannelRuntime } from '../accounts/channelRuntime';
import { getWhatsAppService, hasWhatsAppService } from './WhatsAppService';

export const whatsappRuntime: ChannelRuntime = {
  name: 'whatsapp',
  channels: ['whatsapp'],
  reconnectAll: () => getWhatsAppService().reconnectAll(),
  // Bridges themselves resume through resumeAllBridges (bridges runtime); here the "caught up" mark resets.
  onResume: () => { if (hasWhatsAppService()) getWhatsAppService().onResume(); },
  onQuit: () => (hasWhatsAppService() ? getWhatsAppService().onQuit() : undefined),
  isOnline: (id) => hasWhatsAppService() && getWhatsAppService().isOnline(id),
  isConnected: (id) => hasWhatsAppService() && getWhatsAppService().isConnected(id),
  disconnect: (id) => getWhatsAppService().disconnect(id),
  remove: (id) => getWhatsAppService().remove(id),
  // Own proxy per account (accounts.proxy_id): setProxy + reconnect, no re-login.
  proxy: { apply: (id, proxyId) => getWhatsAppService().applyProxy(id, proxyId) },
};
