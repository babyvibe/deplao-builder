/**
 * Applies Cài đặt → Hội thoại to the whole window: one attribute per anti-peeking option on <html> (index.css blurs the
 * matching `pv-*` elements until the pointer is over them), the message text size, the chat wallpaper, and Ctrl+Shift+H to
 * hide / show everything at once. Called once, from App.
 */
import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CHAT_WALLPAPER_PRESETS, useChatDisplayStore } from '@/store/chat/chatDisplayStore';

function setFlag(el: HTMLElement, name: string, on: boolean): void {
  if (on) el.setAttribute(name, '');
  else el.removeAttribute(name);
}

export function useChatDisplayEffects(): void {
  const p = useChatDisplayStore(useShallow(s => ({
    hidePreview: s.hidePreview, hideMessages: s.hideMessages, hideAvatars: s.hideAvatars, hideNames: s.hideNames,
    messageScale: s.messageScale, wallpaper: s.wallpaper, wallpaperImage: s.wallpaperImage,
  })));

  useEffect(() => {
    const el = document.documentElement;
    setFlag(el, 'data-pv-preview', p.hidePreview);
    setFlag(el, 'data-pv-messages', p.hideMessages);
    setFlag(el, 'data-pv-avatars', p.hideAvatars);
    setFlag(el, 'data-pv-names', p.hideNames);
  }, [p.hidePreview, p.hideMessages, p.hideAvatars, p.hideNames]);

  useEffect(() => {
    const el = document.documentElement;
    const scaled = p.messageScale !== 1;
    setFlag(el, 'data-msg-scale', scaled);
    if (scaled) el.style.setProperty('--msg-font-scale', String(p.messageScale));
    else el.style.removeProperty('--msg-font-scale');
  }, [p.messageScale]);

  useEffect(() => {
    const el = document.documentElement;
    const image = p.wallpaper === 'image' ? p.wallpaperImage : '';
    const preset = (CHAT_WALLPAPER_PRESETS as readonly string[]).includes(p.wallpaper) ? p.wallpaper : '';
    if (image) {
      el.dataset.chatWallpaper = 'image';
      // CSS url() with the address quoted: a local-media / data address never closes the string
      el.style.setProperty('--chat-wallpaper-image', `url("${image.replace(/["\\\n]/g, '')}")`);
    } else if (preset) {
      el.dataset.chatWallpaper = preset;
      el.style.removeProperty('--chat-wallpaper-image');
    } else {
      delete el.dataset.chatWallpaper;
      el.style.removeProperty('--chat-wallpaper-image');
    }
  }, [p.wallpaper, p.wallpaperImage]);

  // Ctrl+Shift+H (Cmd+Shift+H): someone looks over your shoulder → everything hidden at once, the same keys show it again
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return;
      if (e.code !== 'KeyH' && e.key.toLowerCase() !== 'h') return;
      e.preventDefault();
      useChatDisplayStore.getState().togglePrivacy();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
