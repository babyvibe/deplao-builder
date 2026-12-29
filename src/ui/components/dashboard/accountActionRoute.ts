/**
 * Which backend an account card action (connect, disconnect, delete, refresh) talks to.
 * 'bridge' = WhatsApp / Instagram (Go bridge) and Facebook Page: disconnect / remove through the generic login handlers
 * (main-process channel runtime registry), proxy through proxy:applyToAccount. A Page connects through its own fbp:connect.
 * 'pending' = an unknown channel: the action stays disabled and never falls back to the Zalo calls.
 */
import { isZalo, isFacebook, isFacebookPage, isTelegram, isWhatsApp, isInstagram } from '@/lib/channels/channelHelper';

export type AccountActionRoute = 'zalo' | 'facebook' | 'telegram' | 'bridge' | 'pending';

export function getAccountActionRoute(channel?: string): AccountActionRoute {
  if (isFacebook(channel)) return 'facebook';
  if (isTelegram(channel)) return 'telegram';
  if (isWhatsApp(channel) || isInstagram(channel) || isFacebookPage(channel)) return 'bridge';
  if (isZalo(channel)) return 'zalo';
  return 'pending';
}
