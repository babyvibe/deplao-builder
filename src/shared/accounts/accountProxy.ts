/**
 * The account's own proxy (accounts.proxy_id): chosen at login, and can be added / changed / removed later in Settings → Accounts
 * and Settings → Proxy. The account reconnects through the new proxy by itself (issue #73; previously the user had to log in again).
 *
 * Main process: support follows the channel runtime registry (src/services/accounts/channelRuntime.ts: a runtime with `proxy`),
 * installed through setAccountProxySupport on the first registration.
 * Renderer (no registry there): the static list below, which mirrors the runtimes that have `proxy`. Add the channel here too
 * when its runtime gets proxy support. Today: Zalo (zca-js), Facebook (session + MQTT), WhatsApp and Instagram (Go bridge),
 * Facebook Page (its own proxy, else the one of the Messenger account it is opened with); Telegram is not supported yet.
 */

const PROXY_CHANNELS: readonly string[] = ['zalo', 'facebook', 'whatsapp', 'instagram', 'facebook_page'];

let resolver: ((channel: string) => boolean) | null = null;

/** Main process: let the channel runtime registry decide (null = back to the static list). */
export function setAccountProxySupport(fn: ((channel: string) => boolean) | null): void {
  resolver = fn;
}

/** Channels that can use their own proxy; old accounts without a channel = Zalo. */
export function supportsAccountProxy(channel?: string | null): boolean {
  const ch = channel || 'zalo';
  return resolver ? resolver(ch) : PROXY_CHANNELS.includes(ch);
}
