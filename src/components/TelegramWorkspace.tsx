import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  Mic,
  Paperclip,
  RefreshCw,
  Send,
  Square,
  Unlink,
} from 'lucide-react';
import {
  fetchTelegramStatus,
  generatePairingCodeApi,
  registerTelegramWebhookApi,
  setTelegramPollingApi,
  simulateTelegramApi,
  simulateTelegramFileUploadApi,
  unlinkTelegramApi,
} from '../services/api';
import { LIMITS, type CitationSource, type Note, type TelegramStatusResponse } from '../types';

interface TelegramWorkspaceProps {
  notes: Note[];
  onOpenNote: (noteId: string) => void;
  onNotify: (message: string) => void;
  onSyncFromTelegram: () => Promise<void>;
}

interface SandboxMessage {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  citations?: CitationSource[];
  timestamp: string;
}

const ACCEPTED_FILE_TYPES =
  '.pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,.doc,.pptx,.ppt,.txt,.md,.markdown,.ogg,.oga,.mp3,.wav,.m4a,.webm';

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

export function TelegramWorkspace({
  notes,
  onOpenNote,
  onNotify,
  onSyncFromTelegram,
}: TelegramWorkspaceProps) {
  const [status, setStatus] = useState<TelegramStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Interactive Telegram Sandbox
  const [sandboxRole, setSandboxRole] = useState<
    'unified' | 'knowledge' | 'reminder' | 'project' | 'agent'
  >('unified');
  const [sandboxInput, setSandboxInput] = useState('');
  const [sandboxSending, setSandboxSending] = useState(false);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const sandboxFileInputRef = useRef<HTMLInputElement | null>(null);
  const [sandboxMessages, setSandboxMessages] = useState<SandboxMessage[]>([
    {
      id: 'welcome',
      sender: 'bot',
      text: [
        'Welcome to KnowledgeBot 4-Bot Telegram Preview.',
        '',
        '1个系统，支持 4 个专属 Telegram Bot（均支持文字 + 🎙️语音消息）：',
        '• 📚 Bot #1 (Knowledge Base Bot): 负责知识库问答、语音/文字记笔记 ("记笔记...")、上传 <15MB 文件/图片、/collections 与 /tags',
        '• ⏰ Bot #2 (Smart Reminder Bot): 专属负责个人日程提醒、Snooze (+5分)、以及 5分钟未回应自动追呼（重复3次后停止）',
        '• 🗂️ Bot #3 (Work Project To-Do Bot): 专属负责以 Project 为管理的工作待办清单（如 "b2c 查看 themepark 问题"）、/1 单项目查询、/0 全部项目及早 08:00 汇总',
        '• 🧠 Bot #4 (Free-Chat AI Agent Bot): 全能自由对话参谋（拥有多轮对话记忆，按需去 DB 读取笔记/待办/提醒与你探讨，每次存入 DB 前先征得你同意！）',
      ].join('\n'),
      timestamp: nowTimeLabel(),
    },
  ]);

  const loadStatus = async () => {
    setLoading(true);
    setError(null);
    try {
      await onSyncFromTelegram();
      const data = await fetchTelegramStatus();
      setStatus(data);
      if (data.bot.dualBotMode && sandboxRole === 'unified') {
        setSandboxRole('reminder');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Telegram status.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  // Automatically check for pairing completion while a pairing code is active
  useEffect(() => {
    if (!status?.activeCode || status.linkedAccount) return;
    const interval = window.setInterval(() => {
      void fetchTelegramStatus()
        .then((next) => {
          setStatus(next);
          if (next.linkedAccount) {
            onNotify(`Linked with Telegram user ${next.linkedAccount.firstName}!`);
          }
        })
        .catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(interval);
  }, [status?.activeCode, status?.linkedAccount, onNotify]);

  const handleTogglePolling = async (enabled: boolean) => {
    setBusyAction('polling');
    setError(null);
    try {
      await setTelegramPollingApi(enabled);
      onNotify(
        enabled
          ? 'Live polling started — your Telegram bot(s) will reply immediately.'
          : 'Live polling stopped.'
      );
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update polling mode.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateCode = async () => {
    setBusyAction('code');
    setError(null);
    try {
      const codeObj = await generatePairingCodeApi();
      setStatus((prev) => (prev ? { ...prev, activeCode: codeObj } : prev));
      onNotify('Pairing code generated. Send it to either Telegram bot within 10 minutes.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate pairing code.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegisterWebhook = async () => {
    setBusyAction('webhook');
    setError(null);
    try {
      const res = await registerTelegramWebhookApi();
      onNotify(`Webhook registered at ${res.webhookUrl}`);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook registration failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnlink = async () => {
    setBusyAction('unlink');
    setError(null);
    try {
      await unlinkTelegramApi();
      await onSyncFromTelegram();
      setStatus((prev) => (prev ? { ...prev, linkedAccount: null } : prev));
      onNotify('Telegram chat disconnected.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect Telegram chat.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyCommand = async (code: string) => {
    try {
      await navigator.clipboard.writeText(`/link ${code}`);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      onNotify(`Copy manually: /link ${code}`);
    }
  };

  const sendSandboxMessage = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || sandboxSending) return;
    setSandboxInput('');
    setSandboxSending(true);
    setSandboxMessages((prev) => [
      ...prev,
      { id: `u_${Date.now()}`, sender: 'user', text: trimmed, timestamp: nowTimeLabel() },
    ]);

    try {
      const res = await simulateTelegramApi(trimmed, sandboxRole);
      const extraBubbles: SandboxMessage[] = (res.extraMessages || []).map((txt, idx) => ({
        id: `b_extra_${Date.now()}_${idx}`,
        sender: 'bot',
        text: txt,
        timestamp: nowTimeLabel(),
      }));
      setSandboxMessages((prev) => [
        ...prev,
        {
          id: `b_${Date.now()}`,
          sender: 'bot',
          text: res.replyText,
          citations: res.citations,
          timestamp: nowTimeLabel(),
        },
        ...extraBubbles,
      ]);
      setStatus((prev) => (prev ? { ...prev, recentActivity: res.recentActivity } : prev));
      await onSyncFromTelegram();
    } catch (err) {
      setSandboxMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          sender: 'bot',
          text: err instanceof Error ? err.message : 'Failed to reach KnowledgeBot server.',
          timestamp: nowTimeLabel(),
        },
      ]);
    } finally {
      setSandboxSending(false);
    }
  };

  const sendSandboxVoiceOrFile = async (file: File, isVoice = false) => {
    if (file.size > LIMITS.MAX_FILE_BYTES) {
      onNotify(`"${file.name}" exceeds the 15 MB per-document limit.`);
      return;
    }

    const caption = sandboxInput.trim();
    setSandboxInput('');
    setSandboxSending(true);
    setSandboxMessages((prev) => [
      ...prev,
      {
        id: `u_file_${Date.now()}`,
        sender: 'user',
        text: isVoice
          ? `🎙️ [发送了一条语音消息 · ${(file.size / 1024).toFixed(1)} KB]`
          : `[Uploaded ${file.name}]${caption ? `\nCaption: ${caption}` : ''}`,
        timestamp: nowTimeLabel(),
      },
    ]);

    try {
      const res = await simulateTelegramFileUploadApi(file, caption, sandboxRole, isVoice);
      const extraBubbles: SandboxMessage[] = (res.extraMessages || []).map((txt, idx) => ({
        id: `b_file_extra_${Date.now()}_${idx}`,
        sender: 'bot',
        text: txt,
        timestamp: nowTimeLabel(),
      }));
      setSandboxMessages((prev) => [
        ...prev,
        {
          id: `b_file_${Date.now()}`,
          sender: 'bot',
          text: res.replyText,
          citations: res.citations,
          timestamp: nowTimeLabel(),
        },
        ...extraBubbles,
      ]);
      setStatus((prev) => (prev ? { ...prev, recentActivity: res.recentActivity } : prev));
      await onSyncFromTelegram();
      onNotify(
        isVoice
          ? '🎙️ 语音消息已识别并执行！'
          : sandboxRole === 'agent'
          ? `已发送 "${file.name}" 给 Bot #4 分析讨论（需你确认后才会存入 DB）`
          : `Saved and indexed "${file.name}" into your library!`
      );
    } catch (err) {
      setSandboxMessages((prev) => [
        ...prev,
        {
          id: `e_file_${Date.now()}`,
          sender: 'bot',
          text: err instanceof Error ? err.message : 'Upload failed.',
          timestamp: nowTimeLabel(),
        },
      ]);
    } finally {
      setSandboxSending(false);
    }
  };

  const handleSandboxFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || sandboxSending) return;
    const isAudio =
      file.type.toLowerCase().startsWith('audio/') ||
      /\.(ogg|oga|opus|mp3|wav|m4a|webm)$/i.test(file.name);
    await sendSandboxVoiceOrFile(file, isAudio);
  };

  const handleToggleVoiceRecording = async () => {
    if (isRecordingVoice && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecordingVoice(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blobType = recorder.mimeType || 'audio/webm';
        const ext = blobType.includes('mp4') ? 'm4a' : 'webm';
        const blob = new Blob(audioChunksRef.current, { type: blobType });
        if (blob.size > 0) {
          const voiceFile = new File([blob], `telegram_voice_${Date.now()}.${ext}`, {
            type: blobType,
          });
          void sendSandboxVoiceOrFile(voiceFile, true);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecordingVoice(true);
      onNotify('🎙️ 正在录音…说完后再次点击麦克风按钮即可发送语音消息');
    } catch {
      onNotify('无法访问麦克风，请允许浏览器麦克风权限，或直接点击回形针上传语音音频文件。');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#FAF9F6] px-6 lg:px-10 py-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-6 border-b border-[#E5E2DC] mb-8">
          <div>
            <h1 className="font-editorial text-3xl font-semibold text-[#1A1918] mb-2">
              Telegram Multi-Bot Access (1个系统 · 4个专属Bot)
            </h1>
            <p className="text-sm text-[#5E5B56] max-w-3xl leading-relaxed">
              支持连接 <strong>4 个专属 Telegram Bot</strong>：<strong>Bot #1 (Knowledge Base Bot)</strong> 负责知识库问答、笔记与 &lt;15 MB 文档上传；<strong>Bot #2 (Smart Reminder Bot)</strong> 负责个人日程提醒；<strong>Bot #3 (Project To-Do Bot)</strong> 负责以 Project 为管理的工作待办；<strong>Bot #4 (Free-Chat AI Agent)</strong> 负责自由多轮对话与征得同意后操作数据库。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadStatus()}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#1A1918] bg-white border border-[#E5E2DC] hover:border-[#C8C3B8] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Status</span>
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-6 px-4 py-3 text-sm text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Bot Setup, Webhook, Pairing & Command Cheat Sheet */}
          <div className="lg:col-span-7 space-y-6">
            {/* Step 1: 4-Bot Configuration & Connection */}
            <section className="bg-white border border-[#E5E2DC] rounded-xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-editorial text-xl font-semibold text-[#1A1918]">
                    01. Multi-Bot Architecture (1个系统 · 4个Bot配置)
                  </h2>
                  <p className="text-xs text-[#5E5B56] mt-1">
                    可在左侧 <strong>Settings (AI &amp; Bots)</strong> 页面或 <code className="font-mono">.env</code> 配置 4 个 Token 开启四 Bot 独立分工（一次绑定，四 Bot 自动共享你的 Chat ID）。
                  </p>
                </div>
                <span
                  className={`text-xs font-medium whitespace-nowrap px-2.5 py-1 rounded-md ${
                    status?.bot.dualBotMode ||
                    status?.bot.projectBot?.configured ||
                    status?.bot.agentBot?.configured
                      ? 'bg-[#DCFCE7] text-[#166534]'
                      : status?.bot.configured
                      ? 'bg-[#EEF4F0] text-[#1B4332]'
                      : 'bg-[#FEF3C7] text-[#B45309]'
                  }`}
                >
                  {loading
                    ? 'Checking…'
                    : status?.bot.agentBot?.configured
                    ? '4-Bot Mode Active (四Bot全开已就绪)'
                    : status?.bot.projectBot?.configured
                    ? '3-Bot Mode Active (三Bot分工已开启)'
                    : status?.bot.dualBotMode
                    ? 'Dual-Bot Mode Active'
                    : status?.bot.configured
                    ? 'Single Unified Bot Active'
                    : 'Awaiting Bot Secrets'}
                </span>
              </div>

              {/* 4-Bot Status Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* Bot #1: Knowledge Base Bot */}
                <div className="p-4 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#1A1918]">
                      📚 Bot #1: Knowledge
                    </span>
                    <span
                      className={`font-mono text-[11px] ${
                        status?.bot.configured ? 'text-[#166534]' : 'text-[#B45309]'
                      }`}
                    >
                      {status?.bot.configured ? 'Configured' : 'Not set'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5E5B56]">
                    Secret: <code className="font-mono text-[#1B4332]">TELEGRAM_BOT_TOKEN</code>
                  </p>
                  <p className="text-[11px] text-[#5E5B56]">
                    职责：知识库 AI 问答、<code className="font-mono">/note</code> 笔记、上传 &lt;15MB 文档/图片、Collection 与 Tag。
                  </p>
                  {status?.bot.configured && status.bot.username && (
                    <div className="pt-1.5 border-t border-[#E5E2DC] flex items-center justify-between">
                      <a
                        href={`https://t.me/${status.bot.username}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono font-medium text-[#1B4332] hover:underline"
                      >
                        <span>@{status.bot.username}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <span className="text-[11px] text-[#166534]">
                        {status.bot.pollingActive
                          ? 'Polling ON'
                          : status.bot.webhookRegistered
                          ? 'Webhook ON'
                          : 'Idle'}
                      </span>
                    </div>
                  )}
                </div>

                {/* Bot #2: Smart Reminder Bot */}
                <div className="p-4 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#1A1918]">
                      ⏰ Bot #2: Reminder
                    </span>
                    <span
                      className={`font-mono text-[11px] ${
                        status?.bot.reminderBot?.configured ? 'text-[#166534]' : 'text-[#7A766F]'
                      }`}
                    >
                      {status?.bot.reminderBot?.configured
                        ? 'Configured'
                        : 'Optional'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5E5B56]">
                    Secret:{' '}
                    <code className="font-mono text-[#1B4332]">TELEGRAM_REMINDER_BOT_TOKEN</code>
                  </p>
                  <p className="text-[11px] text-[#5E5B56]">
                    职责：个人日程提醒、Snooze (+5分/+15分)、今日/明日汇总、5分钟追呼3次。
                  </p>
                  {status?.bot.reminderBot?.configured && status.bot.reminderBot.username ? (
                    <div className="pt-1.5 border-t border-[#E5E2DC] flex items-center justify-between">
                      <a
                        href={`https://t.me/${status.bot.reminderBot.username}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono font-medium text-[#1B4332] hover:underline"
                      >
                        <span>@{status.bot.reminderBot.username}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <span className="text-[11px] text-[#166534]">
                        {status.bot.reminderBot.pollingActive
                          ? 'Polling ON'
                          : status.bot.reminderBot.webhookRegistered
                          ? 'Webhook ON'
                          : 'Idle'}
                      </span>
                    </div>
                  ) : (
                    <div className="pt-1.5 border-t border-[#E5E2DC] text-[11px] text-[#7A766F]">
                      配置 <code className="font-mono">TELEGRAM_REMINDER_BOT_TOKEN</code> 开启独立提醒 Bot。
                    </div>
                  )}
                </div>

                {/* Bot #3: Work Project To-Do Bot */}
                <div className="p-4 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#1A1918]">
                      🗂️ Bot #3: Project To-Do
                    </span>
                    <span
                      className={`font-mono text-[11px] ${
                        status?.bot.projectBot?.configured ? 'text-[#166534]' : 'text-[#7A766F]'
                      }`}
                    >
                      {status?.bot.projectBot?.configured
                        ? 'Configured'
                        : 'Optional'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5E5B56]">
                    Secret:{' '}
                    <code className="font-mono text-[#1B4332]">TELEGRAM_PROJECT_BOT_TOKEN</code>
                  </p>
                  <p className="text-[11px] text-[#5E5B56]">
                    职责：工作 Project 待办 (<code className="font-mono">b2c 查看...</code>)、<code className="font-mono">/1</code> 单项查询、<code className="font-mono">/0</code> 分条推送及早 08:00 汇总。
                  </p>
                  {status?.bot.projectBot?.configured && status.bot.projectBot.username ? (
                    <div className="pt-1.5 border-t border-[#E5E2DC] flex items-center justify-between">
                      <a
                        href={`https://t.me/${status.bot.projectBot.username}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono font-medium text-[#1B4332] hover:underline"
                      >
                        <span>@{status.bot.projectBot.username}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <span className="text-[11px] text-[#166534]">
                        {status.bot.projectBot.pollingActive
                          ? 'Polling ON'
                          : status.bot.projectBot.webhookRegistered
                          ? 'Webhook ON'
                          : 'Idle'}
                      </span>
                    </div>
                  ) : (
                    <div className="pt-1.5 border-t border-[#E5E2DC] text-[11px] text-[#7A766F]">
                      在 @BotFather 创建第3个 Bot 并填入{' '}
                      <code className="font-mono">TELEGRAM_PROJECT_BOT_TOKEN</code>。
                    </div>
                  )}
                </div>

                {/* Bot #4: Free-Chat AI Agent Bot */}
                <div className="p-4 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#1A1918]">
                      🧠 Bot #4: Free-Chat AI Agent
                    </span>
                    <span
                      className={`font-mono text-[11px] ${
                        status?.bot.agentBot?.configured ? 'text-[#166534]' : 'text-[#7A766F]'
                      }`}
                    >
                      {status?.bot.agentBot?.configured
                        ? 'Configured'
                        : 'Optional'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5E5B56]">
                    Secret:{' '}
                    <code className="font-mono text-[#1B4332]">TELEGRAM_AGENT_BOT_TOKEN</code>
                  </p>
                  <p className="text-[11px] text-[#5E5B56]">
                    职责：自由多轮对话、按需去 DB 读取笔记/项目待办/日程探讨，<strong>每次存入 DB 前先获得你同意</strong>。
                  </p>
                  {status?.bot.agentBot?.configured && status.bot.agentBot.username ? (
                    <div className="pt-1.5 border-t border-[#E5E2DC] flex items-center justify-between">
                      <a
                        href={`https://t.me/${status.bot.agentBot.username}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono font-medium text-[#1B4332] hover:underline"
                      >
                        <span>@{status.bot.agentBot.username}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <span className="text-[11px] text-[#166534]">
                        {status.bot.agentBot.pollingActive
                          ? 'Polling ON'
                          : status.bot.agentBot.webhookRegistered
                          ? 'Webhook ON'
                          : 'Idle'}
                      </span>
                    </div>
                  ) : (
                    <div className="pt-1.5 border-t border-[#E5E2DC] text-[11px] text-[#7A766F]">
                      在 @BotFather 创建第4个 Bot 并填入{' '}
                      <code className="font-mono">TELEGRAM_AGENT_BOT_TOKEN</code>。
                    </div>
                  )}
                </div>
              </div>

              {(status?.bot.configured ||
                status?.bot.reminderBot?.configured ||
                status?.bot.projectBot?.configured ||
                status?.bot.agentBot?.configured) && (
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {status?.bot.pollingActive ||
                  status?.bot.reminderBot?.pollingActive ||
                  status?.bot.projectBot?.pollingActive ||
                  status?.bot.agentBot?.pollingActive ? (
                    <button
                      type="button"
                      onClick={() => void handleTogglePolling(false)}
                      disabled={busyAction === 'polling'}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#1A1918] bg-white border border-[#D5D1C8] hover:border-[#1A1918] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                    >
                      <span>{busyAction === 'polling' ? 'Stopping…' : 'Stop Live Polling (All Bots)'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleTogglePolling(true)}
                      disabled={busyAction === 'polling'}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                    >
                      <span>
                        {busyAction === 'polling'
                          ? 'Starting…'
                          : 'Start Live Polling (All Configured Bots)'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleRegisterWebhook()}
                    disabled={busyAction === 'webhook'}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === 'webhook'
                        ? 'Registering…'
                        : 'Switch to Webhook (Deployed)'}
                    </span>
                  </button>
                </div>
              )}
            </section>

            {/* Step 2: Account Pairing */}
            <section className="bg-white border border-[#E5E2DC] rounded-xl p-6">
              <div className="flex items-start justify-between gap-4 mb-4">
                <div>
                  <h2 className="font-editorial text-xl font-semibold text-[#1A1918]">
                    02. Pair Your Telegram Chat (一次绑定，四Bot通用)
                  </h2>
                  <p className="text-xs text-[#5E5B56] mt-1">
                    因为你在 Telegram 的个人 Chat ID 是唯一的，向任意一个 Bot 发送 <code className="font-mono">/link</code> 配对码后，4 个 Bot 都会自动认得你（记得在 Telegram 对其它 Bot 也点一次 Start）。
                  </p>
                </div>
                <span
                  className={`text-xs font-medium whitespace-nowrap ${
                    status?.linkedAccount ? 'text-[#166534]' : 'text-[#5E5B56]'
                  }`}
                >
                  {status?.linkedAccount ? 'Linked' : 'Not linked'}
                </span>
              </div>

              {status?.linkedAccount ? (
                <div className="space-y-4">
                  <div className="p-4 bg-[#EEF4F0]/60 border border-[#1B4332]/20 rounded-lg text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[#5E5B56]">Connected User</span>
                      <span className="font-semibold text-[#1A1918]">
                        {status.linkedAccount.firstName}
                        {status.linkedAccount.username
                          ? ` (@${status.linkedAccount.username})`
                          : ''}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#5E5B56]">Linked On</span>
                      <span className="font-mono tabular-nums text-[#3E3C38]">
                        {new Date(status.linkedAccount.linkedAt).toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleUnlink()}
                    disabled={busyAction === 'unlink'}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#B91C1C] bg-white border border-[#FECACA] hover:bg-[#FEF2F2] rounded-lg transition-colors cursor-pointer"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === 'unlink'
                        ? 'Disconnecting…'
                        : 'Disconnect Telegram Chat'}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {status?.activeCode && (
                    <div className="p-4 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-[11px] text-[#5E5B56] mb-1">
                          Send this command to either of your bots:
                        </p>
                        <code className="font-mono text-base font-semibold text-[#1B4332] tracking-wide">
                          /link {status.activeCode.code}
                        </code>
                        <p className="text-[11px] text-[#7A766F] font-mono tabular-nums mt-1">
                          Expires at{' '}
                          {new Date(status.activeCode.expiresAt).toLocaleTimeString('en-US', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyCommand(status.activeCode!.code)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#1A1918] bg-white border border-[#D5D1C8] hover:border-[#1B4332] rounded-lg transition-colors cursor-pointer"
                      >
                        {copiedCode ? (
                          <Check className="w-3.5 h-3.5 text-[#166534]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleGenerateCode()}
                    disabled={busyAction === 'code'}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === 'code'
                        ? 'Generating…'
                        : status?.activeCode
                        ? 'Generate Fresh Pairing Code'
                        : 'Generate Pairing Code'}
                    </span>
                  </button>
                </div>
              )}
            </section>

            {/* Step 3: Bot Commands & Upload Guide */}
            <section className="bg-white border border-[#E5E2DC] rounded-xl p-6">
              <h2 className="font-editorial text-xl font-semibold text-[#1A1918] mb-3">
                03. Dual-Bot Commands, 🎙️ Voice Messages &amp; 5-Min x3 Auto-Retry Guide
              </h2>
              <div className="space-y-2.5 text-xs text-[#3E3C38]">
                <div className="p-3 bg-[#EEF4F0]/70 border border-[#1B4332]/20 rounded-lg">
                  <p className="font-semibold text-[#1B4332] mb-0.5">
                    🎙️ Telegram 语音消息直通 (Voice Message Support · 双 Bot 均支持)
                  </p>
                  <p className="text-[#3E3C38] leading-relaxed">
                    不用打字！直接在 Telegram 按住麦克风发<strong>语音消息</strong>（支持华语、英文、粤语、马来文混讲）：
                    <br />• 对 <strong>Reminder Bot</strong> 发语音：“提醒我今天12点半吃饭”、“我还在忙，多5分钟再提醒一次”、“收到”
                    <br />• 对 <strong>Knowledge Bot</strong> 发语音：“记笔记 Work 明天开会讨论Q4预算” 或直接语音提问检索你的笔记！
                  </p>
                </div>
                <div className="p-3 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg">
                  <p className="font-semibold text-[#1A1918] mb-0.5">
                    ⏰ Bot #2 (Reminder Bot): 快捷代号 1/2/3/0 · 仅闹钟响显示按钮 · 5分钟未回应自动追呼3次
                  </p>
                  <code className="font-mono text-[#1B4332] block">
                    1 / 今天 · 2 / 明天 · 3 / 后天 · 0 (7天分7条发送) · /done &lt;编号&gt; · /edit &lt;编号&gt; &lt;新内容&gt; · /delete &lt;编号&gt;
                  </code>
                  <p className="text-[#5E5B56] mt-1">
                    平时查看列表不显示按钮（无任务显示<strong>暂时无待办</strong>）；<strong>只有闹钟响时</strong>才显示 <code className="font-mono">[✅ 完成] [⏰ +5分钟] [⏰ +15分钟]</code>。
                  </p>
                </div>
                <div className="p-3 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg">
                  <p className="font-semibold text-[#1A1918] mb-0.5">
                    📚 Bot #1 (Knowledge Base Bot): 笔记、网页收藏、PDF 与 &lt;15 MB 文档上传
                  </p>
                  <code className="font-mono text-[#1B4332] block">
                    /note [Collection] Title | Content #tag · /clip https://... [Collection] #tag
                  </code>
                  <p className="text-[#5E5B56] mt-1">
                    直接提问即可检索知识库；发送任意 <strong>PDF (.pdf)</strong>、<strong>Image</strong>、<strong>Word (.docx)</strong>、<strong>PowerPoint (.pptx)</strong>、<strong>Text</strong>、<strong>Markdown</strong> (&lt;15 MB) 或<strong>网页链接 URL</strong> 自动解析并存入你的知识库。
                  </p>
                </div>
              </div>
            </section>
          </div>

          {/* Right Column: Interactive Telegram Bot Preview */}
          <div className="lg:col-span-5">
            <input
              ref={sandboxFileInputRef}
              type="file"
              accept={ACCEPTED_FILE_TYPES}
              onChange={(e) => void handleSandboxFileSelected(e)}
              className="hidden"
            />
            <div className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden flex flex-col h-[680px]">
              <div className="px-4 py-3 bg-[#1B4332] text-white space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-semibold">
                      {sandboxRole === 'agent'
                        ? status?.bot.agentBot?.username
                          ? `🧠 @${status.bot.agentBot.username}`
                          : '🧠 Free-Chat AI Agent Bot (#4) Preview'
                        : sandboxRole === 'project'
                        ? status?.bot.projectBot?.username
                          ? `🗂️ @${status.bot.projectBot.username}`
                          : '🗂️ Project To-Do Bot Preview'
                        : sandboxRole === 'reminder'
                        ? status?.bot.reminderBot?.username
                          ? `⏰ @${status.bot.reminderBot.username}`
                          : '⏰ Reminder Bot Preview'
                        : sandboxRole === 'knowledge'
                        ? status?.bot.username
                          ? `📚 @${status.bot.username}`
                          : '📚 Knowledge Bot Preview'
                        : status?.bot.username
                        ? `@${status.bot.username}`
                        : 'KnowledgeBot Preview'}
                    </p>
                    <p className="text-[11px] text-white/75 font-mono tabular-nums">
                      {status?.stats.noteCount ?? notes.length} indexed notes · Multi-Bot Sandbox
                    </p>
                  </div>
                  <span className="text-[11px] text-white/80">Live Sandbox</span>
                </div>

                {/* Sandbox Bot Role Switcher */}
                <div className="flex items-center gap-1 bg-black/20 p-1 rounded-lg text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSandboxRole('unified')}
                    className={`flex-1 py-1 px-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                      sandboxRole === 'unified'
                        ? 'bg-white text-[#1B4332]'
                        : 'text-white/80 hover:text-white'
                    }`}
                  >
                    全能
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxRole('knowledge')}
                    className={`flex-1 py-1 px-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                      sandboxRole === 'knowledge'
                        ? 'bg-white text-[#1B4332]'
                        : 'text-white/80 hover:text-white'
                    }`}
                  >
                    📚 Bot#1
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxRole('reminder')}
                    className={`flex-1 py-1 px-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                      sandboxRole === 'reminder'
                        ? 'bg-white text-[#1B4332]'
                        : 'text-white/80 hover:text-white'
                    }`}
                  >
                    ⏰ Bot#2
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxRole('project')}
                    className={`flex-1 py-1 px-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                      sandboxRole === 'project'
                        ? 'bg-white text-[#1B4332]'
                        : 'text-white/80 hover:text-white'
                    }`}
                  >
                    🗂️ Bot#3
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxRole('agent')}
                    className={`flex-1 py-1 px-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                      sandboxRole === 'agent'
                        ? 'bg-white text-[#1B4332]'
                        : 'text-white/80 hover:text-white'
                    }`}
                  >
                    🧠 Bot#4 自由
                  </button>
                </div>
              </div>

              {/* Chat Bubbles */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#FAF9F6]">
                {sandboxMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${
                      msg.sender === 'user' ? 'items-end' : 'items-start'
                    }`}
                  >
                    <div
                      className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                        msg.sender === 'user'
                          ? 'bg-[#1B4332] text-white'
                          : 'bg-white border border-[#E5E2DC] text-[#1A1918]'
                      }`}
                    >
                      {msg.text}

                      {msg.sender === 'bot' &&
                        msg.text.includes('待确认写入数据库') && (
                          <div className="mt-2.5 pt-2 border-t border-[#E5E2DC] flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void sendSandboxMessage('确认')}
                              disabled={sandboxSending}
                              className="flex-1 py-1.5 px-2.5 text-[11px] font-semibold text-[#166534] bg-[#DCFCE7] hover:bg-[#BBF7D0] disabled:opacity-50 rounded-md transition-colors cursor-pointer text-center"
                            >
                              ✅ 确认存入 DB
                            </button>
                            <button
                              type="button"
                              onClick={() => void sendSandboxMessage('取消')}
                              disabled={sandboxSending}
                              className="flex-1 py-1.5 px-2.5 text-[11px] font-semibold text-[#B91C1C] bg-[#FEE2E2] hover:bg-[#FECACA] disabled:opacity-50 rounded-md transition-colors cursor-pointer text-center"
                            >
                              ❌ 取消暂不保存
                            </button>
                          </div>
                        )}

                      {msg.citations && msg.citations.length > 0 && (
                        <div className="mt-2.5 pt-2 border-t border-[#E5E2DC] space-y-1">
                          {msg.citations.map((cit) => (
                            <button
                              key={`${msg.id}-${cit.index}-${cit.noteId}`}
                              type="button"
                              onClick={() => onOpenNote(cit.noteId)}
                              className="w-full flex items-center justify-between gap-2 text-left text-[11px] text-[#1B4332] hover:underline cursor-pointer"
                            >
                              <span className="truncate">
                                [{cit.index}] {cit.noteTitle}
                              </span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <span className="text-[10px] font-mono tabular-nums text-[#8A867E] mt-1 px-1">
                      {msg.timestamp}
                    </span>
                  </div>
                ))}

                {sandboxSending && (
                  <div className="text-xs text-[#5E5B56] px-1">
                    Bot is processing…
                  </div>
                )}
              </div>

              {/* Quick Command Bar */}
              <div className="px-3.5 py-2 border-t border-[#E5E2DC] bg-white flex items-center gap-1.5 overflow-x-auto">
                {sandboxRole === 'agent' ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void sendSandboxMessage(
                          '帮我看看数据库里现在有哪些工作项目待办和笔记，给我一个总结建议'
                        )
                      }
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      🔍 查DB项目与笔记总结
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void sendSandboxMessage(
                          '我们讨论一下 b2c 项目的优化方案，然后帮我准备一篇总结笔记存入 Work 分类'
                        )
                      }
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      📝 讨论并提议存笔记
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('确认')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#166534] bg-[#DCFCE7] hover:bg-[#BBF7D0] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      ✅ 确认存入 DB
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('取消')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#B91C1C] bg-[#FEE2E2] hover:bg-[#FECACA] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      ❌ 取消写入
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/pending')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#3E3C38] bg-[#F2F0EB] hover:bg-[#E5E2DC] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /pending
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/clear')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#3E3C38] bg-[#F2F0EB] hover:bg-[#E5E2DC] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /clear (清空记忆)
                    </button>
                  </>
                ) : sandboxRole === 'project' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/0')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#166534] bg-[#DCFCE7] hover:bg-[#BBF7D0] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /0 (全部项目分条)
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/1')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /1 (查项目#1)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void sendSandboxMessage(
                          'b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。'
                        )
                      }
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      + b2c两个待办示例
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/done 1-1')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /done 1-1
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/edit 1-2 明天15:00')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /edit 1-2 明天15:00
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/projects')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#3E3C38] bg-[#F2F0EB] hover:bg-[#E5E2DC] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /projects
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('1')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      1 (今天)
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('2')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      2 (明天)
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('3')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      3 (后天)
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('0')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono font-semibold text-[#166534] bg-[#DCFCE7] hover:bg-[#BBF7D0] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      0 (7天分7条)
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('提醒我今天1230吃饭')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      + 提醒1230吃饭
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/edit 1 明天 14:30')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /edit 1 明天14:30
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendSandboxMessage('/delete 1')}
                      disabled={sandboxSending}
                      className="px-2.5 py-1 text-[11px] font-mono text-[#3E3C38] bg-[#F2F0EB] hover:bg-[#E5E2DC] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      /delete 1
                    </button>
                  </>
                )}
              </div>

              {/* Sandbox Message, Voice Recorder & File Upload Composer */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendSandboxMessage(sandboxInput);
                }}
                className="p-3 border-t border-[#E5E2DC] bg-white flex items-center gap-2"
              >
                <button
                  type="button"
                  onClick={() => sandboxFileInputRef.current?.click()}
                  disabled={sandboxSending || isRecordingVoice}
                  title="Upload Image, Word, PowerPoint, Text, Markdown, or Voice Audio file (<15MB) to bot"
                  className="p-2 text-[#5E5B56] hover:text-[#1B4332] bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleVoiceRecording()}
                  disabled={sandboxSending}
                  title={
                    isRecordingVoice
                      ? '点击停止录音并发送语音消息'
                      : '🎙️ 点击录制 Telegram 语音消息 (Voice Message)'
                  }
                  className={`p-2 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                    isRecordingVoice
                      ? 'bg-[#FEE2E2] border-[#FECACA] text-[#B91C1C] animate-pulse'
                      : 'text-[#5E5B56] hover:text-[#1B4332] bg-[#FAF9F6] border border-[#E5E2DC]'
                  }`}
                >
                  {isRecordingVoice ? (
                    <Square className="w-3.5 h-3.5" />
                  ) : (
                    <Mic className="w-3.5 h-3.5" />
                  )}
                </button>
                <input
                  type="text"
                  value={sandboxInput}
                  onChange={(e) => setSandboxInput(e.target.value)}
                  placeholder={
                    isRecordingVoice
                      ? '🎙️ 正在录音…再次点击左侧红色方块即可发送语音'
                      : '文字输入，或点左侧🎙️麦克风发语音（如“提醒我12点半吃饭”）…'
                  }
                  className="flex-1 px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
                />
                <button
                  type="submit"
                  disabled={sandboxSending || isRecordingVoice || !sandboxInput.trim()}
                  aria-label="Send Telegram test message"
                  className="p-2 bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-40 text-white rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
