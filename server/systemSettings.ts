import fs from 'fs';
import path from 'path';

export type AiProviderType = 'gemini' | 'deepseek' | 'local_llm' | 'openai_compatible';

export interface StoredSystemSettings {
  aiProvider: AiProviderType;
  geminiModel: string;
  geminiEmbeddingModel: string;
  geminiApiKey?: string;

  deepseekBaseUrl: string;
  deepseekModel: string;
  deepseekApiKey?: string;

  localLlmBaseUrl: string;
  localLlmModel: string;
  localLlmApiKey?: string;

  openaiBaseUrl: string;
  openaiModel: string;
  openaiApiKey?: string;

  multimodalFallbackToGemini: boolean;

  telegramBotToken?: string;
  telegramReminderBotToken?: string;
  telegramProjectBotToken?: string;
  telegramAgentBotToken?: string;
  telegramWebhookSecret?: string;
  appUrl?: string;

  updatedAt: number;
}

export interface MaskedSecretField {
  configured: boolean;
  masked: string;
}

export interface PublicSystemSettingsResponse {
  aiProvider: AiProviderType;
  activeModelSummary: string;
  geminiModel: string;
  geminiEmbeddingModel: string;
  geminiApiKeyStatus: MaskedSecretField;

  deepseekBaseUrl: string;
  deepseekModel: string;
  deepseekApiKeyStatus: MaskedSecretField;

  localLlmBaseUrl: string;
  localLlmModel: string;
  localLlmApiKeyStatus: MaskedSecretField;

  openaiBaseUrl: string;
  openaiModel: string;
  openaiApiKeyStatus: MaskedSecretField;

  multimodalFallbackToGemini: boolean;

  telegramBots: {
    bot1Knowledge: MaskedSecretField;
    bot2Reminder: MaskedSecretField;
    bot3Project: MaskedSecretField;
    bot4Agent: MaskedSecretField;
    webhookSecret: MaskedSecretField;
  };
  appUrl: string;
  isAiStudioPreview: boolean;
  updatedAt: number;
}

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}
const settingsFilePath = path.join(dataDir, 'system_config.json');
const envFilePath = path.resolve(process.cwd(), '.env');

const isAiStudioPreview = (process.env.APP_URL || '').includes('.run.app');

function maskSecret(raw: string | undefined): MaskedSecretField {
  const clean = (raw || '').trim();
  if (!clean || clean === 'MY_GEMINI_API_KEY') {
    return { configured: false, masked: '' };
  }
  if (clean.length <= 10) {
    return { configured: true, masked: '••••••••' };
  }
  return {
    configured: true,
    masked: `${clean.slice(0, 6)}••••••••${clean.slice(-4)}`,
  };
}

function resolveDefaultGeminiModel(rawModel: string | undefined): string {
  const m = (rawModel || '').trim();
  const fallback = isAiStudioPreview ? 'gemini-3.1-flash-lite' : 'gemini-3.8-flash';
  if (!m || m === 'gemini-2.5-flash') {
    return fallback;
  }
  return m;
}

const envAiProvider = (process.env.AI_PROVIDER || '').trim() as AiProviderType;

let currentSettings: StoredSystemSettings = {
  aiProvider: ['gemini', 'deepseek', 'local_llm', 'openai_compatible'].includes(envAiProvider)
    ? envAiProvider
    : 'gemini',
  geminiModel: resolveDefaultGeminiModel(process.env.GEMINI_MODEL),
  geminiEmbeddingModel:
    process.env.GEMINI_EMBEDDING_MODEL ||
    (isAiStudioPreview ? 'gemini-embedding-2' : 'gemini-embedding-001'),
  geminiApiKey: process.env.GEMINI_API_KEY || '',

  deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
  deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  deepseekApiKey: process.env.DEEPSEEK_API_KEY || '',

  localLlmBaseUrl: process.env.LOCAL_LLM_BASE_URL || 'http://127.0.0.1:11434/v1',
  localLlmModel: process.env.LOCAL_LLM_MODEL || 'qwen2.5:14b',
  localLlmApiKey: process.env.LOCAL_LLM_API_KEY || 'ollama',

  openaiBaseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  openaiApiKey: process.env.OPENAI_API_KEY || '',

  multimodalFallbackToGemini: true,

  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramReminderBotToken: process.env.TELEGRAM_REMINDER_BOT_TOKEN || '',
  telegramProjectBotToken: process.env.TELEGRAM_PROJECT_BOT_TOKEN || '',
  telegramAgentBotToken: process.env.TELEGRAM_AGENT_BOT_TOKEN || '',
  telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || '',
  appUrl: process.env.APP_URL || 'http://localhost:3000',

  updatedAt: Date.now(),
};

