/**
 * AIPlatformPicker.tsx
 * Platform chips of the assistant form: the built-in AI platforms, then a "Từ ứng dụng" group with the providers that
 * installed apps (plugins) offer. Picking an app provider means platform = 'plugin' and the provider ref as the base URL
 * (src/shared/ai/pluginAiProvider.ts). The page owns that state; this component only draws the choice.
 */
import React from 'react';
import { PLUGIN_AI_PLATFORM, parsePluginAiRef, type PluginAiProviderInfo } from '../../../../shared/ai/pluginAiProvider';
import { tr } from '../../../../shared/i18n';
import { AI_PLATFORM_META, AIPlatformLogo } from './aiPlatformMeta';
import { useLocalAiApp, localAiActionLabel } from './LocalAiSuggestion';

export interface PlatformChip {
  value: string;
  label: string;
  icon: React.ReactNode;
  color: string;
}

const CHIP = 'flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-lg border text-xs transition-colors';
const CHIP_ON = 'bg-blue-600/20 text-blue-400 border-blue-600/40';
const CHIP_OFF = 'bg-muted text-foreground/80 border-input hover:border-border-strong';

function IconTile({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <span className={`w-6 h-6 rounded-md ${color} flex items-center justify-center flex-shrink-0 text-white-important`}>
      {children}
    </span>
  );
}

const NO_ASSISTANTS: readonly { platform: string }[] = [];

interface Props {
  /** Built-in platforms, in display order. */
  platforms: readonly PlatformChip[];
  /** Selected platform; 'plugin' = an app provider, which `providerRef` names. */
  platform: string;
  providerRef: string;
  providers: PluginAiProviderInfo[];
  /** false until the first ai:pluginProviders answer: a saved provider is not reported missing before that. */
  providersLoaded: boolean;
  onPlatform: (platform: string) => void;
  onProvider: (provider: PluginAiProviderInfo) => void;
}

export default function AIPlatformPicker({ platforms, platform, providerRef, providers, providersLoaded, onPlatform, onProvider }: Props) {
  const appMeta = AI_PLATFORM_META[PLUGIN_AI_PLATFORM];
  const onApp = platform === PLUGIN_AI_PLATFORM;
  const selected = onApp ? providers.find(p => p.ref === providerRef) : undefined;
  // The saved provider is no longer listed (app removed, or an employee workspace that has no apps): still show which one the assistant uses.
  const unlistedRef = onApp && !selected && providerRef ? providerRef : '';
  const localAi = useLocalAiApp(NO_ASSISTANTS);
  // No app provider yet: point to the app that runs the user's own ChatGPT / Claude / Google plan (only where apps can run).
  const showLocalAiHint = providersLoaded && providers.length === 0 && localAi.state !== 'unavailable' && localAi.state !== 'used';

  return (
    <div>
      <div role="group" aria-label={tr('Nền tảng AI')} className="flex flex-wrap gap-2">
        {platforms.map(p => {
          const on = platform === p.value;
          return (
            <button key={p.value} type="button" aria-pressed={on} onClick={() => onPlatform(p.value)}
              className={`${CHIP} ${on ? CHIP_ON : CHIP_OFF}`}>
              <AIPlatformLogo platform={p.value} size={24} className="rounded-md" />
              {p.label}
            </button>
          );
        })}
      </div>

      {showLocalAiHint && (
        <p className="text-xs text-muted-foreground mt-2.5">
          {tr('Có gói ChatGPT Plus, Claude hoặc Google AI Pro? Dùng thay API key với ứng dụng Trợ lý AI trên máy.')}{' '}
          <button type="button" disabled={localAi.busy} onClick={() => void localAi.run()}
            className="text-blue-400 hover:underline disabled:opacity-60">
            {localAi.state === 'install' ? (localAi.percent != null ? localAiActionLabel('install', localAi.percent) : tr('Cài ứng dụng…')) : localAiActionLabel(localAi.state, null)}
          </button>
        </p>
      )}

      {(providers.length > 0 || unlistedRef) && (
        <div className="mt-3">
          <p className="text-11 font-medium text-muted-foreground mb-1.5">{tr('Từ ứng dụng')}</p>
          <div role="group" aria-label={tr('Từ ứng dụng')} className="flex flex-wrap gap-2">
            {providers.map(p => {
              const on = onApp && p.ref === providerRef;
              return (
                <button key={p.ref} type="button" aria-pressed={on} onClick={() => onProvider(p)}
                  title={p.description || p.pluginName}
                  className={`${CHIP} ${on ? CHIP_ON : CHIP_OFF} ${p.running ? '' : 'opacity-60'}`}>
                  <IconTile color={appMeta.color}>{appMeta.icon}</IconTile>
                  <span className="text-left leading-tight">
                    <span className="block">{p.label}</span>
                    <span className="block text-10 text-muted-foreground">
                      {p.pluginName}
                      {!p.running && <span className="text-amber-400"> · {tr('Ứng dụng đang tắt')}</span>}
                    </span>
                  </span>
                </button>
              );
            })}
            {unlistedRef && (
              <span className={`${CHIP} ${CHIP_ON} ${providersLoaded ? 'opacity-60' : ''}`}>
                <IconTile color={appMeta.color}>{appMeta.icon}</IconTile>
                <span className="text-left leading-tight">
                  <span className="block">{parsePluginAiRef(unlistedRef)?.providerId || unlistedRef}</span>
                  {providersLoaded && <span className="block text-10 text-amber-400">{tr('Không tìm thấy ứng dụng')}</span>}
                </span>
              </span>
            )}
          </div>
          {selected?.description && <p className="text-10 text-muted-foreground mt-1.5">{selected.description}</p>}
        </div>
      )}
    </div>
  );
}
