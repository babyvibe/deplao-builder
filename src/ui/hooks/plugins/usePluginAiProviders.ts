import { useEffect, useMemo, useState } from 'react';
import ipc from '@/lib/ipc';
import type { PluginAiProviderInfo } from '../../../shared/ai/pluginAiProvider';

const NO_PROVIDERS: PluginAiProviderInfo[] = [];

/**
 * Providers that installed apps (plugins) offer to assistants on the "Từ ứng dụng" platform (ai:pluginProviders).
 * Read again on plugins:changed so the `running` flag follows an app being turned on or off. `loaded` stays false
 * until the first answer, so a screen can tell "no provider" from "not asked yet".
 */
export function usePluginAiProviders(): { providers: PluginAiProviderInfo[]; loaded: boolean } {
  const [state, setState] = useState({ providers: NO_PROVIDERS, loaded: false });

  useEffect(() => {
    let alive = true;
    const load = () => {
      // The call is optional: a partial electronAPI (preview harness, older preload) just means no providers.
      Promise.resolve(ipc.ai?.pluginProviders?.())
        .then(res => {
          if (alive) setState({ providers: res?.success && res.providers ? res.providers : NO_PROVIDERS, loaded: true });
        })
        .catch(() => {
          if (alive) setState(prev => ({ ...prev, loaded: true }));
        });
    };
    load();
    const off = ipc.on?.('plugins:changed', load);
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  return state;
}

/** ref → provider label, for screens that only need to name the provider behind an assistant (cards, header). */
export function usePluginAiProviderLabels(): ReadonlyMap<string, string> {
  const { providers } = usePluginAiProviders();
  return useMemo(() => new Map(providers.map(p => [p.ref, p.label] as const)), [providers]);
}
