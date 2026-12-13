/**
 * instagramRuntime.ts: ChannelRuntime of Instagram (registered by registerDefaultChannelRuntimes in electron/app/channelRuntimes.ts).
 *
 * Thin wrapper over InstagramService. Hooks that only inspect or stop (isOnline, onResume, onQuit) use the service only
 * if it already exists, so nothing bridge-related loads when there is no Instagram account.
 * onQuit never writes to the DB (it runs while the app is closing).
 */
import type { ChannelRuntime } from '../accounts/channelRuntime';
import { getInstagramService, peekInstagramService } from './InstagramService';

export const instagramRuntime: ChannelRuntime = {
  name: 'instagram',
  channels: ['instagram'],
  reconnectAll: async () => {
    const DatabaseService = (require('../database/DatabaseService') as typeof import('../database/DatabaseService')).default;
    const hasAccount = DatabaseService.getInstance().getAccounts().some((a: any) => a?.channel === 'instagram');
    if (!hasAccount) return;
    await getInstagramService().reconnectAll();
  },
  onResume: () => peekInstagramService()?.onResume(),
  onQuit: () => peekInstagramService()?.onQuit(),
  isOnline: (id) => !!peekInstagramService()?.isOnline(id),
  isConnected: (id) => !!peekInstagramService()?.isConnected(id),
  disconnect: (id) => getInstagramService().disconnect(id),
  remove: (id) => getInstagramService().remove(id),
  // Own proxy per account (accounts.proxy_id): the running bridge reconnects through it with the saved session.
  proxy: { apply: (id, proxyId) => getInstagramService().applyProxy(id, proxyId) },
};
