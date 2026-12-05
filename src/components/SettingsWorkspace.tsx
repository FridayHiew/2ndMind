import { useEffect, useState } from 'react';
import {
  BellRing,
  Bot,
  CheckCircle2,
  Cpu,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  fetchSettingsApi,
  testAiConnectionApi,
  updateAccountCredentialsApi,
  updateSettingsApi,
} from '../services/api';
import type {
  AiProviderType,
  FullSettingsResponse,
  IndexStats,
  UserProfile,
} from '../types';

interface SettingsWorkspaceProps {
  profile: UserProfile;
  indexStats: IndexStats;
  syncingIndex: boolean;
  onSyncIndex: () => Promise<void>;
  onProfileUpdated: (updated: UserProfile) => void;
  onShowToast: (msg: string) => void;
}

export function SettingsWorkspace({
  profile,
  indexStats,
  syncingIndex,
  onSyncIndex,
  onProfileUpdated,
  onShowToast,
}: SettingsWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [savingAi, setSavingAi] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [savingBots, setSavingBots] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);

  const [activeSection, setActiveSection] = useState<'all' | 'ai' | 'bots' | 'schedule' | 'account'>('all');
  const [showSecrets, setShowSecrets] = useState(false);

  const [data, setData] = useState<FullSettingsResponse | null>(null);

  // AI Provider state (default: gemini)
  const [aiProvider, setAiProvider] = useState<AiProviderType>('gemini');
  const [geminiModel, setGeminiModel] = useState('gemini-3.8-flash');
  const [geminiEmbeddingModel, setGeminiEmbeddingModel] = useState('gemini-embedding-001');
  const [geminiApiKeyInput, setGeminiApiKeyInput] = useState('');

  const [deepseekBaseUrl, setDeepseekBaseUrl] = useState('https://api.deepseek.com/v1');
  const [deepseekModel, setDeepseekModel] = useState('deepseek-chat');
  const [deepseekApiKeyInput, setDeepseekApiKeyInput] = useState('');

  const [localLlmBaseUrl, setLocalLlmBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [localLlmModel, setLocalLlmModel] = useState('qwen2.5:14b');
  const [localLlmApiKeyInput, setLocalLlmApiKeyInput] = useState('');

  const [openaiBaseUrl, setOpenaiBaseUrl] = useState('https://api.openai.com/v1');
  const [openaiModel, setOpenaiModel] = useState('gpt-4o-mini');
  const [openaiApiKeyInput, setOpenaiApiKeyInput] = useState('');

  const [multimodalFallbackToGemini, setMultimodalFallbackToGemini] = useState(true);

  const [aiTestResult, setAiTestResult] = useState<{
    ok: boolean;
    provider?: string;
    model?: string;
    reply?: string;
    latencyMs?: number;
    error?: string;
  } | null>(null);

  // 4-Bot Telegram Tokens state
  const [bot1TokenInput, setBot1TokenInput] = useState('');
  const [bot2TokenInput, setBot2TokenInput] = useState('');
  const [bot3TokenInput, setBot3TokenInput] = useState('');
  const [bot4TokenInput, setBot4TokenInput] = useState('');
  const [appUrlInput, setAppUrlInput] = useState('http://localhost:3000');

  // Per-Bot Schedule & CallMeBot state
  const [reminderDigestEnabled, setReminderDigestEnabled] = useState(true);
  const [todayTimesInput, setTodayTimesInput] = useState('08:00, 12:00');
  const [tomorrowTimeInput, setTomorrowTimeInput] = useState('22:00');
  const [projectDigestEnabled, setProjectDigestEnabled] = useState(true);
  const [projectTimesInput, setProjectTimesInput] = useState('09:00');
  const [callmebotUserInput, setCallmebotUserInput] = useState('');

  // Account state
  const [displayNameInput, setDisplayNameInput] = useState(profile.displayName || '');
  const [newPasswordInput, setNewPasswordInput] = useState('');

  useEffect(() => {
    setDisplayNameInput(profile.displayName || '');
  }, [profile.displayName]);

  const hydrateFromResponse = (res: FullSettingsResponse) => {
    setData(res);
    const s = res.system;
    setAiProvider(s.aiProvider || 'gemini');
    setGeminiModel(s.geminiModel || 'gemini-3.8-flash');
    setGeminiEmbeddingModel(s.geminiEmbeddingModel || 'gemini-embedding-001');
    setDeepseekBaseUrl(s.deepseekBaseUrl || 'https://api.deepseek.com/v1');
    setDeepseekModel(s.deepseekModel || 'deepseek-chat');
    setLocalLlmBaseUrl(s.localLlmBaseUrl || 'http://127.0.0.1:11434/v1');
    setLocalLlmModel(s.localLlmModel || 'qwen2.5:14b');
    setOpenaiBaseUrl(s.openaiBaseUrl || 'https://api.openai.com/v1');
    setOpenaiModel(s.openaiModel || 'gpt-4o-mini');
    setMultimodalFallbackToGemini(s.multimodalFallbackToGemini ?? true);
    setAppUrlInput(s.appUrl || 'http://localhost:3000');

    if (res.reminderSettings) {
      setReminderDigestEnabled(res.reminderSettings.reminderDigestEnabled ?? true);
      setTodayTimesInput((res.reminderSettings.todayDigestTimes || []).join(', '));
      setTomorrowTimeInput(res.reminderSettings.tomorrowDigestTime ?? '22:00');
      setProjectDigestEnabled(res.reminderSettings.projectDigestEnabled ?? true);
      setProjectTimesInput((res.reminderSettings.projectDigestTimes || ['09:00']).join(', '));
      setCallmebotUserInput(res.reminderSettings.callmebotUser || '');
    }
  };

  useEffect(() => {
    setLoading(true);
    void fetchSettingsApi()
      .then((res) => {
        hydrateFromResponse(res);
      })
      .catch((err) => {
        onShowToast(err instanceof Error ? err.message : '加载设置失败');
      })
      .finally(() => {
        setLoading(false);
      });
  }, [onShowToast]);

  const handleSaveAiSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAi(true);
    setAiTestResult(null);
    try {
      const res = await updateSettingsApi({
        aiProvider,
        geminiModel: geminiModel.trim(),
        geminiEmbeddingModel: geminiEmbeddingModel.trim(),
        geminiApiKey: geminiApiKeyInput.trim() || undefined,
        deepseekBaseUrl: deepseekBaseUrl.trim(),
        deepseekModel: deepseekModel.trim(),
        deepseekApiKey: deepseekApiKeyInput.trim() || undefined,
        localLlmBaseUrl: localLlmBaseUrl.trim(),
        localLlmModel: localLlmModel.trim(),
        localLlmApiKey: localLlmApiKeyInput.trim() || undefined,
        openaiBaseUrl: openaiBaseUrl.trim(),
        openaiModel: openaiModel.trim(),
        openaiApiKey: openaiApiKeyInput.trim() || undefined,
        multimodalFallbackToGemini,
      });
      hydrateFromResponse(res);
      setGeminiApiKeyInput('');
      setDeepseekApiKeyInput('');
      setLocalLlmApiKeyInput('');
      setOpenaiApiKeyInput('');
      onShowToast(`AI 引擎设置已保存（当前使用：${res.system.activeModelSummary}）`);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '保存 AI 设置失败');
    } finally {
      setSavingAi(false);
    }
  };

  const handleTestAiConnection = async () => {
    setTestingAi(true);
    setAiTestResult(null);
    try {
      // Save current selections first so the test runs against what the user selected on screen
      const saved = await updateSettingsApi({
        aiProvider,
        geminiModel: geminiModel.trim(),
        geminiEmbeddingModel: geminiEmbeddingModel.trim(),
        geminiApiKey: geminiApiKeyInput.trim() || undefined,
        deepseekBaseUrl: deepseekBaseUrl.trim(),
        deepseekModel: deepseekModel.trim(),
        deepseekApiKey: deepseekApiKeyInput.trim() || undefined,
        localLlmBaseUrl: localLlmBaseUrl.trim(),
        localLlmModel: localLlmModel.trim(),
        localLlmApiKey: localLlmApiKeyInput.trim() || undefined,
        openaiBaseUrl: openaiBaseUrl.trim(),
        openaiModel: openaiModel.trim(),
        openaiApiKey: openaiApiKeyInput.trim() || undefined,
        multimodalFallbackToGemini,
      });
      hydrateFromResponse(saved);
      setGeminiApiKeyInput('');
      setDeepseekApiKeyInput('');
      setLocalLlmApiKeyInput('');
      setOpenaiApiKeyInput('');

      const testRes = await testAiConnectionApi();
      setAiTestResult(testRes);
      onShowToast(`AI 连接测试成功 (${testRes.latencyMs}ms)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接测试失败';
      setAiTestResult({ ok: false, error: msg });
      onShowToast(msg);
    } finally {
      setTestingAi(false);
    }
  };

  const handleSaveTelegramBots = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBots(true);
    try {
      const res = await updateSettingsApi({
        telegramBotToken: bot1TokenInput.trim() || undefined,
        telegramReminderBotToken: bot2TokenInput.trim() || undefined,
        telegramProjectBotToken: bot3TokenInput.trim() || undefined,
        telegramAgentBotToken: bot4TokenInput.trim() || undefined,
        appUrl: appUrlInput.trim() || undefined,
      });
      hydrateFromResponse(res);
      setBot1TokenInput('');
      setBot2TokenInput('');
      setBot3TokenInput('');
      setBot4TokenInput('');
      onShowToast(
        res.telegramReloaded
          ? 'Telegram Bot Tokens 已保存并自动热重载轮询连接！'
          : 'Telegram Bot 设置已保存并同步到服务器配置！'
      );
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '保存 Telegram Bot 设置失败');
    } finally {
      setSavingBots(false);
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizeHHmm = (raw: string): string | null => {
      const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!m) return null;
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    };

    const parseTimeList = (rawInput: string, botLabel: string): string[] | null => {
      const tokens = rawInput
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const list: string[] = [];
      for (const token of tokens) {
        const norm = normalizeHHmm(token);
        if (!norm) {
          onShowToast(`${botLabel}时间格式无效：“${token}”，请使用 24 小时制 HH:mm（例如 08:00, 12:00）。`);
          return null;
        }
        if (!list.includes(norm)) {
          list.push(norm);
        }
      }
      return list;
    };

    const parsedTodayTimes = parseTimeList(todayTimesInput, 'Bot #2 今日汇总');
    if (parsedTodayTimes === null) return;

    const trimmedTomorrow = tomorrowTimeInput.trim();
    let normalizedTomorrow = '';
    if (trimmedTomorrow) {
      const norm = normalizeHHmm(trimmedTomorrow);
      if (!norm) {
        onShowToast(`Bot #2 明日预告时间格式无效：“${trimmedTomorrow}”，请使用 HH:mm（如 22:00）或留空关闭。`);
        return;
      }
      normalizedTomorrow = norm;
    }

    if (reminderDigestEnabled && parsedTodayTimes.length === 0 && !normalizedTomorrow) {
      onShowToast('Bot #2 已开启定时播报，请至少填写一个「今日汇总时间」或「明日预告时间」。');
      return;
    }

    const parsedProjectTimes = parseTimeList(projectTimesInput, 'Bot #3 项目汇总');
    if (parsedProjectTimes === null) return;
    if (projectDigestEnabled && parsedProjectTimes.length === 0) {
      onShowToast('Bot #3 已开启定时播报，请填写至少一个时间（如 09:00），或点击关闭 Bot #3 播报。');
      return;
    }

    setSavingSchedule(true);
    try {
      const res = await updateSettingsApi({
        reminderDigestEnabled,
        todayDigestTimes: parsedTodayTimes,
        tomorrowDigestTime: normalizedTomorrow,
        projectDigestEnabled,
        projectDigestTimes: parsedProjectTimes,
        callmebotUser: callmebotUserInput.trim(),
      });
      hydrateFromResponse(res);
      onShowToast('各 Bot 每日定时播报与语音电话设置已保存！');
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '保存定时播报设置失败');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    try {
      const hasNewPassword = Boolean(newPasswordInput.trim());
      const res = await updateAccountCredentialsApi({
        displayName: displayNameInput.trim() || undefined,
        newPassword: newPasswordInput.trim() || undefined,
      });
      onProfileUpdated(res.user);
      setNewPasswordInput('');
      onShowToast(
        hasNewPassword
          ? '账户名称与新登录密码已更新！'
          : '账户显示名称已更新！'
      );
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '更新账户信息失败');
    } finally {
      setSavingAccount(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="h-full flex items-center justify-center bg-[#FAF8F5]">
        <div className="flex items-center gap-2.5 text-sm text-[#5E5B56]">
          <Loader2 className="w-4 h-4 animate-spin text-[#1B4332]" />
          <span>正在加载系统配置与 AI 引擎状态…</span>
        </div>
      </div>
    );
  }

  const sys = data?.system;
  const botInfo = data?.botInfo;

  return (
    <div className="h-full overflow-y-auto bg-[#FAF8F5] px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6 pb-12">
        {/* Page Header + Category Quick-Filter Tabs */}
        <div className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h1 className="font-editorial text-2xl font-semibold text-[#1A1918]">
                系统与 AI 引擎设置 (System & AI Settings)
              </h1>
              <p className="text-sm text-[#5E5B56] mt-1">
                统一管理 AI 模型引擎（默认 Gemini，支持无缝切换 DeepSeek / 本地 Ollama 大模型）、4 个 Telegram Bot Token、定时提醒与账户安全。本地服务器保存后会自动同步到 <code className="font-mono text-xs bg-[#F2F0EB] px-1.5 py-0.5 rounded">.env</code> 与 <code className="font-mono text-xs bg-[#F2F0EB] px-1.5 py-0.5 rounded">data/system_config.json</code>。
              </p>
            </div>
            <div className="shrink-0 bg-[#F2F9F5] border border-[#B7E4C7] rounded-lg px-3.5 py-2.5">
              <div className="text-[11px] font-medium text-[#2D6A4F]">当前启用 AI 引擎</div>
              <div className="text-xs font-semibold text-[#1B4332] mt-0.5 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{sys?.activeModelSummary || 'Google Gemini (gemini-3.8-flash)'}</span>
              </div>
            </div>
          </div>

          {/* Quick-Switch Category Tabs + Show/Hide Secrets Button */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#E5E2DC]">
            <div className="flex flex-wrap items-center gap-1.5 bg-[#F2F0EB] p-1 rounded-lg">
              {(
                [
                  { id: 'all', label: '全部设置' },
                  { id: 'ai', label: '🧠 1. AI 模型引擎' },
                  { id: 'bots', label: '🤖 2. Telegram 4-Bot' },
                  { id: 'schedule', label: '⏰ 3. 定时与电话' },
                  { id: 'account', label: '🔐 4. 账户与数据库' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSection(tab.id)}
                  className={`px-3 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    activeSection === tab.id
                      ? 'bg-white text-[#1B4332] font-semibold'
                      : 'text-[#5E5B56] hover:text-[#1A1918]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowSecrets((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#3E3C38] bg-[#FAF8F5] hover:bg-[#F2F0EB] border border-[#D5D1C8] rounded-lg transition-colors cursor-pointer"
            >
              {showSecrets ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{showSecrets ? '隐藏输入框密钥' : '显示输入框密钥'}</span>
            </button>
          </div>
        </div>

        {/* SECTION 1: AI Provider & Model Configuration */}
        {(activeSection === 'all' || activeSection === 'ai') && (
        <form
          onSubmit={handleSaveAiSettings}
          className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-[#E5E2DC] pb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#1B4332]/10 text-[#1B4332] flex items-center justify-center">
                <Cpu className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#1A1918]">
                  1. AI 模型引擎选择与设定 (AI Provider & Models)
                </h2>
                <p className="text-xs text-[#5E5B56]">
                  默认使用 Google Gemini（支持自动模型降级防 404），你也可以随时切换为 DeepSeek 或本地大模型 (Ollama / LM Studio / vLLM)。
                </p>
              </div>
            </div>
          </div>

          {/* Provider Selection Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              {
                id: 'gemini' as AiProviderType,
                title: 'Google Gemini',
                badge: 'Default 默认推荐',
                desc: '支持最新 gemini-3.8-flash、多模态语音/图片及自动防 404 切换',
              },
              {
                id: 'deepseek' as AiProviderType,
                title: 'DeepSeek 深度求索',
                badge: '官方 API',
                desc: '支持 deepseek-chat (V3) 与 deepseek-reasoner (R1)',
              },
              {
                id: 'local_llm' as AiProviderType,
                title: 'Local LLM 本地模型',
                badge: 'Ollama / vLLM',
                desc: '连接本地或局域网 Ollama / LM Studio (Qwen, Llama3, DeepSeek-R1)',
              },
              {
                id: 'openai_compatible' as AiProviderType,
                title: 'OpenAI 兼容接口',
                badge: 'Custom / OpenRouter',
                desc: '支持 OpenAI、SiliconFlow、Groq、OpenRouter 等任意 v1 接口',
              },
            ].map((card) => {
              const active = aiProvider === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => setAiProvider(card.id)}
                  className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between ${
                    active
                      ? 'bg-[#F2F9F5] border-[#1B4332] ring-1 ring-[#1B4332]'
                      : 'bg-[#FAF8F5] border-[#E5E2DC] hover:border-[#C5C0B7]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-sm font-semibold text-[#1A1918]">{card.title}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                          active
                            ? 'bg-[#1B4332] text-white'
                            : 'bg-[#E9E6DE] text-[#5E5B56]'
                        }`}
                      >
                        {card.badge}
                      </span>
                    </div>
                    <p className="text-xs text-[#5E5B56] leading-relaxed">{card.desc}</p>
                  </div>
                  <div className="mt-3 flex items-center gap-1.5 text-xs font-medium text-[#1B4332]">
                    <div
                      className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                        active ? 'border-[#1B4332] bg-[#1B4332]' : 'border-[#8A867E]'
                      }`}
                    >
                      {active && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                    </div>
                    <span>{active ? '当前选中' : '点击选择'}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Dynamic Provider Configuration Fields */}
          {aiProvider === 'gemini' && (
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#1A1918]">
                  Google Gemini 参数配置 (默认启用)
                </h3>
                <span className="text-xs text-[#2D6A4F] font-medium">
                  Key 状态:{' '}
                  {sys?.geminiApiKeyStatus.configured
                    ? `已配置 (${sys.geminiApiKeyStatus.masked})`
                    : '未配置'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    主对话与多模态模型 (GEMINI_MODEL)
                  </label>
                  <input
                    type="text"
                    value={geminiModel}
                    onChange={(e) => setGeminiModel(e.target.value)}
                    placeholder="gemini-3.8-flash"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[
                      'gemini-3.8-flash',
                      'gemini-3.1-flash-lite',
                      'gemini-4-hydrogen',
                    ].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setGeminiModel(preset)}
                        className={`text-[11px] font-mono px-2 py-0.5 rounded border cursor-pointer ${
                          geminiModel === preset
                            ? 'bg-[#1B4332] text-white border-[#1B4332]'
                            : 'bg-white text-[#5E5B56] border-[#D5D1C8] hover:border-[#1B4332]'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    知识库向量检索模型 (GEMINI_EMBEDDING_MODEL)
                  </label>
                  <input
                    type="text"
                    value={geminiEmbeddingModel}
                    onChange={(e) => setGeminiEmbeddingModel(e.target.value)}
                    placeholder="gemini-embedding-001"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                  />
                  <p className="text-[11px] text-[#5E5B56] mt-1.5">
                    本地服务器推荐使用 <code className="font-mono">gemini-embedding-001</code>，系统内置自动降级保护。
                  </p>
                </div>
              </div>

              {!sys?.isAiStudioPreview && (
                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    更新本地服务器 GEMINI_API_KEY（留空则保持现有已配置 Key 不变）
                  </label>
                  <input
                    type={showSecrets ? 'text' : 'password'}
                    value={geminiApiKeyInput}
                    onChange={(e) => setGeminiApiKeyInput(e.target.value)}
                    placeholder={
                      sys?.geminiApiKeyStatus.configured
                        ? `已保存 (${sys.geminiApiKeyStatus.masked}) — 如需更换请输入新 Key`
                        : '粘贴你的 Google Gemini API Key (AIzaSy...)'
                    }
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              )}
            </div>
          )}

          {aiProvider === 'deepseek' && (
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#1A1918]">
                  DeepSeek (深度求索) 接口配置
                </h3>
                <span className="text-xs text-[#2D6A4F] font-medium">
                  Key 状态:{' '}
                  {sys?.deepseekApiKeyStatus.configured
                    ? `已配置 (${sys.deepseekApiKeyStatus.masked})`
                    : '未配置'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    API Base URL
                  </label>
                  <input
                    type="text"
                    value={deepseekBaseUrl}
                    onChange={(e) => setDeepseekBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    DeepSeek 模型名称 (Model ID)
                  </label>
                  <input
                    type="text"
                    value={deepseekModel}
                    onChange={(e) => setDeepseekModel(e.target.value)}
                    placeholder="deepseek-chat"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {['deepseek-chat', 'deepseek-reasoner'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setDeepseekModel(preset)}
                        className={`text-[11px] font-mono px-2 py-0.5 rounded border cursor-pointer ${
                          deepseekModel === preset
                            ? 'bg-[#1B4332] text-white border-[#1B4332]'
                            : 'bg-white text-[#5E5B56] border-[#D5D1C8] hover:border-[#1B4332]'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  DeepSeek API Key（存储在服务端，留空则保持现有已保存 Key）
                </label>
                <input
                  type={showSecrets ? 'text' : 'password'}
                  value={deepseekApiKeyInput}
                  onChange={(e) => setDeepseekApiKeyInput(e.target.value)}
                  placeholder={
                    sys?.deepseekApiKeyStatus.configured
                      ? `已保存 (${sys.deepseekApiKeyStatus.masked}) — 如需更换请输入新 Key`
                      : 'sk-...'
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                />
              </div>
            </div>
          )}

          {aiProvider === 'local_llm' && (
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#1A1918]">
                  Local LLM 本地大模型配置 (Ollama / LM Studio / vLLM)
                </h3>
                <span className="text-xs text-[#5E5B56]">兼容 OpenAI /v1/chat/completions</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    本地推理服务地址 (Base URL)
                  </label>
                  <input
                    type="text"
                    value={localLlmBaseUrl}
                    onChange={(e) => setLocalLlmBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434/v1"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[
                      { label: 'Ollama 默认 (11434)', url: 'http://127.0.0.1:11434/v1' },
                      { label: 'LM Studio (1234)', url: 'http://127.0.0.1:1234/v1' },
                      { label: 'vLLM (8000)', url: 'http://127.0.0.1:8000/v1' },
                    ].map((item) => (
                      <button
                        key={item.url}
                        type="button"
                        onClick={() => setLocalLlmBaseUrl(item.url)}
                        className="text-[11px] px-2 py-0.5 rounded border bg-white text-[#5E5B56] border-[#D5D1C8] hover:border-[#1B4332] cursor-pointer"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    本地模型名称 (Model Tag)
                  </label>
                  <input
                    type="text"
                    value={localLlmModel}
                    onChange={(e) => setLocalLlmModel(e.target.value)}
                    placeholder="qwen2.5:14b"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[
                      'qwen2.5:14b',
                      'qwen2.5:7b',
                      'deepseek-r1:8b',
                      'deepseek-r1:14b',
                      'llama3.1:8b',
                      'gemma2:9b',
                    ].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setLocalLlmModel(preset)}
                        className={`text-[11px] font-mono px-2 py-0.5 rounded border cursor-pointer ${
                          localLlmModel === preset
                            ? 'bg-[#1B4332] text-white border-[#1B4332]'
                            : 'bg-white text-[#5E5B56] border-[#D5D1C8] hover:border-[#1B4332]'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  本地接口鉴权 Token（可选，Ollama 默认无需填写）
                </label>
                <input
                  type={showSecrets ? 'text' : 'password'}
                  value={localLlmApiKeyInput}
                  onChange={(e) => setLocalLlmApiKeyInput(e.target.value)}
                  placeholder="默认留空即可（或填写本地网关 Bearer Token）"
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                />
              </div>
            </div>
          )}

          {aiProvider === 'openai_compatible' && (
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#1A1918]">
                  OpenAI / OpenRouter / SiliconFlow 兼容接口配置
                </h3>
                <span className="text-xs text-[#2D6A4F] font-medium">
                  Key 状态:{' '}
                  {sys?.openaiApiKeyStatus.configured
                    ? `已配置 (${sys.openaiApiKeyStatus.masked})`
                    : '未配置'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    API Base URL
                  </label>
                  <input
                    type="text"
                    value={openaiBaseUrl}
                    onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[
                      { label: 'OpenAI', url: 'https://api.openai.com/v1' },
                      { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
                      { label: 'SiliconFlow', url: 'https://api.siliconflow.cn/v1' },
                    ].map((item) => (
                      <button
                        key={item.url}
                        type="button"
                        onClick={() => setOpenaiBaseUrl(item.url)}
                        className="text-[11px] px-2 py-0.5 rounded border bg-white text-[#5E5B56] border-[#D5D1C8] hover:border-[#1B4332] cursor-pointer"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                    模型 ID (Model Name)
                  </label>
                  <input
                    type="text"
                    value={openaiModel}
                    onChange={(e) => setOpenaiModel(e.target.value)}
                    placeholder="gpt-4o-mini"
                    className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  API Key（存储在服务端，留空则保持已保存 Key）
                </label>
                <input
                  type={showSecrets ? 'text' : 'password'}
                  value={openaiApiKeyInput}
                  onChange={(e) => setOpenaiApiKeyInput(e.target.value)}
                  placeholder={
                    sys?.openaiApiKeyStatus.configured
                      ? `已保存 (${sys.openaiApiKeyStatus.masked}) — 如需更换请输入新 Key`
                      : 'sk-...'
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                />
              </div>
            </div>
          )}

          {/* Multimodal Fallback Option */}
          {aiProvider !== 'gemini' && (
            <label className="flex items-start gap-2.5 p-3.5 rounded-lg bg-[#F2F9F5] border border-[#B7E4C7] cursor-pointer">
              <input
                type="checkbox"
                checked={multimodalFallbackToGemini}
                onChange={(e) => setMultimodalFallbackToGemini(e.target.checked)}
                className="mt-0.5 accent-[#1B4332]"
              />
              <div className="text-xs text-[#1B4332]">
                <span className="font-semibold">
                  语音消息与图片/PDF 自动使用 Gemini 多模态辅助识别（强烈推荐）
                </span>
                <p className="text-[#2D6A4F] mt-0.5">
                  开启后，当你使用纯文本模型（如 DeepSeek 或本地 Ollama）作为主对话大脑时，Telegram 语音转文字和图片 OCR 仍会自动调用 Gemini 处理，再交给你选择的 AI 回答。
                </p>
              </div>
            </label>
          )}

          {/* AI Connection Test Result Banner */}
          {aiTestResult && (
            <div
              className={`p-3.5 rounded-lg border text-xs ${
                aiTestResult.ok
                  ? 'bg-[#F2F9F5] border-[#B7E4C7] text-[#1B4332]'
                  : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
              }`}
            >
              {aiTestResult.ok ? (
                <div className="space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      连接成功！引擎：{aiTestResult.provider} · 模型：{aiTestResult.model} · 耗时：{aiTestResult.latencyMs}ms
                    </span>
                  </div>
                  <p className="text-[#2D6A4F] pl-5">模型回复：{aiTestResult.reply}</p>
                </div>
              ) : (
                <div className="font-medium">❌ 连接测试失败：{aiTestResult.error}</div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => void handleTestAiConnection()}
              disabled={testingAi || savingAi}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-[#1B4332] text-[#1B4332] bg-white hover:bg-[#F2F9F5] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              {testingAi ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5" />
              )}
              <span>{testingAi ? '正在测试连接…' : '保存并测试当前 AI 连接'}</span>
            </button>

            <button
              type="submit"
              disabled={savingAi || testingAi}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1B4332] text-white hover:bg-[#2D6A4F] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              {savingAi ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>{savingAi ? '保存中…' : '保存 AI 引擎设定'}</span>
            </button>
          </div>
        </form>
        )}

        {/* SECTION 2: 4-Bot Telegram Bot Tokens Configuration */}
        {(activeSection === 'all' || activeSection === 'bots') && (
        <form
          onSubmit={handleSaveTelegramBots}
          className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-[#E5E2DC] pb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#1B4332]/10 text-[#1B4332] flex items-center justify-center">
                <Bot className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#1A1918]">
                  2. 4-Bot Telegram 机器人 Token 设定 (Telegram Bot Tokens)
                </h2>
                <p className="text-xs text-[#5E5B56]">
                  在此直接填写或更换你在 <code className="font-mono">@BotFather</code> 申请的 4 个 Bot Token。在本地 Fedora VM 上保存后会自动写入 <code className="font-mono">.env</code> 并立即热重载长轮询，无需手动重启！
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Bot #1 */}
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1A1918]">
                  📚 Bot #1 — 知识库与问答 (TELEGRAM_BOT_TOKEN)
                </span>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                    sys?.telegramBots.bot1Knowledge.configured
                      ? 'bg-[#D8F3DC] text-[#1B4332]'
                      : 'bg-[#E9E6DE] text-[#5E5B56]'
                  }`}
                >
                  {botInfo?.username
                    ? `@${botInfo.username}`
                    : sys?.telegramBots.bot1Knowledge.configured
                    ? '已配置'
                    : '未配置'}
                </span>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                value={bot1TokenInput}
                onChange={(e) => setBot1TokenInput(e.target.value)}
                placeholder={
                  sys?.telegramBots.bot1Knowledge.configured
                    ? `已保存 (${sys.telegramBots.bot1Knowledge.masked}) — 留空保持不变`
                    : '粘贴 Bot #1 Token (123456:ABC-DEF...)'
                }
                className="w-full px-3 py-2 text-xs bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
              />
            </div>

            {/* Bot #2 */}
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1A1918]">
                  ⏰ Bot #2 — 个人日程提醒 (TELEGRAM_REMINDER_BOT_TOKEN)
                </span>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                    sys?.telegramBots.bot2Reminder.configured
                      ? 'bg-[#D8F3DC] text-[#1B4332]'
                      : 'bg-[#E9E6DE] text-[#5E5B56]'
                  }`}
                >
                  {botInfo?.reminderBot?.username
                    ? `@${botInfo.reminderBot.username}`
                    : sys?.telegramBots.bot2Reminder.configured
                    ? '已配置'
                    : '未配置'}
                </span>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                value={bot2TokenInput}
                onChange={(e) => setBot2TokenInput(e.target.value)}
                placeholder={
                  sys?.telegramBots.bot2Reminder.configured
                    ? `已保存 (${sys.telegramBots.bot2Reminder.masked}) — 留空保持不变`
                    : '粘贴 Bot #2 Token (123456:ABC-DEF...)'
                }
                className="w-full px-3 py-2 text-xs bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
              />
            </div>

            {/* Bot #3 */}
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1A1918]">
                  🗂️ Bot #3 — 工作项目待办 (TELEGRAM_PROJECT_BOT_TOKEN)
                </span>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                    sys?.telegramBots.bot3Project.configured
                      ? 'bg-[#D8F3DC] text-[#1B4332]'
                      : 'bg-[#E9E6DE] text-[#5E5B56]'
                  }`}
                >
                  {botInfo?.projectBot?.username
                    ? `@${botInfo.projectBot.username}`
                    : sys?.telegramBots.bot3Project.configured
                    ? '已配置'
                    : '未配置'}
                </span>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                value={bot3TokenInput}
                onChange={(e) => setBot3TokenInput(e.target.value)}
                placeholder={
                  sys?.telegramBots.bot3Project.configured
                    ? `已保存 (${sys.telegramBots.bot3Project.masked}) — 留空保持不变`
                    : '粘贴 Bot #3 Token (123456:ABC-DEF...)'
                }
                className="w-full px-3 py-2 text-xs bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
              />
            </div>

            {/* Bot #4 */}
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1A1918]">
                  🧠 Bot #4 — 自由对话 AI 助手 (TELEGRAM_AGENT_BOT_TOKEN)
                </span>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                    sys?.telegramBots.bot4Agent.configured
                      ? 'bg-[#D8F3DC] text-[#1B4332]'
                      : 'bg-[#E9E6DE] text-[#5E5B56]'
                  }`}
                >
                  {botInfo?.agentBot?.username
                    ? `@${botInfo.agentBot.username}`
                    : sys?.telegramBots.bot4Agent.configured
                    ? '已配置'
                    : '未配置'}
                </span>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                value={bot4TokenInput}
                onChange={(e) => setBot4TokenInput(e.target.value)}
                placeholder={
                  sys?.telegramBots.bot4Agent.configured
                    ? `已保存 (${sys.telegramBots.bot4Agent.masked}) — 留空保持不变`
                    : '粘贴 Bot #4 Token (123456:ABC-DEF...)'
                }
                className="w-full px-3 py-2 text-xs bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
              />
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <button
              type="submit"
              disabled={savingBots}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1B4332] text-white hover:bg-[#2D6A4F] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              {savingBots ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>{savingBots ? '正在保存并重载…' : '保存 Telegram Bot Tokens'}</span>
            </button>
          </div>
        </form>
        )}

        {/* SECTION 3: Daily Digest Schedule & CallMeBot Voice Alarm Settings */}
        {(activeSection === 'all' || activeSection === 'schedule') && (
        <form
          onSubmit={handleSaveSchedule}
          className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-center gap-2.5 border-b border-[#E5E2DC] pb-4">
            <div className="w-9 h-9 rounded-lg bg-[#1B4332]/10 text-[#1B4332] flex items-center justify-center">
              <BellRing className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#1A1918]">
                3. 各 Bot 每日定时播报与语音电话设置 (Per-Bot Schedule & CallMeBot)
              </h2>
              <p className="text-xs text-[#5E5B56]">
                每个 Bot 独立管理播报时间与开关（均按马来西亚时间 MYT UTC+8 准点触发）；不需要播报的 Bot 可随时关闭或默认无播报。
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Bot #1 & Bot #4: No Scheduled Broadcasts */}
            <div className="p-4 rounded-xl bg-[#FAF8F5] border border-[#E5E2DC] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-semibold text-[#1A1918]">
                  📚 Bot #1 知识库 & 🧠 Bot #4 AI 参谋
                </div>
                <span className="px-2 py-0.5 text-[11px] font-medium rounded-md bg-[#E9E6DE] text-[#5E5B56]">
                  无定时播报
                </span>
              </div>
              <p className="text-xs text-[#5E5B56] leading-relaxed">
                这两个 Bot 仅在你主动发消息、上传文件或提问时才回应，<strong>不会做任何每日定时群发或打扰</strong>。
              </p>
              <div className="pt-1 border-t border-[#E5E2DC] text-[11px] text-[#7A766F] space-y-1">
                <div>
                  • <strong>📚 Bot #1</strong>
                  {data?.botInfo?.username ? ` (@${data.botInfo.username})` : ''}：知识库检索、文档归档、语音记笔记
                </div>
                <div>
                  • <strong>🧠 Bot #4</strong>
                  {data?.botInfo?.agentBot?.username
                    ? ` (@${data.botInfo.agentBot.username})`
                    : ''}
                  ：自由多轮讨论、按需读库与提案确认
                </div>
              </div>
            </div>

            {/* Bot #3: Work Project To-Do Bot */}
            <div
              className={`p-4 rounded-xl border space-y-3 transition-colors ${
                projectDigestEnabled
                  ? 'bg-[#FAF8F5] border-[#1B4332]/30'
                  : 'bg-[#FAF8F5]/60 border-[#E5E2DC]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-[#1A1918]">
                    🗂️ Bot #3 工作项目待办
                    {data?.botInfo?.projectBot?.username && (
                      <span className="ml-1.5 text-xs font-mono font-normal text-[#1B4332]">
                        @{data.botInfo.projectBot.username}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#5E5B56]">
                    按项目 (#1, #2…) 分条播报未完成 Project To-Do
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setProjectDigestEnabled((prev) => !prev)}
                  className={`px-3 py-1 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                    projectDigestEnabled
                      ? 'bg-[#1B4332] text-white border-[#1B4332]'
                      : 'bg-white text-[#5E5B56] border-[#D5D1C8]'
                  }`}
                >
                  {projectDigestEnabled ? '已开启播报' : '已关闭 (无播报)'}
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  每日项目汇总播报时间 (MYT HH:mm，多个时间逗号隔开)
                </label>
                <input
                  type="text"
                  value={projectTimesInput}
                  onChange={(e) => setProjectTimesInput(e.target.value)}
                  disabled={!projectDigestEnabled}
                  placeholder="09:00"
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332] disabled:opacity-50"
                />
              </div>

              <p className="text-[11px] text-[#7A766F] leading-relaxed">
                {data?.botInfo?.projectBot?.configured
                  ? `✅ 将固定由 Bot #3 (@${data.botInfo.projectBot.username}) 独立发送，与 Bot #2 互不干扰。`
                  : '⚠️ 目前尚未单独配置 Bot #3 Token；若开启播报将暂由 Bot #2/#1 代发，建议无需项目播报时点上方切换为「已关闭」，或在步骤 2 配置独立 Bot #3。'}
              </p>
            </div>
          </div>

          {/* Bot #2: Personal Reminder Bot + CallMeBot */}
          <div
            className={`p-4 rounded-xl border space-y-4 transition-colors ${
              reminderDigestEnabled
                ? 'bg-[#FAF8F5] border-[#1B4332]/30'
                : 'bg-[#FAF8F5]/60 border-[#E5E2DC]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-[#1A1918]">
                  ⏰ Bot #2 个人日程提醒
                  {data?.botInfo?.reminderBot?.username && (
                    <span className="ml-1.5 text-xs font-mono font-normal text-[#1B4332]">
                      @{data.botInfo.reminderBot.username}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[#5E5B56]">
                  负责每天个人待办汇总、明日预告与周日总结（注：单条具体时间任务的 5 分钟前闹钟始终生效）
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReminderDigestEnabled((prev) => !prev)}
                className={`px-3 py-1 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                  reminderDigestEnabled
                    ? 'bg-[#1B4332] text-white border-[#1B4332]'
                    : 'bg-white text-[#5E5B56] border-[#D5D1C8]'
                }`}
              >
                {reminderDigestEnabled ? '已开启定时汇总' : '已关闭定时汇总'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  今日待办汇总时间 (可填多个，逗号分隔)
                </label>
                <input
                  type="text"
                  value={todayTimesInput}
                  onChange={(e) => setTodayTimesInput(e.target.value)}
                  disabled={!reminderDigestEnabled}
                  placeholder="08:00, 12:00"
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332] disabled:opacity-50"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  明日待办晚间预告时间 (HH:mm，留空则关闭)
                </label>
                <input
                  type="text"
                  value={tomorrowTimeInput}
                  onChange={(e) => setTomorrowTimeInput(e.target.value)}
                  disabled={!reminderDigestEnabled}
                  placeholder="22:00"
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332] disabled:opacity-50"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  CallMeBot 语音电话用户名 (@username)
                </label>
                <input
                  type="text"
                  value={callmebotUserInput}
                  onChange={(e) => setCallmebotUserInput(e.target.value)}
                  placeholder="@your_telegram_username"
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] font-mono focus:outline-none focus:border-[#1B4332]"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <button
              type="submit"
              disabled={savingSchedule}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1B4332] text-white hover:bg-[#2D6A4F] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              {savingSchedule ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>保存各 Bot 定时播报设置</span>
            </button>
          </div>
        </form>
        )}

        {/* SECTION 4: Account Credentials & Database / Search Index */}
        {(activeSection === 'all' || activeSection === 'account') && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Account & Password Card */}
          <form
            onSubmit={handleSaveAccount}
            className="bg-white border border-[#E5E2DC] rounded-xl p-5 space-y-4 flex flex-col justify-between"
          >
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 border-b border-[#E5E2DC] pb-3">
                <div className="w-8 h-8 rounded-lg bg-[#1B4332]/10 text-[#1B4332] flex items-center justify-center">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#1A1918]">
                    4. 账户资料与登录密码 (Account & Password)
                  </h2>
                  <p className="text-[11px] text-[#5E5B56]">
                    登录邮箱：<span className="font-mono">{profile.email}</span>
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  显示名称 (Display Name)
                </label>
                <input
                  type="text"
                  value={displayNameInput}
                  onChange={(e) => setDisplayNameInput(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-[#FAF8F5] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  重置/修改登录密码（至少 6 位，留空则不修改密码）
                </label>
                <input
                  type={showSecrets ? 'text' : 'password'}
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  placeholder="输入新密码以更新本地登录密码…"
                  className="w-full px-3 py-2 text-sm bg-[#FAF8F5] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={savingAccount}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1B4332] text-white hover:bg-[#2D6A4F] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{savingAccount ? '更新中…' : '更新账户与密码'}</span>
              </button>
            </div>
          </form>

          {/* Database & Search Index Card */}
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-5 space-y-4 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center gap-2.5 border-b border-[#E5E2DC] pb-3">
                <div className="w-8 h-8 rounded-lg bg-[#1B4332]/10 text-[#1B4332] flex items-center justify-center">
                  <Database className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#1A1918]">
                    5. 数据库引擎与语义索引 (Database & RAG Index)
                  </h2>
                  <p className="text-[11px] text-[#5E5B56]">
                    持久化存储与向量段落检索状态
                  </p>
                </div>
              </div>

              <div className="p-3.5 rounded-lg bg-[#FAF8F5] border border-[#E5E2DC] space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[#5E5B56]">当前数据库引擎：</span>
                  <span className="font-semibold text-[#1B4332] flex items-center gap-1">
                    <Server className="w-3.5 h-3.5" />
                    {data?.database?.postgresConnected
                      ? 'PostgreSQL (已连接并实时同步)'
                      : 'Local SQLite + Snapshot'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#5E5B56]">已索引知识库笔记：</span>
                  <span className="font-mono font-semibold text-[#1A1918]">
                    {indexStats.noteCount} 篇
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#5E5B56]">RAG 向量检索切片：</span>
                  <span className="font-mono font-semibold text-[#1A1918]">
                    {indexStats.chunkCount} 段
                  </span>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => void onSyncIndex()}
                disabled={syncingIndex}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-[#1B4332] text-[#1B4332] hover:bg-[#F2F9F5] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingIndex ? 'animate-spin' : ''}`} />
                <span>{syncingIndex ? '正在重建索引…' : '重新构建知识库语义索引'}</span>
              </button>
            </div>
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
