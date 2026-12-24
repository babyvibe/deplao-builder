/** Real logos of the external services (files in src/assets/brands, sources in SOURCES.md). */
import { NHANH_SHIP_TYPE } from '../../../../shared/integrations/nhanhship/constants';
import logo_kiotviet from '../../../../assets/brands/kiotviet.png';
import logo_haravan from '../../../../assets/brands/haravan.png';
import logo_sapo from '../../../../assets/brands/sapo.png';
import logo_nhanh from '../../../../assets/brands/nhanh.svg';
import logo_ship_nhanh from '../../../../assets/brands/ship-nhanh.svg';
import logo_pancake from '../../../../assets/brands/pancake.png';
import logo_casso from '../../../../assets/brands/casso.svg';
import logo_sepay from '../../../../assets/brands/sepay.png';
import logo_telegram from '../../../../assets/brands/telegram.svg';
import logo_telegram_bot from '../../../../assets/brands/telegram-bot.svg';
import logo_whatsapp from '../../../../assets/brands/whatsapp.svg';
import logo_instagram from '../../../../assets/brands/instagram.svg';
import logo_openai from '../../../../assets/brands/openai.svg';
import logo_gemini from '../../../../assets/brands/gemini.svg';
import logo_antigravity from '../../../../assets/brands/antigravity.svg';
import logo_claude from '../../../../assets/brands/claude.svg';
import logo_deepseek from '../../../../assets/brands/deepseek.svg';
import logo_grok from '../../../../assets/brands/grok.svg';
import logo_mistral from '../../../../assets/brands/mistral.svg';
import logo_n9router from '../../../../assets/brands/9router.svg';
import logo_openrouter from '../../../../assets/brands/openrouter.svg';
import logo_cloudflare from '../../../../assets/brands/cloudflare.svg';
import logo_google_drive from '../../../../assets/brands/google-drive.svg';
import logo_google_sheets from '../../../../assets/brands/google-sheets.svg';
import logo_google_maps from '../../../../assets/brands/google-maps.svg';
import logo_notion from '../../../../assets/brands/notion.svg';
import logo_discord from '../../../../assets/brands/discord.svg';
import logo_cursor from '../../../../assets/brands/cursor.svg';
import logo_vscode from '../../../../assets/brands/vscode.svg';
import logo_github_copilot from '../../../../assets/brands/github-copilot.svg';
import logo_windsurf from '../../../../assets/brands/windsurf.svg';
import logo_cline from '../../../../assets/brands/cline.svg';
import logo_zed from '../../../../assets/brands/zed.svg';
import logo_n8n from '../../../../assets/brands/n8n.svg';
import logo_lm_studio from '../../../../assets/brands/lm-studio.svg';
import logo_jetbrains from '../../../../assets/brands/jetbrains.svg';
import logo_goose from '../../../../assets/brands/goose.svg';

export type BrandKey =
  | 'kiotviet'
  | 'haravan'
  | 'sapo'
  | 'nhanh'
  | 'ship-nhanh'
  | 'pancake'
  | 'casso'
  | 'sepay'
  | 'telegram'
  | 'telegram-bot'
  | 'whatsapp'
  | 'instagram'
  | 'openai'
  | 'gemini'
  | 'antigravity'
  | 'claude'
  | 'deepseek'
  | 'grok'
  | 'mistral'
  | '9router'
  | 'openrouter'
  | 'cloudflare'
  | 'google-drive'
  | 'google-sheets'
  | 'google-maps'
  | 'notion'
  | 'discord'
  | 'cursor'
  | 'vscode'
  | 'github-copilot'
  | 'windsurf'
  | 'cline'
  | 'zed'
  | 'n8n'
  | 'lm-studio'
  | 'jetbrains'
  | 'goose';

