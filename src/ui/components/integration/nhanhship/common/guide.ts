/**
 * Opens the in-app guide: Settings → Introduction → Shipping integrations, scrolled to the Ship Nhanh section.
 * Same navigation event the rest of the app uses (nav:settings); the anchor is a hint for the guide panel.
 */
import { useAppStore } from '@/store/app/appStore';

export function openShipGuide(): void {
  useAppStore.getState().setView('settings');
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent('nav:settings', {
      detail: { tab: 'introduction', subtab: 'integration-shipping', anchor: 'ship-nhanh' },
    }));
  }, 100);
}
