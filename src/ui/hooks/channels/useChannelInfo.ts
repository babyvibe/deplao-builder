/**
 * useChannelInfo.ts: Hook that provides the channel info for the current component.
 *
 * Instead of each component resolving the channel from contact/account itself,
 * use this hook for consistent channel detection.
 *
 * Usage:
 *   const { channel, isZalo, isTelegram, cap, supports } = useChannelInfo();
 *   if (supports('supportsEdit')) { ... }
 *   if (!isZalo) { // use adapter
 *   }
*/


import { useMemo } from 'react';
import { useChatStore } from '@/store/chat/chatStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { type Channel, type ChannelCapability, channelSupports, getCapability } from '../../../configs/channels/channelConfig';
import { isZalo as _isZalo, isTelegram as _isTelegram, isFacebook as _isFacebook, isNonZalo as _isNonZalo, isWhatsApp as _isWhatsApp, isInstagram as _isInstagram, isFacebookPage as _isFacebookPage, CHANNEL } from '@/lib/channels/channelHelper';

export interface ChannelInfo {
  channel: Channel;
  cap: ChannelCapability;
  isZalo: boolean;
  isFacebook: boolean;
  isWhatsApp: boolean;
  isInstagram: boolean;
  isFacebookPage: boolean;
  isTelegram: boolean;
  isTelegramBot: boolean;
  isTelegramUser: boolean;
  isNonZalo: boolean;
  supports: (feature: keyof ChannelCapability) => boolean;
}

export function useChannelInfo(): ChannelInfo {
  const activeAccountId = useAccountStore(s => s.activeAccountId);
  const activeThreadId = useChatStore(s => s.activeThreadId);
  const contacts = useChatStore(s => s.contacts);
  const getActiveAccount = useAccountStore(s => s.getActiveAccount);

  return useMemo(() => {
    const contactList = activeAccountId ? (contacts[activeAccountId] || []) : [];
    const contact = contactList.find(c => c.contact_id === activeThreadId);
    const account = getActiveAccount();
    const ch: Channel = ((contact?.channel || account?.channel || CHANNEL.ZALO) as Channel);

    return {
      channel: ch,
      cap: getCapability(ch),
      isZalo: _isZalo(ch),
      isFacebook: _isFacebook(ch),
      isWhatsApp: _isWhatsApp(ch),
      isInstagram: _isInstagram(ch),
      isFacebookPage: _isFacebookPage(ch),
      isTelegram: _isTelegram(ch),
      isTelegramBot: ch === 'telegram_bot',
      isTelegramUser: ch === 'telegram_user',
      isNonZalo: _isNonZalo(ch),
      supports: (feature: keyof ChannelCapability) => channelSupports(ch, feature),
    };
  }, [activeAccountId, activeThreadId, contacts, getActiveAccount]);
}

/**
 * Lightweight version: only needs the channel string, not the full hook.
 * Use it in utility functions or when the channel has already been resolved.
 */
export function getChannelInfo(ch: Channel) {
  return {
    channel: ch,
    cap: getCapability(ch),
    isZalo: _isZalo(ch),
    isFacebook: _isFacebook(ch),
    isWhatsApp: _isWhatsApp(ch),
    isInstagram: _isInstagram(ch),
    isFacebookPage: _isFacebookPage(ch),
    isTelegram: _isTelegram(ch),
    isTelegramBot: ch === 'telegram_bot',
    isTelegramUser: ch === 'telegram_user',
    isNonZalo: _isNonZalo(ch),
    supports: (feature: keyof ChannelCapability) => channelSupports(ch, feature),
  };
}