/** `full`: the file is an app icon that fills the tile; otherwise a mark drawn on a white tile. */
export const BRAND_LOGOS: Record<BrandKey, { src: string; name: string; full: boolean }> = {
  'kiotviet': { src: logo_kiotviet, name: 'KiotViet', full: true },
  'haravan': { src: logo_haravan, name: 'Haravan', full: true },
  'sapo': { src: logo_sapo, name: 'Sapo', full: true },
  'nhanh': { src: logo_nhanh, name: 'Nhanh.vn', full: false },
  // Nhanh mark + truck: Ship Nhanh (shipping), kept apart from the Nhanh.vn POS integration.
  'ship-nhanh': { src: logo_ship_nhanh, name: 'Ship Nhanh', full: false },
  'pancake': { src: logo_pancake, name: 'Pancake POS', full: true },
  'casso': { src: logo_casso, name: 'Casso', full: false },
  'sepay': { src: logo_sepay, name: 'SePay', full: true },
  'telegram': { src: logo_telegram, name: 'Telegram', full: false },
  // Telegram mark + robot: the Telegram Bot channel, kept apart from the personal Telegram logo.
  'telegram-bot': { src: logo_telegram_bot, name: 'Telegram Bot', full: false },
  'whatsapp': { src: logo_whatsapp, name: 'WhatsApp', full: false },
  'instagram': { src: logo_instagram, name: 'Instagram', full: false },
  'openai': { src: logo_openai, name: 'OpenAI', full: false },
  'gemini': { src: logo_gemini, name: 'Gemini', full: false },
  'antigravity': { src: logo_antigravity, name: 'Antigravity', full: false },
  'claude': { src: logo_claude, name: 'Claude', full: false },
  'deepseek': { src: logo_deepseek, name: 'DeepSeek', full: false },
  'grok': { src: logo_grok, name: 'Grok', full: false },
  'mistral': { src: logo_mistral, name: 'Mistral', full: false },
  '9router': { src: logo_n9router, name: '9Router', full: true },
  'openrouter': { src: logo_openrouter, name: 'OpenRouter', full: false },
  'cloudflare': { src: logo_cloudflare, name: 'Cloudflare', full: false },
  'google-drive': { src: logo_google_drive, name: 'Google Drive', full: false },
  'google-sheets': { src: logo_google_sheets, name: 'Google Sheets', full: false },
  'google-maps': { src: logo_google_maps, name: 'Google Maps', full: false },
  'notion': { src: logo_notion, name: 'Notion', full: false },
  'discord': { src: logo_discord, name: 'Discord', full: false },
  // AI agents and editors that connect to Deplao over MCP (the MCP connection page).
  'cursor': { src: logo_cursor, name: 'Cursor', full: false },
  'vscode': { src: logo_vscode, name: 'Visual Studio Code', full: false },
  'github-copilot': { src: logo_github_copilot, name: 'GitHub Copilot', full: false },
  'windsurf': { src: logo_windsurf, name: 'Windsurf', full: false },
  'cline': { src: logo_cline, name: 'Cline', full: false },
  'zed': { src: logo_zed, name: 'Zed', full: false },
  'n8n': { src: logo_n8n, name: 'n8n', full: false },
  'lm-studio': { src: logo_lm_studio, name: 'LM Studio', full: false },
  'jetbrains': { src: logo_jetbrains, name: 'JetBrains', full: false },
  'goose': { src: logo_goose, name: 'Goose', full: false },
};

const INTEGRATION_BRANDS: readonly string[] = ['kiotviet', 'haravan', 'sapo', 'nhanh', 'pancake', 'casso', 'sepay'];

/** Brand of an integration type (POS, payment, shipping, messaging), undefined when there is no logo. */
export function integrationBrand(type?: string | null): BrandKey | undefined {
  if (!type) return undefined;
  if (type === NHANH_SHIP_TYPE) return 'ship-nhanh';
  if (type === 'telegram_bot') return 'telegram';
  return INTEGRATION_BRANDS.includes(type) ? (type as BrandKey) : undefined;
}

const AI_BRANDS: readonly string[] = ['openai', 'gemini', 'claude', 'deepseek', 'grok', 'mistral', '9router', 'openrouter'];

/** Brand of an AI platform id, undefined for plugins and unknown platforms. */
export function aiPlatformBrand(platform?: string | null): BrandKey | undefined {
  return platform && AI_BRANDS.includes(platform) ? (platform as BrandKey) : undefined;
}
