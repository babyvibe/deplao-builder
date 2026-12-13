import React from 'react';
import { AlertIcon, BotIcon, LightningIcon, PluginIcon, RefreshIcon, ShuffleIcon, SparklesIcon, TargetIcon } from '@/components/common/icons';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { aiPlatformBrand } from '@/components/common/brand/brandLogos';
import { PLUGIN_AI_PLATFORM } from '../../../../shared/ai/pluginAiProvider';
import { tr } from '../../../../shared/i18n';

export interface AIPlatformMeta {
  label: string;
  color: string;
  icon: React.ReactNode;
}

/**
 * Short labels, colors and icons of the 8 AI platforms (same list as PLATFORMS in AIAssistantDetailPage) plus 'plugin',
 * an assistant served by an installed app.
 * Shared by the assistant cards (AI Assistant page, the All tab of Integrations) and the Assign-by-account popup.
 * Each place used to keep its own copy and was missing Mistral / 9Router / OpenRouter, so those platforms' cards showed the "OpenAI" label.
 */
export const AI_PLATFORM_META: Record<string, AIPlatformMeta> = {
  openai:     { label: 'OpenAI',     color: 'bg-green-600',  icon: <BotIcon className="w-4 h-4" /> },
  gemini:     { label: 'Gemini',     color: 'bg-blue-600',   icon: <SparklesIcon className="w-4 h-4" /> },
  claude:     { label: 'Claude',     color: 'bg-amber-600',  icon: <AlertIcon className="w-4 h-4" /> },
  deepseek:   { label: 'DeepSeek',   color: 'bg-purple-600', icon: <TargetIcon className="w-4 h-4" /> },
  grok:       { label: 'Grok',       color: 'bg-orange-600', icon: <LightningIcon className="w-4 h-4" /> },
  mistral:    { label: 'Mistral',    color: 'bg-sky-600',    icon: <RefreshIcon className="w-4 h-4" /> },
  '9router':  { label: '9Router',    color: 'bg-cyan-600',   icon: <ShuffleIcon className="w-4 h-4" /> },
  openrouter: { label: 'OpenRouter', color: 'bg-indigo-600', icon: <ShuffleIcon className="w-4 h-4" /> },
  // The label is the generic one; aiAssistantSubtitle swaps in the provider's own label when it is known.
  plugin:     { label: tr('Ứng dụng'), color: 'bg-teal-600', icon: <PluginIcon className="w-4 h-4" /> },
};

/** Real logo of an AI platform on a tile; 'plugin' and unknown platforms keep the coloured icon tile. */
export function AIPlatformLogo({ platform, size = 40, className }: { platform?: string | null; size?: number; className?: string }) {
  const meta = getAIPlatformMeta(platform);
  return <BrandLogo brand={aiPlatformBrand(platform)} size={size} className={className} fallback={meta.icon} fallbackClassName={meta.color} />;
}

/** Unknown platforms (old builds, imported data) fall back to OpenAI as before. */
export function getAIPlatformMeta(platform?: string | null): AIPlatformMeta {
  return AI_PLATFORM_META[platform || ''] || AI_PLATFORM_META.openai;
}

/**
 * "Platform - model" line under an assistant's name on a card. An assistant served by an app shows the provider label when
 * it is known (`providerLabels`: provider ref → label); its empty model means the app's own default, which the line says
 * instead of ending in a dash.
 */
export function aiAssistantSubtitle(
  assistant: { platform?: string | null; model?: string | null; baseUrl?: string | null },
  providerLabels?: ReadonlyMap<string, string>,
): string {
  const meta = getAIPlatformMeta(assistant.platform);
  if (assistant.platform !== PLUGIN_AI_PLATFORM) return `${meta.label} - ${assistant.model ?? ''}`;
  return `${providerLabels?.get(assistant.baseUrl || '') || meta.label} - ${assistant.model || tr('Mặc định của ứng dụng')}`;
}
