/**
 * AIAssistantDetailPage.tsx
 * AI assistant detail page - create / edit.
 * Layout: settings on the left, chat preview on the right.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import DataAccessor from '@/lib/data/DataAccessor';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import {showConfirm} from "@/components/common/ConfirmDialog";
import { Spinner } from '@/components/common/PageLoading';
import PromptWizardModal from './PromptWizardModal';
import AIPlatformPicker from './AIPlatformPicker';
import { PluginConnectionBox, PluginModelSelect } from './PluginAssistantFields';
import { AI_PLATFORM_META } from './aiPlatformMeta';
import { usePluginAiProviders } from '@/hooks/plugins/usePluginAiProviders';
import { usePluginStore } from '@/store/plugins/pluginStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { parseStructuredResponse } from '../../../../shared/ai/aiUtils';
import { AI_MODEL_OPTIONS, DEFAULT_AI_MODELS, normalizeAIModel } from '../../../../shared/ai/aiModelCatalog';
import { PLUGIN_AI_PLATFORM, parsePluginAiRef, type PluginAiProviderInfo } from '../../../../shared/ai/pluginAiProvider';
import { AlertIcon, BookIcon, BotIcon, ChartIcon, ChatIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, ClipboardListIcon, EditIcon, FileTextIcon, GlobeIcon, HardDriveIcon, KeyIcon, LightningIcon, LinkIcon, PackageIcon, PaperclipIcon, PinIcon, PluginIcon, RefreshIcon, SearchIcon, SettingsIcon, ShoppingCartIcon, ShuffleIcon, SparklesIcon, SunIcon, TargetIcon, TrashIcon } from '@/components/common/icons';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

// ─── Constants ────────────────────────────────────────────────────────────────

const PLATFORMS = [
  { value: 'openai',   label: 'OpenAI',         icon: <BotIcon className="w-4 h-4" />, color: 'bg-green-600' },
  { value: 'gemini',   label: 'Google Gemini',   icon: <SparklesIcon className="w-4 h-4" />, color: 'bg-blue-600' },
  { value: 'claude',   label: 'Anthropic Claude',icon: <AlertIcon className="w-4 h-4" />, color: 'bg-amber-600' },
  { value: 'deepseek', label: 'DeepSeek',        icon: <TargetIcon className="w-4 h-4" />, color: 'bg-purple-600' },
  { value: 'grok',     label: 'Grok (xAI)',      icon: <LightningIcon className="w-4 h-4" />, color: 'bg-orange-600' },
  { value: 'mistral',  label: 'Mistral AI',      icon: <RefreshIcon className="w-4 h-4" />, color: 'bg-sky-600' },
  { value: '9router',  label: '9Router Proxy',   icon: <ShuffleIcon className="w-4 h-4" />, color: 'bg-cyan-600' },
  { value: 'openrouter', label: 'OpenRouter',    icon: <ShuffleIcon className="w-4 h-4" />, color: 'bg-indigo-600' },
] as const;

const MODELS_BY_PLATFORM: Record<string, { value: string; label: string }[]> = {
  openai: [
    { value: 'gpt-5.4',       label: tr('GPT-5.4 (flagship mới nhất)') },
    { value: 'gpt-5.4-pro',   label: tr('GPT-5.4 Pro (thông minh, chính xác nhất)') },
    { value: 'gpt-5.4-mini',  label: tr('GPT-5.4 Mini (code, subagent - khuyên dùng)') },
    { value: 'gpt-5.4-nano',  label: tr('GPT-5.4 Nano (siêu rẻ, đơn giản)') },
    { value: 'gpt-5-mini',    label: tr('GPT-5 Mini (cân bằng, giá tốt)') },
    { value: 'gpt-5-nano',    label: tr('GPT-5 Nano (nhanh, rẻ nhất)') },
    { value: 'gpt-5',         label: tr('GPT-5 (lý luận mạnh)') },
    { value: 'o4-mini',       label: tr('o4-mini (lý luận nhanh)') },
    { value: 'o3',            label: tr('o3 (lý luận mạnh)') },
    { value: 'o3-mini',       label: tr('o3-mini (lý luận)') },
    { value: 'gpt-4.1',       label: tr('GPT-4.1 (legacy, non-reasoning thông minh)') },
  ],
  gemini: [
    { value: 'gemini-3.5-flash',        label: tr('Gemini 3.5 Flash (mới nhất - nhanh, cân bằng - khuyên dùng)') },
    { value: 'gemini-3.1-pro-preview',  label: tr('Gemini 3.1 Pro Preview (mạnh nhất)') },
    { value: 'gemini-3-flash-preview',  label: tr('Gemini 3 Flash Preview (nhanh, ổn định)') },
    { value: 'gemini-2.5-pro',          label: tr('Gemini 2.5 Pro (legacy, ổn định)') },
    { value: 'gemini-2.5-flash',        label: tr('Gemini 2.5 Flash (legacy)') },
  ],
  claude: [
    { value: 'claude-4.6-sonnet-20260301',  label: tr('Claude 4.6 Sonnet (mới nhất - khuyên dùng)') },
    { value: 'claude-4.5-sonnet-20260115',  label: tr('Claude 4.5 Sonnet (cân bằng)') },
    { value: 'claude-4.0-haiku-20260101',   label: tr('Claude 4.0 Haiku (nhanh, rẻ)') },
    { value: 'claude-4.0-opus-20260101',    label: tr('Claude 4.0 Opus (mạnh nhất gen 4)') },
    { value: 'claude-sonnet-4-20250514',    label: tr('Claude Sonnet 4 (legacy, ổn định)') },
    { value: 'claude-3-5-haiku-20241022',   label: tr('Claude 3.5 Haiku (legacy)') },
  ],
  deepseek: [
    { value: 'deepseek-flash',      label: tr('DeepSeek Flash (mới nhất - khuyên dùng)') },
    { value: 'deepseek-v4-pro',     label: tr('DeepSeek V4 Pro (thinking, mạnh nhất)') },
    { value: 'deepseek-chat',       label: tr('DeepSeek V3 (deprecated 2026/07/24)') },
    { value: 'deepseek-reasoner',   label: tr('DeepSeek R1 (deprecated 2026/07/24)') },
  ],
  grok: [
    { value: 'grok-4',           label: tr('Grok 4 (flagship mạnh nhất)') },
    { value: 'grok-4-fast',      label: tr('Grok 4 Fast (nhanh - khuyên dùng)') },
    { value: 'grok-4-mini',      label: tr('Grok 4 Mini (lý luận, rẻ)') },
    { value: 'grok-4-mini-fast', label: tr('Grok 4 Mini Fast (siêu nhanh, rẻ)') },
    { value: 'grok-3',           label: tr('Grok 3 (legacy, ổn định)') },
  ],
  mistral: [
    { value: 'mistral-large-2-latest',  label: tr('Mistral Large 2 (mạnh nhất - khuyên dùng)') },
    { value: 'codestral-2-latest',      label: tr('Codestral 2 (code chuyên dụng)') },
    { value: 'mistral-small-3-latest',  label: tr('Mistral Small 3 (nhanh, rẻ)') },
    { value: 'mistral-medium-latest',   label: tr('Mistral Medium (cân bằng)') },
    { value: 'open-mistral-nemo-2',     label: tr('Mistral Nemo 2 (mở, nhẹ)') },
    { value: 'mistral-large-latest',    label: tr('Mistral Large (legacy)') },
  ],
  '9router': [
    { value: 'kr/claude-sonnet-4.5',       label: tr('Kiro: Claude 4.5 Sonnet (free)') },
    { value: 'kr/claude-opus-4.6',         label: tr('Kiro: Claude Opus 4.6 (free)') },
    { value: 'kr/glm-5',                   label: tr('Kiro: GLM-5 (free)') },
    { value: 'kr/minimax',                 label: tr('Kiro: MiniMax (free)') },
    { value: 'oc/deepseek-v4-flash-free',       label: tr('OpenCode: DeepSeek V4 Flash (free)') },
    { value: 'oc/mimo-v2.5-free',               label: tr('OpenCode: Mimo 2.5 (free)') },
    { value: 'oc/big-pickle',               label: tr('OpenCode: Big Pickle (free)') },
    { value: 'oc/nemotron-3-ultra-free',    label: tr('OpenCode: Nemotron 3 Ultra (free)') },
    { value: 'oc/north-mini-code-free',     label: tr('OpenCode: North Mini Code (free)') },
    { value: 'glm/glm-4.7',                label: 'GLM-4.7 ($0.6/1M)' },
    { value: 'minimax/minimax',            label: 'MiniMax ($0.2/1M)' },
    { value: 'kimi/kimi-k2-thinking',      label: tr('Kimi K2 Thinking (free)') },
    { value: 'vertex/claude-sonnet-4-5',        label: tr('Vertex: Claude Sonnet 4.5 (free)') },
    { value: 'vertex/gemini-3-flash',           label: tr('Vertex: Gemini 3 Flash (free)') },
    { value: 'cc/claude-opus-4-6',         label: tr('Claude Code subscription') },
    { value: '__custom__',                  label: tr('Custom model - tự nhập...') },
  ],
  openrouter: [
    { value: 'openrouter/auto',             label: tr('Auto Router (tự chọn model tốt nhất - khuyên dùng)') },
    { value: 'openai/gpt-5.4-mini',         label: tr('GPT-5.4 Mini (OpenAI qua OpenRouter)') },
    { value: 'anthropic/claude-4.6-sonnet', label: tr('Claude 4.6 Sonnet (Anthropic qua OpenRouter)') },
    { value: 'google/gemini-3.5-flash',     label: tr('Gemini 3.5 Flash (Google qua OpenRouter)') },
    { value: 'deepseek/deepseek-v4-flash',  label: tr('DeepSeek V4 Flash (rẻ, nhanh)') },
    { value: 'meta-llama/llama-4-maverick', label: tr('Llama 4 Maverick (Meta, open-source)') },
    { value: 'qwen/qwen3-max',              label: 'Qwen3 Max (Alibaba)' },
    { value: 'mistralai/mistral-large-2',   label: 'Mistral Large 2' },
    { value: '__custom__',                  label: tr('Custom model - tự nhập...') },
  ],
};

// Provider model IDs are shared with the backend adapter so the choice shown
// here is always the ID sent to the provider API.
Object.assign(MODELS_BY_PLATFORM, {
  openai: AI_MODEL_OPTIONS.openai,
  gemini: AI_MODEL_OPTIONS.gemini,
  claude: AI_MODEL_OPTIONS.claude,
  deepseek: AI_MODEL_OPTIONS.deepseek,
  grok: AI_MODEL_OPTIONS.grok,
  mistral: AI_MODEL_OPTIONS.mistral,
  openrouter: [...AI_MODEL_OPTIONS.openrouter, { value: '__custom__', label: tr('Custom model - tự nhập...') }],
});

interface AIFile {
  id: number;
  assistantId: string;
  fileName: string;
  fileSize: number;
  contentText: string;
  createdAt: number;
}

interface POSIntegration {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
}

interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  segments?: Array<{ type: 'text' | 'image'; content: any }>; // Parsed structured JSON segments
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

interface UsageStat {
  day: string;
  assistant_name: string;
  assistant_id: string;
  platform: string;
  model: string;
  request_count: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
}

// ─── POS product normalizer (image + core fields per platform) ───────────────

function normalizeForAI(raw: any, platform: string) {
  let image: string;
  if (platform === 'kiotviet') {
    image = raw.images?.[0]?.url || raw.image || '';
  } else if (platform === 'haravan') {
    image = raw.image?.src || raw.images?.[0]?.src || raw.featured_image || '';
  } else if (platform === 'sapo') {
    image = raw.image?.src || raw.images?.[0]?.src || '';
  } else if (platform === 'nhanh') {
    image = raw.images?.avatar || raw.image || raw.imageUrl || raw.smallImage
      || (typeof raw.images?.[0] === 'string' ? raw.images[0] : '') || '';
  } else if (platform === 'pancake') {
    const nested = raw.product_info || raw.product || raw.item || {};
    image = raw.image || raw.image_url || raw.imageUrl || raw.avatar
      || raw.images?.[0]?.url || raw.images?.[0]?.src
      || (typeof raw.images?.[0] === 'string' ? raw.images[0] : '')
      || nested.image || nested.image_url || nested.images?.[0]?.url || '';
  } else {
    image = raw.image || raw.image_url || raw.imageUrl || raw.thumbnail || '';
  }
  const nested = raw.product_info || raw.product || raw.item || {};
  const primaryId = raw.variation_id || raw.id || raw.productId || raw.product_id
    || raw.item_id || raw.sku || raw.code;
  // Create a unique _id: use the real ID if there is one, otherwise generate one (avoids duplicates from product_id / share ID)
  const id = primaryId
    ? String(primaryId)
    : `_auto_${(raw.name || '').slice(0, 6)}_${Math.random().toString(36).slice(2, 10)}`;
  const name = raw.name || raw.fullName || raw.title || raw.productName
    || raw.product_name || nested.name || nested.title || '';
  const price = raw.prices?.retail || raw.basePrice || raw.price || raw.retailPrice
    || raw.retail_price || raw.final_price || nested.price || nested.basePrice || 0;
  const code = raw.code || raw.sku || raw.barcode || raw.productCode || nested.code || nested.sku || '';
  return { ...raw, _id: id, _name: name, _price: Number(price) || 0, _code: code, _image: image };
}

// ─── Component ────────────────────────────────────────────────────────────────

interface Props {
  assistantId: string | null; // null = create new
  onBack: () => void;
}

export default function AIAssistantDetailPage({ assistantId, onBack }: Props) {
  const showNotification = useAppStore(s => s.showNotification);
  // Providers that installed apps (plugins) offer, and the pages of those apps (to open the one behind the selected provider)
  const { providers: pluginProviders, loaded: pluginProvidersLoaded } = usePluginAiProviders();
  const pluginPages = usePluginStore(s => s.contributions.pages);
  // An employee workspace has no apps of its own (its assistants run on Boss): never report a provider as missing there, nor offer to open the app
  const isEmployee = useEmployeeStore(s => s.mode === 'employee');

  // Form state
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState('openai');
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [model, setModel] = useState(DEFAULT_AI_MODELS.openai);
  const [customModelInput, setCustomModelInput] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [posIntegrationId, setPosIntegrationId] = useState('');
  const [maxTokens, setMaxTokens] = useState(1000);
  const [temperature, setTemperature] = useState(0.7);
  const [contextMessageCount, setContextMessageCount] = useState(30);
  const [enabled, setEnabled] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  // Assistant that answers instead when this one fails ('' = none), and the other assistants it can be chosen from
  const [fallbackAssistantId, setFallbackAssistantId] = useState('');
  const [otherAssistants, setOtherAssistants] = useState<{ id: string; name: string; enabled: boolean }[]>([]);
  // Platform the assistant was saved with: an assistant that was served by an app has no API key to keep when it moves to another platform
  const [savedPlatform, setSavedPlatform] = useState<string | null>(null);

  // Files
  const [files, setFiles] = useState<AIFile[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);

  // POS integrations (for dropdown)
  const [posIntegrations, setPosIntegrations] = useState<POSIntegration[]>([]);

  // UI state
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(assistantId);

  // Chat preview state
  const [showChatPanel, setShowChatPanel] = useState(true);
  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);

  // POS products state
  const [posProducts, setPosProducts] = useState<any[]>([]);
  const [posProductsLoading, setPosProductsLoading] = useState(false);
  const [posSearchQuery, setPosSearchQuery] = useState('');
  const [posPage, setPosPage] = useState(1);
  const [posHasNext, setPosHasNext] = useState(false);
  const [posTotal, setPosTotal] = useState<number | undefined>(undefined);
  const [selectedPosIds, setSelectedPosIds] = useState<Set<string>>(new Set());
  const [pinnedProducts, setPinnedProducts] = useState<any[]>([]);

  // Usage report state
  const [usageStats, setUsageStats] = useState<UsageStat[]>([]);
  const [usageLogs, setUsageLogs] = useState<any[]>([]);
  const [showReport, setShowReport] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  // Expandable prompt/response in chat
  const [expandedMsgIdx, setExpandedMsgIdx] = useState<number | null>(null);

  // Prompt wizard
  const [showPromptWizard, setShowPromptWizard] = useState(false);

  // Served by an installed app (plugin): `baseUrl` holds the provider reference and there is no API key
  const isPluginPlatform = platform === PLUGIN_AI_PLATFORM;
  const pluginProvider = isPluginPlatform ? pluginProviders.find(p => p.ref === baseUrl) : undefined;

  // ─── Load existing assistant + POS integrations ──────────────────────────

  const loadData = useCallback(async () => {
    // Load POS integrations for dropdown
    try {
      const res = await DataAccessor.getIntegrations();
      if (res?.success) {
        const posTypes = ['kiotviet', 'haravan', 'sapo', 'nhanh', 'pancake'];
        setPosIntegrations(
          (res.integrations || []).filter((i: any) => posTypes.includes(i.type) && i.enabled)
        );
      }
    } catch {}

    // Other assistants, for the fallback select
    try {
      const res = await DataAccessor.getAssistants();
      if (res?.success) {
        setOtherAssistants((res.assistants || [])
          .filter((x: any) => x.id !== assistantId)
          .map((x: any) => ({ id: x.id, name: x.name, enabled: x.enabled !== false })));
      }
    } catch {}

    // Load existing assistant
    if (assistantId) {
      try {
        const res = await DataAccessor.getAssistant(assistantId);
        if (res?.success && res.assistant) {
          const a = res.assistant;
          console.log('[AIAssistantDetailPage] loaded assistant:', {
            id: a.id, name: a.name,
            posIntegrationId: a.posIntegrationId,
            pinnedProductsJsonLen: a.pinnedProductsJson?.length,
            pinnedProductsJsonPreview: a.pinnedProductsJson?.substring(0, 200),
          });
          setName(a.name || '');
          setPlatform(a.platform || 'openai');
          setApiKey(a.apiKey || '');
          setModel(normalizeAIModel(a.platform || 'openai', a.model));
          setBaseUrl(a.baseUrl || '');
          setSystemPrompt(a.systemPrompt || '');
          setPosIntegrationId(a.posIntegrationId || '');
          try { setPinnedProducts(JSON.parse(a.pinnedProductsJson || '[]')); } catch { setPinnedProducts([]); }
          setMaxTokens(a.maxTokens || 1000);
          setTemperature(a.temperature ?? 0.7);
          setContextMessageCount(a.contextMessageCount || 30);
          setEnabled(a.enabled !== false);
          setIsDefault(!!a.isDefault);
          setFallbackAssistantId(a.fallbackAssistantId || '');
          setSavedPlatform(a.platform || 'openai');
        }
      } catch {}

      // Load files
      try {
        const res = await DataAccessor.getAssistantFiles(assistantId);
        if (res?.success) setFiles(res.files || []);
      } catch {}
    }
  }, [assistantId]);

  useEffect(() => { loadData(); }, [loadData]);

  // Auto-set first model when platform changes (skip for platforms that support custom models)
  useEffect(() => {
    if (platform === '9router' || platform === 'openrouter') return; // these support any model name
    const models = MODELS_BY_PLATFORM[platform] || [];
    const inList = models.find(m => m.value === model);
    if (models.length && !inList && model !== '__custom__') {
      setModel(models[0].value);
    }
  }, [platform]);

  // Derived: check if current model is a custom (free-text) model not in the predefined list
  const getPlatformModels = () => MODELS_BY_PLATFORM[platform] || [];
  const isCustomModel = model === '__custom__' || ((platform === '9router' || platform === 'openrouter') &&
    !getPlatformModels().find(m => m.value === model) && model.length > 0);

  // Keep customModelInput in sync when model is a custom name (not __custom__ sentinel)
  useEffect(() => {
    if (isCustomModel && model !== '__custom__') {
      setCustomModelInput(model);
    }
  }, [isCustomModel, model]);

  // Auto-scroll chat
  useEffect(() => {
    chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [chatMessages]);

  // ─── Handlers ────────────────────────────────────────────────────────────

  // Choosing one of the built-in platforms. Leaving an app provider drops its reference (it is not a URL) and starts from a model of the new platform.
  const selectPlatform = (value: string) => {
    if (value === platform) return;
    if (platform === PLUGIN_AI_PLATFORM) {
      setBaseUrl('');
      setModel(MODELS_BY_PLATFORM[value]?.[0]?.value || '');
    }
    setPlatform(value);
  };

  // Choosing a provider offered by an installed app: platform 'plugin', the provider reference as base URL, the app's default model.
  const selectProvider = (provider: PluginAiProviderInfo) => {
    if (platform === PLUGIN_AI_PLATFORM && baseUrl === provider.ref) return;
    setPlatform(PLUGIN_AI_PLATFORM);
    setBaseUrl(provider.ref);
    setModel('');
  };

  const handleSave = async () => {
    const isPlugin = platform === PLUGIN_AI_PLATFORM;
    if (!name.trim()) { showNotification(tr('Vui lòng nhập tên trợ lý'), 'error'); return; }
    if (isPlugin) {
      if (!parsePluginAiRef(baseUrl)) { showNotification(tr('Vui lòng chọn ứng dụng cung cấp AI'), 'error'); return; }
    } else if (!apiKey && (!savedId || savedPlatform === PLUGIN_AI_PLATFORM)) {
      showNotification(tr('Vui lòng nhập API Key'), 'error'); return;
    }
    // An app provider owns its model ids; empty = the app's default
    const resolvedModel = isPlugin ? model : (model === '__custom__' ? customModelInput.trim() : model);
    if (!isPlugin && !resolvedModel) { showNotification(tr('Vui lòng nhập model name'), 'error'); return; }

    setSaving(true);
    setTestResult(null);
    try {
      const payload: any = {
        id: savedId || undefined,
        name: name.trim(),
        platform,
        // An assistant on an app provider has no API key; the base URL carries the provider reference
        apiKey: isPlugin ? '' : (apiKey || '***'),
        model: resolvedModel,
        baseUrl: isPlugin ? baseUrl : (baseUrl.trim() || null),
        systemPrompt: systemPrompt.trim(),
        posIntegrationId: posIntegrationId || null,
        pinnedProductsJson: JSON.stringify(pinnedProducts),
        maxTokens,
        temperature,
        contextMessageCount,
        enabled,
        isDefault,
        fallbackAssistantId: fallbackAssistantId || null,
      };
      console.log('[AIAssistantDetailPage] saving payload:', {
        id: payload.id,
        posIntegrationId: payload.posIntegrationId,
        pinnedProductsJsonLen: payload.pinnedProductsJson?.length,
        pinnedProductsCount: pinnedProducts.length,
        pinnedProductsJsonPreview: payload.pinnedProductsJson?.substring(0, 200),
      });
      const res = await DataAccessor.saveAssistant(payload);
      if (res?.success && res.id) {
        setSavedId(res.id);
        setSavedPlatform(platform);
        showNotification(tr('✅ Đã lưu trợ lý AI!'), 'success');
      } else {
        showNotification(tr('❌ Lưu thất bại: {{v1}}', { v1: ((res as any)?.error || '') }), 'error');
      }
    } catch (e: any) {
      showNotification(tr('❌ Lỗi: {{message}}', { message: e.message }), 'error');
    }
    setSaving(false);
  };

  const handleTest = async () => {
    if (!savedId) { showNotification(tr('Lưu trước khi test'), 'warning'); return; }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await ipc.ai?.testAssistant(savedId);
      setTestResult({ success: !!res?.success, message: res?.message || tr('Không có phản hồi') });
    } catch (e: any) {
      setTestResult({ success: false, message: e.message });
    }
    setTesting(false);
  };

  // Opens the app behind the selected provider: its first page, else the Apps list. A form that was never saved would be lost, so ask first.
  const handleOpenPluginApp = async () => {
    if (!savedId) {
      const ok = await showConfirm({
        title: tr('Mở ứng dụng'),
        message: tr('Trợ lý này chưa được lưu. Mở ứng dụng sẽ rời màn hình này và bỏ nội dung đang nhập.'),
        confirmText: tr('Vẫn mở'),
      });
      if (!ok) return;
    }
    const pluginId = pluginProvider?.pluginId || parsePluginAiRef(baseUrl)?.pluginId || '';
    const app = useAppStore.getState();
    const page = pluginPages.find(pg => pg.pluginId === pluginId);
    if (page) {
      app.openPluginPage(pluginId, page.id);
      return;
    }
    app.setPluginHubSection('plugins');
    app.setPluginHubTab('installed');
    app.openPluginHub();
  };

  const handleDelete = async () => {
    if (!savedId) { onBack(); return; }
    const ok = await showConfirm({
      title: tr('Xóa trợ lý AI'),
      message: tr('Xóa trợ lý AI này? Dữ liệu sẽ mất hoàn toàn.. Thao tác không thể hoàn tác.'),
      confirmText: tr('Xoá'),
      variant: 'danger',
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await DataAccessor.deleteAssistant(savedId);
      onBack();
    } catch (e: any) {
      showNotification(tr('Lỗi xóa: {{message}}', { message: e.message }), 'error');
    }
    setDeleting(false);
  };

  const handleUploadFile = async () => {
    if (!savedId) { showNotification(tr('Lưu trợ lý trước khi upload file'), 'warning'); return; }
    try {
      const res = await ipc.file?.openDialog({
        title: tr('Chọn file kiến thức'),
        filters: [
          { name: tr('Văn bản'), extensions: ['txt', 'md', 'csv', 'json', 'html', 'xml', 'yml', 'yaml', 'log'] },
          { name: tr('Tất cả'), extensions: ['*'] },
        ],
        properties: ['openFile', 'multiSelections'],
      });
      if (!res?.filePaths?.length) return;

      setUploadingFile(true);
      // Each file reports its real result (employee: upload to the owner, then the owner reads the content); previously it always reported success
      const failed: string[] = [];
      for (const fp of res.filePaths) {
        const up: any = await ipc.ai?.uploadFile(savedId, fp);
        if (!up?.success) failed.push(`${fp.replace(/^.*[/\\]/, '')}: ${up?.error || tr('không tải lên được')}`);
      }
      const filesRes = await DataAccessor.getAssistantFiles(savedId);
      if (filesRes?.success) setFiles(filesRes.files || []);
      if (failed.length === 0) {
        showNotification(tr('✅ Đã tải file lên'), 'success');
      } else {
        const okCount = res.filePaths.length - failed.length;
        showNotification(tr('❌ {{v1}}Lỗi: {{v2}}', { v1: okCount > 0 ? tr('Tải lên {{okCount}}/{{count}} file. ', { okCount, count: res.filePaths.length }) : '', v2: failed.join('; ') }), 'error');
      }
    } catch (e: any) {
      showNotification(tr('❌ Lỗi upload: {{message}}', { message: e.message }), 'error');
    }
    setUploadingFile(false);
  };

  const handleRemoveFile = async (fileId: number) => {
    try {
      const res: any = await ipc.ai?.removeFile(fileId);
      if (res?.success === false) {
        showNotification(tr('❌ Không xoá được file: {{v1}}', { v1: (res.error || '') }), 'error');
        return;
      }
      setFiles(prev => prev.filter(f => f.id !== fileId));
    } catch {}
  };

  // ─── POS product handlers ───────────────────────────────────────────────

  const posIntegrationType = posIntegrations.find(p => p.id === posIntegrationId)?.type || '';

  const handleSearchPosProducts = useCallback(async (query: string, page: number) => {
    if (!posIntegrationId) return;
    setPosProductsLoading(true);
    try {
      const PAGE_SIZE = 20;
      const action = query.trim() ? 'lookupProduct' : 'getProducts';
      const params: Record<string, any> = { limit: PAGE_SIZE, page };
      if (query.trim()) params.keyword = query.trim();

      let res = await ipc.integration?.execute(posIntegrationId, action, params);
      if (action === 'getProducts' && !res?.success) {
        res = await ipc.integration?.execute(posIntegrationId, 'lookupProduct', { limit: PAGE_SIZE, page });
      }

      if (res?.success && res.data) {
        const rawData = res.data;
        const rawList: any[] = rawData?.products ?? rawData?.data ?? (Array.isArray(rawData) ? rawData : []);
        setPosProducts(rawList.map(p => normalizeForAI(p, posIntegrationType)));
        const backendHasNext = rawData?.hasNext;
        setPosHasNext(typeof backendHasNext === 'boolean' ? backendHasNext : rawList.length >= PAGE_SIZE);
        const tot = rawData?.total;
        setPosTotal(tot != null && tot !== '' ? Number(tot) : undefined);
      } else {
        showNotification('❌ ' + (res?.error || tr('Không tải được sản phẩm')), 'error');
        setPosProducts([]);
      }
    } catch (e: any) {
      showNotification(tr('❌ Lỗi: {{message}}', { message: e.message }), 'error');
      setPosProducts([]);
    }
    setPosProductsLoading(false);
  }, [posIntegrationId, posIntegrationType, showNotification]);

  const handlePinProducts = (products: any[]) => {
    if (products.length === 0) return;
    const newPinned = products.map(p => ({
      id: p._id || p.id || '',
      name: p._name || p.name || p.productName || p.title || '',
      price: p._price || p.price || p.basePrice || 0,
      code: p._code || p.code || p.sku || '',
      image: p._image || p.image || p.image_url || '',
    }));
    let addedCount = 0;
    setPinnedProducts(prev => {
      const existIds = new Set(prev.map((x: any) => x.id));
      // Dedup against both prev and the same batch (avoids duplicate ids → broken React keys)
      const batchIds = new Set<string>();
      const toAdd = newPinned.filter(x => {
        if (existIds.has(x.id) || batchIds.has(x.id)) return false;
        batchIds.add(x.id);
        return true;
      });
      addedCount = toAdd.length;
      return [...prev, ...toAdd];
    });
    showNotification(tr('✅ Đã ghim {{addedCount}} sản phẩm cho AI', { addedCount }), 'success');
  };

  const handleUnpinProduct = (productId: string) => {
    setPinnedProducts(prev => prev.filter((p: any) => p.id !== productId));
  };

  const handleUnpinAll = () => {
    setPinnedProducts([]);
    showNotification(tr('Đã xóa tất cả sản phẩm đã ghim'), 'info');
  };

  // ─── Chat preview handlers ──────────────────────────────────────────────

  const handleChatSend = useCallback(async () => {
    const text = chatInput.trim();
    if (!text || !savedId || chatLoading) return;

    const userMsg: ChatMsg = { role: 'user', content: text };
    setChatMessages(prev => [...prev, userMsg]);
    setChatInput('');
    setChatLoading(true);

    try {
      const allMsgs = [...chatMessages, userMsg];
      const res = await ipc.ai?.chat(savedId, allMsgs, true);
      if (res?.success && res.result) {
        const segments = parseStructuredResponse(res.result);
        setChatMessages(prev => [...prev, {
          role: 'assistant',
          content: res.result!,
          segments: segments || undefined,
          promptTokens: (res as any).promptTokens || 0,
          completionTokens: (res as any).completionTokens || 0,
          totalTokens: (res as any).totalTokens || 0,
        }]);
      } else {
        setChatMessages(prev => [...prev, { role: 'assistant', content: `Error: ${res?.error || tr('Không có phản hồi')}` }]);
      }
    } catch (e: any) {
      setChatMessages(prev => [...prev, { role: 'assistant', content: `Error: ${e.message}` }]);
    }
    setChatLoading(false);
    setTimeout(() => chatInputRef.current?.focus(), 100);
  }, [chatInput, savedId, chatLoading, chatMessages]);

  const handleChatKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleChatSend();
    }
  };

  const currentPlatform = isPluginPlatform
    ? { ...AI_PLATFORM_META[PLUGIN_AI_PLATFORM], label: pluginProvider?.label || AI_PLATFORM_META[PLUGIN_AI_PLATFORM].label }
    : PLATFORMS.find(p => p.value === platform) || PLATFORMS[0];
  const currentModels = MODELS_BY_PLATFORM[platform] || [];

  // "Trợ lý dự phòng" choices: the other enabled assistants, plus the saved one even if it was turned off since (marked, so the select stays truthful)
  const fallbackChoices = otherAssistants.filter(x => x.enabled || x.id === fallbackAssistantId);

  function formatFileSize(bytes: number) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  const loadReport = useCallback(async () => {
    if (!savedId) return;
    setReportLoading(true);
    try {
      const [statsRes, logsRes] = await Promise.all([
        DataAccessor.getUsageStats({ assistantId: savedId, days: 30 }),
        DataAccessor.getUsageLogs({ assistantId: savedId, limit: 50 }),
      ]);
      if (statsRes?.success) setUsageStats(statsRes.stats || []);
      if (logsRes?.success) setUsageLogs(logsRes.logs || []);
    } catch {}
    setReportLoading(false);
  }, [savedId]);

  useEffect(() => { if (showReport && savedId) loadReport(); }, [showReport, savedId, loadReport]);

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-full overflow-hidden bg-background">
      {/* Header */}
      <div className="px-6 py-3 border-b border-border flex-shrink-0 flex items-center gap-3">
        <button onClick={onBack} className="text-muted-foreground hover:text-foreground transition-colors">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M19 12H5M12 19l-7-7 7-7"/>
          </svg>
        </button>
        <div className={`w-9 h-9 rounded-lg ${currentPlatform.color} flex items-center justify-center text-lg text-white-important`}>
          {currentPlatform.icon}
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-foreground truncate">
            {savedId ? name || tr('Chỉnh sửa trợ lý') : tr('Tạo trợ lý AI mới')}
          </h1>
          <p className="text-xs text-muted-foreground">{currentPlatform.label} - {isPluginPlatform ? (model || tr('Mặc định của ứng dụng')) : model === '__custom__' ? (customModelInput || tr('tự nhập...')) : model}</p>
        </div>
        <label className="flex items-center gap-2 cursor-pointer flex-shrink-0">
          <span className="text-xs text-muted-foreground">{tr('Kích hoạt')}</span>
          <div className={`relative w-10 h-5 rounded-full transition-colors ${enabled ? 'bg-blue-600' : 'bg-accent'}`}
            onClick={() => setEnabled(!enabled)}>
            <div className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${enabled ? 'translate-x-5' : ''}`}/>
          </div>
        </label>
        <button
          onClick={() => { setShowChatPanel(!showChatPanel); if (!showChatPanel) setShowReport(false); }}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition-colors flex-shrink-0 border ${
            showChatPanel
              ? 'bg-blue-600/20 text-blue-400 border-blue-600/40'
              : 'text-muted-foreground hover:text-foreground border-input hover:border-border-strong'
          }`}
          title={showChatPanel ? tr('Ẩn chat thử') : tr('Hiện chat thử')}
        >{trx('<0/> Chat thử', { 0: <ChatIcon className="w-4 h-4 inline" /> })}
        </button>
        {savedId && (
          <button
            onClick={() => { setShowReport(!showReport); if (!showReport) setShowChatPanel(false); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition-colors flex-shrink-0 border ${
              showReport
                ? 'bg-purple-600/20 text-purple-400 border-purple-600/40'
                : 'text-muted-foreground hover:text-foreground border-input hover:border-border-strong'
            }`}
            title={tr('Báo cáo sử dụng')}
          >{trx('<0/> Báo cáo', { 0: <ChartIcon className="w-4 h-4 inline" /> })}
          </button>
        )}
      </div>

      {/* Split body: config left, chat preview right */}
      <div className="flex-1 flex overflow-hidden">
        {/* ─── LEFT: Config ─────────────────────────────────────────── */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 min-w-0">

          {/* Basic info */}
          <div>
            <h2 className="text-sm font-semibold text-foreground/80 mb-2">{trx('<0/> Thông tin cơ bản', { 0: <EditIcon className="w-4 h-4 inline" /> })}</h2>
            <div className="space-y-3 bg-card rounded-xl p-4">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{tr('Tên trợ lý *')}</label>
                <input type="text" value={name} onChange={e => setName(e.target.value)}
                  placeholder={tr('VD: Trợ lý bán hàng...')}
                  className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground placeholder-subtle-foreground focus:outline-none focus:border-blue-500"/>
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1.5">{tr('Nền tảng AI')}</label>
                <AIPlatformPicker
                  platforms={PLATFORMS}
                  platform={platform}
                  providerRef={baseUrl}
                  providers={pluginProviders}
                  providersLoaded={pluginProvidersLoaded && !isEmployee}
                  onPlatform={selectPlatform}
                  onProvider={selectProvider}
                />
              </div>
              {isPluginPlatform ? (
                <PluginModelSelect providerRef={baseUrl} running={!!pluginProvider?.running} value={model} onChange={setModel} />
              ) : (
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">{tr('Model')}</label>
                  {(platform === '9router' || platform === 'openrouter') ? (
                    <div className="space-y-1.5">
                      <select value={isCustomModel && model !== '__custom__' ? '__custom__' : model}
                        onChange={e => {
                          if (e.target.value === '__custom__') {
                            setModel('__custom__');
                            setCustomModelInput('');
                          } else {
                            setModel(e.target.value);
                          }
                        }}
                        className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500">
                        {currentModels.map(m => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </select>
                      {isCustomModel && (
                        <input type="text" value={customModelInput}
                          onChange={e => { setCustomModelInput(e.target.value); setModel(e.target.value); }}
                          placeholder={tr('Nhập model name bất kỳ, VD: oc/llama-4, vertex/gemini-3-flash...')}
                          className="w-full bg-muted border border-blue-600/50 rounded-lg px-3 py-2 text-sm text-foreground placeholder-subtle-foreground focus:outline-none focus:border-blue-500"/>
                      )}
                    </div>
                  ) : (
                    <select value={model} onChange={e => setModel(e.target.value)}
                      className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500">
                      {currentModels.map(m => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                  )}
                </div>
              )}
              {isPluginPlatform && (
                <p className="text-[10px] text-muted-foreground">{tr('Không cần API key. Ứng dụng dùng tài khoản đã đăng nhập trên máy này.')}</p>
              )}
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{tr('Trợ lý dự phòng')}</label>
                <select value={fallbackAssistantId} onChange={e => setFallbackAssistantId(e.target.value)}
                  className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500">
                  <option value="">{tr('Không dùng')}</option>
                  {fallbackAssistantId && !fallbackChoices.some(x => x.id === fallbackAssistantId) && (
                    <option value={fallbackAssistantId}>{tr('Trợ lý không còn')}</option>
                  )}
                  {fallbackChoices.map(x => (
                    <option key={x.id} value={x.id}>{x.enabled ? x.name : tr('{{name}} (đã tắt)', { name: x.name })}</option>
                  ))}
                </select>
                <p className="text-[10px] text-muted-foreground mt-1">
                  {tr('Trả lời thay, một lần, khi trợ lý này lỗi: hết lượt, chưa đăng nhập, mất mạng hoặc ứng dụng đang tắt.')}
                </p>
              </div>
            </div>
          </div>

          {/* API Key (an assistant served by an app has none: its connection check and the link to the app are shown instead) */}
          {isPluginPlatform ? (
          <div>
            <h2 className="text-sm font-semibold text-foreground/80 mb-2">{trx('<0/> Kết nối với ứng dụng', { 0: <PluginIcon className="w-4 h-4 inline" /> })}</h2>
            <div className="bg-card rounded-xl p-4">
              <PluginConnectionBox providerRef={baseUrl} onOpenApp={isEmployee ? undefined : handleOpenPluginApp} />
            </div>
          </div>
          ) : (
          <div>
            <h2 className="text-sm font-semibold text-foreground/80 mb-2">{trx('<0/> API Key', { 0: <KeyIcon className="w-4 h-4 inline" /> })}</h2>
            <div className="bg-card rounded-xl p-4">
              <div className="relative">
                <input type={showApiKey ? 'text' : 'password'}
                  value={apiKey} onChange={e => setApiKey(e.target.value)}
                  placeholder={savedId && savedPlatform !== PLUGIN_AI_PLATFORM ? tr('••••••••  (để trống = giữ cũ)') : tr('Nhập API Key...')}
                  className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground placeholder-subtle-foreground focus:outline-none focus:border-blue-500 pr-10"/>
                <button type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground text-sm"
                  onClick={() => setShowApiKey(!showApiKey)}>
                  {showApiKey ? '🙈' : '👁'}
                </button>
              </div>
              <p className="text-[10px] text-muted-foreground mt-1.5">
                {platform === 'openai' && tr('Lấy tại: platform.openai.com/api-keys')}
                {platform === 'gemini' && tr('Lấy tại: aistudio.google.com/apikey')}
                {platform === 'claude' && tr('Lấy tại: console.anthropic.com/settings/keys')}
                {platform === 'deepseek' && tr('Lấy tại: platform.deepseek.com/api-keys')}
                {platform === 'grok' && tr('Lấy tại: console.x.ai')}
                {platform === 'mistral' && tr('Lấy tại: console.mistral.ai/api-keys')}
                {platform === '9router' && tr('Lấy từ Dashboard -> API Keys 9router tại http://localhost:20128/dashboard')}
                {platform === 'openrouter' && tr('Lấy tại: openrouter.ai/settings/keys')}
              </p>
              {platform === '9router' && (
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('nav:view', { detail: { view: 'settings' } }));
                      setTimeout(() => window.dispatchEvent(new CustomEvent('nav:settings', {
                        detail: { tab: 'introduction', subtab: 'ai-assistant' },
                      })), 80);
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-cyan-600/20 text-cyan-400 hover:bg-cyan-600/30 border border-cyan-600/40 transition-colors"
                  >{trx('<0/> Hướng dẫn tích hợp 9Router', { 0: <BookIcon className="w-4 h-4 inline" /> })}
                  </button>
                  <button
                    type="button"
                    onClick={() => ipc.shell?.openExternal('http://localhost:20128')}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-muted hover:bg-accent text-foreground/80 transition-colors"
                  >{trx('<0/> Mở Dashboard 9Router', { 0: <LinkIcon className="w-4 h-4 inline" /> })}
                  </button>
                </div>
              )}
            </div>
          </div>
          )}

          {/* System prompt */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-semibold text-foreground/80">{trx('<0/> System Prompt', { 0: <ChatIcon className="w-4 h-4 inline" /> })}</h2>
              <div className="flex items-center gap-1.5">
                {systemPrompt.trim().length > 20 && (
                  <button onClick={() => setShowPromptWizard(true)}
                    className="px-2.5 py-1 text-[10px] rounded-lg bg-purple-600/20 text-purple-400 hover:bg-purple-600/30 border border-purple-600/30 transition-colors">
                    {trx('<0/> Cải thiện prompt', { 0: <SparklesIcon className="w-3.5 h-3.5 inline" /> })}
                  </button>
                )}
                <button onClick={() => setShowPromptWizard(true)}
                  className="px-2.5 py-1 text-[10px] rounded-lg bg-gradient-to-r from-blue-600/20 to-purple-600/20 text-blue-400 hover:from-blue-600/30 hover:to-purple-600/30 border border-blue-600/30 transition-colors font-medium">
                  {trx('<0/> Gợi ý bằng AI', { 0: <SparklesIcon className="w-3.5 h-3.5 inline" /> })}
                </button>
              </div>
            </div>
            <div className="bg-card rounded-xl p-4">
              <textarea value={systemPrompt} onChange={e => setSystemPrompt(e.target.value)}
                rows={10}
                placeholder={tr('VD: Bạn là trợ lý bán hàng chuyên nghiệp...')}
                className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground placeholder-subtle-foreground focus:outline-none focus:border-blue-500 resize-y min-h-[80px]"/>
            </div>
          </div>

          {/* POS Integration */}
          <div>
            <h2 className="text-sm font-semibold text-foreground/80 mb-2">{trx('<0/> Liên kết POS', { 0: <ShoppingCartIcon className="w-4 h-4 inline" /> })}</h2>
            <div className="bg-card rounded-xl p-4 space-y-3">
              <select value={posIntegrationId} onChange={e => {
                setPosIntegrationId(e.target.value);
                setPosProducts([]);
                setPosPage(1);
                setPosSearchQuery('');
                setSelectedPosIds(new Set());
              }} className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500">
                <option value="">{tr('- Bạn chưa liên kết POS -')}</option>
                {posIntegrations.map(p => (
                  <option key={p.id} value={p.id}>{p.name} ({p.type})</option>
                ))}
              </select>

              {posIntegrationId && (
                <div className="space-y-2">
                  {/* Search + Load */}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={posSearchQuery}
                      onChange={e => setPosSearchQuery(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') { setPosPage(1); handleSearchPosProducts(posSearchQuery, 1); } }}
                      placeholder={tr('Tìm theo tên, mã sản phẩm...')}
                      className="flex-1 bg-muted border border-input rounded-lg px-3 py-1.5 text-xs text-foreground placeholder-subtle-foreground focus:outline-none focus:border-blue-500"
                    />
                    <button
                      onClick={() => { setPosPage(1); handleSearchPosProducts(posSearchQuery, 1); }}
                      disabled={posProductsLoading}
                      className="px-3 py-1.5 text-xs bg-muted hover:bg-accent text-foreground rounded-lg transition-colors disabled:opacity-50 flex-shrink-0">
                      {posProductsLoading ? <Spinner size={3} /> : <>{trx('<0/> Tải', { 0: <SearchIcon className="w-3.5 h-3.5 inline" /> })}</>}
                    </button>
                  </div>

                  {/* Product list */}
                  {posProducts.length > 0 && (
                    <>
                      {/* Select all / count */}
                      <div className="flex items-center justify-between">
                        <button
                          onClick={() => {
                            if (selectedPosIds.size === posProducts.length) {
                              setSelectedPosIds(new Set());
                            } else {
                              setSelectedPosIds(new Set(posProducts.map(p => p._id)));
                            }
                          }}
                          className="text-[10px] text-blue-400 hover:text-blue-300 transition-colors">
                          {selectedPosIds.size === posProducts.length ? tr('☑ Bỏ chọn tất cả') : tr('☐ Chọn tất cả trang này')}
                        </button>
                        <span className="text-[10px] text-muted-foreground">
                          {selectedPosIds.size > 0 ? tr('{{count}} đã chọn · ', { count: selectedPosIds.size }) : ''}
                          {posTotal != null ? tr('~{{posTotal}} SP', { posTotal }) : tr('{{count}} SP', { count: posProducts.length })}
                        </span>
                      </div>

                      {/* Product rows */}
                      <div className="space-y-1 max-h-64 overflow-y-auto pr-0.5">
                        {posProducts.map((p) => {
                          const isSelected = selectedPosIds.has(p._id);
                          return (
                            <div
                              key={p._id}
                              onClick={() => setSelectedPosIds(prev => {
                                const next = new Set(prev);
                                if (next.has(p._id)) next.delete(p._id); else next.add(p._id);
                                return next;
                              })}
                              className={`flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer transition-colors border ${
                                isSelected ? 'bg-blue-600/10 border-blue-500/30' : 'bg-muted/30 border-transparent hover:bg-muted/50'
                              }`}
                            >
                              {/* Checkbox */}
                              <div className={`w-3.5 h-3.5 rounded border flex-shrink-0 flex items-center justify-center text-[9px] ${
                                isSelected ? 'bg-blue-600 border-blue-500 text-white' : 'border-border-strong'
                              }`}>
                                {isSelected && '✓'}
                              </div>
                              {/* Image */}
                              <div className="w-8 h-8 rounded bg-accent flex-shrink-0 overflow-hidden border border-border-strong/30 flex items-center justify-center text-xs">
                                {p._image
                                  ? <img src={p._image} alt="" className="w-full h-full object-cover"
                                      onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }}/>
                                  : '📦'}
                              </div>
                              {/* Info */}
                              <div className="flex-1 min-w-0">
                                <p className="text-xs text-foreground truncate">{p._name || '-'}</p>
                                <p className="text-[10px] text-muted-foreground truncate">{p._code}</p>
                              </div>
                              <span className="text-[11px] text-green-400 flex-shrink-0 font-medium">
                                {p._price ? tr('{{v1}}đ', { v1: (p._price.toLocaleString(appLocale())) }) : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      {/* Pagination */}
                      {(posPage > 1 || posHasNext) && (
                        <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                          <button
                            onClick={() => { const p = Math.max(1, posPage - 1); setPosPage(p); handleSearchPosProducts(posSearchQuery, p); }}
                            disabled={posPage <= 1 || posProductsLoading}
                            className="px-2.5 py-1 rounded bg-muted border border-input disabled:opacity-40 hover:border-blue-500/40">
                            {tr('← Trang trước')}
                          </button>
                          <span>{trx('Trang {{posPage}}', { posPage })}</span>
                          <button
                            onClick={() => { const p = posPage + 1; setPosPage(p); handleSearchPosProducts(posSearchQuery, p); }}
                            disabled={!posHasNext || posProductsLoading}
                            className="px-2.5 py-1 rounded bg-muted border border-input disabled:opacity-40 hover:border-blue-500/40">
                            {tr('Trang sau →')}
                          </button>
                        </div>
                      )}

                      {/* Pin to AI */}
                      <button
                        onClick={() => {
                          const toAdd = selectedPosIds.size > 0
                            ? posProducts.filter(p => selectedPosIds.has(p._id))
                            : posProducts;
                          handlePinProducts(toAdd);
                        }}
                        className="w-full py-2 text-xs bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 rounded-lg transition-colors border border-blue-600/30 font-medium">{trx('<0/> Ghim', { 0: <PinIcon className="w-4 h-4 inline" /> })} {selectedPosIds.size > 0 ? tr('{{count}} SP đã chọn', { count: selectedPosIds.size }) : tr('{{count}} SP trang này', { count: posProducts.length })} {tr('cho AI')}
                      </button>
                    </>
                  )}

                  {/* ── Pinned products ── */}
                  {pinnedProducts.length > 0 && (
                    <div className="bg-card rounded-xl border border-green-700/30 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold text-green-400">{trx('<0/> Sản phẩm đã ghim cho AI ({{count}})', { 0: <PinIcon className="w-4 h-4 inline" />, count: pinnedProducts.length })}</p>
                        <button onClick={handleUnpinAll} className="text-[10px] text-red-400/70 hover:text-red-400 transition-colors">{tr('Xóa tất cả')}</button>
                      </div>
                      <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                        {pinnedProducts.map((p: any) => (
                          <div key={p.id} className="flex items-center gap-2 bg-card rounded-lg px-2 py-1.5 group">
                            <div className="w-7 h-7 rounded bg-muted flex-shrink-0 overflow-hidden border border-input/30 flex items-center justify-center text-[10px]">
                              {p.image
                                ? <img src={p.image} alt="" className="w-full h-full object-cover" onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                                : '📦'}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-[11px] text-foreground truncate">{p.name || '-'}</p>
                              <p className="text-[10px] text-muted-foreground">{p.code}</p>
                            </div>
                            <span className="text-[10px] text-green-400 flex-shrink-0">{p.price ? tr('{{v1}}đ', { v1: (Number(p.price).toLocaleString(appLocale())) }) : ''}</span>
                            <button onClick={() => handleUnpinProduct(p.id)}
                              className="text-muted-foreground hover:text-red-400 transition-colors flex-shrink-0 text-xs opacity-0 group-hover:opacity-100">✕</button>
                          </div>
                        ))}
                      </div>
                      <p className="text-[10px] text-muted-foreground">{trx('<0/> AI sẽ dùng danh sách này khi tư vấn. Nhớ bấm <1>Lưu</1> để áp dụng.', { 0: <SunIcon className="w-4 h-4 inline" />, 1: <strong className="text-muted-foreground" /> })}</p>
                    </div>
                  )}

                  <p className="text-[10px] text-muted-foreground">
                    {tr('Tìm & ghim sản phẩm để AI biết thông tin khi tư vấn. Bấm ✕ để hủy sản phẩm đã ghim.')}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Knowledge base files */}
          <div>
            <h2 className="text-sm font-semibold text-foreground/80 mb-2">{tr('📚 File kiến thức')}</h2>
            <div className="bg-card rounded-xl p-4 space-y-2">
              <p className="text-[10px] text-muted-foreground leading-relaxed">
                {trx('ℹ️ File được <0>trích xuất nội dung text</0> và lưu tại máy. Khi AI trả lời, nội dung text sẽ được nạp vào system prompt - <1>không gửi file gốc lên AI</1>. Hỗ trợ: TXT, MD, CSV, JSON, HTML, XML, YAML, LOG (tối đa ~100KB text/file).', { 0: <strong className="text-muted-foreground" />, 1: <strong className="text-muted-foreground" /> })}
              </p>
              {files.length > 0 && (
                <div className="space-y-1.5">
                  {files.map(f => (
                    <div key={f.id} className="flex items-center gap-2 bg-muted/50 rounded-lg px-3 py-2">
                      <span className="text-sm"><FileTextIcon className="w-4 h-4" /></span>
                      <span className="text-xs text-foreground flex-1 truncate">{f.fileName}</span>
                      <span className="text-[10px] text-muted-foreground flex-shrink-0">{formatFileSize(f.fileSize)}</span>
                      {f.contentText ? (
                        <span className="text-green-500 flex-shrink-0"><CheckIcon className="w-3.5 h-3.5" /></span>
                      ) : (
                        <span className="text-yellow-500 flex-shrink-0"><AlertIcon className="w-3.5 h-3.5" /></span>
                      )}
                      <button onClick={() => handleRemoveFile(f.id)}
                        className="text-muted-foreground hover:text-red-400 transition-colors flex-shrink-0 text-xs">✕</button>
                    </div>
                  ))}
                </div>
              )}
              <button onClick={handleUploadFile} disabled={uploadingFile || !savedId}
                className="w-full py-2 border-2 border-dashed border-input hover:border-blue-500 rounded-lg text-xs text-muted-foreground hover:text-blue-400 transition-colors disabled:opacity-50">
                {uploadingFile ? <>{trx('<0/> Đang tải...', { 0: <Spinner size={3} /> })}</> : savedId ? <>{trx('<0/> Chọn file để tải lên', { 0: <PaperclipIcon className="w-3.5 h-3.5 inline" /> })}</> : tr('Lưu trợ lý trước')}
              </button>
            </div>
          </div>

          {/* Advanced settings */}
          <div>
            <h2 className="text-sm font-semibold text-foreground/80 mb-2">{trx('<0/> Cài đặt nâng cao', { 0: <SettingsIcon className="w-4 h-4 inline" /> })}</h2>
            <div className="bg-card rounded-xl p-4 space-y-4">
              {/* Temperature */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-muted-foreground">{tr('Temperature')}</label>
                  <span className="text-xs text-foreground font-mono">{temperature.toFixed(1)}</span>
                </div>
                <input type="range" min="0" max="2" step="0.1" value={temperature}
                  onChange={e => setTemperature(parseFloat(e.target.value))}
                  className="w-full accent-blue-500"/>
                <div className="flex justify-between text-[10px] text-muted-foreground">
                  <span>{tr('Chính xác (0)')}</span><span>{tr('Sáng tạo (2)')}</span>
                </div>
              </div>

              {/* Max tokens */}
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{tr('Max tokens')}</label>
                <input type="number" min={50} max={8000} step={50} value={maxTokens}
                  onChange={e => setMaxTokens(Math.max(50, parseInt(e.target.value) || 1000))}
                  className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500"/>
              </div>

              {/* Context message count */}
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{tr('Số tin nhắn lịch sử (ngữ cảnh)')}</label>
                <input type="number" min={1} max={100} step={1} value={contextMessageCount}
                  onChange={e => setContextMessageCount(Math.max(1, Math.min(100, parseInt(e.target.value) || 30)))}
                  className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-blue-500"/>
                <p className="text-[10px] text-muted-foreground mt-1">
                  {tr('Số tin nhắn gần nhất được nạp làm ngữ cảnh cho AI khi gợi ý và trả lời. Mặc định 30.')}
                </p>
              </div>

              {/* Base URL override (not for an app provider: there the base URL is its reference, set by choosing the provider) */}
              {!isPluginPlatform && (
              <div>
                <label className="block text-xs text-muted-foreground mb-1">{tr('Base URL (tuỳ chọn)')}</label>
                <input type="text" value={baseUrl} onChange={e => setBaseUrl(e.target.value)}
                  placeholder={platform === '9router' ? 'http://localhost:20128' : platform === 'openrouter' ? 'https://openrouter.ai/api' : 'https://api.custom-proxy.com'}
                  className="w-full bg-muted border border-input rounded-lg px-3 py-2 text-sm text-foreground placeholder-subtle-foreground focus:outline-none focus:border-blue-500"/>
                <p className="text-[10px] text-muted-foreground mt-1">
                  {tr('Ghi đè endpoint API. Để trống để dùng URL mặc định. Hữu ích khi dùng proxy như 9Router, OpenRouter, hoặc các API gateway khác.')}
                </p>
              </div>
              )}

              {/* Default toggle */}
              <label className="flex items-center gap-3 cursor-pointer py-1">
                <div className={`relative w-10 h-5 rounded-full transition-colors ${isDefault ? 'bg-blue-600' : 'bg-accent'}`}
                  onClick={() => setIsDefault(!isDefault)}>
                  <div className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${isDefault ? 'translate-x-5' : ''}`}/>
                </div>
                <div>
                  <span className="text-sm text-foreground">{tr('Đặt làm trợ lý mặc định')}</span>
                  <p className="text-[10px] text-muted-foreground">{tr('Dùng khi tài khoản chưa được gán trợ lý riêng')}</p>
                </div>
              </label>
            </div>
          </div>

          {/* Test result */}
          {testResult && (
            <div className={`p-3 rounded-lg text-sm ${testResult.success
              ? 'bg-green-900/30 border border-green-700 text-green-300'
              : 'bg-red-900/30 border border-red-700 text-red-300'}`}>
              {testResult.message}
            </div>
          )}
        </div>

        {/* ─── RIGHT: Chat Preview (collapsible) ───────────────────── */}
        {showChatPanel && (
        <div className="w-[320px] flex-shrink-0 border-l border-border flex flex-col bg-card">
          {/* Chat header */}
          <div className="px-4 py-3 border-b border-border flex-shrink-0">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">{trx('<0/> Chat thử', { 0: <ChatIcon className="w-4 h-4 inline" /> })}</h3>
              {chatMessages.length > 0 && (
                <button onClick={() => setChatMessages([])}
                  className="text-[10px] text-muted-foreground hover:text-foreground/80 transition-colors">{trx('<0/> Xóa', { 0: <TrashIcon className="w-4 h-4 inline" /> })}
                </button>
              )}
            </div>
            <p className="text-[10px] text-muted-foreground mt-0.5">
              {savedId ? tr('Trò chuyện trực tiếp để kiểm tra trợ lý') : tr('Lưu trợ lý trước để chat thử')}
            </p>
          </div>

          {/* Chat messages */}
          <div ref={chatScrollRef} className="flex-1 overflow-y-auto p-3 space-y-3">
            {chatMessages.length === 0 && savedId && (
              <div className="text-center py-10">
                <div className="text-3xl mb-2">{currentPlatform.icon}</div>
                <p className="text-xs text-muted-foreground">{tr('Gửi tin nhắn để test trợ lý AI')}</p>
              </div>
            )}
            {!savedId && (
              <div className="text-center py-10">
                <div className="text-3xl mb-2"><HardDriveIcon className="w-4 h-4" /></div>
                <p className="text-xs text-muted-foreground">{tr('Lưu trợ lý trước để có thể chat thử')}</p>
              </div>
            )}
            {chatMessages.map((msg, i) => (
              <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-xl px-3 py-2 text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-blue-600 text-white'
                    : 'bg-card text-foreground border border-border'
                }`}>
                  {/* Render structured segments (text + images) or plain text */}
                  {msg.segments && msg.segments.length > 0 ? (
                    <div className="space-y-2">
                      {msg.segments.map((seg, si) => (
                        seg.type === 'image' && Array.isArray(seg.content) ? (
                          <div key={si} className="flex flex-wrap gap-1.5">
                            {seg.content.map((url: string, ui: number) => (
                              <img key={ui} src={url} alt="" className="max-w-full max-h-40 rounded-lg object-cover border border-input/30"
                                onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                            ))}
                          </div>
                        ) : seg.type === 'text' && seg.content ? (
                          <div key={si} className="whitespace-pre-wrap break-words">{seg.content}</div>
                        ) : null
                      ))}
                    </div>
                  ) : (
                    <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                  )}
                  {msg.role === 'assistant' && !msg.content.startsWith('Error:') && (
                    <div className="mt-1.5 pt-1.5 border-t border-border/50 space-y-1">
                      {/* Token details */}
                      {(msg.totalTokens || 0) > 0 && (
                        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[9px] font-mono">
                          <span className="text-blue-400">{trx('Prompt: {{v1}} tk', { v1: msg.promptTokens?.toLocaleString() })}</span>
                          <span className="text-green-400">{trx('Response: {{v1}} tk', { v1: msg.completionTokens?.toLocaleString() })}</span>
                          <span className="text-muted-foreground">{trx('Tổng: {{v1}} tk', { v1: msg.totalTokens?.toLocaleString() })}</span>
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <button onClick={() => {
                          const textToCopy = msg.segments
                            ? msg.segments.filter(s => s.type === 'text').map(s => s.content).join('\n')
                            : msg.content;
                          navigator.clipboard.writeText(textToCopy);
                        }}
                          className="text-[10px] px-2 py-0.5 rounded bg-muted text-muted-foreground hover:text-foreground transition-colors">{trx('<0/> Copy', { 0: <ClipboardListIcon className="w-4 h-4 inline" /> })}
                        </button>
                        <button onClick={() => setExpandedMsgIdx(expandedMsgIdx === i ? null : i)}
                          className="text-[10px] px-2 py-0.5 rounded bg-muted text-muted-foreground hover:text-foreground transition-colors">
                          {expandedMsgIdx === i ? <>{trx('<0/> Ẩn chi tiết', { 0: <ChevronUpIcon className="w-3 h-3 inline" /> })}</> : <>{trx('<0/> Chi tiết', { 0: <ChevronDownIcon className="w-3 h-3 inline" /> })}</>}
                        </button>
                      </div>
                      {expandedMsgIdx === i && (
                        <div className="mt-1 p-2 rounded bg-card border border-border text-[10px] space-y-1 max-h-40 overflow-y-auto">
                          <p className="text-muted-foreground font-semibold">{tr('Prompt đã gửi:')}</p>
                          <pre className="text-muted-foreground whitespace-pre-wrap break-word text-[9px]">
                            {chatMessages.slice(0, i).map(m => `[${m.role}] ${m.content}`).join('\n')}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {chatLoading && (
              <div className="flex justify-start">
                <div className="bg-card border border-border rounded-xl px-3 py-2">
                  <div className="flex items-center gap-1">
                    <span className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}/>
                    <span className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}/>
                    <span className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}/>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Chat input */}
          {savedId && (
            <div className="px-3 pb-3 pt-1 flex-shrink-0">
              <div className="flex items-end gap-2 bg-card border border-border rounded-xl px-3 py-2">
                <textarea ref={chatInputRef}
                  value={chatInput}
                  onChange={e => setChatInput(e.target.value)}
                  onKeyDown={handleChatKeyDown}
                  placeholder={tr('Nhập tin nhắn thử...')}
                  rows={1}
                  className="flex-1 bg-transparent text-sm text-foreground placeholder-subtle-foreground resize-none outline-none max-h-20 overflow-y-auto"
                  style={{ minHeight: '1.5rem' }}
                />
                <button onClick={handleChatSend} disabled={chatLoading || !chatInput.trim()}
                  className="w-7 h-7 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 flex items-center justify-center text-white transition-colors flex-shrink-0">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>
                  </svg>
                </button>
              </div>
            </div>
          )}
        </div>
        )}

        {/* ─── RIGHT: Usage Report Panel ───────────────────────────── */}
        {showReport && savedId && (
        <div className="w-[420px] flex-shrink-0 border-l border-border flex flex-col bg-card">
          <div className="px-4 py-3 border-b border-border flex-shrink-0">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">{trx('<0/> Báo cáo sử dụng', { 0: <ChartIcon className="w-4 h-4 inline" /> })}</h3>
              <button onClick={() => loadReport()} className="text-[10px] text-muted-foreground hover:text-foreground/80 transition-colors">{trx('<0/> Tải lại', { 0: <RefreshIcon className="w-4 h-4 inline" /> })}
              </button>
            </div>
            <p className="text-[10px] text-muted-foreground mt-0.5">{tr('Token sử dụng theo ngày (30 ngày gần nhất)')}</p>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {reportLoading ? (
              <div className="flex items-center justify-center h-20">
                <Spinner size={5} className="text-purple-400" />
              </div>
            ) : (
              <>
                {/* Summary */}
                {usageStats.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    <div className="bg-card rounded-lg p-2.5 text-center">
                      <p className="text-lg font-bold text-foreground">{usageStats.reduce((s, r) => s + r.request_count, 0).toLocaleString()}</p>
                      <p className="text-[10px] text-muted-foreground">{tr('Tổng requests')}</p>
                    </div>
                    <div className="bg-card rounded-lg p-2.5 text-center">
                      <p className="text-lg font-bold text-blue-400">{usageStats.reduce((s, r) => s + r.total_prompt_tokens, 0).toLocaleString()}</p>
                      <p className="text-[10px] text-muted-foreground">{tr('Prompt tokens')}</p>
                    </div>
                    <div className="bg-card rounded-lg p-2.5 text-center">
                      <p className="text-lg font-bold text-green-400">{usageStats.reduce((s, r) => s + r.total_completion_tokens, 0).toLocaleString()}</p>
                      <p className="text-[10px] text-muted-foreground">{tr('Response tokens')}</p>
                    </div>
                  </div>
                )}

                {/* Daily breakdown */}
                <div>
                  <h4 className="text-xs font-semibold text-muted-foreground mb-2">{tr('Theo ngày')}</h4>
                  {usageStats.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-4">{tr('Chưa có dữ liệu sử dụng')}</p>
                  ) : (
                    <div className="space-y-1">
                      {usageStats.map((s, i) => (
                        <div key={i} className="flex items-center gap-2 bg-card rounded-lg px-3 py-2">
                          <span className="text-[11px] text-muted-foreground font-mono w-20 flex-shrink-0">{s.day}</span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 text-[10px]">
                              <span className="text-foreground font-medium">{trx('{{request_count}} req', { request_count: s.request_count })}</span>
                              <span className="text-blue-400">{trx('{{v1}} in', { v1: s.total_prompt_tokens.toLocaleString() })}</span>
                              <span className="text-green-400">{trx('{{v1}} out', { v1: s.total_completion_tokens.toLocaleString() })}</span>
                              <span className="text-muted-foreground">{trx('= {{v1}} tk', { v1: s.total_tokens.toLocaleString() })}</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Recent logs */}
                <div>
                  <h4 className="text-xs font-semibold text-muted-foreground mb-2">{tr('Lịch sử gần nhất')}</h4>
                  {usageLogs.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-4">{tr('Chưa có lịch sử')}</p>
                  ) : (
                    <div className="space-y-1.5">
                      {usageLogs.map((log: any, i: number) => (
                        <details key={i} className="bg-card rounded-lg overflow-hidden group">
                          <summary className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-card transition-colors">
                            <span className="text-[10px] text-muted-foreground font-mono flex-shrink-0">
                              {new Date(log.created_at).toLocaleString(appLocale(), { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}
                            </span>
                            <span className="text-[10px] text-muted-foreground flex-1 truncate">{log.model}</span>
                            <span className="text-[10px] text-blue-400 flex-shrink-0">{log.prompt_tokens}→</span>
                            <span className="text-[10px] text-green-400 flex-shrink-0">←{log.completion_tokens}</span>
                          </summary>
                          <div className="px-3 pb-2 space-y-1.5">
                            <div>
                              <p className="text-[9px] text-muted-foreground font-semibold">{tr('Prompt:')}</p>
                              <pre className="text-[9px] text-muted-foreground whitespace-pre-wrap break-word bg-card rounded p-1.5 max-h-24 overflow-y-auto">{log.prompt_text?.substring(0, 500)}</pre>
                            </div>
                            <div>
                              <p className="text-[9px] text-muted-foreground font-semibold">{tr('Response:')}</p>
                              <pre className="text-[9px] text-foreground/80 whitespace-pre-wrap break-word bg-card rounded p-1.5 max-h-24 overflow-y-auto">{log.response_text?.substring(0, 500)}</pre>
                            </div>
                          </div>
                        </details>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        )}
      </div>

      {/* Footer */}
      <div className="px-6 py-3 border-t border-border flex-shrink-0 flex items-center gap-3">
        {savedId && (
          <button onClick={handleDelete} disabled={deleting}
            className="px-3 py-2 text-sm rounded-lg text-red-400 hover:bg-red-900/30 border border-red-800/40 transition-colors">
            {deleting ? tr('Đang xóa...') : <>{trx('<0/> Xóa', { 0: <TrashIcon className="w-4 h-4 inline" /> })}</>}
          </button>
        )}
        <div className="flex-1"/>
        {savedId && (
          <button onClick={handleTest} disabled={testing}
            className="px-4 py-2 text-sm rounded-lg bg-muted hover:bg-accent text-foreground transition-colors flex">
            {testing ? <>{trx('<0/> Đang test...', { 0: <Spinner size={3} className="mr-1" /> })}</> : <>{trx('<0/> Test kết nối', { 0: <SearchIcon className="w-4 h-4 inline mr-1" /> })}</>}
          </button>
        )}
        <button onClick={handleSave} disabled={saving}
          className="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium transition-colors">
          {saving ? tr('Đang lưu...') : savedId ? tr('Cập nhật') : tr('Tạo trợ lý')}
        </button>
      </div>

      {/* Prompt Wizard Modal */}
      <PromptWizardModal
        open={showPromptWizard}
        onClose={() => setShowPromptWizard(false)}
        onApply={(prompt) => setSystemPrompt(prompt)}
        assistantId={savedId}
        currentPrompt={systemPrompt}
      />
    </div>
  );
}
