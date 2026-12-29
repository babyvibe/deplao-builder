/**
 * ChannelRuntime of the Facebook Page channel (registered in electron/app/channelRuntimes.ts). Nothing of the channel is
 * loaded while there is no Page account; quitting writes nothing to the database.
 */
import type { ChannelRuntime } from '../accounts/channelRuntime';
import { getFacebookPageService, peekFacebookPageService } from './FacebookPageService';

const hasPage = (): boolean => {
  const DatabaseService = (require('../database/DatabaseService') as typeof import('../database/DatabaseService')).default;
  return DatabaseService.getInstance().getAccounts().some((a: any) => a?.channel === 'facebook_page');
};

export const facebookPageRuntime: ChannelRuntime = {
  name: 'facebook_page',
  channels: ['facebook_page'],
  reconnectAll: async () => { if (hasPage()) await getFacebookPageService().reconnectAll(); },
  onResume: () => peekFacebookPageService()?.onResume(),
  onQuit: () => peekFacebookPageService()?.onQuit(),
  isOnline: (id) => !!peekFacebookPageService()?.isOnline(id),
  isConnected: (id) => !!peekFacebookPageService()?.isConnected(id),
  disconnect: async (id) => getFacebookPageService().disconnect(id),
  remove: async (id, options) => getFacebookPageService().remove(id, options),
  // The Page's own proxy; without one it goes the way of its Messenger account.
  proxy: { apply: (id) => getFacebookPageService().applyProxy(id) },
};