function applySettingsToProcessEnv(s: StoredSystemSettings): void {
  if (s.aiProvider) process.env.AI_PROVIDER = s.aiProvider;
  if (s.geminiModel) process.env.GEMINI_MODEL = s.geminiModel;
  if (s.geminiEmbeddingModel) process.env.GEMINI_EMBEDDING_MODEL = s.geminiEmbeddingModel;
  if (s.geminiApiKey !== undefined) {
    const cleanKey = s.geminiApiKey.trim();
    if (cleanKey) {
      process.env.GEMINI_API_KEY = cleanKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
  }
  if (s.deepseekBaseUrl !== undefined) {
    process.env.DEEPSEEK_BASE_URL = s.deepseekBaseUrl.trim();
  }
  if (s.deepseekModel !== undefined) {
    process.env.DEEPSEEK_MODEL = s.deepseekModel.trim();
  }
  if (s.deepseekApiKey !== undefined) {
    const cleanKey = s.deepseekApiKey.trim();
    if (cleanKey) {
      process.env.DEEPSEEK_API_KEY = cleanKey;
    } else {
      delete process.env.DEEPSEEK_API_KEY;
    }
  }
  if (s.localLlmBaseUrl !== undefined) {
    process.env.LOCAL_LLM_BASE_URL = s.localLlmBaseUrl.trim();
  }
  if (s.localLlmModel !== undefined) {
    process.env.LOCAL_LLM_MODEL = s.localLlmModel.trim();
  }
  if (s.localLlmApiKey !== undefined) {
    const cleanKey = s.localLlmApiKey.trim();
    if (cleanKey) {
      process.env.LOCAL_LLM_API_KEY = cleanKey;
    } else {
      delete process.env.LOCAL_LLM_API_KEY;
    }
  }
  if (s.openaiBaseUrl !== undefined) {
    process.env.OPENAI_BASE_URL = s.openaiBaseUrl.trim();
  }
  if (s.openaiModel !== undefined) {
    process.env.OPENAI_MODEL = s.openaiModel.trim();
  }
  if (s.openaiApiKey !== undefined) {
    const cleanKey = s.openaiApiKey.trim();
    if (cleanKey) {
      process.env.OPENAI_API_KEY = cleanKey;
    } else {
      delete process.env.OPENAI_API_KEY;
    }
  }
  if (s.telegramBotToken !== undefined) {
    process.env.TELEGRAM_BOT_TOKEN = s.telegramBotToken.trim();
  }
  if (s.telegramReminderBotToken !== undefined) {
    process.env.TELEGRAM_REMINDER_BOT_TOKEN = s.telegramReminderBotToken.trim();
  }
  if (s.telegramProjectBotToken !== undefined) {
    process.env.TELEGRAM_PROJECT_BOT_TOKEN = s.telegramProjectBotToken.trim();
  }
  if (s.telegramAgentBotToken !== undefined) {
    process.env.TELEGRAM_AGENT_BOT_TOKEN = s.telegramAgentBotToken.trim();
  }
  if (s.telegramWebhookSecret !== undefined) {
    process.env.TELEGRAM_WEBHOOK_SECRET = s.telegramWebhookSecret.trim();
  }
  if (!isAiStudioPreview && s.appUrl && s.appUrl.trim()) {
    process.env.APP_URL = s.appUrl.trim();
  }
}

export function loadSystemSettingsFromDisk(): StoredSystemSettings {
  try {
    if (fs.existsSync(settingsFilePath)) {
      const raw = fs.readFileSync(settingsFilePath, 'utf-8');
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as Partial<StoredSystemSettings>;
        currentSettings = {
          ...currentSettings,
          ...parsed,
          geminiModel: resolveDefaultGeminiModel(
            parsed.geminiModel || process.env.GEMINI_MODEL
          ),
          // Keep process.env fallback only when saved field is undefined or legacy empty with no env clear
          geminiApiKey:
            parsed.geminiApiKey !== undefined
              ? parsed.geminiApiKey
              : process.env.GEMINI_API_KEY || '',
          telegramBotToken:
            parsed.telegramBotToken !== undefined
              ? parsed.telegramBotToken
              : process.env.TELEGRAM_BOT_TOKEN || '',
          telegramReminderBotToken:
            parsed.telegramReminderBotToken !== undefined
              ? parsed.telegramReminderBotToken
              : process.env.TELEGRAM_REMINDER_BOT_TOKEN || '',
          telegramProjectBotToken:
            parsed.telegramProjectBotToken !== undefined
              ? parsed.telegramProjectBotToken
              : process.env.TELEGRAM_PROJECT_BOT_TOKEN || '',
          telegramAgentBotToken:
            parsed.telegramAgentBotToken !== undefined
              ? parsed.telegramAgentBotToken
              : process.env.TELEGRAM_AGENT_BOT_TOKEN || '',
        };
      }
    }
    applySettingsToProcessEnv(currentSettings);
  } catch (err) {
    console.warn('Could not load system_config.json:', err);
  }
  return currentSettings;
}

// Initialize immediately on import
loadSystemSettingsFromDisk();

function syncLocalDotEnvFile(updates: Record<string, string>): void {
  if (isAiStudioPreview) return; // Do not touch .env in cloud preview container
  try {
    let content = fs.existsSync(envFilePath) ? fs.readFileSync(envFilePath, 'utf-8') : '';
    for (const [key, val] of Object.entries(updates)) {
      const sanitized = String(val).replace(/[\r\n]+/g, ' ').trim();
      const needsQuotes = /[\s#"\\'$]/.test(sanitized);
      const escapedVal = needsQuotes
        ? `"${sanitized.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
        : sanitized;
      const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const lineRegex = new RegExp(`^\\s*${escapedKey}\\s*=.*$`, 'm');
      if (lineRegex.test(content)) {
        content = content.replace(lineRegex, `${key}=${escapedVal}`);
      } else {
        content = `${content.trimEnd()}\n${key}=${escapedVal}\n`;
      }
    }
    fs.writeFileSync(envFilePath, content, 'utf-8');
  } catch (err) {
    console.warn('Could not sync local .env file:', err);
  }
}

export function getStoredSystemSettings(): StoredSystemSettings {
  return currentSettings;
}

export function getActiveModelDisplaySummary(): string {
  const s = currentSettings;
  if (s.aiProvider === 'deepseek') {
    return `DeepSeek (${s.deepseekModel || 'deepseek-chat'})`;
  }
  if (s.aiProvider === 'local_llm') {
    return `Local LLM (${s.localLlmModel || 'local'}) @ ${s.localLlmBaseUrl}`;
  }
  if (s.aiProvider === 'openai_compatible') {
    return `OpenAI Compatible (${s.openaiModel || 'gpt-4o-mini'})`;
  }
  return `Google Gemini (${s.geminiModel || 'gemini-3.8-flash'})`;
}

export function getPublicSystemSettings(): PublicSystemSettingsResponse {
  const s = currentSettings;
  return {
    aiProvider: s.aiProvider || 'gemini',
    activeModelSummary: getActiveModelDisplaySummary(),
    geminiModel: s.geminiModel,
    geminiEmbeddingModel: s.geminiEmbeddingModel,
    geminiApiKeyStatus: maskSecret(s.geminiApiKey || process.env.GEMINI_API_KEY),

    deepseekBaseUrl: s.deepseekBaseUrl,
    deepseekModel: s.deepseekModel,
    deepseekApiKeyStatus: maskSecret(s.deepseekApiKey),

    localLlmBaseUrl: s.localLlmBaseUrl,
    localLlmModel: s.localLlmModel,
    localLlmApiKeyStatus: maskSecret(s.localLlmApiKey),

    openaiBaseUrl: s.openaiBaseUrl,
    openaiModel: s.openaiModel,
    openaiApiKeyStatus: maskSecret(s.openaiApiKey),

    multimodalFallbackToGemini: s.multimodalFallbackToGemini ?? true,

    telegramBots: {
      bot1Knowledge: maskSecret(s.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN),
      bot2Reminder: maskSecret(
        s.telegramReminderBotToken || process.env.TELEGRAM_REMINDER_BOT_TOKEN
      ),
      bot3Project: maskSecret(
        s.telegramProjectBotToken || process.env.TELEGRAM_PROJECT_BOT_TOKEN
      ),
      bot4Agent: maskSecret(s.telegramAgentBotToken || process.env.TELEGRAM_AGENT_BOT_TOKEN),
      webhookSecret: maskSecret(
        s.telegramWebhookSecret || process.env.TELEGRAM_WEBHOOK_SECRET
      ),
    },
    appUrl: s.appUrl || process.env.APP_URL || 'http://localhost:3000',
    isAiStudioPreview,
    updatedAt: s.updatedAt,
  };
}

export interface UpdateSystemSettingsInput {
  aiProvider?: AiProviderType;
  geminiModel?: string;
  geminiEmbeddingModel?: string;
  geminiApiKey?: string;

  deepseekBaseUrl?: string;
  deepseekModel?: string;
  deepseekApiKey?: string;

  localLlmBaseUrl?: string;
  localLlmModel?: string;
  localLlmApiKey?: string;

  openaiBaseUrl?: string;
  openaiModel?: string;
  openaiApiKey?: string;

  multimodalFallbackToGemini?: boolean;

  telegramBotToken?: string;
  telegramReminderBotToken?: string;
  telegramProjectBotToken?: string;
  telegramAgentBotToken?: string;
  telegramWebhookSecret?: string;
  appUrl?: string;
}

export function updateSystemSettings(input: UpdateSystemSettingsInput): {
  settings: PublicSystemSettingsResponse;
  telegramTokensChanged: boolean;
} {
  const next: StoredSystemSettings = { ...currentSettings, updatedAt: Date.now() };
  const dotEnvUpdates: Record<string, string> = {};
  let telegramTokensChanged = false;

  if (
    input.aiProvider &&
    ['gemini', 'deepseek', 'local_llm', 'openai_compatible'].includes(input.aiProvider)
  ) {
    next.aiProvider = input.aiProvider;
    dotEnvUpdates.AI_PROVIDER = input.aiProvider;
  }

  if (typeof input.geminiModel === 'string' && input.geminiModel.trim()) {
    next.geminiModel = input.geminiModel.trim();
    dotEnvUpdates.GEMINI_MODEL = next.geminiModel;
  }

  if (typeof input.geminiEmbeddingModel === 'string' && input.geminiEmbeddingModel.trim()) {
    next.geminiEmbeddingModel = input.geminiEmbeddingModel.trim();
    dotEnvUpdates.GEMINI_EMBEDDING_MODEL = next.geminiEmbeddingModel;
  }

  const handleApiKeyField = (
    rawVal: string | undefined,
    currentVal: string | undefined,
    envKey: string
  ): string | undefined => {
    if (rawVal === undefined) return currentVal;
    const trimmed = rawVal.trim();
    if (trimmed === '__CLEAR__') {
      dotEnvUpdates[envKey] = '';
      return '';
    }
    if (trimmed) {
      dotEnvUpdates[envKey] = trimmed;
      return trimmed;
    }
    return currentVal;
  };

  next.geminiApiKey = handleApiKeyField(
    input.geminiApiKey,
    next.geminiApiKey,
    'GEMINI_API_KEY'
  );

  if (typeof input.deepseekBaseUrl === 'string' && input.deepseekBaseUrl.trim()) {
    next.deepseekBaseUrl = input.deepseekBaseUrl.trim().replace(/\/+$/, '');
    dotEnvUpdates.DEEPSEEK_BASE_URL = next.deepseekBaseUrl;
  }
  if (typeof input.deepseekModel === 'string' && input.deepseekModel.trim()) {
    next.deepseekModel = input.deepseekModel.trim();
    dotEnvUpdates.DEEPSEEK_MODEL = next.deepseekModel;
  }
  next.deepseekApiKey = handleApiKeyField(
    input.deepseekApiKey,
    next.deepseekApiKey,
    'DEEPSEEK_API_KEY'
  );

  if (typeof input.localLlmBaseUrl === 'string' && input.localLlmBaseUrl.trim()) {
    next.localLlmBaseUrl = input.localLlmBaseUrl.trim().replace(/\/+$/, '');
    dotEnvUpdates.LOCAL_LLM_BASE_URL = next.localLlmBaseUrl;
  }
  if (typeof input.localLlmModel === 'string' && input.localLlmModel.trim()) {
    next.localLlmModel = input.localLlmModel.trim();
    dotEnvUpdates.LOCAL_LLM_MODEL = next.localLlmModel;
  }
  next.localLlmApiKey = handleApiKeyField(
    input.localLlmApiKey,
    next.localLlmApiKey,
    'LOCAL_LLM_API_KEY'
  );

  if (typeof input.openaiBaseUrl === 'string' && input.openaiBaseUrl.trim()) {
    next.openaiBaseUrl = input.openaiBaseUrl.trim().replace(/\/+$/, '');
    dotEnvUpdates.OPENAI_BASE_URL = next.openaiBaseUrl;
  }
  if (typeof input.openaiModel === 'string' && input.openaiModel.trim()) {
    next.openaiModel = input.openaiModel.trim();
    dotEnvUpdates.OPENAI_MODEL = next.openaiModel;
  }
  next.openaiApiKey = handleApiKeyField(
    input.openaiApiKey,
    next.openaiApiKey,
    'OPENAI_API_KEY'
  );

  if (typeof input.multimodalFallbackToGemini === 'boolean') {
    next.multimodalFallbackToGemini = input.multimodalFallbackToGemini;
  }

  // Telegram Bot Tokens (allow clearing with "__CLEAR__" or setting a new token)
  const handleTokenField = (
    rawVal: string | undefined,
    currentVal: string | undefined,
    envKey: string
  ): string | undefined => {
    if (rawVal === undefined) return currentVal;
    const trimmed = rawVal.trim();
    if (trimmed === '__CLEAR__') {
      telegramTokensChanged = true;
      dotEnvUpdates[envKey] = '';
      return '';
    }
    if (trimmed && trimmed !== currentVal) {
      telegramTokensChanged = true;
      dotEnvUpdates[envKey] = trimmed;
      return trimmed;
    }
    return currentVal;
  };

  next.telegramBotToken = handleTokenField(
    input.telegramBotToken,
    next.telegramBotToken,
    'TELEGRAM_BOT_TOKEN'
  );
  next.telegramReminderBotToken = handleTokenField(
    input.telegramReminderBotToken,
    next.telegramReminderBotToken,
    'TELEGRAM_REMINDER_BOT_TOKEN'
  );
  next.telegramProjectBotToken = handleTokenField(
    input.telegramProjectBotToken,
    next.telegramProjectBotToken,
    'TELEGRAM_PROJECT_BOT_TOKEN'
  );
  next.telegramAgentBotToken = handleTokenField(
    input.telegramAgentBotToken,
    next.telegramAgentBotToken,
    'TELEGRAM_AGENT_BOT_TOKEN'
  );
  next.telegramWebhookSecret = handleTokenField(
    input.telegramWebhookSecret,
    next.telegramWebhookSecret,
    'TELEGRAM_WEBHOOK_SECRET'
  );

  if (typeof input.appUrl === 'string' && input.appUrl.trim()) {
    next.appUrl = input.appUrl.trim();
    dotEnvUpdates.APP_URL = next.appUrl;
  }

  currentSettings = next;
  applySettingsToProcessEnv(currentSettings);

  try {
    fs.writeFileSync(settingsFilePath, JSON.stringify(currentSettings, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Could not save system_config.json:', err);
  }

  if (Object.keys(dotEnvUpdates).length > 0) {
    syncLocalDotEnvFile(dotEnvUpdates);
  }

  return {
    settings: getPublicSystemSettings(),
    telegramTokensChanged,
  };
}
