import crypto from 'crypto';
import {
  MAX_ATTACHMENT_BYTES,
  parseDocumentBuffer,
} from './documentParser.ts';
import {
  extractNaturalDateFromText,
  fetchAndSummarizeWebUrl,
  generateGroundedAnswer,
  getMalaysiaDateTime,
  getTomorrowMalaysiaDate,
  getWeekdayLabelForDateStr,
  looksLikeReminderIntent,
  looksLikeScheduleConfigIntent,
  looksLikeSnoozeIntent,
  parseProjectTaskEditFromText,
  parseProjectTasksFromText,
  parseReminderEditFromText,
  parseReminderFromText,
  parseScheduleConfigFromText,
  parseSnoozeRequest,
  runFreeChatAgentTurn,
  subtractFiveMinutes,
  transcribeVoiceAudioBuffer,
  type RetrievedSource,
} from './gemini.ts';
import {
  acknowledgeAllAwaitingProjectTasks,
  acknowledgeAllAwaitingReminders,
  acknowledgeReminderById,
  addTagsToNoteFromTelegram,
  appendAgentMessage,
  clearAgentMessages,
  clearProjectTaskSnoozeAndMarkAlerted,
  clearReminderSnoozeAndMarkAlerted,
  completeProjectTaskByCode,
  completeReminderByIndexOrQuery,
  createAgentPendingAction,
  createCollectionFromTelegram,
  createNoteFromTelegram,
  createProjectTask,
  createReminder,
  deleteProjectTaskByCode,
  deleteReminder,
  deleteReminderByIndexOrQuery,
  executeAndApproveAgentPendingAction,
  findOrCreateProjectByName,
  findPendingProjectTaskByCode,
  findPendingReminderByIndexOrQuery,
  getAgentMessages,
  getAllTelegramLinks,
  getCompletedRemindersInLastDays,
  getPendingAgentActions,
  getPendingRemindersDueOnOrBefore,
  getPendingRemindersForExactDate,
  getPendingRemindersForUser,
  getPendingRemindersInDateRange,
  getProjectByNumber,
  getTelegramLinkByChat,
  getTelegramLinkByUser,
  getTelegramLinksByUser,
  getUserCollectionsSummary,
  getUserIndexStats,
  getUserProjects,
  getUserProjectTasks,
  getUserReminderSettings,
  getUserTagsSummary,
  hasDigestBeenSent,
  markDigestSent,
  markProjectTaskPreNotified,
  markReminderPreNotified,
  recordProjectTaskAutoRetry,
  recordReminderAutoRetry,
  recordTelegramActivity,
  redeemPairingCode,
  rejectAgentPendingAction,
  rejectAllPendingAgentActions,
  retrieveRelevantChunks,
  saveAttachmentFile,
  searchNotesForAgent,
  setProjectTaskStatus,
  setReminderStatus,
  snoozeProjectTaskById,
  snoozeReminderById,
  snoozeReminderByQueryOrLatest,
  syncTelegramLinkUsername,
  unlinkTelegramByChat,
  updateProjectTask,
  updateReminder,
  updateUserReminderSettings,
  type ProjectTaskRecord,
  type ReminderRecord,
  type WorkProjectRecord,
} from './store.ts';

const fallbackWebhookSecret = crypto.randomBytes(24).toString('hex');

export type TelegramBotRole = 'unified' | 'knowledge' | 'reminder' | 'project' | 'agent';

export function getTelegramToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

export function getReminderTelegramToken(): string {
  const dedicated = (process.env.TELEGRAM_REMINDER_BOT_TOKEN || '').trim();
  const primary = getTelegramToken();
  if (dedicated && dedicated !== primary) {
    return dedicated;
  }
  return '';
}

export function isDualBotConfigured(): boolean {
  return Boolean(getTelegramToken() && getReminderTelegramToken());
}

export function getProjectTelegramToken(): string {
  const dedicated = (process.env.TELEGRAM_PROJECT_BOT_TOKEN || '').trim();
  const primary = getTelegramToken();
  const reminder = getReminderTelegramToken();
  if (dedicated && dedicated !== primary && dedicated !== reminder) {
    return dedicated;
  }
  return '';
}

export function isProjectBotConfigured(): boolean {
  return Boolean(getProjectTelegramToken());
}

export function getAgentTelegramToken(): string {
  const dedicated = (process.env.TELEGRAM_AGENT_BOT_TOKEN || '').trim();
  const primary = getTelegramToken();
  const reminder = getReminderTelegramToken();
  const project = getProjectTelegramToken();
  if (
    dedicated &&
    dedicated !== primary &&
    dedicated !== reminder &&
    dedicated !== project
  ) {
    return dedicated;
  }
  return '';
}

export function isAgentBotConfigured(): boolean {
  return Boolean(getAgentTelegramToken());
}

/**
 * Returns the bot token responsible for sending Reminder notifications (Bot #2 if configured, else Bot #1).
 */
export function getActiveReminderDeliveryToken(): string {
  return getReminderTelegramToken() || getTelegramToken();
}

/**
 * Returns the bot token responsible for sending Work Project To-Do notifications (Bot #3 if configured, else Bot #2, else Bot #1).
 */
export function getActiveProjectDeliveryToken(): string {
  return getProjectTelegramToken() || getReminderTelegramToken() || getTelegramToken();
}

/**
 * Returns the bot token responsible for Bot #4 Free-Chat Agent responses.
 */
export function getActiveAgentDeliveryToken(): string {
  return getAgentTelegramToken() || getTelegramToken();
}

export function getWebhookSecret(
  botType: 'primary' | 'reminder' | 'project' | 'agent' = 'primary'
): string {
  const configured = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (configured) return configured;
  const token =
    botType === 'agent'
      ? getActiveAgentDeliveryToken()
      : botType === 'project'
      ? getActiveProjectDeliveryToken()
      : botType === 'reminder'
      ? getActiveReminderDeliveryToken()
      : getTelegramToken();
  if (token) {
    return crypto
      .createHmac('sha256', token)
      .update(`knowledgebot-webhook-${botType}`)
      .digest('hex')
      .slice(0, 48);
  }
  return fallbackWebhookSecret;
}

export function verifyWebhookSecretHeader(
  headerValue: string | undefined,
  botType: 'primary' | 'reminder' | 'project' | 'agent' = 'primary'
): boolean {
  const expected = getWebhookSecret(botType);
  if (!headerValue || !expected) return false;
  const a = Buffer.from(headerValue);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface SingleBotStatusInfo {
  configured: boolean;
  role: 'unified' | 'knowledge' | 'reminder' | 'project' | 'agent';
  username: string | null;
  firstName: string | null;
  webhookUrl: string | null;
  webhookRegistered: boolean;
  pollingActive: boolean;
  lastPollError: string | null;
}

export interface TelegramBotInfo extends SingleBotStatusInfo {
  dualBotMode: boolean;
  reminderBot: SingleBotStatusInfo;
  projectBot: SingleBotStatusInfo;
  agentBot: SingleBotStatusInfo;
}

export interface IncomingTelegramPayload {
  chat?: {
    id?: number | string;
    type?: 'private' | 'group' | 'supergroup' | 'channel';
    title?: string;
  };
  text?: string;
  caption?: string;
  from?: { id?: number | string; username?: string; first_name?: string; is_bot?: boolean };
  new_chat_members?: Array<{
    id?: number | string;
    is_bot?: boolean;
    username?: string;
    first_name?: string;
  }>;
  group_chat_created?: boolean;
  supergroup_chat_created?: boolean;
  voice?: {
    file_id: string;
    mime_type?: string;
    file_size?: number;
    duration?: number;
  };
  audio?: {
    file_id: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
    duration?: number;
  };
  document?: {
    file_id: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
  photo?: Array<{
    file_id: string;
    file_size?: number;
    width?: number;
    height?: number;
  }>;
}

/**
 * Strips `@bot_username` suffixes from Telegram group commands (e.g. `/start@my_bot` -> `/start`,
 * `/link@my_bot KB-123456` -> `/link KB-123456`, `/1@my_bot` -> `/1`) and strips leading `@bot_username`
 * mentions (e.g. `@my_bot 提醒我12点吃饭` -> `提醒我12点吃饭`) so all natural-language and slash commands
 * work identically in Telegram group chats and private chats.
 */
function normalizeTelegramGroupText(rawText: string): string {
  if (!rawText) return '';
  let text = rawText.trim();
  // 1. Strip leading `@bot_username` mention first (e.g. `@my_bot /link@my_bot KB-123456` or `@my_bot 提醒我...`)
  text = text.replace(/^@[a-zA-Z0-9_]{3,}\s*[:：，,]?\s*/, '');
  // 2. Strip @botname from leading slash command: `/cmd@bot_username args` -> `/cmd args`
  text = text.replace(/^(\/[a-zA-Z0-9_]+)@[a-zA-Z0-9_]+(?=\s|$)/, '$1');
  // 3. Strip trailing `@xxx_bot` mention at the end of a group message (e.g. `提醒我12点吃饭 @my_reminder_bot`)
  text = text.replace(/\s+@[a-zA-Z0-9_]+bot\b\s*$/i, '');
  return text.trim();
}

export interface IncomingTelegramChatMemberUpdated {
  chat?: {
    id?: number | string;
    type?: string;
    title?: string;
  };
  from?: {
    username?: string;
    first_name?: string;
  };
  old_chat_member?: {
    status?: string;
    user?: { id?: number; is_bot?: boolean; username?: string };
  };
  new_chat_member?: {
    status?: string;
    user?: { id?: number; is_bot?: boolean; username?: string };
  };
}

export interface IncomingTelegramCallbackQuery {
  id: string;
  data?: string;
  from?: { username?: string; first_name?: string };
  message?: {
    message_id?: number;
    chat?: { id?: number | string };
  };
}

export interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

interface BotPollingState {
  active: boolean;
  offset: number;
  abortController: AbortController | null;
  lastError: string | null;
}

const primaryPolling: BotPollingState = {
  active: false,
  offset: 0,
  abortController: null,
  lastError: null,
};

const reminderPolling: BotPollingState = {
  active: false,
  offset: 0,
  abortController: null,
  lastError: null,
};

const projectPolling: BotPollingState = {
  active: false,
  offset: 0,
  abortController: null,
  lastError: null,
};

const agentPolling: BotPollingState = {
  active: false,
  offset: 0,
  abortController: null,
  lastError: null,
};

export function getPollingStatus(): { pollingActive: boolean; lastPollError: string | null } {
  return {
    pollingActive:
      primaryPolling.active ||
      reminderPolling.active ||
      projectPolling.active ||
      agentPolling.active,
    lastPollError:
      primaryPolling.lastError ||
      reminderPolling.lastError ||
      projectPolling.lastError ||
      agentPolling.lastError,
  };
}

export function stopTelegramPolling(): void {
  primaryPolling.active = false;
  primaryPolling.lastError = null;
  if (primaryPolling.abortController) {
    primaryPolling.abortController.abort();
    primaryPolling.abortController = null;
  }
  reminderPolling.active = false;
  reminderPolling.lastError = null;
  if (reminderPolling.abortController) {
    reminderPolling.abortController.abort();
    reminderPolling.abortController = null;
  }
  projectPolling.active = false;
  projectPolling.lastError = null;
  if (projectPolling.abortController) {
    projectPolling.abortController.abort();
    projectPolling.abortController = null;
  }
  agentPolling.active = false;
  agentPolling.lastError = null;
  if (agentPolling.abortController) {
    agentPolling.abortController.abort();
    agentPolling.abortController = null;
  }
}

/**
 * Alarm-only buttons: ONLY shown when an alarm actually rings (5-min advance alert, snooze alert, or 5-min auto-retry).
 * Never shown on task lists, digests, or creation confirmations. No "收到" and no "删除" button here.
 */
function buildAlarmButtons(rem: ReminderRecord): InlineKeyboardButton[][] {
  return [
    [
      { text: `✅ 完成`, callback_data: `done_rem:${rem.id}` },
      { text: `⏰ +5分钟`, callback_data: `snooze_rem:${rem.id}:5` },
      { text: `⏰ +15分钟`, callback_data: `snooze_rem:${rem.id}:15` },
    ],
  ];
}

function buildProjectTaskAlarmButtons(task: ProjectTaskRecord): InlineKeyboardButton[][] {
  return [
    [
      { text: `✅ 完成 (${task.displayCode})`, callback_data: `ptask_done:${task.id}` },
      { text: `⏰ +5分钟`, callback_data: `ptask_snooze:${task.id}:5` },
      { text: `⏰ +15分钟`, callback_data: `ptask_snooze:${task.id}:15` },
    ],
  ];
}

export async function handleIncomingTelegramPayload(
  message: IncomingTelegramPayload,
  botType: 'primary' | 'reminder' | 'project' | 'agent' = 'primary'
): Promise<void> {
  const token =
    botType === 'agent'
      ? getActiveAgentDeliveryToken()
      : botType === 'project'
      ? getActiveProjectDeliveryToken()
      : botType === 'reminder'
      ? getActiveReminderDeliveryToken()
      : getTelegramToken();
  const role: TelegramBotRole =
    botType === 'agent'
      ? 'agent'
      : botType === 'project'
      ? 'project'
      : isDualBotConfigured()
      ? botType === 'reminder'
        ? 'reminder'
        : 'knowledge'
      : 'unified';

  const chatId = message?.chat?.id !== undefined ? String(message.chat.id) : '';
  if (!chatId) return;

  const chatType = message?.chat?.type || (chatId.startsWith('-') ? 'group' : 'private');
  const isGroupChat = chatType === 'group' || chatType === 'supergroup' || chatId.startsWith('-');
  const groupTitle = typeof message?.chat?.title === 'string' ? message.chat.title.trim() : '';

  const username = typeof message?.from?.username === 'string' ? message.from.username : '';
  const senderFirstName =
    typeof message?.from?.first_name === 'string' ? message.from.first_name : 'User';
  const firstName = isGroupChat && groupTitle ? groupTitle : senderFirstName;
  const rawText = typeof message?.text === 'string' ? message.text : '';
  const text = normalizeTelegramGroupText(rawText);
  const rawCaption = typeof message?.caption === 'string' ? message.caption : '';
  const caption = normalizeTelegramGroupText(rawCaption);

  // If the bot was just added to a Telegram Group or a new group was created with the bot, send an immediate setup & usage guide!
  const addedBots = Array.isArray(message.new_chat_members)
    ? message.new_chat_members.filter((m) => m?.is_bot)
    : [];
  if (
    isGroupChat &&
    !text &&
    !message.voice &&
    !message.audio &&
    !message.document &&
    !message.photo &&
    (addedBots.length > 0 || message.group_chat_created || message.supergroup_chat_created)
  ) {
    await sendDeduplicatedGroupWelcome(chatId, groupTitle, botType, token, false);
    return;
  }

  const isAudioDoc = Boolean(
    message.document?.mime_type && message.document.mime_type.toLowerCase().startsWith('audio/')
  );

  // Handle Telegram Voice Messages & Audio Files on all 4 Bots
  if (message.voice || message.audio || isAudioDoc) {
    const voicePayload = message.voice || message.audio || message.document;
    if (voicePayload) {
      const reply = await processTelegramVoiceMessage({
        chatId,
        username,
        firstName,
        caption,
        voiceFileId: voicePayload.file_id,
        mimeType: voicePayload.mime_type || 'audio/ogg',
        fileSize: voicePayload.file_size,
        botRole: role,
        tokenOverride: token,
      });
      await sendTelegramHtmlMessage(chatId, reply.htmlText, reply.inlineKeyboard, token);
      if (reply.extraMessages && reply.extraMessages.length > 0) {
        for (const extra of reply.extraMessages) {
          await sendTelegramHtmlMessage(chatId, extra.htmlText, undefined, token);
        }
      }
      return;
    }
  }

  if (message.document || (Array.isArray(message.photo) && message.photo.length > 0)) {
    if (role === 'reminder') {
      await sendTelegramHtmlMessage(
        chatId,
        '🤖 <b>这是你的专属日程提醒 Bot (Reminder Bot)</b>\n上传文档与知识库笔记请发送给你的 <b>Knowledge Base Bot</b>；在这里你可以直接发送文字或<b>🎙️语音消息</b>（如语音说“提醒我1230吃饭”或“今天”）。',
        undefined,
        token
      );
      return;
    }
    if (role === 'project') {
      await sendTelegramHtmlMessage(
        chatId,
        '🗂️ <b>这是你的专属工作项目待办 Bot (Project To-Do Bot #3)</b>\n上传文档与知识库笔记请发送给你的 <b>Knowledge Base Bot</b>；在这里你可以直接发送文字或<b>🎙️语音消息</b>（如说“b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。”或输入 <code>/1</code>、<code>/0</code>）。',
        undefined,
        token
      );
      return;
    }
    const reply = await processTelegramFileUpload({
      chatId,
      username,
      firstName,
      caption,
      document: message.document,
      photo: message.photo,
      botRole: role,
      tokenOverride: token,
    });
    await sendTelegramHtmlMessage(chatId, reply.htmlText, reply.inlineKeyboard, token);
    if (reply.extraMessages && reply.extraMessages.length > 0) {
      for (const extra of reply.extraMessages) {
        await sendTelegramHtmlMessage(chatId, extra.htmlText, undefined, token);
      }
    }
    return;
  }

  if (!text) return;

  const reply = await processTelegramMessage({
    chatId,
    username,
    firstName,
    text,
    isSimulated: false,
    botRole: role,
  });
  await sendTelegramHtmlMessage(chatId, reply.htmlText, reply.inlineKeyboard, token);
  if (reply.extraMessages && reply.extraMessages.length > 0) {
    for (const extra of reply.extraMessages) {
      await sendTelegramHtmlMessage(chatId, extra.htmlText, undefined, token);
    }
  }
}

const recentGroupWelcomeByChatBot = new Map<string, number>();

async function sendDeduplicatedGroupWelcome(
  chatId: string,
  groupTitle: string,
  botType: string,
  token: string,
  isAdminPromotion: boolean
): Promise<void> {
  const dedupeKey = `${chatId}:${botType}:${isAdminPromotion ? 'admin' : 'join'}`;
  const now = Date.now();
  const prev = recentGroupWelcomeByChatBot.get(dedupeKey) || 0;
  if (now - prev < 10_000) {
    return;
  }
  recentGroupWelcomeByChatBot.set(dedupeKey, now);

  const existingLink = getTelegramLinkByChat(chatId);
  if (isAdminPromotion) {
    const adminHtml = [
      `🎉 <b>本 Bot 已升级为群组「${escapeHtml(groupTitle || '本群')}」管理员 (Admin)！</b>`,
      `✅ 现在无需加 <code>/</code> 或 <code>@Bot</code>，群成员可以直接在群里发送普通文字或 🎙️ 语音消息！`,
      existingLink
        ? `🔗 当前群组已绑定账号，随时开始对话或添加提醒吧！`
        : `🔗 <b>下一步（绑定本群）：</b>请打开 KnowledgeBot 网页端 → <b>Telegram 机器人</b> → 点击「生成 6 位绑定配对码」，然后在群里发送：\n<code>/link KB-XXXXXX</code>`,
    ].join('\n');
    await sendTelegramHtmlMessage(chatId, adminHtml, undefined, token);
    return;
  }

  const welcomeHtml = [
    `👋 <b>你好！我已加入群组「${escapeHtml(groupTitle || '本群')}」</b>`,
    '',
    existingLink
      ? `✅ <b>本群已绑定账号</b>，群成员可以直接在群里发送指令或语音消息！`
      : `🔗 <b>第 1 步（绑定本群）：</b>请打开 KnowledgeBot 网页端 → <b>Telegram 机器人</b> → 点击「生成 6 位绑定配对码」，然后在群里发送：\n<code>/link KB-XXXXXX</code>`,
    '',
    `💡 <b>重要提示（让 Bot 在群里直接听懂普通说话 &amp; 语音）：</b>`,
    `Telegram 默认开启了群组隐私模式 (Group Privacy)，导致未设为管理员的 Bot 在群里只能收到 <code>/</code> 开头的指令。只需以下任选一种即可让 Bot 响应所有消息：`,
    `1️⃣ <b>最简单（推荐）：</b>在群设置里将本 Bot 设为 <b>群管理员 (Admin)</b>（开启后群里直接发文字或🎙️语音都能秒回！）`,
    `2️⃣ 或者在说话前加上 <code>/</code> 或 <code>@Bot名字</code>（例如：<code>/remind 12月19号 chun Yew wedding</code> 或 <code>@Bot 提醒我明天开会</code>）`,
    `3️⃣ 或者在 Telegram 打开 <code>@BotFather</code> → 发送 <code>/setprivacy</code> → 选择本 Bot → 选择 <code>Disable</code>`,
  ].join('\n');
  await sendTelegramHtmlMessage(chatId, welcomeHtml, undefined, token);
}

export async function handleIncomingTelegramChatMember(
  update: IncomingTelegramChatMemberUpdated,
  botType: 'primary' | 'reminder' | 'project' | 'agent' = 'primary'
): Promise<void> {
  const chatId = update?.chat?.id !== undefined ? String(update.chat.id) : '';
  if (!chatId) return;
  const chatType = typeof update?.chat?.type === 'string' ? update.chat.type : '';
  const isGroupChat = chatType === 'group' || chatType === 'supergroup' || chatId.startsWith('-');
  if (!isGroupChat) return;

  const groupTitle = typeof update?.chat?.title === 'string' ? update.chat.title.trim() : '';
  const oldStatus = update?.old_chat_member?.status || '';
  const newStatus = update?.new_chat_member?.status || '';

  const token =
    botType === 'agent'
      ? getActiveAgentDeliveryToken()
      : botType === 'project'
      ? getActiveProjectDeliveryToken()
      : botType === 'reminder'
      ? getActiveReminderDeliveryToken()
      : getTelegramToken();

  const justJoined =
    (oldStatus === 'left' || oldStatus === 'kicked' || !oldStatus) &&
    (newStatus === 'member' || newStatus === 'administrator');
  const justPromotedToAdmin = oldStatus === 'member' && newStatus === 'administrator';

  if (justJoined) {
    await sendDeduplicatedGroupWelcome(chatId, groupTitle, botType, token, false);
  } else if (justPromotedToAdmin) {
    await sendDeduplicatedGroupWelcome(chatId, groupTitle, botType, token, true);
  }
}

export async function handleIncomingTelegramCallbackQuery(
  query: IncomingTelegramCallbackQuery,
  botType: 'primary' | 'reminder' | 'project' | 'agent' = 'primary'
): Promise<void> {
  const token =
    botType === 'agent'
      ? getActiveAgentDeliveryToken()
      : botType === 'project'
      ? getActiveProjectDeliveryToken()
      : botType === 'reminder'
      ? getActiveReminderDeliveryToken()
      : getTelegramToken();
  const chatId =
    query?.message?.chat?.id !== undefined ? String(query.message.chat.id) : '';
  const data = typeof query?.data === 'string' ? query.data : '';

  const link = chatId ? getTelegramLinkByChat(chatId) : null;
  if (!chatId || !link) {
    if (token && query?.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callback_query_id: query.id }),
      }).catch(() => undefined);
    }
    return;
  }

  // Handlelegacy Acknowledge button click if clicked on an older message
  if (data.startsWith('ack_rem:')) {
    const reminderId = data.slice('ack_rem:'.length).trim();
    const acked = acknowledgeReminderById(link.userId, reminderId);

    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text: acked ? `已停止追呼：${acked.title}` : '已确认',
        }),
      }).catch(() => undefined);
    }
    return;
  }

  // Handle Snooze button click: snooze_rem:<reminderId>:<minutes>
  if (data.startsWith('snooze_rem:')) {
    const parts = data.split(':');
    const reminderId = parts[1] || '';
    const mins = Number.parseInt(parts[2] || '5', 10) || 5;
    const snoozed = snoozeReminderById(link.userId, reminderId, mins);

    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text: snoozed ? `⏰ 已延后 ${mins} 分钟再提醒：${snoozed.title}` : '无法延后该任务',
        }),
      }).catch(() => undefined);
    }

    if (snoozed && snoozed.snoozeUntil) {
      const targetMyt = getMalaysiaDateTime(snoozed.snoozeUntil);
      await sendTelegramHtmlMessage(
        chatId,
        `⏳ <b>已延后 ${mins} 分钟提醒：</b><b>${escapeHtml(snoozed.title)}</b>\n将在 <code>${targetMyt.timeStr} MYT</code> 再次响铃提醒你。`,
        undefined,
        token
      );
    }
    return;
  }

  // Handle Delete button click if triggered: del_rem:<reminderId>
  if (data.startsWith('del_rem:')) {
    const reminderId = data.slice('del_rem:'.length).trim();
    const removed = deleteReminder(link.userId, reminderId);
    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text: removed ? '🗑️ 已删除该提醒' : '该任务已删除或不存在',
        }),
      }).catch(() => undefined);
    }
    if (removed) {
      await sendTelegramHtmlMessage(chatId, `🗑️ <b>已删除该提醒任务。</b>`, undefined, token);
    }
    return;
  }

  // Handle Done button click: done_rem:<reminderId>
  if (data.startsWith('done_rem:')) {
    const reminderId = data.slice('done_rem:'.length).trim();
    const updated = setReminderStatus(link.userId, reminderId, 'completed');
    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text: updated ? `✅ 已标记完成：${updated.title}` : '该任务已完成或不存在',
        }),
      }).catch(() => undefined);
    }

    if (updated) {
      const myt = getMalaysiaDateTime();
      const remainingToday = getPendingRemindersDueOnOrBefore(link.userId, myt.dateStr);
      const nextRecLine = updated.nextRecurringReminder
        ? `\n🔁 <b>周期任务自动续期：</b>已自动生成下一期 <code>${updated.nextRecurringReminder.dueDate} (${escapeHtml(
            getWeekdayLabelForDateStr(updated.nextRecurringReminder.dueDate)
          )})${updated.nextRecurringReminder.dueTime ? ' ' + updated.nextRecurringReminder.dueTime : ''}</code>`
        : '';
      const remainingLine =
        remainingToday.length > 0
          ? `今日及逾期还剩 <b>${remainingToday.length}</b> 项待办。`
          : `🎉 今日及逾期待办已全部完成！`;

      await sendTelegramHtmlMessage(
        chatId,
        `✅ <b>已完成任务：</b><s>${escapeHtml(updated.title)}</s>${nextRecLine}\n${remainingLine}`,
        undefined,
        token
      );
    }
    return;
  }

  // Handle Project Task Snooze button click: ptask_snooze:<taskId>:<minutes>
  if (data.startsWith('ptask_snooze:')) {
    const parts = data.split(':');
    const taskId = parts[1] || '';
    const mins = Number.parseInt(parts[2] || '5', 10) || 5;
    const snoozed = snoozeProjectTaskById(link.userId, taskId, mins);

    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text: snoozed
            ? `⏰ 已延后 ${mins} 分钟再提醒：[${snoozed.projectName}] ${snoozed.title}`
            : '无法延后该任务',
        }),
      }).catch(() => undefined);
    }

    if (snoozed && snoozed.snoozeUntil) {
      const targetMyt = getMalaysiaDateTime(snoozed.snoozeUntil);
      await sendTelegramHtmlMessage(
        chatId,
        `⏳ <b>已延后 ${mins} 分钟提醒项目待办：</b><code>[${escapeHtml(snoozed.projectName)}]</code> <b>${escapeHtml(snoozed.title)}</b>\n将在 <code>${targetMyt.timeStr} MYT</code> 再次响铃提醒你。`,
        undefined,
        token
      );
    }
    return;
  }

  // Handle Project Task Done button click: ptask_done:<taskId>
  if (data.startsWith('ptask_done:')) {
    const taskId = data.slice('ptask_done:'.length).trim();
    const updated = setProjectTaskStatus(link.userId, taskId, 'completed');
    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text: updated
            ? `✅ 已完成项目待办：[${updated.projectName}] ${updated.title}`
            : '该任务已完成或不存在',
        }),
      }).catch(() => undefined);
    }

    if (updated) {
      const remainingInProj = getUserProjectTasks(link.userId, updated.projectId).filter(
        (t) => t.status === 'pending'
      );
      const remainingLine =
        remainingInProj.length > 0
          ? `项目 <b>#${updated.projectNumber} ${escapeHtml(updated.projectName)}</b> 还剩 <b>${remainingInProj.length}</b> 项待办（输入 <code>/${updated.projectNumber}</code> 查看）。`
          : `🎉 项目 <b>#${updated.projectNumber} ${escapeHtml(updated.projectName)}</b> 的待办已全部完成！`;

      await sendTelegramHtmlMessage(
        chatId,
        `✅ <b>已完成项目待办：</b><code>[#${updated.projectNumber} ${escapeHtml(updated.projectName)}]</code> <s>${escapeHtml(updated.title)}</s>\n${remainingLine}`,
        undefined,
        token
      );
    }
    return;
  }

  // Handle Bot #4 Agent Pending Action Approval / Rejection buttons
  if (data === 'agent_approve_all' || data.startsWith('agent_approve:')) {
    const targetId = data.startsWith('agent_approve:')
      ? data.slice('agent_approve:'.length).trim()
      : '';
    const pendingList = targetId
      ? getPendingAgentActions(link.userId).filter((a) => a.id === targetId)
      : getPendingAgentActions(link.userId);

    const results: string[] = [];
    for (const act of pendingList) {
      const res = await executeAndApproveAgentPendingAction(link.userId, act.id);
      if (res) {
        results.push(res.resultPlain);
      }
    }

    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text:
            results.length > 0
              ? `✅ 已确认并写入数据库 (${results.length} 项)`
              : '没有待确认的写入操作',
        }),
      }).catch(() => undefined);
    }

    if (results.length > 0) {
      const confirmMsg = `✅ <b>已根据你的授权写入数据库：</b>\n${results
        .map((r) => `• ${escapeHtml(r)}`)
        .join('\n')}`;
      appendAgentMessage(
        link.userId,
        'assistant',
        `[用户已点击确认写入数据库]\n${results.join('\n')}`
      );
      await sendTelegramHtmlMessage(chatId, confirmMsg, undefined, token);
    }
    return;
  }

  if (data === 'agent_reject_all' || data.startsWith('agent_reject:')) {
    const targetId = data.startsWith('agent_reject:')
      ? data.slice('agent_reject:'.length).trim()
      : '';
    let rejectedCount = 0;
    if (targetId) {
      const r = rejectAgentPendingAction(link.userId, targetId);
      if (r) rejectedCount = 1;
    } else {
      rejectedCount = rejectAllPendingAgentActions(link.userId);
    }

    if (token && query.id) {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: query.id,
          text: rejectedCount > 0 ? '❌ 已取消写入数据库' : '该提案已取消或处理',
        }),
      }).catch(() => undefined);
    }

    if (rejectedCount > 0) {
      appendAgentMessage(link.userId, 'assistant', '[用户已取消本次数据库写入提案]');
      await sendTelegramHtmlMessage(
        chatId,
        `❌ <b>已取消本次数据库写入（共 ${rejectedCount} 项未存入 DB）。</b>你可以继续和我讨论修改方案。`,
        undefined,
        token
      );
    }
    return;
  }
}

async function runPollingLoopForBot(
  token: string,
  state: BotPollingState,
  botType: 'primary' | 'reminder' | 'project' | 'agent'
): Promise<void> {
  let lastController: AbortController | null = null;
  let processingChain: Promise<void> = Promise.resolve();
  while (state.active) {
    const controller = new AbortController();
    lastController = controller;
    state.abortController = controller;
    let watchdogTimedOut = false;
    const watchdogTimer = setTimeout(() => {
      watchdogTimedOut = true;
      controller.abort();
    }, 35000);

    try {
      const params = new URLSearchParams({
        timeout: '25',
        allowed_updates: JSON.stringify(['message', 'callback_query', 'my_chat_member']),
      });
      if (state.offset > 0) {
        params.set('offset', String(state.offset));
      }

      const res = await fetch(
        `https://api.telegram.org/bot${token}/getUpdates?${params.toString()}`,
        {
          signal: controller.signal,
        }
      );
      clearTimeout(watchdogTimer);

      const data = (await res.json()) as {
        ok?: boolean;
        description?: string;
        error_code?: number;
        result?: Array<{
          update_id: number;
          message?: IncomingTelegramPayload;
          callback_query?: IncomingTelegramCallbackQuery;
          my_chat_member?: IncomingTelegramChatMemberUpdated;
        }>;
      };

      if (!data.ok) {
        state.lastError =
          data.description || `Telegram polling error (${data.error_code || res.status})`;
        if (data.error_code === 409) {
          console.warn(
            `Telegram polling (${botType}) 409 conflict detected; backing off 2s and auto-retrying...`
          );
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }

      state.lastError = null;
      const updates = data.result || [];
      if (updates.length > 0) {
        for (const update of updates) {
          state.offset = Math.max(state.offset, update.update_id + 1);
        }
        // Enqueue update processing asynchronously so the next getUpdates(?offset=state.offset) request
        // fires IMMEDIATELY (<5ms) and commits the offset on Telegram's server before Gemini finishes!
        const batch = [...updates];
        processingChain = processingChain.then(async () => {
          for (const update of batch) {
            try {
              if (update.message) {
                await handleIncomingTelegramPayload(update.message, botType);
              } else if (update.callback_query) {
                await handleIncomingTelegramCallbackQuery(update.callback_query, botType);
              } else if (update.my_chat_member) {
                await handleIncomingTelegramChatMember(update.my_chat_member, botType);
              }
            } catch (handleErr) {
              console.error(`Error handling polled Telegram update (${botType}):`, handleErr);
            }
          }
        });
      }
    } catch (err) {
      clearTimeout(watchdogTimer);
      if (!state.active) break;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort && !watchdogTimedOut) break;
      state.lastError = watchdogTimedOut
        ? 'Polling request timed out after 35s; reconnecting...'
        : err instanceof Error
        ? err.message
        : 'Network error during Telegram polling.';
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (lastController && state.abortController === lastController) {
    state.abortController = null;
  }
}

export async function startTelegramPolling(): Promise<{ pollingActive: boolean }> {
  const primaryToken = getTelegramToken();
  const reminderToken = getReminderTelegramToken();
  const projectToken = getProjectTelegramToken();
  const agentToken = getAgentTelegramToken();

  if (!primaryToken && !reminderToken && !projectToken && !agentToken) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured in Settings.');
  }

  const startSingleBotLoop = async (
    token: string,
    state: BotPollingState,
    botType: 'primary' | 'reminder' | 'project' | 'agent',
    label: string
  ) => {
    if (!token || state.active) return;
    try {
      const delRes = await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drop_pending_updates: false }),
      });
      const delData = (await delRes.json()) as { ok?: boolean; description?: string };
      if (!delData.ok) {
        state.lastError =
          delData.description || `Could not clear ${label} webhook to start polling.`;
        console.warn(`[Telegram] ${label} polling start warning: ${state.lastError}`);
        return;
      }
      state.lastError = null;
      state.active = true;
      console.log(`Telegram ${label} live polling started.`);
      void runPollingLoopForBot(token, state, botType);
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
      console.warn(`[Telegram] ${label} polling failed to initialize:`, state.lastError);
    }
  };

  await Promise.all([
    startSingleBotLoop(primaryToken, primaryPolling, 'primary', 'Primary Bot (#1)'),
    startSingleBotLoop(reminderToken, reminderPolling, 'reminder', 'Reminder Bot (#2)'),
    startSingleBotLoop(projectToken, projectPolling, 'project', 'Project Bot (#3)'),
    startSingleBotLoop(agentToken, agentPolling, 'agent', 'Free-Chat Agent Bot (#4)'),
  ]);

  return {
    pollingActive:
      primaryPolling.active ||
      reminderPolling.active ||
      projectPolling.active ||
      agentPolling.active,
  };
}

async function inspectSingleBot(
  token: string,
  expectedWebhookUrl: string | null,
  pollingState: BotPollingState,
  role: 'unified' | 'knowledge' | 'reminder' | 'project' | 'agent'
): Promise<SingleBotStatusInfo> {
  if (!token) {
    return {
      configured: false,
      role,
      username: null,
      firstName: null,
      webhookUrl: expectedWebhookUrl,
      webhookRegistered: false,
      pollingActive: false,
      lastPollError: null,
    };
  }

  try {
    const [meRes, hookRes] = await Promise.all([
      fetch(`https://api.telegram.org/bot${token}/getMe`),
      fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`),
    ]);

    const meData = (await meRes.json()) as {
      ok?: boolean;
      result?: { username?: string; first_name?: string };
    };
    const hookData = (await hookRes.json()) as {
      ok?: boolean;
      result?: { url?: string };
    };

    if (!meData.ok || !meData.result) {
      return {
        configured: false,
        role,
        username: null,
        firstName: null,
        webhookUrl: expectedWebhookUrl,
        webhookRegistered: false,
        pollingActive: pollingState.active,
        lastPollError: pollingState.lastError,
      };
    }

    const currentHookUrl = hookData.ok ? hookData.result?.url || '' : '';
    return {
      configured: true,
      role,
      username: meData.result.username || null,
      firstName: meData.result.first_name || null,
      webhookUrl: currentHookUrl || expectedWebhookUrl,
      webhookRegistered: Boolean(expectedWebhookUrl && currentHookUrl === expectedWebhookUrl),
      pollingActive: pollingState.active,
      lastPollError: pollingState.lastError,
    };
  } catch (err) {
    console.error('Telegram API status lookup failed:', err instanceof Error ? err.message : err);
    return {
      configured: false,
      role,
      username: null,
      firstName: null,
      webhookUrl: expectedWebhookUrl,
      webhookRegistered: false,
      pollingActive: pollingState.active,
      lastPollError: pollingState.lastError,
    };
  }
}

export async function getTelegramBotInfo(): Promise<TelegramBotInfo> {
  const primaryToken = getTelegramToken();
  const reminderToken = getReminderTelegramToken();
  const projectToken = getProjectTelegramToken();
  const agentToken = getAgentTelegramToken();
  const dualBotMode = Boolean(
    primaryToken && (reminderToken || projectToken || agentToken)
  );

  const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
  const primaryWebhookUrl = appUrl ? `${appUrl}/api/telegram/webhook` : null;
  const reminderWebhookUrl = appUrl ? `${appUrl}/api/telegram/webhook-reminder` : null;
  const projectWebhookUrl = appUrl ? `${appUrl}/api/telegram/webhook-project` : null;
  const agentWebhookUrl = appUrl ? `${appUrl}/api/telegram/webhook-agent` : null;

  const [primaryInfo, reminderInfo, projectInfo, agentInfo] = await Promise.all([
    inspectSingleBot(
      primaryToken,
      primaryWebhookUrl,
      primaryPolling,
      dualBotMode ? 'knowledge' : 'unified'
    ),
    inspectSingleBot(reminderToken, reminderWebhookUrl, reminderPolling, 'reminder'),
    inspectSingleBot(projectToken, projectWebhookUrl, projectPolling, 'project'),
    inspectSingleBot(agentToken, agentWebhookUrl, agentPolling, 'agent'),
  ]);

  return {
    ...primaryInfo,
    dualBotMode,
    reminderBot: reminderInfo,
    projectBot: projectInfo,
    agentBot: agentInfo,
  };
}

export async function registerTelegramWebhook(): Promise<{
  ok: boolean;
  webhookUrl: string;
  reminderWebhookUrl?: string;
  projectWebhookUrl?: string;
  agentWebhookUrl?: string;
  description?: string;
}> {
  const primaryToken = getTelegramToken();
  const reminderToken = getReminderTelegramToken();
  const projectToken = getProjectTelegramToken();
  const agentToken = getAgentTelegramToken();
  if (!primaryToken) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured in Settings > Secrets.');
  }

  stopTelegramPolling();

  const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
  if (!appUrl || appUrl === 'MY_APP_URL') {
    throw new Error('APP_URL is not available yet for webhook registration.');
  }

  const webhookUrl = `${appUrl}/api/telegram/webhook`;
  const secretToken = getWebhookSecret('primary');

  const res = await fetch(`https://api.telegram.org/bot${primaryToken}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secretToken,
      allowed_updates: ['message', 'callback_query', 'my_chat_member'],
    }),
  });

  const data = (await res.json()) as { ok?: boolean; description?: string };
  if (!data.ok) {
    throw new Error(data.description || 'Telegram rejected the webhook registration request.');
  }

  const registerSecondaryWebhook = async (
    token: string,
    url: string,
    secretToken: string,
    label: string
  ) => {
    const hookRes = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        secret_token: secretToken,
        allowed_updates: ['message', 'callback_query', 'my_chat_member'],
      }),
    });
    const hookData = (await hookRes.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
    };
    if (!hookRes.ok || !hookData.ok) {
      throw new Error(
        hookData.description || `Telegram rejected webhook registration for ${label}.`
      );
    }
  };

  let reminderWebhookUrl: string | undefined;
  if (reminderToken) {
    reminderWebhookUrl = `${appUrl}/api/telegram/webhook-reminder`;
    await registerSecondaryWebhook(
      reminderToken,
      reminderWebhookUrl,
      getWebhookSecret('reminder'),
      'Reminder Bot (#2)'
    );
  }

  let projectWebhookUrl: string | undefined;
  if (projectToken) {
    projectWebhookUrl = `${appUrl}/api/telegram/webhook-project`;
    await registerSecondaryWebhook(
      projectToken,
      projectWebhookUrl,
      getWebhookSecret('project'),
      'Project Bot (#3)'
    );
  }

  let agentWebhookUrl: string | undefined;
  if (agentToken) {
    agentWebhookUrl = `${appUrl}/api/telegram/webhook-agent`;
    await registerSecondaryWebhook(
      agentToken,
      agentWebhookUrl,
      getWebhookSecret('agent'),
      'Free-Chat Agent Bot (#4)'
    );
  }

  return {
    ok: true,
    webhookUrl,
    reminderWebhookUrl,
    projectWebhookUrl,
    agentWebhookUrl,
    description: data.description,
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function sendTelegramHtmlMessage(
  chatId: string,
  htmlText: string,
  inlineKeyboard?: InlineKeyboardButton[][],
  tokenOverride?: string
): Promise<void> {
  const token = tokenOverride || getTelegramToken();
  if (!token) return;

  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: htmlText.slice(0, 4000),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };

  if (inlineKeyboard && inlineKeyboard.length > 0) {
    payload.reply_markup = {
      inline_keyboard: inlineKeyboard,
    };
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const body = await res.text();
      console.warn('Telegram HTML sendMessage failed, retrying as plain text:', res.status, body);
      const plainFallback = htmlText
        .replace(/<\/?(?:b|strong|i|em|u|ins|s|strike|del|code|pre|a)[^>]*>/gi, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .slice(0, 4000);
      const fallbackPayload: Record<string, unknown> = {
        chat_id: chatId,
        text: plainFallback,
        disable_web_page_preview: true,
      };
      if (inlineKeyboard && inlineKeyboard.length > 0) {
        fallbackPayload.reply_markup = {
          inline_keyboard: inlineKeyboard,
        };
      }
      const retryRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fallbackPayload),
        signal: AbortSignal.timeout(15_000),
      });
      if (!retryRes.ok) {
        const retryBody = await retryRes.text();
        console.error('Telegram plain-text fallback sendMessage also failed:', retryRes.status, retryBody);
      }
    }
  } catch (err) {
    console.error('Telegram sendMessage network error:', err instanceof Error ? err.message : err);
  }
}

export interface TelegramCommandResponse {
  plainText: string;
  htmlText: string;
  citations: RetrievedSource[];
  inlineKeyboard?: InlineKeyboardButton[][];
  extraMessages?: Array<{
    plainText: string;
    htmlText: string;
  }>;
}

// --- Scheduled Reminder Engine (Malaysia Time UTC+8: Custom Today Times, Tomorrow Preview, -5m & Snooze) ---

function formatRecurrenceBadge(recurrence?: ReminderRecord['recurrence']): string {
  if (recurrence === 'daily') return '🔁每天';
  if (recurrence === 'weekly') return '🔁每周';
  if (recurrence === 'monthly') return '🔁每月';
  return '';
}

function formatReminderMetaSuffix(r: ReminderRecord): { plain: string; html: string } {
  const recBadge = formatRecurrenceBadge(r.recurrence);
  const plainParts: string[] = [];
  const htmlParts: string[] = [];

  if (recBadge) {
    plainParts.push(`[${recBadge}]`);
    htmlParts.push(`<code>[${escapeHtml(recBadge)}]</code>`);
  }
  if (r.linkedNoteTitle) {
    plainParts.push(`📎关联笔记:《${r.linkedNoteTitle}》`);
    htmlParts.push(`📎<i>关联笔记:《${escapeHtml(r.linkedNoteTitle)}》</i>`);
  }

  return {
    plain: plainParts.length > 0 ? ` ${plainParts.join(' ')}` : '',
    html: htmlParts.length > 0 ? ` ${htmlParts.join(' ')}` : '',
  };
}

/**
 * Formats a single day's pending tasks message (used by 1=今天, 2=明天, 3=后天, and 0=7天每日独立Message).
 * Never displays inline buttons; only shows "完成: /done <编号> · 删除: /delete <编号>" at the bottom if tasks exist,
 * or "暂时无待办" if no tasks are scheduled for that date.
 */
export function formatSingleDayTasksMessage(
  userId: string,
  targetDateStr: string,
  dayPrefixLabel?: string
): { plainText: string; htmlText: string; taskCount: number } {
  const allPending = getPendingRemindersForUser(userId);
  const indexMap = new Map<string, number>();
  allPending.forEach((r, idx) => indexMap.set(r.id, idx + 1));

  const dayTasks = allPending.filter((r) => r.dueDate === targetDateStr);
  const wk = getWeekdayLabelForDateStr(targetDateStr);
  const titlePrefix = dayPrefixLabel ? `${dayPrefixLabel} · ` : '';

  const plainLines: string[] = [`📅 ${titlePrefix}${targetDateStr} (${wk})`];
  const htmlLines: string[] = [
    `<b>📅 ${escapeHtml(titlePrefix)}${targetDateStr} (${escapeHtml(wk)})</b>`,
  ];

  if (dayTasks.length === 0) {
    plainLines.push('暂时无待办');
    htmlLines.push('<i>暂时无待办</i>');
    return {
      plainText: plainLines.join('\n'),
      htmlText: htmlLines.join('\n'),
      taskCount: 0,
    };
  }

  for (const r of dayTasks) {
    const globalNum = indexMap.get(r.id) || 1;
    const t = r.dueTime ? `⏰ ${r.dueTime}` : '全天';
    const meta = formatReminderMetaSuffix(r);
    plainLines.push(`#${globalNum} [${t}] ${r.title}${meta.plain}`);
    htmlLines.push(
      `<b>#${globalNum}</b> ⬜ ${escapeHtml(r.title)} <i>(${escapeHtml(t)})</i>${meta.html}`
    );
  }

  plainLines.push('', '完成: /done <编号> · 修改: /edit <编号> <新内容> · 删除: /delete <编号>');
  htmlLines.push(
    '',
    '完成: <code>/done &lt;编号&gt;</code> · 修改: <code>/edit &lt;编号&gt; &lt;新内容&gt;</code> · 删除: <code>/delete &lt;编号&gt;</code>'
  );

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    taskCount: dayTasks.length,
  };
}

function formatDigestMessage(
  reminders: ReminderRecord[],
  todayDateStr: string,
  headerTitle: string
): { plainText: string; htmlText: string; inlineKeyboard: InlineKeyboardButton[][] } {
  const overdue = reminders.filter((r) => r.dueDate < todayDateStr);
  const todayTasks = reminders.filter((r) => r.dueDate === todayDateStr);
  const todayWeekday = getWeekdayLabelForDateStr(todayDateStr);

  const plainLines: string[] = [`${headerTitle} (${todayDateStr} ${todayWeekday})`];
  const htmlLines: string[] = [
    `<b>${escapeHtml(headerTitle)}</b> · <code>${todayDateStr} (${escapeHtml(todayWeekday)})</code>`,
  ];

  let idx = 1;
  if (overdue.length > 0) {
    plainLines.push('', '⚠️ 昨日及之前未完成 (Overdue):');
    htmlLines.push('', '<b>⚠️ 昨日及之前未完成 (Overdue):</b>');
    for (const r of overdue) {
      const wk = getWeekdayLabelForDateStr(r.dueDate);
      const timeLabel = r.dueTime ? ` ${r.dueTime}` : ' 全天';
      const meta = formatReminderMetaSuffix(r);
      plainLines.push(`#${idx} [逾期 ${r.dueDate} ${wk}${timeLabel}] ${r.title}${meta.plain}`);
      htmlLines.push(
        `<b>#${idx}</b> ⬜ <b>${escapeHtml(r.title)}</b> <i>(逾期 ${r.dueDate} ${escapeHtml(wk)}${escapeHtml(timeLabel)})</i>${meta.html}`
      );
      idx++;
    }
  }

  if (todayTasks.length > 0) {
    plainLines.push('', `📅 今日待办 (${todayDateStr} ${todayWeekday}):`);
    htmlLines.push('', `<b>📅 今日待办 (${todayDateStr} ${escapeHtml(todayWeekday)}):</b>`);
    for (const r of todayTasks) {
      const snoozeLabel =
        r.snoozeUntil && r.snoozeUntil > Date.now()
          ? ` · 已延后至 ${getMalaysiaDateTime(r.snoozeUntil).timeStr}`
          : '';
      const timeLabel = r.dueTime
        ? `⏰ ${r.dueTime} (提前5分钟于 ${subtractFiveMinutes(r.dueTime)} 提醒${snoozeLabel})`
        : `全天${snoozeLabel}`;
      const meta = formatReminderMetaSuffix(r);
      plainLines.push(`#${idx} [${timeLabel}] ${r.title}${meta.plain}`);
      htmlLines.push(`<b>#${idx}</b> ⬜ <b>${escapeHtml(r.title)}</b> <i>(${escapeHtml(timeLabel)})</i>${meta.html}`);
      idx++;
    }
  }

  plainLines.push('', '完成: /done <编号> · 修改: /edit <编号> <新内容> · 删除: /delete <编号>');
  htmlLines.push(
    '',
    '完成: <code>/done &lt;编号&gt;</code> · 修改: <code>/edit &lt;编号&gt; &lt;新内容&gt;</code> · 删除: <code>/delete &lt;编号&gt;</code>'
  );

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    inlineKeyboard: [],
  };
}

function formatTomorrowPreviewMessage(
  tomorrowTasks: ReminderRecord[],
  tomorrowDateStr: string,
  todayPendingCount: number
): { plainText: string; htmlText: string; inlineKeyboard: InlineKeyboardButton[][] } {
  const wk = getWeekdayLabelForDateStr(tomorrowDateStr);
  const plainLines: string[] = [
    `🌙 明日待办预告 (${tomorrowDateStr} ${wk})`,
  ];
  const htmlLines: string[] = [
    `<b>🌙 明日待办预告</b> · <code>${tomorrowDateStr} (${escapeHtml(wk)})</code>`,
  ];

  if (tomorrowTasks.length === 0) {
    plainLines.push('', '暂时无待办');
    htmlLines.push('', '<i>暂时无待办</i>');
  } else {
    plainLines.push('', `明天共有 ${tomorrowTasks.length} 项待办任务：`);
    htmlLines.push('', `明天共有 <b>${tomorrowTasks.length}</b> 项待办任务：`);
    tomorrowTasks.forEach((r, i) => {
      const t = r.dueTime
        ? `⏰ ${r.dueTime} (将在 ${subtractFiveMinutes(r.dueTime)} 提前提醒)`
        : '全天';
      const meta = formatReminderMetaSuffix(r);
      plainLines.push(`${i + 1}. [${t}] ${r.title}${meta.plain}`);
      htmlLines.push(`${i + 1}. ⬜ <b>${escapeHtml(r.title)}</b> <i>(${escapeHtml(t)})</i>${meta.html}`);
    });
  }

  if (todayPendingCount > 0) {
    plainLines.push(
      '',
      `⚠️ 提醒：今天还有 ${todayPendingCount} 项未完成任务，若今晚未完成将自动顺延到明早继续提醒。`
    );
    htmlLines.push(
      '',
      `⚠️ <i>今天还有 <b>${todayPendingCount}</b> 项未完成任务，若未完成将顺延至明早继续提醒。</i>`
    );
  }

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    inlineKeyboard: [],
  };
}

export function formatWeeklySummaryMessage(
  userId: string,
  nowMs = Date.now()
): { plainText: string; htmlText: string; inlineKeyboard: InlineKeyboardButton[][]; taskCount: number } {
  const myt = getMalaysiaDateTime(nowMs);
  const next7Myt = getMalaysiaDateTime(nowMs + 7 * 24 * 60 * 60 * 1000);
  const completed7d = getCompletedRemindersInLastDays(userId, 7);
  const upcoming7d = getPendingRemindersInDateRange(userId, myt.dateStr, next7Myt.dateStr);
  const overdue = getPendingRemindersDueOnOrBefore(userId, myt.dateStr).filter(
    (r) => r.dueDate < myt.dateStr
  );

  const plainLines: string[] = [
    `📊 本周完成总结 & 未来7天日程预览 (${myt.dateStr} ${myt.weekdayCn})`,
    '',
    `✅ 过去 7 天已完成：${completed7d.length} 项任务`,
  ];
  const htmlLines: string[] = [
    `<b>📊 本周完成总结 &amp; 未来7天日程预览</b> · <code>${myt.dateStr} (${escapeHtml(myt.weekdayCn)})</code>`,
    '',
    `<b>✅ 过去 7 天已完成 (${completed7d.length} 项):</b>`,
  ];

  if (completed7d.length === 0) {
    plainLines.push('  • 过去 7 天暂无标记完成的任务。');
    htmlLines.push('  <i>• 过去 7 天暂无标记完成的任务。</i>');
  } else {
    for (const c of completed7d.slice(0, 10)) {
      const recBadge = formatRecurrenceBadge(c.recurrence);
      const recStr = recBadge ? ` [${recBadge}]` : '';
      plainLines.push(`  • ✔️ ${c.title} (${c.dueDate}${c.dueTime ? ' ' + c.dueTime : ''})${recStr}`);
      htmlLines.push(
        `  • ✔️ <s>${escapeHtml(c.title)}</s> <code>(${c.dueDate}${c.dueTime ? ' ' + c.dueTime : ''})</code>${
          recBadge ? ` <code>[${escapeHtml(recBadge)}]</code>` : ''
        }`
      );
    }
    if (completed7d.length > 10) {
      plainLines.push(`  • ...以及另外 ${completed7d.length - 10} 项已完成任务`);
      htmlLines.push(`  <i>• ...以及另外 ${completed7d.length - 10} 项已完成任务</i>`);
    }
  }

  if (overdue.length > 0) {
    plainLines.push('', `⚠️ 待清理逾期任务 (${overdue.length} 项):`);
    htmlLines.push('', `<b>⚠️ 待清理逾期任务 (${overdue.length} 项):</b>`);
    for (const r of overdue.slice(0, 6)) {
      const meta = formatReminderMetaSuffix(r);
      plainLines.push(`  • [${r.dueDate}] ${r.title}${meta.plain}`);
      htmlLines.push(`  • ⬜ <b>${escapeHtml(r.title)}</b> <i>(${r.dueDate})</i>${meta.html}`);
    }
  }

  plainLines.push('', `📅 未来 7 天日程预览 (${myt.dateStr} 至 ${next7Myt.dateStr} · 共 ${upcoming7d.length} 项):`);
  htmlLines.push(
    '',
    `<b>📅 未来 7 天日程预览 (${myt.dateStr} 至 ${next7Myt.dateStr} · 共 ${upcoming7d.length} 项):</b>`
  );

  if (upcoming7d.length === 0) {
    plainLines.push('  • 暂时无待办');
    htmlLines.push('  <i>• 暂时无待办</i>');
  } else {
    const byDate = new Map<string, ReminderRecord[]>();
    for (const r of upcoming7d) {
      const list = byDate.get(r.dueDate) || [];
      list.push(r);
      byDate.set(r.dueDate, list);
    }
    for (const [dStr, items] of byDate.entries()) {
      const wk = getWeekdayLabelForDateStr(dStr);
      plainLines.push(`  ▸ ${dStr} (${wk}):`);
      htmlLines.push(`  ▸ <b>${dStr} (${escapeHtml(wk)})</b>`);
      for (const r of items) {
        const t = r.dueTime ? `⏰ ${r.dueTime}` : '全天';
        const meta = formatReminderMetaSuffix(r);
        plainLines.push(`    - [${t}] ${r.title}${meta.plain}`);
        htmlLines.push(`    • <b>${escapeHtml(r.title)}</b> <i>(${escapeHtml(t)})</i>${meta.html}`);
      }
    }
  }

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    inlineKeyboard: [],
    taskCount: completed7d.length + upcoming7d.length,
  };
}

export async function sendImmediateReminderDigestToTelegram(
  userId: string,
  mode: 'today' | 'tomorrow' | 'weekly' = 'today'
): Promise<{ sentToTelegram: boolean; taskCount: number; previewText: string }> {
  const myt = getMalaysiaDateTime();
  const tomorrowMyt = getTomorrowMalaysiaDate();

  let formatted: {
    plainText: string;
    htmlText: string;
    inlineKeyboard: InlineKeyboardButton[][];
  };
  let taskCount = 0;

  if (mode === 'weekly') {
    const weekly = formatWeeklySummaryMessage(userId);
    taskCount = weekly.taskCount;
    formatted = weekly;
  } else if (mode === 'tomorrow') {
    const tomorrowTasks = getPendingRemindersForExactDate(userId, tomorrowMyt.dateStr);
    const todayRemaining = getPendingRemindersDueOnOrBefore(userId, myt.dateStr);
    taskCount = tomorrowTasks.length;
    formatted = formatTomorrowPreviewMessage(
      tomorrowTasks,
      tomorrowMyt.dateStr,
      todayRemaining.length
    );
  } else {
    const dueOrOverdue = getPendingRemindersDueOnOrBefore(userId, myt.dateStr);
    const allPending = getPendingRemindersForUser(userId);
    const listToSend = dueOrOverdue.length > 0 ? dueOrOverdue : allPending;
    taskCount = listToSend.length;

    if (listToSend.length === 0) {
      return {
        sentToTelegram: false,
        taskCount: 0,
        previewText: '目前没有任何未完成的待办任务。',
      };
    }

    formatted =
      dueOrOverdue.length > 0
        ? formatDigestMessage(dueOrOverdue, myt.dateStr, '🔔 今日待办与未完成提醒汇总')
        : formatAllPendingTasksMessage(allPending, myt.dateStr);
  }

  const links = getTelegramLinksByUser(userId);
  const deliveryToken = getActiveReminderDeliveryToken();
  if (links.length > 0 && deliveryToken) {
    for (const link of links) {
      await sendTelegramHtmlMessage(
        link.chatId,
        formatted.htmlText,
        formatted.inlineKeyboard,
        deliveryToken
      );
    }
    recordTelegramActivity({
      userId,
      chatId: links[0].chatId,
      question:
        mode === 'weekly'
          ? '[📊 本周总结 & 下周预览推送]'
          : mode === 'tomorrow'
          ? '[🌙 明日待办预告推送]'
          : '[🔔 今日待办汇总推送]',
      answerPreview: formatted.plainText.slice(0, 240),
      citationCount: taskCount,
      isSimulated: false,
    });
    return {
      sentToTelegram: true,
      taskCount,
      previewText: formatted.plainText,
    };
  }

  return {
    sentToTelegram: false,
    taskCount,
    previewText: formatted.plainText,
  };
}

function formatAllPendingTasksMessage(
  pending: ReminderRecord[],
  todayDateStr: string
): { plainText: string; htmlText: string; inlineKeyboard: InlineKeyboardButton[][] } {
  const todayWk = getWeekdayLabelForDateStr(todayDateStr);
  if (pending.length === 0) {
    const emptyMsg = `🎉 目前没有任何待办任务！（今天是 ${todayDateStr} ${todayWk}）\n可直接发送“提醒我这个星期三做A”、“每天早上9点吃药”或“/remind 星期四下午3点做B”来添加。`;
    return {
      plainText: emptyMsg,
      htmlText: escapeHtml(emptyMsg),
      inlineKeyboard: [],
    };
  }

  const overdue = pending.filter((r) => r.dueDate < todayDateStr);
  const todayList = pending.filter((r) => r.dueDate === todayDateStr);
  const upcoming = pending.filter((r) => r.dueDate > todayDateStr);

  const plainLines: string[] = [`📋 待办提醒清单 (马来西亚时间 ${todayDateStr} ${todayWk})`];
  const htmlLines: string[] = [
    `<b>📋 待办提醒清单</b> · <code>${todayDateStr} (${escapeHtml(todayWk)})</code>`,
  ];

  let idx = 1;

  if (overdue.length > 0) {
    plainLines.push('', '⚠️ 昨日及之前未完成:');
    htmlLines.push('', '<b>⚠️ 昨日及之前未完成:</b>');
    for (const r of overdue) {
      const wk = getWeekdayLabelForDateStr(r.dueDate);
      const t = r.dueTime ? ` ${r.dueTime}` : '';
      const meta = formatReminderMetaSuffix(r);
      plainLines.push(`#${idx} [${r.dueDate} ${wk}${t}] ${r.title}${meta.plain}`);
      htmlLines.push(
        `<b>#${idx}</b> ⬜ ${escapeHtml(r.title)} <i>(${r.dueDate} ${escapeHtml(wk)}${escapeHtml(t)})</i>${meta.html}`
      );
      idx++;
    }
  }

  if (todayList.length > 0) {
    plainLines.push('', `🌅 今日待办 (${todayDateStr} ${todayWk}):`);
    htmlLines.push('', `<b>🌅 今日待办 (${todayDateStr} ${escapeHtml(todayWk)}):</b>`);
    for (const r of todayList) {
      const snoozeInfo =
        r.snoozeUntil && r.snoozeUntil > Date.now()
          ? ` · ⏳延后至 ${getMalaysiaDateTime(r.snoozeUntil).timeStr}`
          : r.awaitingResponse
          ? ` · 🔔等待回应 (已追呼 ${r.autoRetryCount}/3 次)`
          : '';
      const t = r.dueTime
        ? `⏰ ${r.dueTime} (${subtractFiveMinutes(r.dueTime)} 提醒${snoozeInfo})`
        : `全天${snoozeInfo}`;
      const meta = formatReminderMetaSuffix(r);
      plainLines.push(`#${idx} [${t}] ${r.title}${meta.plain}`);
      htmlLines.push(`<b>#${idx}</b> ⬜ ${escapeHtml(r.title)} <i>(${escapeHtml(t)})</i>${meta.html}`);
      idx++;
    }
  }

  if (upcoming.length > 0) {
    plainLines.push('', '📅 未来日程安排:');
    htmlLines.push('', '<b>📅 未来日程安排:</b>');
    const byDate = new Map<string, ReminderRecord[]>();
    for (const r of upcoming) {
      const arr = byDate.get(r.dueDate) || [];
      arr.push(r);
      byDate.set(r.dueDate, arr);
    }
    for (const [dateStr, items] of byDate.entries()) {
      const wk = getWeekdayLabelForDateStr(dateStr);
      plainLines.push(`  ▸ ${dateStr} (${wk}):`);
      htmlLines.push(`  ▸ <b>${dateStr} (${escapeHtml(wk)})</b>`);
      for (const r of items) {
        const t = r.dueTime ? `⏰ ${r.dueTime} (${subtractFiveMinutes(r.dueTime)} 提醒)` : '全天';
        const meta = formatReminderMetaSuffix(r);
        plainLines.push(`    #${idx} [${t}] ${r.title}${meta.plain}`);
        htmlLines.push(
          `    <b>#${idx}</b> ⬜ ${escapeHtml(r.title)} <i>(${escapeHtml(t)})</i>${meta.html}`
        );
        idx++;
      }
    }
  }

  plainLines.push('', '完成: /done <编号> · 修改: /edit <编号> <新内容> · 删除: /delete <编号>');
  htmlLines.push(
    '',
    '完成: <code>/done &lt;编号&gt;</code> · 修改: <code>/edit &lt;编号&gt; &lt;新内容&gt;</code> · 删除: <code>/delete &lt;编号&gt;</code>'
  );

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    inlineKeyboard: [],
  };
}

let schedulerRunning = false;
let schedulerTickInFlight = false;
const AUTO_RETRY_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_AUTO_RETRIES = 3; // Repeat up to 3 times if no response, then stop
const recentCallMeBotTriggers = new Map<string, number>();

async function triggerCallMeBotVoiceCall(params: {
  userId: string;
  taskId: string;
  title: string;
  callmebotUser: string;
  userLinks: Array<{ chatId: string; username: string; firstName: string }>;
  reasonText: string;
}): Promise<void> {
  const configuredTarget = (params.callmebotUser || '').trim();
  const privateUsernameLink = params.userLinks.find(
    (l) => !l.chatId.startsWith('-') && Boolean(l.username && l.username.trim())
  );
  let target = configuredTarget || (privateUsernameLink ? `@${privateUsernameLink.username.trim()}` : '');
  target = target.trim();
  if (!target) return;

  if (!target.startsWith('@') && !target.startsWith('+')) {
    target = `@${target}`;
  }

  const dedupeKey = `${params.userId}:${params.taskId}`;
  const now = Date.now();
  const prev = recentCallMeBotTriggers.get(dedupeKey) || 0;
  if (now - prev < 60_000) return;
  recentCallMeBotTriggers.set(dedupeKey, now);

  const spokenText = `${params.reasonText}: ${params.title}`.slice(0, 220);
  const url = `https://api.callmebot.com/start.php?user=${encodeURIComponent(target)}&text=${encodeURIComponent(
    spokenText
  )}&lang=zh-CN-Standard-A&rpt=2`;

  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.warn('[CallMeBot] Voice call API returned', res.status, body.slice(0, 160));
    }
  } catch (err) {
    console.warn('[CallMeBot] Voice call request failed:', err instanceof Error ? err.message : err);
  }
}

export async function runReminderSchedulerTick(): Promise<void> {
  if (schedulerTickInFlight) return;
  schedulerTickInFlight = true;
  try {
    const deliveryToken = getActiveReminderDeliveryToken();
    const projectDeliveryToken = getActiveProjectDeliveryToken();
    if (!deliveryToken && !projectDeliveryToken) return;
    const links = getAllTelegramLinks();
    if (links.length === 0) return;

    const nowMs = Date.now();
    const myt = getMalaysiaDateTime(nowMs);
    const tomorrowMyt = getTomorrowMalaysiaDate(nowMs);

    // Group linked chats by userId so if a user linked 2+ Telegram accounts or group chats,
    // every linked chat receives the scheduled alarm/digest without prematurely marking the task as notified after the first chat!
    const linksByUser = new Map<string, typeof links>();
    for (const l of links) {
      const list = linksByUser.get(l.userId) || [];
      list.push(l);
      linksByUser.set(l.userId, list);
    }

    for (const [userId, userLinks] of linksByUser.entries()) {
      const primaryLink = userLinks[0];
      try {
        const settings = getUserReminderSettings(userId);
        if (deliveryToken) {
          const allPending = getPendingRemindersForUser(userId);
          const dueOrOverdue = getPendingRemindersDueOnOrBefore(userId, myt.dateStr);

      // 1. Check Snoozed Reminders (snoozeUntil <= nowMs) -> ALARM RINGS!
      const dueSnoozed = allPending.filter(
        (r) => typeof r.snoozeUntil === 'number' && r.snoozeUntil > 0 && r.snoozeUntil <= nowMs
      );
      for (const task of dueSnoozed) {
        clearReminderSnoozeAndMarkAlerted(userId, task.id);
        const recBadge = formatRecurrenceBadge(task.recurrence);
        const htmlSnoozeAlert = [
          `🔔 <b>延后提醒时间到（${myt.timeStr} MYT）</b>`,
          `• 任务：<b>${escapeHtml(task.title)}</b>${recBadge ? ` <code>[${escapeHtml(recBadge)}]</code>` : ''}`,
          task.dueTime ? `• 原定时间：<code>${escapeHtml(task.dueTime)}</code>` : null,
          task.linkedNoteTitle
            ? `• 📎 关联知识库笔记：<b>《${escapeHtml(task.linkedNoteTitle)}》</b>`
            : null,
        ]
          .filter(Boolean)
          .join('\n');

        for (const targetLink of userLinks) {
          await sendTelegramHtmlMessage(
            targetLink.chatId,
            htmlSnoozeAlert,
            buildAlarmButtons(task),
            deliveryToken
          );
        }

        if (task.phoneCall) {
          void triggerCallMeBotVoiceCall({
            userId,
            taskId: task.id,
            title: task.title,
            callmebotUser: settings.callmebotUser,
            userLinks,
            reasonText: 'KnowledgeBot 延后电话提醒',
          });
        }

        recordTelegramActivity({
          userId,
          chatId: primaryLink.chatId,
          question: `[🔔 Snooze 再次提醒] ${task.title}`,
          answerPreview: `Triggered at ${myt.timeStr} MYT`,
          citationCount: 1,
          isSimulated: false,
        });
      }

      // 2. Check 5-minute advance alert for tasks scheduled today with a specific dueTime -> ALARM RINGS!
      const todayTimed = dueOrOverdue.filter(
        (r) =>
          r.dueDate === myt.dateStr &&
          r.dueTime &&
          !r.preNotified &&
          (!r.snoozeUntil || r.snoozeUntil <= nowMs)
      );

      for (const task of todayTimed) {
        const match = task.dueTime!.match(/^(\d{2}):(\d{2})$/);
        if (!match) continue;
        const taskMinutes = Number(match[1]) * 60 + Number(match[2]);
        const triggerMinutes = taskMinutes - 5;

        if (myt.totalMinutes >= triggerMinutes && myt.totalMinutes <= taskMinutes + 15) {
          markReminderPreNotified(userId, task.id);
          const preTimeStr = subtractFiveMinutes(task.dueTime!);
          const recBadge = formatRecurrenceBadge(task.recurrence);
          const htmlAlert = [
            `⏰ <b>即将开始（5分钟后 · ${escapeHtml(task.dueTime!)}）</b>`,
            `• 任务：<b>${escapeHtml(task.title)}</b>${recBadge ? ` <code>[${escapeHtml(recBadge)}]</code>` : ''}`,
            `• 日期：<code>${task.dueDate} (${escapeHtml(myt.weekdayCn)})</code>`,
            `• 提醒点：<code>${preTimeStr} MYT</code>`,
            task.linkedNoteTitle
              ? `• 📎 关联知识库笔记：<b>《${escapeHtml(task.linkedNoteTitle)}》</b>`
              : null,
          ]
            .filter(Boolean)
            .join('\n');

          for (const targetLink of userLinks) {
            await sendTelegramHtmlMessage(
              targetLink.chatId,
              htmlAlert,
              buildAlarmButtons(task),
              deliveryToken
            );
          }

          if (task.phoneCall) {
            void triggerCallMeBotVoiceCall({
              userId,
              taskId: task.id,
              title: task.title,
              callmebotUser: settings.callmebotUser,
              userLinks,
              reasonText: `KnowledgeBot ${task.dueTime} 即将开始提醒`,
            });
          }

          recordTelegramActivity({
            userId,
            chatId: primaryLink.chatId,
            question: `[⏰ ${preTimeStr} 提前5分钟提醒] ${task.title}`,
            answerPreview: `Scheduled for ${task.dueDate} ${task.dueTime}`,
            citationCount: 1,
            isSimulated: false,
          });
        }
      }

      // 2b. Check 5-Minute Unanswered Auto-Retry (up to 3 repeats if no response within 5 mins) -> ALARM RINGS!
      const refreshedPending = getPendingRemindersForUser(userId);
      const dueAutoRetries = refreshedPending.filter(
        (r) =>
          r.awaitingResponse &&
          r.autoRetryCount < MAX_AUTO_RETRIES &&
          (!r.snoozeUntil || r.snoozeUntil <= 0) &&
          r.lastAlertedAt > 0 &&
          nowMs - r.lastAlertedAt >= AUTO_RETRY_INTERVAL_MS
      );

      for (const task of dueAutoRetries) {
        const updatedTask = recordReminderAutoRetry(userId, task.id);
        if (!updatedTask) continue;
        const attemptNum = updatedTask.autoRetryCount;
        const isFinalRetry = attemptNum >= MAX_AUTO_RETRIES;
        const recBadge = formatRecurrenceBadge(updatedTask.recurrence);

        const htmlRetryAlert = [
          `🔁 <b>未回应自动追呼提醒（第 ${attemptNum}/${MAX_AUTO_RETRIES} 次 · ${myt.timeStr} MYT）</b>`,
          `• 任务：<b>${escapeHtml(updatedTask.title)}</b>${recBadge ? ` <code>[${escapeHtml(recBadge)}]</code>` : ''}`,
          updatedTask.dueTime ? `• 设定时间：<code>${escapeHtml(updatedTask.dueTime)}</code>` : null,
          updatedTask.linkedNoteTitle
            ? `• 📎 关联知识库笔记：<b>《${escapeHtml(updatedTask.linkedNoteTitle)}》</b>`
            : null,
          isFinalRetry
            ? `<i>⏹️ 已连续自动提醒 ${MAX_AUTO_RETRIES} 次无回应，本次提醒后将不再自动追呼。</i>`
            : `<i>💡 距离上次提醒已过 5 分钟未完成或延后；若仍不操作，5 分钟后将进行第 ${attemptNum + 1}/${MAX_AUTO_RETRIES} 次提醒。</i>`,
        ]
          .filter(Boolean)
          .join('\n');

        for (const targetLink of userLinks) {
          await sendTelegramHtmlMessage(
            targetLink.chatId,
            htmlRetryAlert,
            buildAlarmButtons(updatedTask),
            deliveryToken
          );
        }

        if (updatedTask.phoneCall) {
          void triggerCallMeBotVoiceCall({
            userId,
            taskId: updatedTask.id,
            title: updatedTask.title,
            callmebotUser: settings.callmebotUser,
            userLinks,
            reasonText: `KnowledgeBot 第${attemptNum}次紧急追呼提醒`,
          });
        }

        recordTelegramActivity({
          userId,
          chatId: primaryLink.chatId,
          question: `[🔁 5分钟未回应追呼 ${attemptNum}/${MAX_AUTO_RETRIES}] ${updatedTask.title}`,
          answerPreview: isFinalRetry
            ? `Final retry (${MAX_AUTO_RETRIES}/${MAX_AUTO_RETRIES}) sent at ${myt.timeStr} MYT — auto-follow-up stopped.`
            : `Retry ${attemptNum}/${MAX_AUTO_RETRIES} sent at ${myt.timeStr} MYT`,
          citationCount: 1,
          isSimulated: false,
        });
      }

      // 3. Check Bot #2's Configured Today Digest Times (default ["08:00", "12:00"]) — only if reminderDigestEnabled
      if (settings.reminderDigestEnabled) {
        for (let i = 0; i < settings.todayDigestTimes.length; i++) {
          const slotTime = settings.todayDigestTimes[i];
          const m = slotTime.match(/^(\d{2}):(\d{2})$/);
          if (!m) continue;
          const slotMins = Number(m[1]) * 60 + Number(m[2]);
          const slotKey = `today_${slotTime}`;

          // Trigger within a 90-minute grace window after slotTime if not yet sent today
          if (
            myt.totalMinutes >= slotMins &&
            myt.totalMinutes <= slotMins + 90 &&
            !hasDigestBeenSent(userId, myt.dateStr, slotKey)
          ) {
            markDigestSent(userId, myt.dateStr, slotKey);
            const stillPending = getPendingRemindersDueOnOrBefore(userId, myt.dateStr);
            if (stillPending.length > 0) {
              const label =
                i === 0
                  ? `🌅 ${slotTime} 今日待办提醒`
                  : `☀️ ${slotTime} 未完成待办复查提醒`;
              const digest = formatDigestMessage(stillPending, myt.dateStr, label);
              for (const targetLink of userLinks) {
                await sendTelegramHtmlMessage(
                  targetLink.chatId,
                  digest.htmlText,
                  digest.inlineKeyboard,
                  deliveryToken
                );
              }
              recordTelegramActivity({
                userId,
                chatId: primaryLink.chatId,
                question: `[${label}] ${myt.dateStr}`,
                answerPreview: `${stillPending.length} pending tasks`,
                citationCount: stillPending.length,
                isSimulated: false,
              });
            }
          }
        }

        // 4. Check Bot #2's Configured Tomorrow Preview Time (default "22:00" tonight; "" disables it)
        if (settings.tomorrowDigestTime) {
          const tmMatch = settings.tomorrowDigestTime.match(/^(\d{2}):(\d{2})$/);
          if (tmMatch) {
            const tmMins = Number(tmMatch[1]) * 60 + Number(tmMatch[2]);
            const tmKey = `tomorrow_${settings.tomorrowDigestTime}`;

            if (
              myt.totalMinutes >= tmMins &&
              myt.totalMinutes <= tmMins + 90 &&
              !hasDigestBeenSent(userId, myt.dateStr, tmKey)
            ) {
              markDigestSent(userId, myt.dateStr, tmKey);
              const tomorrowTasks = getPendingRemindersForExactDate(
                userId,
                tomorrowMyt.dateStr
              );
              const todayUnfinished = getPendingRemindersDueOnOrBefore(
                userId,
                myt.dateStr
              );
              if (tomorrowTasks.length > 0 || todayUnfinished.length > 0) {
                const preview = formatTomorrowPreviewMessage(
                  tomorrowTasks,
                  tomorrowMyt.dateStr,
                  todayUnfinished.length
                );
                for (const targetLink of userLinks) {
                  await sendTelegramHtmlMessage(
                    targetLink.chatId,
                    preview.htmlText,
                    preview.inlineKeyboard,
                    deliveryToken
                  );
                }
                recordTelegramActivity({
                  userId,
                  chatId: primaryLink.chatId,
                  question: `[🌙 ${settings.tomorrowDigestTime} 明日待办预告] ${tomorrowMyt.dateStr}`,
                  answerPreview: `${tomorrowTasks.length} tomorrow tasks`,
                  citationCount: tomorrowTasks.length,
                  isSimulated: false,
                });
              }
            }

            // 5. Sunday Evening Weekly Summary & Next-7-Days Preview (myt.weekdayIndex === 0)
            const weeklyKey = `weekly_sunday_${settings.tomorrowDigestTime}`;
            if (
              myt.weekdayIndex === 0 &&
              myt.totalMinutes >= tmMins &&
              myt.totalMinutes <= tmMins + 90 &&
              !hasDigestBeenSent(userId, myt.dateStr, weeklyKey)
            ) {
              markDigestSent(userId, myt.dateStr, weeklyKey);
              const weeklyReport = formatWeeklySummaryMessage(userId, nowMs);
              if (weeklyReport.taskCount > 0) {
                for (const targetLink of userLinks) {
                  await sendTelegramHtmlMessage(
                    targetLink.chatId,
                    weeklyReport.htmlText,
                    weeklyReport.inlineKeyboard,
                    deliveryToken
                  );
                }
                recordTelegramActivity({
                  userId,
                  chatId: primaryLink.chatId,
                  question: `[📊 周日晚间总结 & 下周日程预览] ${myt.dateStr}`,
                  answerPreview: weeklyReport.plainText.slice(0, 200),
                  citationCount: weeklyReport.taskCount,
                  isSimulated: false,
                });
              }
            }
          }
        }
      }
      }

      // ======================================================================
      // 6. Work Project To-Do Scheduler (Bot #3: 08:00 AM Digest + Timed Alarms)
      // ======================================================================
      if (projectDeliveryToken) {
        const allProjectTasks = getUserProjectTasks(userId).filter(
          (t) => t.status === 'pending'
        );

        // 6a. Snoozed Project Tasks (snoozeUntil <= nowMs)
        const dueSnoozedProjTasks = allProjectTasks.filter(
          (t) => typeof t.snoozeUntil === 'number' && t.snoozeUntil > 0 && t.snoozeUntil <= nowMs
        );
        for (const ptask of dueSnoozedProjTasks) {
          clearProjectTaskSnoozeAndMarkAlerted(userId, ptask.id);
          const htmlSnooze = [
            `🔔 <b>项目待办延后提醒时间到（${myt.timeStr} MYT）</b>`,
            `• 项目：<code>[#${ptask.projectNumber} ${escapeHtml(ptask.projectName)}]</code>`,
            `• 待办 <b>${escapeHtml(ptask.displayCode)}</b>：<b>${escapeHtml(ptask.title)}</b>`,
            ptask.dueDate
              ? `• 截止时间：<code>${ptask.dueDate}${ptask.dueTime ? ' ' + ptask.dueTime : ''}</code>`
              : null,
          ]
            .filter(Boolean)
            .join('\n');

          for (const targetLink of userLinks) {
            await sendTelegramHtmlMessage(
              targetLink.chatId,
              htmlSnooze,
              buildProjectTaskAlarmButtons(ptask),
              projectDeliveryToken
            );
          }
        }

        // 6b. 5-Minute Advance Alert for Timed Project Tasks due today
        const todayTimedProjTasks = allProjectTasks.filter(
          (t) =>
            t.dueDate === myt.dateStr &&
            Boolean(t.dueTime) &&
            !t.preNotified &&
            (!t.snoozeUntil || t.snoozeUntil <= nowMs)
        );

        for (const ptask of todayTimedProjTasks) {
          const match = ptask.dueTime!.match(/^(\d{2}):(\d{2})$/);
          if (!match) continue;
          const taskMinutes = Number(match[1]) * 60 + Number(match[2]);
          const triggerMinutes = taskMinutes - 5;

          if (myt.totalMinutes >= triggerMinutes && myt.totalMinutes <= taskMinutes + 15) {
            markProjectTaskPreNotified(userId, ptask.id);
            const preTimeStr = subtractFiveMinutes(ptask.dueTime!);
            const htmlAlert = [
              `⏰ <b>项目待办即将到期（5分钟后 · ${escapeHtml(ptask.dueTime!)}）</b>`,
              `• 项目：<code>[#${ptask.projectNumber} ${escapeHtml(ptask.projectName)}]</code>`,
              `• 待办 <b>${escapeHtml(ptask.displayCode)}</b>：<b>${escapeHtml(ptask.title)}</b>`,
              `• 截止日期：<code>${ptask.dueDate} (${escapeHtml(myt.weekdayCn)}) ${escapeHtml(ptask.dueTime!)}</code>`,
              `• 提醒点：<code>${preTimeStr} MYT</code>`,
            ].join('\n');

            for (const targetLink of userLinks) {
              await sendTelegramHtmlMessage(
                targetLink.chatId,
                htmlAlert,
                buildProjectTaskAlarmButtons(ptask),
                projectDeliveryToken
              );
            }

            recordTelegramActivity({
              userId,
              chatId: primaryLink.chatId,
              question: `[🗂️ 项目闹钟 ${ptask.displayCode}] ${ptask.projectName}: ${ptask.title}`,
              answerPreview: `Due ${ptask.dueDate} ${ptask.dueTime}`,
              citationCount: 1,
              isSimulated: false,
            });
          }
        }

        // 6c. 5-Minute x 3 Auto-Retry for Unanswered Project Task Alarms
        const refreshedProjTasks = getUserProjectTasks(userId).filter(
          (t) => t.status === 'pending'
        );
        const dueProjAutoRetries = refreshedProjTasks.filter(
          (t) =>
            t.awaitingResponse &&
            t.autoRetryCount < MAX_AUTO_RETRIES &&
            (!t.snoozeUntil || t.snoozeUntil <= 0) &&
            t.lastAlertedAt > 0 &&
            nowMs - t.lastAlertedAt >= AUTO_RETRY_INTERVAL_MS
        );

        for (const ptask of dueProjAutoRetries) {
          const updatedPtask = recordProjectTaskAutoRetry(userId, ptask.id);
          if (!updatedPtask) continue;
          const attemptNum = updatedPtask.autoRetryCount;
          const isFinalRetry = attemptNum >= MAX_AUTO_RETRIES;

          const htmlRetry = [
            `🔁 <b>项目待办未回应自动追呼（第 ${attemptNum}/${MAX_AUTO_RETRIES} 次 · ${myt.timeStr} MYT）</b>`,
            `• 项目：<code>[#${updatedPtask.projectNumber} ${escapeHtml(updatedPtask.projectName)}]</code>`,
            `• 待办 <b>${escapeHtml(updatedPtask.displayCode)}</b>：<b>${escapeHtml(updatedPtask.title)}</b>`,
            updatedPtask.dueTime
              ? `• 截止时间：<code>${updatedPtask.dueDate || myt.dateStr} ${escapeHtml(updatedPtask.dueTime)}</code>`
              : null,
            isFinalRetry
              ? `<i>⏹️ 已连续自动提醒 ${MAX_AUTO_RETRIES} 次无回应，本次提醒后将不再自动追呼。</i>`
              : `<i>💡 距离上次提醒已过 5 分钟；若仍不操作，5 分钟后将进行第 ${attemptNum + 1}/${MAX_AUTO_RETRIES} 次提醒。</i>`,
          ]
            .filter(Boolean)
            .join('\n');

          for (const targetLink of userLinks) {
            await sendTelegramHtmlMessage(
              targetLink.chatId,
              htmlRetry,
              buildProjectTaskAlarmButtons(updatedPtask),
              projectDeliveryToken
            );
          }
        }

        // 6d. Daily Configured Time(s) (MYT UTC+8) All-Projects Pending To-Do Digest (Bot #3 — 1 message per project)
        if (settings.projectDigestEnabled && settings.projectDigestTimes.length > 0) {
          for (const slotTime of settings.projectDigestTimes) {
            const pm = slotTime.match(/^(\d{2}):(\d{2})$/);
            if (!pm) continue;
            const slotMinutes = Number(pm[1]) * 60 + Number(pm[2]);
            const projectSlotKey = `project_daily_${slotTime}`;
            if (
              myt.totalMinutes >= slotMinutes &&
              myt.totalMinutes <= slotMinutes + 90 &&
              !hasDigestBeenSent(userId, myt.dateStr, projectSlotKey)
            ) {
              markDigestSent(userId, myt.dateStr, projectSlotKey);
              if (refreshedProjTasks.length > 0) {
                const multi = formatAllProjectsSeparateMessages(userId, true, slotTime);
                for (const targetLink of userLinks) {
                  await sendTelegramHtmlMessage(
                    targetLink.chatId,
                    multi.htmlText,
                    undefined,
                    projectDeliveryToken
                  );
                  if (multi.extraMessages && multi.extraMessages.length > 0) {
                    for (const extra of multi.extraMessages) {
                      await sendTelegramHtmlMessage(
                        targetLink.chatId,
                        extra.htmlText,
                        undefined,
                        projectDeliveryToken
                      );
                    }
                  }
                }
                recordTelegramActivity({
                  userId,
                  chatId: primaryLink.chatId,
                  question: `[🗂️ ${slotTime} 工作项目待办播报] ${myt.dateStr}`,
                  answerPreview: `${refreshedProjTasks.length} pending project tasks across ${multi.projectCount} projects`,
                  citationCount: refreshedProjTasks.length,
                  isSimulated: false,
                });
              }
            }
          }
        }
      }
    } catch (err) {
      console.error('Reminder scheduler error for user', userId, err);
    }
  }
  } finally {
    schedulerTickInFlight = false;
  }
}

/**
 * Formats a single Work Project's pending To-Do list message (used by /1, /2, and each project message in /0).
 */
export function formatSingleProjectTasksMessage(
  userId: string,
  project: WorkProjectRecord,
  morningBannerTitle?: string
): { plainText: string; htmlText: string; pendingCount: number } {
  const myt = getMalaysiaDateTime();
  const tasks = getUserProjectTasks(userId, project.id);
  const pending = tasks.filter((t) => t.status === 'pending');

  const plainLines: string[] = [];
  const htmlLines: string[] = [];

  if (morningBannerTitle) {
    plainLines.push(morningBannerTitle, '');
    htmlLines.push(`<b>${escapeHtml(morningBannerTitle)}</b>`, '');
  }

  plainLines.push(
    `🗂️ Project #${project.projectNumber} · ${project.name} (待办 ${pending.length} 项)`
  );
  htmlLines.push(
    `<b>🗂️ Project #${project.projectNumber} · ${escapeHtml(project.name)}</b> <code>(待办 ${pending.length} 项)</code>`
  );

  if (pending.length === 0) {
    plainLines.push('🎉 当前项目暂无未完成待办！');
    htmlLines.push('<i>🎉 当前项目暂无未完成待办！</i>');
    return {
      plainText: plainLines.join('\n'),
      htmlText: htmlLines.join('\n'),
      pendingCount: 0,
    };
  }

  for (const t of pending) {
    let deadlinePlain = '清单待办';
    let deadlineHtml = '<i>(清单)</i>';

    if (t.dueDate) {
      const wk = getWeekdayLabelForDateStr(t.dueDate);
      const isOverdue = t.dueDate < myt.dateStr;
      const isToday = t.dueDate === myt.dateStr;
      const dayTag = isOverdue ? '⚠️逾期 ' : isToday ? '🌅今天 ' : '';
      const timePart = t.dueTime ? ` ⏰ ${t.dueTime}` : '';
      deadlinePlain = `${dayTag}${t.dueDate} (${wk})${timePart}`;
      deadlineHtml = `<code>[${escapeHtml(dayTag)}${t.dueDate} (${escapeHtml(wk)})${escapeHtml(timePart)}]</code>`;
    }

    plainLines.push(`${t.displayCode} [${deadlinePlain}] ${t.title}`);
    htmlLines.push(
      `<b>${escapeHtml(t.displayCode)}</b> ⬜ <b>${escapeHtml(t.title)}</b> ${deadlineHtml}`
    );
  }

  const pNum = project.projectNumber;
  plainLines.push(
    '',
    `完成: /done ${pNum}-1 (或 /p${pNum}_done 1) · 修改: /edit ${pNum}-1 <新内容> · 删除: /delete ${pNum}-1`
  );
  htmlLines.push(
    '',
    `完成: <code>/done ${pNum}-1</code> (或 <code>/p${pNum}_done 1</code>) · 修改: <code>/edit ${pNum}-1 &lt;新内容&gt;</code> · 删除: <code>/delete ${pNum}-1</code>`
  );

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    pendingCount: pending.length,
  };
}

/**
 * Formats ALL Work Projects into separate messages — strictly ONE Telegram message per Project!
 * Used by `/0` in the Project Bot and by the daily 08:00 AM digest.
 */
export function formatAllProjectsSeparateMessages(
  userId: string,
  isMorningDigest = false,
  slotTimeLabel?: string
): {
  plainText: string;
  htmlText: string;
  extraMessages: Array<{ plainText: string; htmlText: string }>;
  projectCount: number;
  totalPendingTasks: number;
} {
  const myt = getMalaysiaDateTime();
  const projects = getUserProjects(userId);

  if (projects.length === 0) {
    const emptyPlain = [
      '🗂️ 目前还没有任何工作项目 (Project)。',
      '直接发送自然语言即可自动创建项目并记录 To-Do，例如：',
      '• b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。',
      '• 或使用指令手动创建：/newproject b2c',
    ].join('\n');
    const emptyHtml = [
      '<b>🗂️ 目前还没有任何工作项目 (Project)</b>',
      '直接发送自然语言即可自动创建项目并添加 To-Do，例如：',
      '• <code>b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。</code>',
      '• 或使用指令手动新建：<code>/newproject b2c</code>',
    ].join('\n');
    return {
      plainText: emptyPlain,
      htmlText: emptyHtml,
      extraMessages: [],
      projectCount: 0,
      totalPendingTasks: 0,
    };
  }

  // In morning digest mode, only push projects that have pending tasks; in /0 mode, show projects with pending tasks (or all projects if none have pending tasks)
  const projectsWithPending = projects.filter((p) => p.pendingCount > 0);
  const targetProjects =
    projectsWithPending.length > 0 ? projectsWithPending : isMorningDigest ? [] : projects;

  if (targetProjects.length === 0) {
    const allDonePlain = `🎉 所有工作项目 (${projects.length} 个项目) 当前均无未完成 To-Do！`;
    return {
      plainText: allDonePlain,
      htmlText: `<b>${escapeHtml(allDonePlain)}</b>`,
      extraMessages: [],
      projectCount: 0,
      totalPendingTasks: 0,
    };
  }

  const totalPendingTasks = targetProjects.reduce((sum, p) => sum + p.pendingCount, 0);
  const timeTag = slotTimeLabel || getUserReminderSettings(userId).projectDigestTimes[0] || myt.timeStr;
  const banner = isMorningDigest
    ? `🗂️ ${timeTag} 工作项目待办定时播报 (${myt.dateStr} ${myt.weekdayCn} · 共 ${targetProjects.length} 个项目 / ${totalPendingTasks} 项待办)`
    : undefined;

  const messages: Array<{ plainText: string; htmlText: string }> = targetProjects.map(
    (proj, idx) => {
      const msg = formatSingleProjectTasksMessage(
        userId,
        proj,
        idx === 0 ? banner : undefined
      );
      return {
        plainText: msg.plainText,
        htmlText: msg.htmlText,
      };
    }
  );

  return {
    plainText: messages[0].plainText,
    htmlText: messages[0].htmlText,
    extraMessages: messages.slice(1),
    projectCount: targetProjects.length,
    totalPendingTasks,
  };
}

export async function sendImmediateProjectDigestToTelegram(
  userId: string
): Promise<{
  sentToTelegram: boolean;
  projectCount: number;
  taskCount: number;
  previewText: string;
  messages: string[];
}> {
  const settings = getUserReminderSettings(userId);
  const slotTag = settings.projectDigestTimes[0] || '即时推送';
  const multi = formatAllProjectsSeparateMessages(userId, true, slotTag);
  const messages = [
    multi.plainText,
    ...multi.extraMessages.map((m) => m.plainText),
  ];
  const fullPreview = messages.join('\n\n────────────────────\n\n');

  if (multi.totalPendingTasks === 0) {
    return {
      sentToTelegram: false,
      projectCount: 0,
      taskCount: 0,
      previewText: fullPreview,
      messages,
    };
  }

  const links = getTelegramLinksByUser(userId);
  const token = getActiveProjectDeliveryToken();
  if (links.length > 0 && token) {
    for (const link of links) {
      await sendTelegramHtmlMessage(link.chatId, multi.htmlText, undefined, token);
      for (const extra of multi.extraMessages) {
        await sendTelegramHtmlMessage(link.chatId, extra.htmlText, undefined, token);
      }
    }
    recordTelegramActivity({
      userId,
      chatId: links[0].chatId,
      question: `[🗂️ ${slotTag} 工作项目播报测试推送]`,
      answerPreview: `${multi.totalPendingTasks} tasks across ${multi.projectCount} projects`,
      citationCount: multi.totalPendingTasks,
      isSimulated: false,
    });
    return {
      sentToTelegram: true,
      projectCount: multi.projectCount,
      taskCount: multi.totalPendingTasks,
      previewText: fullPreview,
      messages,
    };
  }

  return {
    sentToTelegram: false,
    projectCount: multi.projectCount,
    taskCount: multi.totalPendingTasks,
    previewText: fullPreview,
    messages,
  };
}

export function startReminderScheduler(): void {
  if (schedulerRunning) return;
  schedulerRunning = true;
  console.log(
    'Reminder scheduler started (Malaysia Time UTC+8: Custom Today Digests, Tomorrow Preview, -5m, Snooze & 5m x3 Auto-Retry).'
  );
  setInterval(() => {
    void runReminderSchedulerTick();
  }, 20 * 1000);
  setTimeout(() => {
    void runReminderSchedulerTick();
  }, 4000);
}

/**
 * Parses inline [Collection] or +Collection, #tags, title, and body from a /note text or file caption.
 */
export function parseTelegramNoteInput(
  rawInput: string,
  defaultTitle = 'Telegram Note'
): {
  title: string;
  content: string;
  collection: string;
  tags: string[];
} {
  let working = rawInput.trim();
  let collection = 'General';

  const bracketMatch = working.match(/\[([^\[\]]{1,60})\]/);
  if (bracketMatch) {
    collection = bracketMatch[1].trim() || 'General';
    working = working.replace(bracketMatch[0], '').trim();
  } else {
    const plusMatch = working.match(/(?:^|\s)\+([a-zA-Z0-9_\-\u4e00-\u9fff]{1,50})/);
    if (plusMatch) {
      collection = plusMatch[1].trim() || 'General';
      working = working.replace(plusMatch[0], ' ').trim();
    }
  }

  const tags: string[] = [];
  const tagRegex = /(?:^|\s)#([a-zA-Z0-9_\-\u4e00-\u9fff]{1,40})/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(working)) !== null) {
    const tag = match[1].trim();
    if (tag && !tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      tags.push(tag);
    }
  }
  working = working.replace(/(?:^|\s)#[a-zA-Z0-9_\-\u4e00-\u9fff]{1,40}/g, ' ').trim();

  let title = defaultTitle;
  let content = working;

  if (working.includes('\n')) {
    const lines = working.split('\n');
    const firstLine = lines[0].replace(/^#+\s*/, '').trim();
    const rest = lines.slice(1).join('\n').trim();
    if (firstLine) {
      title = firstLine.slice(0, 140);
      content = rest || firstLine;
    }
  } else if (working.includes('|')) {
    const parts = working.split('|');
    const first = parts[0].trim();
    const rest = parts.slice(1).join('|').trim();
    if (first && rest) {
      title = first.slice(0, 140);
      content = rest;
    }
  } else if (working.length > 0) {
    const firstSentence = working.split(/[.!?。！？]/)[0].trim();
    title = (firstSentence || working).slice(0, 80);
    content = working;
  }

  return {
    title: title || defaultTitle,
    content,
    collection,
    tags: tags.slice(0, 12),
  };
}

async function downloadTelegramFileBuffer(
  fileId: string,
  tokenOverride?: string
): Promise<{
  buffer: Buffer;
  filePath: string;
}> {
  const token = tokenOverride || getTelegramToken();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
  }

  const infoRes = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`
  );
  const infoData = (await infoRes.json()) as {
    ok?: boolean;
    description?: string;
    result?: { file_path?: string; file_size?: number };
  };

  if (!infoData.ok || !infoData.result?.file_path) {
    throw new Error(infoData.description || 'Telegram could not resolve the uploaded file.');
  }

  if (
    typeof infoData.result.file_size === 'number' &&
    infoData.result.file_size > MAX_ATTACHMENT_BYTES
  ) {
    throw new Error('File exceeds the 15 MB per-document limit.');
  }

  const fileUrl = `https://api.telegram.org/file/bot${token}/${infoData.result.file_path}`;
  const fileRes = await fetch(fileUrl);
  if (!fileRes.ok) {
    throw new Error(`Failed to download file from Telegram (${fileRes.status}).`);
  }

  const arrayBuffer = await fileRes.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error('File exceeds the 15 MB per-document limit.');
  }

  return { buffer, filePath: infoData.result.file_path };
}

export async function processTelegramFileUpload(params: {
  chatId: string;
  username: string;
  firstName: string;
  caption: string;
  document?: IncomingTelegramPayload['document'];
  photo?: IncomingTelegramPayload['photo'];
  botRole?: TelegramBotRole;
  isSimulated?: boolean;
  simulatedUserId?: string;
  simulatedBuffer?: Buffer;
  simulatedFileName?: string;
  simulatedMimeType?: string;
  tokenOverride?: string;
}): Promise<TelegramCommandResponse> {
  const resolvedUserId = params.isSimulated
    ? params.simulatedUserId
    : getTelegramLinkByChat(params.chatId)?.userId;

  if (!resolvedUserId) {
    const isGroup = params.chatId.startsWith('-');
    const msg = isGroup
      ? '👥 本 Telegram 群组尚未绑定到 KnowledgeBot 账号。\n\n请打开网页端 → Telegram 机器人 → 点击「生成 6 位绑定配对码」，然后在群里发送：\n/link KB-XXXXXX\n\n💡 提示：在群里请将 Bot 设为群管理员 (Admin)，以便 Bot 接收群内的所有文件、语音与消息。'
      : 'This Telegram chat is not linked to a KnowledgeBot account yet.\n\nOpen KnowledgeBot → Telegram Bot, click "Generate Pairing Code", and send:\n/link KB-XXXXXX';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  if (params.botRole === 'reminder') {
    const plainText =
      '🤖 这是你的专属日程提醒 Bot (Reminder Bot #2)\n上传文档与知识库笔记请发送给你的 Knowledge Base Bot (#1) 或 Free-Chat AI Agent Bot (#4)；在这里你可以直接发送文字或🎙️语音消息（如说“提醒我1230吃饭”或“今天”）。';
    return {
      plainText,
      htmlText:
        '🤖 <b>这是你的专属日程提醒 Bot (Reminder Bot #2)</b>\n上传文档与知识库笔记请发送给你的 <b>Knowledge Base Bot (#1)</b> 或 <b>Free-Chat AI Agent Bot (#4)</b>；在这里你可以直接发送文字或<b>🎙️语音消息</b>（如说“提醒我1230吃饭”或“今天”）。',
      citations: [],
    };
  }

  if (params.botRole === 'project') {
    const plainText =
      '🗂️ 这是你的专属工作项目待办 Bot (Project To-Do Bot #3)\n上传文档与知识库笔记请发送给你的 Knowledge Base Bot (#1) 或 Free-Chat AI Agent Bot (#4)；在这里你可以直接发送文字或🎙️语音消息（如说“b2c 查看 themepark 问题”或输入 /1、/0）。';
    return {
      plainText,
      htmlText:
        '🗂️ <b>这是你的专属工作项目待办 Bot (Project To-Do Bot #3)</b>\n上传文档与知识库笔记请发送给你的 <b>Knowledge Base Bot (#1)</b> 或 <b>Free-Chat AI Agent Bot (#4)</b>；在这里你可以直接发送文字或<b>🎙️语音消息</b>（如说“b2c 查看 themepark 问题”或输入 <code>/1</code>、<code>/0</code>）。',
      citations: [],
    };
  }

  try {
    let buffer: Buffer;
    let fileName: string;
    let mimeType = '';

    if (params.isSimulated && params.simulatedBuffer) {
      buffer = params.simulatedBuffer;
      fileName = params.simulatedFileName || 'upload.txt';
      mimeType = params.simulatedMimeType || '';
    } else if (params.document) {
      if (
        typeof params.document.file_size === 'number' &&
        params.document.file_size > MAX_ATTACHMENT_BYTES
      ) {
        const msg = 'Upload rejected: Document exceeds the 15 MB limit.';
        return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
      }
      const downloaded = await downloadTelegramFileBuffer(
        params.document.file_id,
        params.tokenOverride
      );
      buffer = downloaded.buffer;
      fileName =
        params.document.file_name ||
        downloaded.filePath.split('/').pop() ||
        'telegram_document.txt';
      mimeType = params.document.mime_type || '';
    } else if (params.photo && params.photo.length > 0) {
      const eligible = params.photo.filter(
        (p) => !p.file_size || p.file_size <= MAX_ATTACHMENT_BYTES
      );
      const chosen = eligible[eligible.length - 1] || params.photo[params.photo.length - 1];
      const downloaded = await downloadTelegramFileBuffer(
        chosen.file_id,
        params.tokenOverride
      );
      buffer = downloaded.buffer;
      const ext = downloaded.filePath.split('.').pop() || 'jpg';
      fileName = `telegram_photo_${Date.now()}.${ext}`;
      mimeType = 'image/jpeg';
    } else {
      const msg = 'No supported file or photo was attached.';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const parsedDoc = await parseDocumentBuffer(buffer, fileName, mimeType);

    if (params.botRole === 'agent') {
      const promptForAgent = [
        `[用户上传了文件/图片: ${fileName}]`,
        params.caption.trim()
          ? `用户附言/要求: ${params.caption.trim()}`
          : '请帮我分析这份文件/图片的内容，我们可以先讨论，只有当我同意保存时再提议存入数据库。',
        `提取内容:\n${parsedDoc.extractedMarkdown.slice(0, 8000)}`,
      ].join('\n\n');
      return await processTelegramMessage({
        chatId: params.chatId,
        username: params.username,
        firstName: params.firstName,
        text: promptForAgent,
        isSimulated: Boolean(params.isSimulated),
        simulatedUserId: resolvedUserId,
        botRole: 'agent',
      });
    }

    const cleanedCaption = params.caption
      .replace(/^\/(note|save)\b/i, '')
      .trim();

    const baseTitle = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || fileName;
    const parsedMeta = parseTelegramNoteInput(cleanedCaption, baseTitle);

    const attachmentRef = saveAttachmentFile({
      userId: resolvedUserId,
      fileName,
      fileType: parsedDoc.fileType,
      mimeType: parsedDoc.normalizedMimeType,
      buffer,
      source: 'telegram',
    });

    const combinedContentParts: string[] = [];
    if (cleanedCaption && parsedMeta.content && parsedMeta.content !== baseTitle) {
      combinedContentParts.push(parsedMeta.content);
    }
    combinedContentParts.push(
      `### Attached Reference: ${fileName} (${parsedDoc.fileType.toUpperCase()})\n\n${parsedDoc.extractedMarkdown}`
    );

    const created = await createNoteFromTelegram({
      userId: resolvedUserId,
      title: cleanedCaption ? parsedMeta.title : baseTitle,
      content: combinedContentParts.join('\n\n'),
      collection: parsedMeta.collection,
      tags: parsedMeta.tags.length > 0 ? parsedMeta.tags : [parsedDoc.fileType],
      attachments: [attachmentRef],
    });

    recordTelegramActivity({
      userId: resolvedUserId,
      chatId: params.isSimulated ? 'sandbox' : params.chatId,
      question: `[Uploaded ${fileName}] ${created.title}`,
      answerPreview: `Saved note in ${created.collection} (${created.chunkCount} indexed passages)`,
      citationCount: 1,
      isSimulated: Boolean(params.isSimulated),
    });

    const tagStr = created.tags.map((t) => `#${t}`).join(' ');
    const plainText = [
      `Saved Document Note: "${created.title}"`,
      `• Attachment: ${fileName} (${(buffer.byteLength / 1024).toFixed(1)} KB)`,
      `• Collection: ${created.collection}`,
      tagStr ? `• Tags: ${tagStr}` : null,
      `• Indexed passages: ${created.chunkCount} (Ready for Q&A)`,
    ]
      .filter(Boolean)
      .join('\n');

    const htmlText = [
      `<b>Saved Document Note</b>`,
      `• Title: <b>${escapeHtml(created.title)}</b>`,
      `• Reference: <code>${escapeHtml(fileName)}</code> (${(buffer.byteLength / 1024).toFixed(1)} KB)`,
      `• Collection: <b>${escapeHtml(created.collection)}</b>`,
      tagStr ? `• Tags: <code>${escapeHtml(tagStr)}</code>` : null,
      `• Indexed passages: <b>${created.chunkCount}</b> (Ready for Q&amp;A)`,
    ]
      .filter(Boolean)
      .join('\n');

    return { plainText, htmlText, citations: [] };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Failed to process uploaded document.';
    return { plainText: errMsg, htmlText: escapeHtml(errMsg), citations: [] };
  }
}

export async function processTelegramVoiceMessage(params: {
  chatId: string;
  username: string;
  firstName: string;
  caption?: string;
  voiceFileId?: string;
  mimeType?: string;
  fileSize?: number;
  botRole?: TelegramBotRole;
  isSimulated?: boolean;
  simulatedUserId?: string;
  simulatedBuffer?: Buffer;
  simulatedFileName?: string;
  tokenOverride?: string;
}): Promise<TelegramCommandResponse & { transcribedText?: string }> {
  const resolvedUserId = params.isSimulated
    ? params.simulatedUserId
    : getTelegramLinkByChat(params.chatId)?.userId;

  if (!resolvedUserId) {
    const isGroup = params.chatId.startsWith('-');
    const msg = isGroup
      ? '👥 本 Telegram 群组尚未绑定到 KnowledgeBot 账号。\n\n请打开网页端 → Telegram 机器人 → 点击「生成 6 位绑定配对码」，然后在群里发送：\n/link KB-XXXXXX\n\n💡 提示：在群里请将 Bot 设为群管理员 (Admin)，以便 Bot 接收群内的所有语音与消息。'
      : 'This Telegram chat is not linked to a KnowledgeBot account yet.\n\nOpen KnowledgeBot → Telegram Bot, click "Generate Pairing Code", and send:\n/link KB-XXXXXX';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  try {
    if (typeof params.fileSize === 'number' && params.fileSize > MAX_ATTACHMENT_BYTES) {
      const msg = '语音文件超过 15 MB 上限，请发送较短的语音消息。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    let buffer: Buffer;
    let filePath = params.simulatedFileName || 'voice.ogg';
    const mimeType = params.mimeType || 'audio/ogg';

    if (params.isSimulated && params.simulatedBuffer) {
      buffer = params.simulatedBuffer;
    } else if (params.voiceFileId) {
      const downloaded = await downloadTelegramFileBuffer(
        params.voiceFileId,
        params.tokenOverride
      );
      buffer = downloaded.buffer;
      filePath = downloaded.filePath;
    } else {
      const msg = '未检测到有效的语音消息数据。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const transcribedText = await transcribeVoiceAudioBuffer(buffer, mimeType, filePath);
    const combinedText = [params.caption?.trim(), transcribedText.trim()]
      .filter(Boolean)
      .join(' ')
      .trim();

    if (!combinedText) {
      const msg = '🎙️ 未能听清语音内容，请再说一次或直接输入文字。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const reply = await processTelegramMessage({
      chatId: params.chatId,
      username: params.username,
      firstName: params.firstName,
      text: combinedText,
      isSimulated: Boolean(params.isSimulated),
      simulatedUserId: resolvedUserId,
      botRole: params.botRole || 'unified',
    });

    const voiceHeaderPlain = `🎙️ 语音识别：「${combinedText}」\n\n`;
    const voiceHeaderHtml = `🎙️ <b>语音识别：</b><i>“${escapeHtml(combinedText)}”</i>\n\n`;

    return {
      plainText: `${voiceHeaderPlain}${reply.plainText}`,
      htmlText: `${voiceHeaderHtml}${reply.htmlText}`,
      citations: reply.citations,
      inlineKeyboard: reply.inlineKeyboard,
      extraMessages: reply.extraMessages,
      transcribedText: combinedText,
    };
  } catch (err) {
    const errMsg =
      err instanceof Error ? `🎙️ 语音识别失败：${err.message}` : '🎙️ 语音识别失败，请稍后重试。';
    return { plainText: errMsg, htmlText: escapeHtml(errMsg), citations: [] };
  }
}

async function handleReminderCreationInTelegram(params: {
  userId: string;
  chatId: string;
  rawText: string;
  forceReminder: boolean;
  isSimulated: boolean;
}): Promise<TelegramCommandResponse | null> {
  const parsed = await parseReminderFromText(params.rawText, params.forceReminder);
  if (!parsed.isReminder || parsed.tasks.length === 0) {
    return null;
  }

  const createdList: ReminderRecord[] = [];
  for (const t of parsed.tasks) {
    const rec = createReminder({
      userId: params.userId,
      title: t.title,
      dueDate: t.dueDate,
      dueTime: t.dueTime,
      recurrence: t.recurrence,
      phoneCall: t.phoneCall,
      source: 'telegram',
    });
    createdList.push(rec);
  }

  const plainLines: string[] = ['✅ 已添加提醒:'];
  const htmlLines: string[] = ['<b>✅ 已添加提醒</b>'];

  for (const c of createdList) {
    const wk = getWeekdayLabelForDateStr(c.dueDate);
    const timeLabel = c.dueTime ? ` ${c.dueTime}` : ' 全天';
    const meta = formatReminderMetaSuffix(c);
    plainLines.push(`• ${c.title} — ${c.dueDate} (${wk})${timeLabel}${meta.plain}`);
    htmlLines.push(
      `• <b>${escapeHtml(c.title)}</b> — <code>${c.dueDate} (${escapeHtml(wk)})${escapeHtml(timeLabel)}</code>${meta.html}`
    );
  }

  recordTelegramActivity({
    userId: params.userId,
    chatId: params.isSimulated ? 'sandbox' : params.chatId,
    question: `[⏰ Reminder] ${createdList.map((c) => `${c.title} (${c.dueDate}${c.dueTime ? ' ' + c.dueTime : ''})`).join(', ')}`,
    answerPreview: `Scheduled ${createdList.length} reminder(s)`,
    citationCount: createdList.length,
    isSimulated: params.isSimulated,
  });

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    citations: [],
  };
}

function handleSnoozeInTelegram(params: {
  userId: string;
  chatId: string;
  rawText: string;
  isSimulated: boolean;
}): TelegramCommandResponse {
  const { minutes, targetQuery } = parseSnoozeRequest(params.rawText);
  const snoozed = snoozeReminderByQueryOrLatest(params.userId, targetQuery, minutes);

  if (!snoozed || !snoozed.snoozeUntil) {
    const msg =
      '目前没有可延后（Snooze）的待办任务。你可以先发“提醒我12:30吃饭”，收到提醒后说“我还在忙，多5分钟再提醒一次”。';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  const targetMyt = getMalaysiaDateTime(snoozed.snoozeUntil);
  const plainText = [
    `⏳ 已为你延后 ${minutes} 分钟再提醒！`,
    `• 任务：${snoozed.title}`,
    `• 下次提醒时间：${targetMyt.timeStr} MYT (${targetMyt.dateStr})`,
  ].join('\n');

  const htmlText = [
    `⏳ <b>已为你延后 ${minutes} 分钟再提醒！</b>`,
    `• 任务：<b>${escapeHtml(snoozed.title)}</b>`,
    `• 下次提醒时间：<code>${targetMyt.timeStr} MYT (${targetMyt.dateStr})</code>`,
  ].join('\n');

  recordTelegramActivity({
    userId: params.userId,
    chatId: params.isSimulated ? 'sandbox' : params.chatId,
    question: `[⏳ Snooze +${minutes}m] ${snoozed.title}`,
    answerPreview: `Snoozed until ${targetMyt.timeStr} MYT`,
    citationCount: 1,
    isSimulated: params.isSimulated,
  });

  return {
    plainText,
    htmlText,
    citations: [],
  };
}

async function handleScheduleConfigInTelegram(params: {
  userId: string;
  chatId: string;
  rawText: string;
  forceConfig: boolean;
  isSimulated: boolean;
}): Promise<TelegramCommandResponse | null> {
  const trimmed = params.rawText.trim();
  const isBareScheduleCmd = /^\/(schedule|digesttime|settime)$/i.test(trimmed);

  if (isBareScheduleCmd) {
    const current = getUserReminderSettings(params.userId);
    const bot2State = current.reminderDigestEnabled ? '✅ 已开启' : '⏸️ 已关闭';
    const bot2Today =
      current.todayDigestTimes.length > 0 ? current.todayDigestTimes.join(', ') : '未设置';
    const bot2Tomorrow = current.tomorrowDigestTime || '已关闭';
    const bot3State = current.projectDigestEnabled ? '✅ 已开启' : '⏸️ 已关闭';
    const bot3Times =
      current.projectDigestTimes.length > 0 ? current.projectDigestTimes.join(', ') : '未设置';

    const plainText = [
      '⚙️ 各 Bot 每日定时播报设置 (马来西亚时间 UTC+8):',
      `• 📚 Bot #1 (知识库): 无定时播报 (仅被动问答)`,
      `• ⏰ Bot #2 (个人提醒) [${bot2State}]: 今日汇总 ${bot2Today} · 明日预告 ${bot2Tomorrow}`,
      `• 🗂️ Bot #3 (项目待办) [${bot3State}]: 每日播报 ${bot3Times}`,
      `• 🧠 Bot #4 (AI 参谋): 无定时播报 (仅按需对话)`,
      '',
      '快捷修改指令：',
      '• /schedule today 08:00 12:00 (改 Bot #2 今日汇总)',
      '• /schedule tomorrow 22:00 (改 Bot #2 明日预告，或 off 关闭)',
      '• /schedule project 09:00 18:00 (改 Bot #3 项目播报)',
      '• /schedule bot2 off|on · /schedule bot3 off|on (独立开关)',
    ].join('\n');

    const htmlText = [
      '<b>⚙️ 各 Bot 每日定时播报设置 (MYT UTC+8)</b>',
      `• <b>📚 Bot #1 (知识库)：</b><i>无定时播报（仅被动问答）</i>`,
      `• <b>⏰ Bot #2 (个人提醒) [${bot2State}]：</b>今日 <code>${escapeHtml(bot2Today)}</code> · 明日预告 <code>${escapeHtml(bot2Tomorrow)}</code>`,
      `• <b>🗂️ Bot #3 (项目待办) [${bot3State}]：</b>每日 <code>${escapeHtml(bot3Times)}</code>`,
      `• <b>🧠 Bot #4 (AI 参谋)：</b><i>无定时播报（仅按需对话）</i>`,
      '',
      '<b>快捷修改：</b>',
      '• <code>/schedule today 08:00 12:00</code> · <code>/schedule tomorrow 22:00</code>',
      '• <code>/schedule project 09:00</code> · <code>/schedule bot2 off|on</code> · <code>/schedule bot3 off|on</code>',
    ].join('\n');

    return { plainText, htmlText, citations: [] };
  }

  // Handle explicit per-bot toggle & project schedule commands before general NL schedule parser
  const botToggleMatch = trimmed.match(/^\/schedule\s+(bot2|bot3|reminder|project)\s+(on|off|enable|disable)$/i);
  if (botToggleMatch) {
    const target = botToggleMatch[1].toLowerCase();
    const enable = /^(on|enable)$/i.test(botToggleMatch[2]);
    const isBot3 = target === 'bot3' || target === 'project';
    const updated = updateUserReminderSettings(
      params.userId,
      isBot3 ? { projectDigestEnabled: enable } : { reminderDigestEnabled: enable }
    );
    const botLabel = isBot3 ? '🗂️ Bot #3 (工作项目待办)' : '⏰ Bot #2 (个人日程提醒)';
    const msg = `${enable ? '✅ 已开启' : '⏸️ 已关闭'} ${botLabel} 的每日定时播报。${
      isBot3
        ? `当前播报时间：${updated.projectDigestTimes.join(', ') || '未设置'}`
        : `当前时间：今日 ${updated.todayDigestTimes.join(', ') || '未设置'} · 明日预告 ${updated.tomorrowDigestTime || '已关闭'}`
    }`;
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  const projectSchedMatch = trimmed.match(/^\/schedule\s+project\b\s*(.*)$/i);
  if (projectSchedMatch) {
    const arg = (projectSchedMatch[1] || '').trim();
    const times = Array.from(arg.matchAll(/\b(\d{1,2}):(\d{2})\b/g))
      .map((m) => {
        const hh = Number(m[1]);
        const mm = Number(m[2]);
        return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59
          ? `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
          : null;
      })
      .filter((t): t is string => Boolean(t));
    if (times.length === 0) {
      const errMsg = '请提供有效的 24 小时制时间，例如：/schedule project 09:00 或 /schedule project 09:00 18:00';
      return { plainText: errMsg, htmlText: escapeHtml(errMsg), citations: [] };
    }
    const updated = updateUserReminderSettings(params.userId, {
      projectDigestEnabled: true,
      projectDigestTimes: times,
    });
    const msg = `✅ 已更新 🗂️ Bot #3 (工作项目待办) 每日播报时间：每天 ${updated.projectDigestTimes.join(', ')} MYT`;
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  if (/^\/schedule\s+tomorrow\s+(off|none|disable|关闭)$/i.test(trimmed)) {
    updateUserReminderSettings(params.userId, { tomorrowDigestTime: '' });
    const msg = '⏸️ 已关闭 ⏰ Bot #2 的每日明日预告推送。';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  const parsed = await parseScheduleConfigFromText(trimmed, params.forceConfig);
  if (!parsed.isScheduleUpdate) {
    if (params.forceConfig) {
      const msg =
        '未能识别你要设置的时间。你可以说：“把今日待办改成早上8点半和12点半提醒”，或使用 /schedule project 09:00 /schedule bot3 off。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    return null;
  }

  const updated = updateUserReminderSettings(params.userId, {
    todayDigestTimes: parsed.todayDigestTimes,
    tomorrowDigestTime: parsed.tomorrowDigestTime,
  });

  const plainText = [
    '✅ 已更新 Bot #2 每日定点提醒时间 (马来西亚时间 UTC+8):',
    `• 今日待办提醒时间：每天 ${updated.todayDigestTimes.join(', ') || '未设置'} (第二次起只提醒未完成任务)`,
    `• 明日待办预告时间：${updated.tomorrowDigestTime ? `每天 ${updated.tomorrowDigestTime}` : '已关闭'} (提醒明天要做什么)`,
  ].join('\n');

  const htmlText = [
    '<b>✅ 已更新 Bot #2 每日定点提醒时间 (MYT UTC+8)</b>',
    `• <b>今日待办提醒时间：</b>每天 <code>${escapeHtml(updated.todayDigestTimes.join(', ') || '未设置')}</code> <i>(后续时段自动过滤已完成任务)</i>`,
    `• <b>明日待办预告时间：</b><code>${escapeHtml(updated.tomorrowDigestTime ? `每天 ${updated.tomorrowDigestTime}` : '已关闭')}</code>`,
  ].join('\n');

  recordTelegramActivity({
    userId: params.userId,
    chatId: params.isSimulated ? 'sandbox' : params.chatId,
    question: `[⚙️ 修改提醒时间] ${trimmed}`,
    answerPreview: `今日: ${updated.todayDigestTimes.join(', ')} | 明日预告: ${updated.tomorrowDigestTime || 'off'}`,
    citationCount: 0,
    isSimulated: params.isSimulated,
  });

  return { plainText, htmlText, citations: [] };
}

export async function processTelegramMessage(params: {
  chatId: string;
  username: string;
  firstName: string;
  text: string;
  isSimulated?: boolean;
  simulatedUserId?: string;
  botRole?: TelegramBotRole;
}): Promise<TelegramCommandResponse> {
  const {
    chatId,
    username,
    firstName,
    isSimulated = false,
    simulatedUserId,
    botRole = 'unified',
  } = params;
  const trimmed = normalizeTelegramGroupText(params.text);

  if (!trimmed || trimmed === '/start' || trimmed === '/help') {
    if (botRole === 'reminder') {
      const text = [
        '⏰ Welcome to KnowledgeBot — Dedicated Smart Reminder Bot (Malaysia Time UTC+8).',
        '',
        'This bot is dedicated exclusively to your Smart Reminders, Snooze, and Daily Digests:',
        '• Set Reminder: "提醒我这个星期三要做A" or "/remind 1230吃饭"',
        '• Auto-Retry Rule: After reminding you, if there is no response within 5 minutes, it will re-remind you every 5 minutes up to 3 times, then stop.',
        '• Snooze (延后提醒): "我还在忙，要多5分钟再提醒一次" or "/snooze 5"',
        '• Modify Daily Digest Times: "把今日待办改成9点和13点提醒" / "今晚10点提醒我明日待办" or "/schedule"',
        '• Edit / Complete / Delete Tasks: /edit <number> <new time/content>, /done <number>, /delete <number>, /ok, /tasks',
      ].join('\n');

      const htmlText = [
        '<b>⏰ KnowledgeBot · 专属日程提醒 Bot (MYT UTC+8)</b>',
        '',
        '此 Bot 专门负责你的日程提醒、Snooze 延后与每日待办汇总：',
        '• <b>添加提醒:</b> 直接说 <code>提醒我这个星期三要做A</code> 或 <code>/remind 1230吃饭</code>',
        '• <b>修改提醒 (/edit):</b> <code>/edit 1 明天14:30</code> 或 <code>/edit 1 明天下午3点开会</code>',
        '• <b>5分钟未回应自动追呼:</b> 提醒发出后若 5 分钟内无回应，系统会每隔 5 分钟自动再提醒一次（重复 3 次后不再提醒）',
        '• <b>Snooze (延后提醒):</b> 直接说 <code>我还在忙，要多5分钟再提醒一次</code> 或点 <code>[⏰ +5分]</code>',
        '• <b>修改定点提醒时间:</b> 直接说 <code>把今日待办改成8点半和12点半</code> 或 <code>今晚10点提醒明日待办</code>',
        '• <b>查看与完成:</b> <code>/tasks</code> · <code>/done 1</code> · <code>/edit 1 ...</code> · <code>/delete 1</code> · <code>/ok</code>',
      ].join('\n');

      return { plainText: text, htmlText, citations: [] };
    }

    if (botRole === 'project') {
      const text = [
        '🗂️ Welcome to KnowledgeBot — Dedicated Work Project To-Do Bot (#3 · MYT UTC+8).',
        '',
        '按项目 (Project) 管理你的工作待办清单与截止时间：',
        '• 直接说话添加项目待办（新项目名会自动创建并分配 ID）：',
        '  "b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。"',
        '• 查看某个 Project 的待办：发送 /1 或 /2（按项目 ID 查询）',
        '• 查看全部 Project 的待办：发送 /0（每个 Project 独立一条消息）',
        '• 查看所有项目列表与编号：发送 /projects',
        '• 手动新建项目：/newproject <项目名称>',
        '• 完成待办：/done 1-1 或 /p1_done 1',
        '• 修改待办：/edit 1-2 后天下午3点 或 /edit 1-2 无截止',
        '• 删除待办：/delete 1-1 或 /p1_delete 1',
        '• 每日项目待办定时播报可在网页 Settings 独立设定时间或开关（默认 09:00 MYT）；带具体时间的待办到点响铃并支持 5分钟x3 自动追呼。',
      ].join('\n');

      const htmlText = [
        '<b>🗂️ KnowledgeBot · 专属工作项目待办 Bot (#3 · MYT UTC+8)</b>',
        '',
        '以 <b>Project (工作项目)</b> 为单位管理你的 To-Do 清单与 Deadline：',
        '• <b>直接说话添加（新项目自动创建并分配 ID）：</b>',
        '  <code>b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。</code>',
        '• <b>按项目 ID 查看待办：</b>发送 <code>/1</code>、<code>/2</code>（显示该项目全部未完成 To-Do）',
        '• <b>查看全部项目待办：</b>发送 <code>/0</code>（<b>一个 Project 一条独立消息</b>）',
        '• <b>查看项目编号列表：</b><code>/projects</code> · 手动新建：<code>/newproject &lt;项目名&gt;</code>',
        '• <b>完成某条待办：</b><code>/done 1-1</code> 或 <code>/p1_done 1</code>',
        '• <b>修改某条待办：</b><code>/edit 1-2 明天15:00</code> 或 <code>/edit 1-2 无截止</code>',
        '• <b>删除某条待办：</b><code>/delete 1-1</code> 或 <code>/p1_delete 1</code>',
        '• <b>独立定时播报 &amp; 到点闹钟：</b>支持在网页端 Settings 或 <code>/schedule project 09:00</code> 自定义播报时间与开关；设了具体时间的任务到点响闹钟并支持 5 分钟 x 3 次未回应追呼。',
      ].join('\n');

      return { plainText: text, htmlText, citations: [] };
    }

    if (botRole === 'agent') {
      const text = [
        '🧠 Welcome to KnowledgeBot — Free-Chat AI Agent Bot (#4 · MYT UTC+8).',
        '',
        '我是你的全能自由对话 AI 参谋（拥有多轮上下文记忆 & 跨库按需调取能力）：',
        '• 自由聊天与头脑风暴：像普通 Gemini 一样自由讨论任何话题，不强制触发固定指令',
        '• 按需读取数据库：需要时我会自动去 PostgreSQL 查询你的【知识库笔记】【工作 Project 待办】或【个人日程提醒】与你一起分析',
        '• 写入 DB 前先征得你同意：讨论定稿后，你可以说“帮我把刚才总结存成笔记”或“加到 b2c 项目待办里”，我会先生成【待确认写入提案】，等你点击 [✅ 确认存入 DB] 或回复“确认/同意”后才正式存入数据库！',
        '• 常用指令：/pending 查看待确认写入提案 · /yes 确认写入 · /no 取消写入 · /clear 清空当前对话记忆',
      ].join('\n');

      const htmlText = [
        '<b>🧠 KnowledgeBot · 全能自由对话 AI 参谋 (Bot #4 · MYT UTC+8)</b>',
        '',
        '我是你的自由对话 AI 助手，兼顾<b>深度讨论</b>与<b>数据库安全联动</b>：',
        '• <b>自由聊天 &amp; 多轮记忆：</b>随便聊任何想法、方案、问题，上下文自动保存在 <code>agent_messages</code> 表中',
        '• <b>按需跨库读取 (On-Demand Read)：</b>当你问起笔记、工作项目或日程时，我会自动调取 PostgreSQL 里的 <b>知识库笔记 / 工作 Project 待办 / 个人提醒</b> 结合上下文与你讨论',
        '• <b>先同意、后落库 (Consent Gate)：</b>每次准备写入数据库前，我都会先存入 <code>agent_pending_actions</code> 待确认表并展示预览。只有当你点击 <code>[✅ 确认存入 DB]</code> 或回复 <code>确认</code> / <code>同意</code> 后，才会真正写入数据库！',
        '• <b>辅助指令：</b><code>/pending</code> 查看待确认写入 · <code>/yes</code> 确认存入 · <code>/no</code> 取消存入 · <code>/clear</code> 清空对话记忆',
      ].join('\n');

      return { plainText: text, htmlText, citations: [] };
    }

    const text = [
      'Welcome to KnowledgeBot (Gemini 3.1 Flash Lite + Embedding 2).',
      '',
      'Ask questions, set smart reminders & snooze (Malaysia Time UTC+8), save notes, or upload files (<15MB):',
      '',
      '• Set Reminder: "提醒我这个星期三要做A" or "/remind 1230吃饭" (5分钟未回应自动追呼3次)',
      '• Edit Reminder: "/edit <编号> <新时间/新日期/新内容>" (如: /edit 1 明天14:00)',
      '• Snooze (延后提醒): "我还在忙，要多5分钟再提醒一次" or "/snooze 5"',
      '• Modify Daily Digest Times: "把今日待办改成9点和13点提醒" / "今晚10点提醒我明日待办" or "/schedule"',
      '• View & Complete Tasks: /tasks, /done <number>, /edit <number> <new info>, /delete <number>, /ok',
      '• Ask a Question: Type any question directly (or /ask <question>)',
      '• Add a Note: /note [Collection] Title | Note body #tag1 #tag2',
      '• Upload Document/Image (<15MB): Send Image, Word (.docx), PPT (.pptx), Text (.txt), or MD (.md)',
      '• Collections & Tags: /collection <Name>, /collections, /tag #tag1, /tags',
    ].join('\n');

    const htmlText = [
      '<b>KnowledgeBot</b>',
      '',
      'Ask questions, set smart reminders &amp; snooze (Malaysia Time UTC+8), capture notes, or upload files (&lt;15MB):',
      '',
      '• <b>提醒功能 (Reminders):</b> 直接说 <code>提醒我这个星期三要做A</code> 或 <code>/remind 1230吃饭</code> <i>(提醒后5分钟无回应自动追呼3次)</i>',
      '• <b>修改提醒 (/edit):</b> <code>/edit 1 明天14:00</code> 或 <code>/edit 1 吃火锅</code>',
      '• <b>Snooze (延后提醒):</b> 直接说 <code>我还在忙，要多5分钟再提醒一次</code> 或点消息下方 <code>[⏰ +5分]</code> 按钮',
      '• <b>修改定点提醒时间:</b> 直接说 <code>把今日待办改成8点半和12点半</code> 或 <code>今晚10点提醒明日待办</code> (或发 <code>/schedule</code>)',
      '• <b>查看与完成:</b> <code>/tasks</code> · <code>/done 1</code> · <code>/edit 1 ...</code> · <code>/delete 1</code> · <code>/ok</code>',
      '• <b>Ask Q&amp;A &amp; Notes:</b> 直接提问 · <code>/note [Collection] Title | Body #tag</code> · 发送 &lt;15MB 文档/图片',
    ].join('\n');

    return {
      plainText: text,
      htmlText,
      citations: [],
    };
  }

  if (trimmed.toLowerCase().startsWith('/link')) {
    const code = trimmed.slice('/link'.length).trim();
    if (!code) {
      const msg =
        'Usage: /link KB-XXXXXX (generate a pairing code in the KnowledgeBot web app under Telegram Bot).';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    if (isSimulated) {
      const msg =
        'Sandbox mode is already signed into your account—try /remind, /snooze, /schedule, /tasks, /note, or ask any question!';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    const result = redeemPairingCode(code, chatId, username, firstName);
    return {
      plainText: result.message,
      htmlText: result.success
        ? `<b>Connected.</b> ${escapeHtml(result.message)}`
        : escapeHtml(result.message),
      citations: [],
    };
  }

  if (trimmed.toLowerCase() === '/unlink') {
    if (isSimulated) {
      const msg =
        'Sandbox preview cannot unlink a live chat. Use the Unlink button in the Telegram Bot panel.';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    const removed = unlinkTelegramByChat(chatId);
    const msg = removed
      ? 'This Telegram chat has been disconnected from KnowledgeBot.'
      : 'This chat is not currently linked to any KnowledgeBot account.';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  const resolvedUserId = isSimulated
    ? simulatedUserId
    : getTelegramLinkByChat(chatId)?.userId;

  if (!resolvedUserId) {
    const isGroupChat = chatId.startsWith('-');
    const msg = isGroupChat
      ? '👥 本 Telegram 群组尚未绑定到 KnowledgeBot 账号。\n\n请打开 KnowledgeBot 网页端 → Telegram 机器人 → 点击「生成 6 位绑定配对码」，然后在群里发送：\n/link KB-XXXXXX\n\n💡 提示：把 Bot 设为「群管理员 (Admin)」或在 @BotFather 关闭 Group Privacy (/setprivacy -> Disable)，Bot 就能在群里直接听懂普通文字和🎙️语音消息！'
      : 'This Telegram chat is not linked to a KnowledgeBot account yet.\n\nOpen KnowledgeBot → Telegram Bot, click "Generate Pairing Code", and send:\n/link KB-XXXXXX';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  // Auto-sync Telegram @username whenever the user sends a message (in case they added @username after pairing)
  if (!isSimulated && username) {
    syncTelegramLinkUsername(chatId, username);
  }

  const strippedPunct = trimmed.replace(/^[。，！？,.!?\s]+|[。，！？,.!?\s]+$/g, '');

  // Shared explicit system commands (/status, /schedule) work across ALL 4 bots (including Bot #3 Project & Bot #4 Agent)
  if (trimmed.toLowerCase() === '/status') {
    const stats = getUserIndexStats(resolvedUserId);
    const cols = getUserCollectionsSummary(resolvedUserId);
    const tags = getUserTagsSummary(resolvedUserId);
    const pendingReminders = getPendingRemindersForUser(resolvedUserId);
    const remSettings = getUserReminderSettings(resolvedUserId);
    const myt = getMalaysiaDateTime();
    const dualLabel = isDualBotConfigured()
      ? 'Multi-Bot Mode'
      : 'Single Unified Bot Mode';
    const bot2Summary = remSettings.reminderDigestEnabled
      ? `ON (${remSettings.todayDigestTimes.join(', ') || 'none'} | tomorrow: ${remSettings.tomorrowDigestTime || 'off'})`
      : 'OFF';
    const bot3Summary = remSettings.projectDigestEnabled
      ? `ON (${remSettings.projectDigestTimes.join(', ') || 'none'})`
      : 'OFF';
    const plainText = [
      `KnowledgeBot Status (${dualLabel})`,
      `• Malaysia Time: ${myt.isoDisplay}`,
      `• Pending reminders: ${pendingReminders.length}`,
      `• Unanswered auto-retry: Every 5 mins, up to 3 times`,
      `• Bot #1 Knowledge / Bot #4 Agent: No scheduled broadcasts`,
      `• Bot #2 Reminder schedule: ${bot2Summary} MYT`,
      `• Bot #3 Project schedule: ${bot3Summary} MYT`,
      `• Indexed notes: ${stats.noteCount} (${stats.chunkCount} passages)`,
      `• Collections: ${cols.length} (${cols.map((c) => c.collection).join(', ')})`,
      `• Tags: ${tags.length}`,
    ].join('\n');
    const htmlText = [
      `<b>KnowledgeBot Status</b> <i>(${escapeHtml(dualLabel)})</i>`,
      `• Malaysia Time: <code>${escapeHtml(myt.isoDisplay)}</code>`,
      `• Pending reminders: <b>${pendingReminders.length}</b> <i>(5m x3 auto-retry active)</i>`,
      `• Bot #1 Knowledge / Bot #4 Agent: <i>No scheduled broadcasts</i>`,
      `• Bot #2 Reminder schedule: <code>${escapeHtml(bot2Summary)} MYT</code>`,
      `• Bot #3 Project schedule: <code>${escapeHtml(bot3Summary)} MYT</code>`,
      `• Indexed notes: <b>${stats.noteCount}</b> (${stats.chunkCount} passages)`,
      `• Collections: <b>${cols.length}</b> (${escapeHtml(cols.map((c) => c.collection).join(', '))})`,
      `• Active tags: <b>${tags.length}</b>`,
    ].join('\n');
    return { plainText, htmlText, citations: [] };
  }

  if (/^\/(schedule|digesttime|settime)\b/i.test(trimmed)) {
    const res = await handleScheduleConfigInTelegram({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      forceConfig: true,
      isSimulated,
    });
    if (res) return res;
  }

  // Route Bot #4 (Free-Chat Conversational AI Agent with Consent Gate) BEFORE generic "/ok" acknowledgement
  // so replies like "好的", "确认", "同意", "ok" can approve pending DB writes!
  if (botRole === 'agent' || /^\/(agent|chat)\b/i.test(trimmed)) {
    const cleanAgentInput = trimmed.replace(/^\/(agent|chat)\b\s*/i, '').trim() || trimmed;
    return processAgentBotMessage({
      userId: resolvedUserId,
      chatId,
      rawText: cleanAgentInput,
      strippedPunct,
      isSimulated,
    });
  }

  // Any message from the user counts as activity — if the user says "/ok", "收到", "知道了", "好的", "ok" (even with voice punctuation like "收到。"),
  // acknowledge any active 5-minute auto-retry loop right away.
  if (
    /^(?:\/ok|\/ack|收到(?:了)?|知道了|好的|好吧|好|明白(?:了)?|ok|okay|got\s+it)(?:[，,\s]*(?:谢谢|thanks|thank\s+you))?$/i.test(
      strippedPunct
    )
  ) {
    const stoppedRemCount = acknowledgeAllAwaitingReminders(resolvedUserId);
    const stoppedProjCount = acknowledgeAllAwaitingProjectTasks(resolvedUserId);
    const totalStopped = stoppedRemCount + stoppedProjCount;
    const msg =
      totalStopped > 0
        ? `👌 已收到你的回应！已停止 ${totalStopped} 项任务的每 5 分钟自动追呼提醒。`
        : '👌 已收到！（当前没有正在等待回应的自动追呼提醒）';
    return {
      plainText: msg,
      htmlText: `<b>${escapeHtml(msg)}</b>`,
      citations: [],
    };
  }

  // Also automatically clear awaitingResponse when the user interacts with reminder/project commands
  if (botRole === 'reminder') {
    acknowledgeAllAwaitingReminders(resolvedUserId);
  }
  if (botRole === 'project') {
    acknowledgeAllAwaitingProjectTasks(resolvedUserId);
    return processProjectBotMessage({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      strippedPunct,
      isSimulated,
    });
  }

  // Support explicit project commands (/projects, /newproject, /p1, /p1_done 1, /done 1-1, /edit 1-1, /delete 1-1) even in unified bot mode
  if (
    /^\/(projects|newproject)\b/i.test(trimmed) ||
    /^\/p\d+(?:_(?:done|edit|delete|del))?\b/i.test(trimmed) ||
    /^\/(?:done|edit|modify|update|delete|del|rm)\s+#?\d+\s*[-_.]\s*\d+\b/i.test(trimmed)
  ) {
    return processProjectBotMessage({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      strippedPunct,
      isSimulated,
    });
  }

  // --- Quick Day Shortcuts: 1 / 今天, 2 / 明天, 3 / 后天, 0 / 7天 (7 separate messages) ---
  if (/^(?:1|今天|今日|今天待办|今日待办|今天代办|今日代办)$/i.test(strippedPunct)) {
    const myt = getMalaysiaDateTime();
    const msg = formatSingleDayTasksMessage(resolvedUserId, myt.dateStr, '今天');
    return {
      plainText: msg.plainText,
      htmlText: msg.htmlText,
      citations: [],
    };
  }

  if (/^(?:2|明天|明日|明天待办|明日待办|明天代办|明日代办)$/i.test(strippedPunct)) {
    const tmMyt = getMalaysiaDateTime(Date.now() + 86400000);
    const msg = formatSingleDayTasksMessage(resolvedUserId, tmMyt.dateStr, '明天');
    return {
      plainText: msg.plainText,
      htmlText: msg.htmlText,
      citations: [],
    };
  }

  if (/^(?:3|后天|后天待办|后天代办)$/i.test(strippedPunct)) {
    const day3Myt = getMalaysiaDateTime(Date.now() + 2 * 86400000);
    const msg = formatSingleDayTasksMessage(resolvedUserId, day3Myt.dateStr, '后天');
    return {
      plainText: msg.plainText,
      htmlText: msg.htmlText,
      citations: [],
    };
  }

  if (/^(?:0|7天|七天|未来7天|未来七天)$/i.test(strippedPunct)) {
    const nowMs = Date.now();
    const dayLabels = ['今天', '明天', '后天', '第4天', '第5天', '第6天', '第7天'];
    const dayMessages: Array<{ plainText: string; htmlText: string }> = [];
    for (let i = 0; i < 7; i++) {
      const dMyt = getMalaysiaDateTime(nowMs + i * 86400000);
      const formatted = formatSingleDayTasksMessage(resolvedUserId, dMyt.dateStr, dayLabels[i]);
      dayMessages.push({
        plainText: formatted.plainText,
        htmlText: formatted.htmlText,
      });
    }
    const first = dayMessages[0];
    const extras = dayMessages.slice(1);
    return {
      plainText: first.plainText,
      htmlText: first.htmlText,
      citations: [],
      extraMessages: extras,
    };
  }

  // --- Query a specific date's tasks: e.g. "查看 12月9号", "12月19号待办", "19号有什么待办" ---
  const queryDateMatch = strippedPunct.match(
    /^(?:(?:查看|查询|看看|看下|看)\s*(.+?)(?:的?(?:待办|代办|提醒|任务|日程))?|(.+?)(?:的?(?:待办|代办|提醒|任务|日程)|有什么(?:待办|代办|提醒|任务|日程)))$/i
  );
  if (queryDateMatch && !/^(?:添加|新增|创建|加|设定|设置|提醒|修改|编辑|更改|把|删除|完成)/.test(strippedPunct)) {
    const candidateDateExpr = (queryDateMatch[1] || queryDateMatch[2] || '').trim();
    if (candidateDateExpr) {
      const parsedDate = extractNaturalDateFromText(candidateDateExpr);
      if (parsedDate.dueDate && !parsedDate.remainingText.replace(/^[的\s]+|[的\s]+$/g, '')) {
        const msg = formatSingleDayTasksMessage(
          resolvedUserId,
          parsedDate.dueDate,
          candidateDateExpr || parsedDate.dueDate
        );
        return {
          plainText: msg.plainText,
          htmlText: msg.htmlText,
          citations: [],
        };
      }
    }
  }

  // --- /tasks or /reminders ---
  if (
    trimmed.toLowerCase() === '/tasks' ||
    trimmed.toLowerCase() === '/reminders' ||
    trimmed.toLowerCase() === '/todo'
  ) {
    const myt = getMalaysiaDateTime();
    const pending = getPendingRemindersForUser(resolvedUserId);
    const formatted = formatAllPendingTasksMessage(pending, myt.dateStr);
    return {
      plainText: formatted.plainText,
      htmlText: formatted.htmlText,
      citations: [],
    };
  }

  // --- /digest (Test immediate today digest) ---
  if (trimmed.toLowerCase() === '/digest') {
    const myt = getMalaysiaDateTime();
    const dueOrOverdue = getPendingRemindersDueOnOrBefore(resolvedUserId, myt.dateStr);
    const allPending = getPendingRemindersForUser(resolvedUserId);
    if (dueOrOverdue.length > 0) {
      const formatted = formatDigestMessage(
        dueOrOverdue,
        myt.dateStr,
        '🌅 今日待办定点提醒预览 (今日 & 逾期未完成)'
      );
      return {
        plainText: formatted.plainText,
        htmlText: formatted.htmlText,
        citations: [],
      };
    }
    const formatted = formatAllPendingTasksMessage(allPending, myt.dateStr);
    return {
      plainText: `今日 (${myt.dateStr}) 暂无到期或逾期未完成任务。\n\n${formatted.plainText}`,
      htmlText: `<i>今日 (${myt.dateStr}) 暂无到期或逾期未完成任务。</i>\n\n${formatted.htmlText}`,
      citations: [],
    };
  }

  // --- /tomorrow (Test immediate tomorrow preview digest) ---
  if (trimmed.toLowerCase() === '/tomorrow') {
    const myt = getMalaysiaDateTime();
    const tomorrowMyt = getTomorrowMalaysiaDate();
    const tomorrowTasks = getPendingRemindersForExactDate(resolvedUserId, tomorrowMyt.dateStr);
    const todayRemaining = getPendingRemindersDueOnOrBefore(resolvedUserId, myt.dateStr);
    const formatted = formatTomorrowPreviewMessage(
      tomorrowTasks,
      tomorrowMyt.dateStr,
      todayRemaining.length
    );
    return {
      plainText: formatted.plainText,
      htmlText: formatted.htmlText,
      citations: [],
    };
  }

  // --- /weekly (Weekly Sunday Summary & Next-7-Days Preview) ---
  if (
    trimmed.toLowerCase() === '/weekly' ||
    /^(?:查看|看|生成|发送)?(?:本周总结|周报|下周预览|下周日程)$/i.test(strippedPunct)
  ) {
    const weekly = formatWeeklySummaryMessage(resolvedUserId);
    return {
      plainText: weekly.plainText,
      htmlText: weekly.htmlText,
      citations: [],
    };
  }

  // --- /edit <number or keyword> <new time/date/title> or natural spoken edit ("修改 1 明天下午3点", "把 1 改成 14:30", "把 chun Yew wedding 改去 12月19号") ---
  const explicitEditCmdMatch = trimmed.match(/^\/(edit|modify|update|change)\b\s*(.*)$/is);
  const spokenEditMatch = !explicitEditCmdMatch
    ? strippedPunct.match(
        /^(?:(?:帮我|请)?(?:修改|编辑|更改)(?:提醒|待办|任务)?\s*#?(\d+|[a-zA-Z0-9\u4e00-\u9fa5_\-\s]{2,40}?)\s*(?:为|成|到|去|:|：|\s)\s*(.+)|(?:帮我|请)?把(?:提醒|待办|任务)?\s*#?(\d+|[a-zA-Z0-9\u4e00-\u9fa5_\-\s]{1,40}?)\s*(?:的?(?:时间|日期|内容|标题))?\s*(?:修改|编辑|更改|改)(?:为|成|到|去)?\s*(.+))$/is
      )
    : null;

  if (explicitEditCmdMatch || spokenEditMatch) {
    const pendingList = getPendingRemindersForUser(resolvedUserId);

    if (pendingList.length === 0) {
      const msg = '目前没有任何未完成的待办任务可修改。你可以先发送“提醒我1230吃饭”来添加提醒。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    let targetToken = '';
    let editInstruction = '';

    if (explicitEditCmdMatch) {
      const rawArg = (explicitEditCmdMatch[2] || '').trim();
      if (!rawArg) {
        const previewLinesPlain = pendingList.slice(0, 10).map((r, i) => {
          const wk = getWeekdayLabelForDateStr(r.dueDate);
          const t = r.dueTime ? `⏰ ${r.dueTime}` : '全天';
          return `#${i + 1} [${r.dueDate} ${wk} ${t}] ${r.title}`;
        });
        const previewLinesHtml = pendingList.slice(0, 10).map((r, i) => {
          const wk = getWeekdayLabelForDateStr(r.dueDate);
          const t = r.dueTime ? `⏰ ${r.dueTime}` : '全天';
          return `<b>#${i + 1}</b> ⬜ ${escapeHtml(r.title)} <i>(${r.dueDate} ${escapeHtml(wk)} ${escapeHtml(t)})</i>`;
        });

        const plainText = [
          '✏️ 用法: /edit <编号> <新时间 / 新日期 / 新内容>',
          '',
          '修改示例（可只改时间、只改日期、只改内容，或同时修改）：',
          '• 只改时间：/edit 1 14:30 或 /edit 1 下午3点',
          '• 只改日期：/edit 1 明天 或 /edit 1 这个星期五',
          '• 改日期+时间：/edit 1 明天 15:00',
          '• 改内容：/edit 1 去银行办卡',
          '• 全部一起改：/edit 1 明天晚上7点吃火锅',
          '• 改为全天：/edit 1 全天',
          '',
          '📋 当前可修改的待办编号：',
          ...previewLinesPlain,
        ].join('\n');

        const htmlText = [
          '<b>✏️ 修改提醒用法：</b><code>/edit &lt;编号&gt; &lt;新时间 / 新日期 / 新内容&gt;</code>',
          '',
          '<b>修改示例（支持只改某一项或同时修改）：</b>',
          '• 只改时间：<code>/edit 1 14:30</code> 或 <code>/edit 1 下午3点</code>',
          '• 只改日期：<code>/edit 1 明天</code> 或 <code>/edit 1 这个星期五</code>',
          '• 改日期+时间：<code>/edit 1 明天 15:00</code>',
          '• 只改内容：<code>/edit 1 去银行办卡</code>',
          '• 全部一起改：<code>/edit 1 明天晚上7点吃火锅</code>',
          '• 改为全天：<code>/edit 1 全天</code>',
          '',
          '<b>📋 当前可修改的待办编号：</b>',
          ...previewLinesHtml,
        ].join('\n');

        return { plainText, htmlText, citations: [] };
      }

      const numPrefixMatch = rawArg.match(/^#?(\d+)(?:[:：，,\s]+(.*))?$/s);
      if (numPrefixMatch) {
        targetToken = numPrefixMatch[1].trim();
        editInstruction = (numPrefixMatch[2] || '').trim();
      } else {
        // Check if rawArg starts with an existing pending reminder title, or split on first whitespace
        const matchedTitleRem = [...pendingList]
          .sort((a, b) => b.title.length - a.title.length)
          .find((r) => rawArg.toLowerCase().startsWith(r.title.toLowerCase()));

        if (matchedTitleRem) {
          targetToken = matchedTitleRem.id;
          editInstruction = rawArg
            .slice(matchedTitleRem.title.length)
            .replace(/^[:：，,\s]+/, '')
            .trim();
        } else {
          const firstSpaceMatch = rawArg.match(/^(\S+)(?:\s+(.*))?$/s);
          targetToken = firstSpaceMatch ? firstSpaceMatch[1].trim() : rawArg;
          editInstruction = firstSpaceMatch ? (firstSpaceMatch[2] || '').trim() : '';
        }
      }
    } else if (spokenEditMatch) {
      targetToken = (spokenEditMatch[1] || spokenEditMatch[3] || '').trim();
      editInstruction = (spokenEditMatch[2] || spokenEditMatch[4] || '').trim();
    }

    const found = findPendingReminderByIndexOrQuery(resolvedUserId, targetToken);
    if (!found) {
      const msg = `未找到编号或名称为 "${targetToken}" 的待办任务。可输入 1 (今天)、2 (明天)、3 (后天)、0 (7天) 或 /tasks 查看待办编号。`;
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const { reminder: existingRem, index: taskNum } = found;
    if (!editInstruction) {
      const wk = getWeekdayLabelForDateStr(existingRem.dueDate);
      const t = existingRem.dueTime ? existingRem.dueTime : '全天';
      const plainText = [
        `📝 待修改任务 #${taskNum}: ${existingRem.title}`,
        `• 当前安排：${existingRem.dueDate} (${wk}) ${t}`,
        '',
        `请在编号后输入你要修改的新时间、新日期或新内容，例如：`,
        `• /edit ${taskNum} 15:00`,
        `• /edit ${taskNum} 明天 14:30`,
        `• /edit ${taskNum} 明天下午3点${existingRem.title}`,
      ].join('\n');
      const htmlText = [
        `<b>📝 待修改任务 #${taskNum}：</b><b>${escapeHtml(existingRem.title)}</b>`,
        `• 当前安排：<code>${existingRem.dueDate} (${escapeHtml(wk)}) ${escapeHtml(t)}</code>`,
        '',
        '请在编号后附上新时间、新日期或新内容，例如：',
        `• <code>/edit ${taskNum} 15:00</code>`,
        `• <code>/edit ${taskNum} 明天 14:30</code>`,
        `• <code>/edit ${taskNum} 明天下午3点${escapeHtml(existingRem.title)}</code>`,
      ].join('\n');
      return { plainText, htmlText, citations: [] };
    }

    const parsedEdit = await parseReminderEditFromText(
      {
        title: existingRem.title,
        dueDate: existingRem.dueDate,
        dueTime: existingRem.dueTime,
        recurrence: existingRem.recurrence,
      },
      editInstruction
    );

    const updatedRem = updateReminder(resolvedUserId, existingRem.id, {
      title: parsedEdit.title,
      dueDate: parsedEdit.dueDate,
      dueTime: parsedEdit.dueTime,
      recurrence: parsedEdit.recurrence,
    });

    if (!updatedRem) {
      const msg = '修改提醒失败，该任务可能已被删除。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const oldWk = getWeekdayLabelForDateStr(existingRem.dueDate);
    const oldTimeStr = existingRem.dueTime ? existingRem.dueTime : '全天';
    const oldMeta = formatReminderMetaSuffix(existingRem);

    const newWk = getWeekdayLabelForDateStr(updatedRem.dueDate);
    const newTimeStr = updatedRem.dueTime
      ? `⏰ ${updatedRem.dueTime} (提前5分钟于 ${subtractFiveMinutes(updatedRem.dueTime)} 提醒)`
      : '全天';
    const newMeta = formatReminderMetaSuffix(updatedRem);

    const plainText = [
      `✏️ 已修改提醒 (#${taskNum}):`,
      `• 修改前：${existingRem.title} — ${existingRem.dueDate} (${oldWk}) ${oldTimeStr}${oldMeta.plain}`,
      `• 修改后：${updatedRem.title} — ${updatedRem.dueDate} (${newWk}) ${newTimeStr}${newMeta.plain}`,
    ].join('\n');

    const htmlText = [
      `<b>✏️ 已修改提醒 (#${taskNum})</b>`,
      `• 修改前：<s>${escapeHtml(existingRem.title)} — ${existingRem.dueDate} (${escapeHtml(oldWk)}) ${escapeHtml(oldTimeStr)}</s>${oldMeta.html}`,
      `• 修改后：<b>${escapeHtml(updatedRem.title)}</b> — <code>${updatedRem.dueDate} (${escapeHtml(newWk)}) ${escapeHtml(newTimeStr)}</code>${newMeta.html}`,
    ].join('\n');

    recordTelegramActivity({
      userId: resolvedUserId,
      chatId: isSimulated ? 'sandbox' : chatId,
      question: `[✏️ Edit #${taskNum}] ${trimmed}`,
      answerPreview: `${updatedRem.title} -> ${updatedRem.dueDate} ${updatedRem.dueTime || '全天'}`,
      citationCount: 1,
      isSimulated,
    });

    return { plainText, htmlText, citations: [] };
  }

  // --- /delete or /del <number or keyword> or natural spoken deletion ("删除 1", "删除 吃饭", "取消 吃饭的提醒") ---
  const spokenDeleteMatch = strippedPunct.match(
    /^(?:\/(delete|del|rm)\b\s*(.*)|(?:帮我|请)?(?:删除|删掉|移除|取消)(?:提醒|待办|任务)?\s*(.+?)(?:的?(?:提醒|待办|任务))?)$/i
  );
  if (spokenDeleteMatch) {
    const isExplicitDelCmd = /^\/(delete|del|rm)\b/i.test(strippedPunct);
    const arg = (spokenDeleteMatch[2] ?? spokenDeleteMatch[3] ?? '').trim();
    if (!arg && isExplicitDelCmd) {
      const msg = '用法: /delete <任务编号或名称>（例如 /delete 1 或 /delete 吃饭）';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    if (arg) {
      const deleted = deleteReminderByIndexOrQuery(resolvedUserId, arg);
      if (deleted) {
        const plainText = `🗑️ 已删除待办任务: "${deleted.title}" (${deleted.dueDate}${deleted.dueTime ? ' ' + deleted.dueTime : ''})`;
        const htmlText = `🗑️ <b>已删除待办任务：</b><s>${escapeHtml(deleted.title)}</s> <code>(${deleted.dueDate}${deleted.dueTime ? ' ' + deleted.dueTime : ''})</code>`;
        return { plainText, htmlText, citations: [] };
      } else if (isExplicitDelCmd) {
        const msg = `未找到匹配的待办任务 "${arg}"。可输入 1 (今天)、2 (明天)、3 (后天) 或 0 (7天) 查看编号。`;
        return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
      }
    }
  }

  // --- /done <number or keyword> or natural spoken completion ("做完了", "已经完成了", "吃饭完成了") ---
  const spokenDoneMatch = strippedPunct.match(
    /^(?:\/done\b\s*(.*)|(?:我已经|已经|刚|刚刚)?(?:做完了|完成了|搞定了|弄好了|处理好了|吃完了)\s*(.*)|(.+?)\s*(?:已经)?(?:做完了|完成了|搞定了|弄好了))$/i
  );
  if (spokenDoneMatch) {
    const isExplicitCmd = /^\/done\b/i.test(strippedPunct);
    const arg = (spokenDoneMatch[1] ?? spokenDoneMatch[2] ?? spokenDoneMatch[3] ?? '').trim();
    const completed = completeReminderByIndexOrQuery(resolvedUserId, arg);
    if (!completed) {
      if (isExplicitCmd) {
        const msg = arg
          ? `未找到匹配的待办任务 "${arg}"。可输入 1 (今天)、2 (明天)、3 (后天) 或 0 (7天) 查看待办编号。`
          : '当前没有未完成的待办任务，或用法: /done <任务编号或名称>。';
        return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
      }
      // If spoken phrase like "xxx完成了" didn't match any task, let it continue below
    } else {
      const myt = getMalaysiaDateTime();
      const remaining = getPendingRemindersDueOnOrBefore(resolvedUserId, myt.dateStr);
      const nextRecPlain = completed.nextRecurringReminder
        ? `🔁 周期任务自动续期：已自动为您预约下一周期提醒 ${completed.nextRecurringReminder.dueDate} (${getWeekdayLabelForDateStr(
            completed.nextRecurringReminder.dueDate
          )})${completed.nextRecurringReminder.dueTime ? ' ' + completed.nextRecurringReminder.dueTime : ''}`
        : null;
      const nextRecHtml = completed.nextRecurringReminder
        ? `🔁 <b>周期任务自动续期：</b>已自动生成下一周期提醒 <code>${completed.nextRecurringReminder.dueDate} (${escapeHtml(
            getWeekdayLabelForDateStr(completed.nextRecurringReminder.dueDate)
          )})${completed.nextRecurringReminder.dueTime ? ' ' + completed.nextRecurringReminder.dueTime : ''}</code>`
        : null;

      const plainText = [
        `✅ 已完成任务: "${completed.title}" (${completed.dueDate}${completed.dueTime ? ' ' + completed.dueTime : ''})`,
        nextRecPlain,
        remaining.length > 0
          ? `今日及逾期还剩 ${remaining.length} 项未完成任务。`
          : '🎉 今日及逾期待办已全部完成！',
      ]
        .filter(Boolean)
        .join('\n');
      const htmlText = [
        `✅ <b>已完成任务：</b><s>${escapeHtml(completed.title)}</s> <code>(${completed.dueDate}${completed.dueTime ? ' ' + completed.dueTime : ''})</code>`,
        nextRecHtml,
        remaining.length > 0
          ? `今日及逾期还剩 <b>${remaining.length}</b> 项未完成任务。`
          : '🎉 <b>今日及逾期待办已全部完成！</b>',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        plainText,
        htmlText,
        citations: [],
      };
    }
  }

  // --- Explicit /snooze command ---
  if (/^\/snooze\b/i.test(trimmed)) {
    return handleSnoozeInTelegram({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      isSimulated,
    });
  }

  // --- Explicit /remind command ---
  if (/^\/(remind|reminder)\b/i.test(trimmed)) {
    const body = trimmed.replace(/^\/(remind|reminder)\b/i, '').trim();
    if (!body) {
      const usage = [
        '用法: /remind <提醒内容与时间>',
        '也可以直接在聊天输入，无需加指令：',
        '• 提醒我1230吃饭',
        '• 每天早上9点提醒我吃药 / 每个星期三下午3点开周会 (周期重复)',
        '• 我还在忙，要多5分钟再提醒一次 (Snooze)',
        '• 把今日待办改成早上8点半和12点半提醒',
        '• 今晚10点提醒我明日待办',
      ].join('\n');
      return { plainText: usage, htmlText: escapeHtml(usage), citations: [] };
    }
    const reminderRes = await handleReminderCreationInTelegram({
      userId: resolvedUserId,
      chatId,
      rawText: body,
      forceReminder: true,
      isSimulated,
    });
    if (reminderRes) return reminderRes;
  }

  // If this message was sent to the dedicated Reminder Bot (#2), keep it focused on Reminders!
  if (botRole === 'reminder') {
    if (looksLikeSnoozeIntent(trimmed)) {
      return handleSnoozeInTelegram({
        userId: resolvedUserId,
        chatId,
        rawText: trimmed,
        isSimulated,
      });
    }
    if (looksLikeScheduleConfigIntent(trimmed)) {
      const configRes = await handleScheduleConfigInTelegram({
        userId: resolvedUserId,
        chatId,
        rawText: trimmed,
        forceConfig: false,
        isSimulated,
      });
      if (configRes) return configRes;
    }
    const reminderRes = await handleReminderCreationInTelegram({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      forceReminder: true,
      isSimulated,
    });
    if (reminderRes) return reminderRes;

    const fallbackMsg = [
      '⏰ 这里是你的专属日程提醒 Bot (Reminder Bot)：',
      '• 添加提醒：直接说“提醒我1230吃饭”或“每天早上9点吃药”',
      '• 延后提醒 (Snooze)：直接说“我还在忙，要多5分钟再提醒一次”',
      '• 停止5分钟追呼：直接说“收到”或“做完了”',
      '• 修改每日提醒时间：直接说“今晚10点提醒我明日代办”',
      '• 查看当前待办清单：发送 /tasks · 周报总结：发送 /weekly',
      '（若要查询知识库、收藏网页链接或保存笔记，请发给你的 Knowledge Base Bot）',
    ].join('\n');
    return {
      plainText: fallbackMsg,
      htmlText: escapeHtml(fallbackMsg),
      citations: [],
    };
  }

  // --- /collections and /collection <Name> ---
  if (
    trimmed.toLowerCase() === '/collections' ||
    trimmed.toLowerCase().startsWith('/collection')
  ) {
    const arg = trimmed.replace(/^\/collections?\b/i, '').trim();
    if (!arg) {
      const cols = getUserCollectionsSummary(resolvedUserId);
      const listPlain = cols.map((c) => `• ${c.collection} (${c.count} notes)`).join('\n');
      const plainText = `Your Collections:\n${listPlain}\n\nTo add a collection: /collection <New Name>`;
      const htmlText = `<b>Your Collections</b>\n${cols
        .map((c) => `• <b>${escapeHtml(c.collection)}</b> (${c.count} notes)`)
        .join('\n')}\n\nCreate new: <code>/collection &lt;Name&gt;</code>`;
      return { plainText, htmlText, citations: [] };
    }

    const createdName = createCollectionFromTelegram(resolvedUserId, arg);
    const plainText = `Created collection "${createdName}".\nYou can now add notes to it with:\n/note [${createdName}] Your note text #tag`;
    const htmlText = `<b>Collection Created:</b> <code>${escapeHtml(
      createdName
    )}</code>\nAdd notes to it anytime using:\n<code>/note [${escapeHtml(
      createdName
    )}] Your note text #tag</code>`;
    return { plainText, htmlText, citations: [] };
  }

  // --- /tags and /tag [#tag1 #tag2] ---
  if (trimmed.toLowerCase() === '/tags' || trimmed.toLowerCase().startsWith('/tag')) {
    const arg = trimmed.replace(/^\/tags?\b/i, '').trim();
    if (!arg) {
      const tags = getUserTagsSummary(resolvedUserId);
      const plainText =
        tags.length > 0
          ? `Your Tags:\n${tags.map((t) => `• #${t.tag} (${t.count})`).join('\n')}\n\nTo tag your latest note: /tag #newtag`
          : 'No tags created yet. Add tags when saving a note (/note ... #tag) or run /tag #newtag to tag your most recent note.';
      const htmlText =
        tags.length > 0
          ? `<b>Your Tags</b>\n${tags
              .map((t) => `• <code>#${escapeHtml(t.tag)}</code> (${t.count})`)
              .join('\n')}\n\nAdd to latest note: <code>/tag #newtag</code>`
          : 'No tags yet. Use <code>#tag</code> inside <code>/note</code> or run <code>/tag #newtag</code>.';
      return { plainText, htmlText, citations: [] };
    }

    const extractedTags: string[] = [];
    const tagRegex = /#?([a-zA-Z0-9_\-]{1,40})/g;
    const parts = arg.split(/\s+/);
    let targetQuery = '';

    const hashTokens = parts.filter((p) => p.startsWith('#'));
    if (hashTokens.length > 0) {
      for (const h of hashTokens) {
        const clean = h.replace(/^#+/, '').slice(0, 40);
        if (clean) extractedTags.push(clean);
      }
      targetQuery = parts
        .filter((p) => !p.startsWith('#'))
        .join(' ')
        .trim();
    } else {
      let m: RegExpExecArray | null;
      while ((m = tagRegex.exec(arg)) !== null) {
        extractedTags.push(m[1]);
      }
    }

    const updated = await addTagsToNoteFromTelegram({
      userId: resolvedUserId,
      targetTitleQuery: targetQuery || undefined,
      tagsToAdd: extractedTags,
    });

    if (!updated) {
      const msg = targetQuery
        ? `Could not find a note matching "${targetQuery}". Try /tag #yourtag to tag your most recent note.`
        : 'No notes found to tag yet. Create a note first with /note!';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const tagList = updated.tags.map((t) => `#${t}`).join(' ');
    const plainText = `Updated tags on "${updated.title}":\n${tagList}`;
    const htmlText = `<b>Tags Updated</b> on <i>${escapeHtml(
      updated.title
    )}</i>:\n<code>${escapeHtml(tagList)}</code>`;
    return { plainText, htmlText, citations: [] };
  }

  // --- /clip <url> or automatic Web URL Clipping (sending https://... or "收藏链接 https://...") ---
  const urlClipMatch = trimmed.match(
    /^(?:\/(clip|url|bookmark)\b\s*|(?:帮我)?(?:收藏(?:链接|网页|文章)?|保存(?:链接|网页|文章)|clip)\s*)?(https?:\/\/\S+)(.*)$/i
  );
  const isExplicitClipCmd = /^\/(clip|url|bookmark)\b/i.test(trimmed);
  const isStandaloneOrPrefixedUrl =
    urlClipMatch &&
    (isExplicitClipCmd ||
      /^(?:https?:\/\/\S+)(?:\s+(?:\[[^\]]+\]|\+\S+|#\S+))*$/i.test(trimmed) ||
      /^(?:帮我)?(?:收藏(?:链接|网页|文章)?|保存(?:链接|网页|文章)|clip)\s+https?:\/\/\S+/i.test(trimmed));

  if (isExplicitClipCmd && !urlClipMatch) {
    const usage =
      '用法: /clip https://example.com [Reading Notes] #web\n也可以直接把 https://... 网页链接发给 Knowledge Base Bot，系统会自动抓取并总结存入知识库！';
    return { plainText: usage, htmlText: escapeHtml(usage), citations: [] };
  }

  if (isStandaloneOrPrefixedUrl && urlClipMatch) {
    const targetUrl = urlClipMatch[2].trim();
    const trailingMeta = (urlClipMatch[3] || '').trim();
    const parsedMeta = parseTelegramNoteInput(trailingMeta, 'Web Clip');
    const targetCollection =
      parsedMeta.collection && parsedMeta.collection !== 'General'
        ? parsedMeta.collection
        : 'Reading Notes';
    const targetTags =
      parsedMeta.tags.length > 0 ? Array.from(new Set([...parsedMeta.tags, 'web-clip'])) : ['web-clip'];

    try {
      const clipped = await fetchAndSummarizeWebUrl(targetUrl);
      const created = await createNoteFromTelegram({
        userId: resolvedUserId,
        title: clipped.title,
        content: clipped.markdownContent,
        collection: targetCollection,
        tags: targetTags,
        attachments: [],
      });

      recordTelegramActivity({
        userId: resolvedUserId,
        chatId: isSimulated ? 'sandbox' : chatId,
        question: `[🔗 URL Clip] ${clipped.url}`,
        answerPreview: `Saved "${created.title}" to ${created.collection} (${created.chunkCount} passages)`,
        citationCount: 1,
        isSimulated,
      });

      const tagStr = created.tags.map((t) => `#${t}`).join(' ');
      const plainText = [
        `🔗 已收藏并总结网页至知识库！`,
        `• 标题：${created.title}`,
        `• 链接：${clipped.url}`,
        `• 分类：${created.collection}`,
        `• 标签：${tagStr}`,
        `• 已建立索引段落：${created.chunkCount} (现在可以直接针对该网页提问)`,
      ].join('\n');

      const htmlText = [
        `<b>🔗 已收藏并总结网页至知识库！</b>`,
        `• 标题：<b>${escapeHtml(created.title)}</b>`,
        `• 链接：<code>${escapeHtml(clipped.url)}</code>`,
        `• 分类：<b>${escapeHtml(created.collection)}</b>`,
        `• 标签：<code>${escapeHtml(tagStr)}</code>`,
        `• 已建立索引段落：<b>${created.chunkCount}</b> <i>(现在可直接针对该文章内容提问)</i>`,
      ].join('\n');

      return { plainText, htmlText, citations: [] };
    } catch (clipErr) {
      const msg =
        clipErr instanceof Error
          ? `🔗 网页抓取失败：${clipErr.message}`
          : '🔗 网页抓取失败，请检查链接是否可公开访问。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
  }

  // --- /note, /save, or natural spoken note ("记笔记...", "保存笔记...", "添加笔记...") ---
  const spokenNoteMatch = trimmed.match(
    /^(?:\/(note|save)\b|(?:帮我)?(?:记笔记|记录笔记|保存笔记|添加笔记|新增笔记|save\s+note|add\s+note|take\s+a\s+note))[:：，,\s]*(.*)$/is
  );
  if (spokenNoteMatch) {
    const rawBody = (spokenNoteMatch[2] || '').trim();
    if (!rawBody) {
      const usage = [
        'Usage: /note [Collection] Title | Note content #tag1 #tag2',
        '（或直接发语音说：“记笔记 Work 明天开会讨论Q4预算”）',
        '',
        'Examples:',
        '• /note [Research] Gemini 3.1 Flash Lite supports fast multimodal OCR #ai #models',
        '• /note +Work Q3 Roadmap Review | Finalize API benchmarks by Friday #roadmap',
      ].join('\n');
      return { plainText: usage, htmlText: escapeHtml(usage), citations: [] };
    }

    const parsed = parseTelegramNoteInput(rawBody);
    const created = await createNoteFromTelegram({
      userId: resolvedUserId,
      title: parsed.title,
      content: parsed.content,
      collection: parsed.collection,
      tags: parsed.tags,
      attachments: [],
    });

    recordTelegramActivity({
      userId: resolvedUserId,
      chatId: isSimulated ? 'sandbox' : chatId,
      question: `[/note] ${created.title}`,
      answerPreview: `Saved to ${created.collection} (${created.chunkCount} passages)`,
      citationCount: 0,
      isSimulated,
    });

    const tagDisplay =
      created.tags.length > 0 ? created.tags.map((t) => `#${t}`).join(' ') : 'none';
    const plainText = [
      `Note Saved & Indexed!`,
      `• Title: ${created.title}`,
      `• Collection: ${created.collection}`,
      `• Tags: ${tagDisplay}`,
      `• Searchable passages: ${created.chunkCount}`,
    ].join('\n');

    const htmlText = [
      '<b>Note Saved &amp; Indexed</b>',
      `• Title: <b>${escapeHtml(created.title)}</b>`,
      `• Collection: <b>${escapeHtml(created.collection)}</b>`,
      `• Tags: <code>${escapeHtml(tagDisplay)}</code>`,
      `• Searchable passages: <b>${created.chunkCount}</b>`,
    ].join('\n');

    return { plainText, htmlText, citations: [] };
  }

  // --- Natural-language Intent 1: Snooze ("我还在忙，要多5分钟再提醒一次") ---
  if (!trimmed.toLowerCase().startsWith('/ask') && looksLikeSnoozeIntent(trimmed)) {
    return handleSnoozeInTelegram({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      isSimulated,
    });
  }

  // --- Natural-language Intent 2: Schedule Config ("把今日代办改成9点和13点提醒", "今晚10点提醒明天要做什么") ---
  if (!trimmed.toLowerCase().startsWith('/ask') && looksLikeScheduleConfigIntent(trimmed)) {
    const configRes = await handleScheduleConfigInTelegram({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      forceConfig: false,
      isSimulated,
    });
    if (configRes) return configRes;
  }

  // --- Natural-language Intent 3: Reminder Creation ("提醒我星期三做A", "1230吃饭") ---
  if (!trimmed.toLowerCase().startsWith('/ask') && looksLikeReminderIntent(trimmed)) {
    const reminderRes = await handleReminderCreationInTelegram({
      userId: resolvedUserId,
      chatId,
      rawText: trimmed,
      forceReminder: false,
      isSimulated,
    });
    if (reminderRes) {
      return reminderRes;
    }
  }

  // --- Natural-language Q&A (/ask or direct message) ---
  const question = trimmed.toLowerCase().startsWith('/ask')
    ? trimmed.slice('/ask'.length).trim()
    : trimmed;

  if (!question) {
    const msg = 'Please include a question after /ask, or simply send your question directly.';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  const stats = getUserIndexStats(resolvedUserId);
  if (stats.noteCount === 0) {
    const msg =
      'Your KnowledgeBot index is currently empty. Send /note <text>, upload a document, or say "提醒我星期三做A" to add a reminder!';
    return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
  }

  const sources = await retrieveRelevantChunks(resolvedUserId, question, 'all', 5);
  const { answer, usedCitationIndices } = await generateGroundedAnswer({
    question,
    sources,
    strictGrounding: true,
    channel: 'telegram',
  });

  const citedSources =
    usedCitationIndices.length > 0
      ? sources.filter((s) => usedCitationIndices.includes(s.index))
      : sources.slice(0, 3);

  const sourcesPlain =
    citedSources.length > 0
      ? `\n\nSources:\n${citedSources
          .map((s) => {
            const files =
              s.attachments && s.attachments.length > 0
                ? ` [File: ${s.attachments.map((a) => a.fileName).join(', ')}]`
                : '';
            return `[${s.index}] ${s.noteTitle} (${s.collection})${files}`;
          })
          .join('\n')}`
      : '';

  const sourcesHtml =
    citedSources.length > 0
      ? `\n\n<b>Sources</b>\n${citedSources
          .map((s) => {
            const files =
              s.attachments && s.attachments.length > 0
                ? ` · <code>${escapeHtml(s.attachments.map((a) => a.fileName).join(', '))}</code>`
                : '';
            return `[${s.index}] <i>${escapeHtml(s.noteTitle)}</i> (${escapeHtml(
              s.collection
            )})${files}`;
          })
          .join('\n')}`
      : '';

  recordTelegramActivity({
    userId: resolvedUserId,
    chatId: isSimulated ? 'sandbox' : chatId,
    question,
    answerPreview: answer,
    citationCount: citedSources.length,
    isSimulated,
  });

  return {
    plainText: `${answer}${sourcesPlain}`,
    htmlText: `${escapeHtml(answer)}${sourcesHtml}`,
    citations: citedSources,
  };
}

// ============================================================================
// Dedicated Work Project To-Do Bot (#3) Command & Natural Language Engine
// ============================================================================

async function processProjectBotMessage(params: {
  userId: string;
  chatId: string;
  rawText: string;
  strippedPunct: string;
  isSimulated: boolean;
}): Promise<TelegramCommandResponse> {
  const { userId, chatId, rawText, strippedPunct, isSimulated } = params;
  const trimmed = rawText.trim();

  // 1. /0 or 0 -> View ALL projects (strictly ONE Telegram message per project)
  if (/^(?:\/0|0|\/p0|\/all|全部项目|所有项目)$/i.test(strippedPunct)) {
    const multi = formatAllProjectsSeparateMessages(userId, false);
    return {
      plainText: multi.plainText,
      htmlText: multi.htmlText,
      citations: [],
      extraMessages: multi.extraMessages,
    };
  }

  // 2. /<N> or <N> or /p<N> (e.g. /1, 1, /2, 2, /p1) -> View Project #N pending To-Dos
  const projIdQueryMatch = strippedPunct.match(/^(?:\/?p?(\d+))$/i);
  if (projIdQueryMatch) {
    const pNum = Number.parseInt(projIdQueryMatch[1], 10);
    if (pNum >= 1) {
      const proj = getProjectByNumber(userId, pNum);
      if (!proj) {
        const allProjects = getUserProjects(userId);
        if (allProjects.length === 0) {
          const msg = `尚未创建任何工作项目 (Project #${pNum} 不存在)。\n你可以直接发送如：“b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。”系统会自动创建 Project #1！`;
          return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
        }
        const avail = allProjects
          .map((p) => `/${p.projectNumber} (${p.name}: ${p.pendingCount}项待办)`)
          .join(' · ');
        const msg = `未找到 ID 为 #${pNum} 的项目。\n当前可用项目：${avail}\n（或发送 /0 查看全部项目）`;
        return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
      }

      const formatted = formatSingleProjectTasksMessage(userId, proj);
      return {
        plainText: formatted.plainText,
        htmlText: formatted.htmlText,
        citations: [],
      };
    }
  }

  // 3. /projects or /list -> Show all projects and their IDs + counts
  if (/^(?:\/(projects|list)|项目列表|查看项目)$/i.test(strippedPunct)) {
    const projects = getUserProjects(userId);
    if (projects.length === 0) {
      const msg = [
        '🗂️ 当前还没有创建任何工作项目。',
        '直接说话即可自动创建项目并添加 To-Do，例如：',
        '• b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。',
        '• 或手动新建：/newproject b2c',
      ].join('\n');
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const plainLines: string[] = [
      `🗂️ 工作项目列表 (共 ${projects.length} 个项目):`,
      ...projects.map(
        (p) =>
          `• #${p.projectNumber} ${p.name} — 待办 ${p.pendingCount} 项 (已完成 ${p.completedCount} 项) [发 /${p.projectNumber} 查看]`
      ),
      '',
      '快捷指令：发送 /1 查看项目 #1 · 发送 /0 查看全部项目 (一项目一消息) · /newproject <名称> 新建项目',
    ];
    const htmlLines: string[] = [
      `<b>🗂️ 工作项目列表 (共 ${projects.length} 个项目)</b>`,
      ...projects.map(
        (p) =>
          `• <b>#${p.projectNumber} ${escapeHtml(p.name)}</b> — 待办 <b>${p.pendingCount}</b> 项 <i>(已完成 ${p.completedCount} 项)</i> · 发 <code>/${p.projectNumber}</code> 查看`
      ),
      '',
      '快捷指令：发 <code>/1</code> 查看项目 #1 · 发 <code>/0</code> 查看全部项目 (一项目一消息) · <code>/newproject &lt;名称&gt;</code> 新建项目',
    ];
    return {
      plainText: plainLines.join('\n'),
      htmlText: htmlLines.join('\n'),
      citations: [],
    };
  }

  // 4. /newproject <name> or 新建项目 <name>
  const newProjMatch = trimmed.match(
    /^(?:\/newproject\b|(?:帮我)?(?:新建项目|创建项目|添加项目))[:：，,\s]*(.*)$/i
  );
  if (newProjMatch) {
    const rawName = (newProjMatch[1] || '').trim();
    if (!rawName) {
      const msg = '用法: /newproject <项目名称>（例如：/newproject b2c）';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    const { project, createdNew } = findOrCreateProjectByName(userId, rawName);
    const plainText = createdNew
      ? `✅ 已创建工作项目 #${project.projectNumber} "${project.name}"！\n现在可以直接说：“${project.name} 查看问题，明天12点” 或发送 /${project.projectNumber} 查看该项目待办。`
      : `ℹ️ 项目 "${project.name}" 已存在，编号为 #${project.projectNumber}（当前有 ${project.pendingCount} 项待办）。发送 /${project.projectNumber} 查看。`;
    const htmlText = createdNew
      ? `✅ <b>已创建工作项目 #${project.projectNumber} "${escapeHtml(project.name)}"！</b>\n现在可以直接说 <code>${escapeHtml(project.name)} 查看问题，明天12点</code> 或发送 <code>/${project.projectNumber}</code> 查看该项目待办。`
      : `ℹ️ 项目 <b>"${escapeHtml(project.name)}"</b> 已存在，编号为 <b>#${project.projectNumber}</b>（当前有 ${project.pendingCount} 项待办）。发送 <code>/${project.projectNumber}</code> 查看。`;
    return { plainText, htmlText, citations: [] };
  }

  // 5. Complete a Project Task: /done 1-1, /p1_done 1, /done 1 1, 完成 1-1
  const pDoneSlashMatch = strippedPunct.match(/^\/p(\d+)_done(?:[\s_]+(\d+))?$/i);
  const stdDoneMatch = !pDoneSlashMatch
    ? strippedPunct.match(
        /^(?:\/done\b\s*(.*)|(?:帮我|请)?(?:完成|做完|搞定)(?:项目待办|待办|任务)?\s*(#?p?\d+\s*[-_.\s]\s*\d+))$/i
      )
    : null;

  if (pDoneSlashMatch || stdDoneMatch) {
    const refCode = pDoneSlashMatch
      ? `${pDoneSlashMatch[1]}-${pDoneSlashMatch[2] || '1'}`
      : (stdDoneMatch?.[1] || stdDoneMatch?.[2] || '').trim();

    if (!refCode) {
      const msg = '用法: /done <项目ID-待办序号>（例如：/done 1-1 或 /p1_done 1）';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const res = completeProjectTaskByCode(userId, refCode);
    if (!res) {
      const msg = `未找到编号为 "${refCode}" 的未完成项目待办。可发送 /0 或 /1 查看当前项目的待办编号（如 #1-1）。`;
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const { task, oldDisplayCode } = res;
    const remaining = getUserProjectTasks(userId, task.projectId).filter(
      (t) => t.status === 'pending'
    );
    const remLinePlain =
      remaining.length > 0
        ? `Project #${task.projectNumber} (${task.projectName}) 还剩 ${remaining.length} 项未完成待办（发送 /${task.projectNumber} 查看最新编号）。`
        : `🎉 Project #${task.projectNumber} (${task.projectName}) 的待办已全部完成！`;
    const remLineHtml =
      remaining.length > 0
        ? `Project <b>#${task.projectNumber} (${escapeHtml(task.projectName)})</b> 还剩 <b>${remaining.length}</b> 项未完成待办（发送 <code>/${task.projectNumber}</code> 查看）。`
        : `🎉 Project <b>#${task.projectNumber} (${escapeHtml(task.projectName)})</b> 的待办已全部完成！`;

    recordTelegramActivity({
      userId,
      chatId: isSimulated ? 'sandbox' : chatId,
      question: `[✅ 完成项目待办 ${oldDisplayCode}] ${task.projectName}: ${task.title}`,
      answerPreview: `Completed ${oldDisplayCode}`,
      citationCount: 1,
      isSimulated,
    });

    return {
      plainText: `✅ 已完成项目待办 ${oldDisplayCode} [${task.projectName}]: "${task.title}"\n${remLinePlain}`,
      htmlText: `✅ <b>已完成项目待办 ${escapeHtml(oldDisplayCode)}</b> <code>[${escapeHtml(task.projectName)}]</code>：<s>${escapeHtml(task.title)}</s>\n${remLineHtml}`,
      citations: [],
    };
  }

  // 6. Delete a Project Task: /delete 1-1, /del 1-1, /p1_delete 1, /p1_del 1, 删除 1-1
  const pDelSlashMatch = strippedPunct.match(/^\/p(\d+)_(?:delete|del|rm)(?:[\s_]+(\d+))?$/i);
  const stdDelMatch = !pDelSlashMatch
    ? strippedPunct.match(
        /^(?:\/(delete|del|rm)\b\s*(.*)|(?:帮我|请)?(?:删除|删掉|移除|取消)(?:项目待办|待办|任务)?\s*(#?p?\d+\s*[-_.\s]\s*\d+))$/i
      )
    : null;

  if (pDelSlashMatch || stdDelMatch) {
    const refCode = pDelSlashMatch
      ? `${pDelSlashMatch[1]}-${pDelSlashMatch[2] || '1'}`
      : (stdDelMatch?.[2] || stdDelMatch?.[3] || '').trim();

    if (!refCode) {
      const msg = '用法: /delete <项目ID-待办序号>（例如：/delete 1-1 或 /p1_delete 1）';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const deleted = deleteProjectTaskByCode(userId, refCode);
    if (!deleted) {
      const msg = `未找到编号为 "${refCode}" 的未完成项目待办。可发送 /0 或 /1 查看编号（如 #1-1）。`;
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    return {
      plainText: `🗑️ 已删除项目待办 ${deleted.displayCode} [${deleted.projectName}]: "${deleted.title}"`,
      htmlText: `🗑️ <b>已删除项目待办 ${escapeHtml(deleted.displayCode)}</b> <code>[${escapeHtml(deleted.projectName)}]</code>：<s>${escapeHtml(deleted.title)}</s>`,
      citations: [],
    };
  }

  // 7. Edit a Project Task: /edit 1-2 <新内容/新时间/无截止>, /p1_edit 2 <新内容>, 修改 1-2 <新内容>
  const pEditSlashMatch = trimmed.match(/^\/p(\d+)_edit(?:\s+(\d+)(?:\s+(.*))?)?$/is);
  const stdEditMatch = !pEditSlashMatch
    ? trimmed.match(
        /^(?:\/(edit|modify|update|change)\b\s*(#?p?\d+\s*[-_.]\s*\d+|\d+\s+\d+)(?:[:：，,\s]+(.*))?|(?:帮我|请)?(?:修改|编辑|更改)(?:项目待办|待办|任务)?\s*(#?p?\d+\s*[-_.]\s*\d+)\s*(?:为|成|到|去|:|：|\s)\s*(.+))$/is
      )
    : null;

  if (pEditSlashMatch || stdEditMatch || /^\/(edit|modify|update|change)\b/i.test(trimmed)) {
    let refCode = '';
    let editInstruction = '';

    if (pEditSlashMatch) {
      if (!pEditSlashMatch[2]) {
        const msg = `✏️ 请指定待办序号及修改内容，例如：/p${pEditSlashMatch[1]}_edit 1 明天14:00 或 /edit ${pEditSlashMatch[1]}-1 无截止`;
        return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
      }
      refCode = `${pEditSlashMatch[1]}-${pEditSlashMatch[2]}`;
      editInstruction = (pEditSlashMatch[3] || '').trim();
    } else if (stdEditMatch) {
      refCode = (stdEditMatch[2] || stdEditMatch[4] || '').trim();
      editInstruction = (stdEditMatch[3] || stdEditMatch[5] || '').trim();
    } else {
      const rawArg = trimmed.replace(/^\/(edit|modify|update|change)\b/i, '').trim();
      if (!rawArg) {
        const usage = [
          '✏️ 修改项目待办用法: /edit <项目ID-待办序号> <新时间 / 新内容 / 无截止>',
          '示例：',
          '• 修改截止时间：/edit 1-2 明天15:00 或 /edit 1-1 这个星期五12点',
          '• 修改待办内容：/edit 1-1 查看 themepark 支付接口问题',
          '• 取消截止时间（改为纯清单待办）：/edit 1-2 无截止',
        ].join('\n');
        return { plainText: usage, htmlText: escapeHtml(usage), citations: [] };
      }
      const firstTokenMatch = rawArg.match(/^(\S+)(?:\s+(.*))?$/s);
      refCode = firstTokenMatch ? firstTokenMatch[1] : rawArg;
      editInstruction = firstTokenMatch ? (firstTokenMatch[2] || '').trim() : '';
    }

    const existingTask = findPendingProjectTaskByCode(userId, refCode);
    if (!existingTask) {
      const msg = `未找到编号为 "${refCode}" 的待办项。请先发送 /0 或 /1 查看项目待办编号（格式如 #1-1、#1-2）。`;
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    if (!editInstruction) {
      const msg = `请在 ${existingTask.displayCode} 后输入要修改的新内容或新时间，例如：\n/edit ${existingTask.projectNumber}-${existingTask.taskIndex} 明天14:00\n/edit ${existingTask.projectNumber}-${existingTask.taskIndex} 无截止`;
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const projects = getUserProjects(userId);
    const parsedEdit = await parseProjectTaskEditFromText(
      {
        projectName: existingTask.projectName,
        title: existingTask.title,
        dueDate: existingTask.dueDate,
        dueTime: existingTask.dueTime,
      },
      editInstruction,
      projects.map((p) => p.name)
    );

    let targetProjectId = existingTask.projectId;
    if (
      parsedEdit.projectName &&
      parsedEdit.projectName.toLowerCase() !== existingTask.projectName.toLowerCase()
    ) {
      const { project } = findOrCreateProjectByName(userId, parsedEdit.projectName);
      targetProjectId = project.id;
    }

    const updated = updateProjectTask(userId, existingTask.id, {
      projectId: targetProjectId,
      title: parsedEdit.title,
      dueDate: parsedEdit.dueDate,
      dueTime: parsedEdit.dueTime,
    });

    if (!updated) {
      const msg = '修改项目待办失败，该任务可能已被删除。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    const formatDeadline = (d: string | null, t: string | null) => {
      if (!d) return '无截止 (清单待办)';
      const wk = getWeekdayLabelForDateStr(d);
      return `${d} (${wk})${t ? ` ⏰ ${t}` : ' 全天'}`;
    };

    const oldDl = formatDeadline(existingTask.dueDate, existingTask.dueTime);
    const newDl = formatDeadline(updated.dueDate, updated.dueTime);

    const plainText = [
      `✏️ 已修改项目待办 (${updated.displayCode} · #${updated.projectNumber} ${updated.projectName}):`,
      `• 修改前：[${existingTask.projectName}] ${existingTask.title} — ${oldDl}`,
      `• 修改后：[${updated.projectName}] ${updated.title} — ${newDl}`,
    ].join('\n');

    const htmlText = [
      `<b>✏️ 已修改项目待办 (${escapeHtml(updated.displayCode)} · #${updated.projectNumber} ${escapeHtml(updated.projectName)})</b>`,
      `• 修改前：<s>[${escapeHtml(existingTask.projectName)}] ${escapeHtml(existingTask.title)} — ${escapeHtml(oldDl)}</s>`,
      `• 修改后：<code>[${escapeHtml(updated.projectName)}]</code> <b>${escapeHtml(updated.title)}</b> — <code>${escapeHtml(newDl)}</code>`,
    ].join('\n');

    return { plainText, htmlText, citations: [] };
  }

  // 8. Natural language input -> Parse 1 or more Work Project To-Dos
  // e.g. "b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。"
  const existingProjects = getUserProjects(userId);
  const parsedTasks = await parseProjectTasksFromText(
    trimmed,
    existingProjects.map((p) => p.name)
  );

  if (parsedTasks.length === 0) {
    const fallback = [
      '🗂️ 未识别到具体的项目与待办内容。你可以这样对我说：',
      '• "b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。"',
      '• 发送 /1 查看 Project #1 的全部待办',
      '• 发送 /0 查看所有 Project 的待办（一个 Project 一条消息）',
      '• 发送 /projects 查看所有项目编号',
    ].join('\n');
    return { plainText: fallback, htmlText: escapeHtml(fallback), citations: [] };
  }

  const createdRecords: Array<{
    task: ProjectTaskRecord;
    project: WorkProjectRecord;
    createdNewProject: boolean;
  }> = [];

  const affectedProjectIds = new Set<string>();
  for (const item of parsedTasks) {
    const res = createProjectTask({
      userId,
      projectName: item.projectName,
      title: item.title,
      dueDate: item.dueDate,
      dueTime: item.dueTime,
      source: 'telegram',
    });
    createdRecords.push(res);
    affectedProjectIds.add(res.project.id);
  }

  // Re-fetch tasks for affected projects so displayCode (#1-1, #1-2) reflects final sorted order
  const latestAllTasks = getUserProjectTasks(userId);
  const latestTaskMap = new Map<string, ProjectTaskRecord>();
  for (const t of latestAllTasks) {
    latestTaskMap.set(t.id, t);
  }

  const newProjectsBannerPlain: string[] = [];
  const newProjectsBannerHtml: string[] = [];
  const seenNewProj = new Set<string>();
  for (const c of createdRecords) {
    if (c.createdNewProject && !seenNewProj.has(c.project.id)) {
      seenNewProj.add(c.project.id);
      newProjectsBannerPlain.push(
        `🆕 自动创建新项目: #${c.project.projectNumber} ${c.project.name} (发 /${c.project.projectNumber} 可随时查看)`
      );
      newProjectsBannerHtml.push(
        `🆕 <b>自动创建新项目：</b><code>#${c.project.projectNumber} ${escapeHtml(c.project.name)}</code> <i>(发 <code>/${c.project.projectNumber}</code> 可随时查看)</i>`
      );
    }
  }

  const plainLines: string[] = [
    ...newProjectsBannerPlain,
    `✅ 已添加 ${createdRecords.length} 项工作项目 To-Do:`,
  ];
  const htmlLines: string[] = [
    ...newProjectsBannerHtml,
    `<b>✅ 已添加 ${createdRecords.length} 项工作项目 To-Do</b>`,
  ];

  for (const c of createdRecords) {
    const fresh = latestTaskMap.get(c.task.id) || c.task;
    let dlPlain = '清单待办 (无截止时间)';
    let dlHtml = '<i>清单待办 (无截止)</i>';
    if (fresh.dueDate) {
      const wk = getWeekdayLabelForDateStr(fresh.dueDate);
      const timeStr = fresh.dueTime
        ? ` ⏰ ${fresh.dueTime} (提前5分钟于 ${subtractFiveMinutes(fresh.dueTime)} 提醒)`
        : ' 全天';
      dlPlain = `${fresh.dueDate} (${wk})${timeStr}`;
      dlHtml = `<code>${fresh.dueDate} (${escapeHtml(wk)})${escapeHtml(timeStr)}</code>`;
    }

    plainLines.push(
      `• ${fresh.displayCode} [#${fresh.projectNumber} ${fresh.projectName}] ${fresh.title} — ${dlPlain}`
    );
    htmlLines.push(
      `• <b>${escapeHtml(fresh.displayCode)}</b> <code>[#${fresh.projectNumber} ${escapeHtml(fresh.projectName)}]</code> <b>${escapeHtml(fresh.title)}</b> — ${dlHtml}`
    );
  }

  const projShortcuts = Array.from(affectedProjectIds)
    .map((pid) => {
      const p = getUserProjects(userId).find((x) => x.id === pid);
      return p ? `/${p.projectNumber} (${p.name})` : null;
    })
    .filter(Boolean)
    .join(' · ');

  const projDigestLabel = (() => {
    const s = getUserReminderSettings(userId);
    if (!s.projectDigestEnabled) return '定时汇总已关闭 (可随时发 /0 查看)';
    return s.projectDigestTimes.length > 0
      ? `每天 ${s.projectDigestTimes.join(', ')} 自动汇总推送`
      : '可用 /0 随时查看全部项目';
  })();

  plainLines.push(
    '',
    `查看项目待办: ${projShortcuts || '/1'} · 查看全部项目: /0 · ${projDigestLabel}`
  );
  htmlLines.push(
    '',
    `查看项目待办: <code>${escapeHtml(projShortcuts || '/1')}</code> · 全部项目: <code>/0</code> · <i>${escapeHtml(projDigestLabel)}</i>`
  );

  recordTelegramActivity({
    userId,
    chatId: isSimulated ? 'sandbox' : chatId,
    question: `[🗂️ Project To-Do] ${trimmed}`,
    answerPreview: `Added ${createdRecords.length} project task(s)`,
    citationCount: createdRecords.length,
    isSimulated,
  });

  return {
    plainText: plainLines.join('\n'),
    htmlText: htmlLines.join('\n'),
    citations: [],
  };
}

function buildAgentConsentKeyboard(
  pendingActions: Array<{ id: string; summary: string }>
): InlineKeyboardButton[][] | undefined {
  if (pendingActions.length === 0) return undefined;
  if (pendingActions.length === 1) {
    return [
      [
        {
          text: '✅ 确认存入 DB',
          callback_data: `agent_approve:${pendingActions[0].id}`,
        },
        {
          text: '❌ 取消写入',
          callback_data: `agent_reject:${pendingActions[0].id}`,
        },
      ],
    ];
  }
  return [
    [
      {
        text: `✅ 全部确认存入 DB (${pendingActions.length}项)`,
        callback_data: 'agent_approve_all',
      },
      {
        text: '❌ 全部取消',
        callback_data: 'agent_reject_all',
      },
    ],
  ];
}

async function processAgentBotMessage(params: {
  userId: string;
  chatId: string;
  rawText: string;
  strippedPunct: string;
  isSimulated: boolean;
}): Promise<TelegramCommandResponse> {
  const { userId, chatId, rawText, strippedPunct, isSimulated } = params;
  const trimmed = rawText.trim();

  // 1. /clear or /reset -> Clear conversation memory & cancel pending DB proposals
  if (/^\/(clear|reset|new)\b/i.test(trimmed) || /^(?:清空对话|重置对话|重新开始)$/i.test(strippedPunct)) {
    const clearedCount = clearAgentMessages(userId);
    const plainText = `🧹 已清空 Bot #4 的对话上下文记忆（共清理 ${clearedCount} 条历史记录），并取消了未确认的写入提案。现在我们可以开启全新的话题！`;
    return {
      plainText,
      htmlText: `<b>🧹 已清空 Bot #4 对话记忆</b>\n共清理 <b>${clearedCount}</b> 条上下文记录，并取消所有未确认提案。现在可以开启新话题！`,
      citations: [],
    };
  }

  const pendingBefore = getPendingAgentActions(userId);

  // 2. /pending -> Inspect pending DB write proposals waiting for user consent
  if (/^\/pending\b/i.test(trimmed) || /^(?:待确认|查看待确认)$/i.test(strippedPunct)) {
    if (pendingBefore.length === 0) {
      const msg = '当前没有等待确认的数据库写入提案。你可以随时和我聊想法，讨论完让我帮你存笔记或待办！';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    const plainLines = [
      `🔒 当前有 ${pendingBefore.length} 项待确认写入数据库的操作（需你同意后才会正式存入 DB）：`,
      ...pendingBefore.map((a, idx) => `${idx + 1}. ${a.summary}`),
      '',
      '回复“确认”/“同意”/“/yes”即可正式存入数据库，或回复“取消”/“/no”放弃写入。',
    ];
    const htmlLines = [
      `<b>🔒 当前有 ${pendingBefore.length} 项待确认写入数据库的操作：</b>`,
      ...pendingBefore.map(
        (a, idx) => `${idx + 1}. <code>${escapeHtml(a.summary)}</code>`
      ),
      '',
      '点击下方按钮，或直接回复 <code>确认</code> / <code>同意</code> 即可正式落库；回复 <code>取消</code> 放弃写入。',
    ];
    return {
      plainText: plainLines.join('\n'),
      htmlText: htmlLines.join('\n'),
      citations: [],
      inlineKeyboard: buildAgentConsentKeyboard(pendingBefore),
    };
  }

  // 3. Check if user is explicitly approving or rejecting pending DB write proposals
  const isApproveIntent =
    /^\/(yes|confirm|approve|save)\b/i.test(trimmed) ||
    (pendingBefore.length > 0 &&
      /^(?:确认|同意|批准|可以|存吧|保存吧|保存|存入|写入|落库|好|好的|行|没问题|ok|okay|yes|y|sure|confirm|approve)(?:存入|保存|写入)?$/i.test(
        strippedPunct
      ));

  if (isApproveIntent) {
    if (pendingBefore.length === 0) {
      const msg = '当前没有等待确认的数据库写入提案。如果你想保存刚才讨论的内容，可以告诉我：“把刚才讨论的重点存成笔记”。';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }

    appendAgentMessage(userId, 'user', trimmed);
    const executedResults: string[] = [];
    for (const act of pendingBefore) {
      const res = await executeAndApproveAgentPendingAction(userId, act.id);
      if (res) {
        executedResults.push(res.resultPlain);
      }
    }

    const plainText = [
      `✅ 已获得你的同意，成功将 ${executedResults.length} 项内容正式写入数据库：`,
      ...executedResults.map((r) => `• ${r}`),
    ].join('\n');

    const htmlText = [
      `<b>✅ 已获得你的同意，成功将 ${executedResults.length} 项内容正式写入数据库：</b>`,
      ...executedResults.map((r) => `• ${escapeHtml(r)}`),
    ].join('\n');

    appendAgentMessage(userId, 'assistant', plainText);
    recordTelegramActivity({
      userId,
      chatId: isSimulated ? 'sandbox' : chatId,
      question: `[🧠 Agent #4 确认落库] ${trimmed}`,
      answerPreview: executedResults.join('; ').slice(0, 140),
      citationCount: executedResults.length,
      isSimulated,
    });

    return {
      plainText,
      htmlText,
      citations: [],
    };
  }

  const isRejectIntent =
    /^\/(no|cancel|reject)\b/i.test(trimmed) ||
    (pendingBefore.length > 0 &&
      /^(?:取消|不要|不存|不保存|算了|拒绝|放弃|暂不保存|no|n|cancel|reject)$/i.test(
        strippedPunct
      ));

  if (isRejectIntent) {
    if (pendingBefore.length === 0) {
      const msg = '当前没有等待取消的数据库写入提案。我们可以直接继续对话！';
      return { plainText: msg, htmlText: escapeHtml(msg), citations: [] };
    }
    appendAgentMessage(userId, 'user', trimmed);
    const rejectedCount = rejectAllPendingAgentActions(userId);
    const plainText = `❌ 已取消 ${rejectedCount} 项待写入提案（未写入数据库）。我们可以继续讨论或调整内容！`;
    const htmlText = `<b>❌ 已取消 ${rejectedCount} 项待写入提案（未写入数据库）。</b>\n我们可以继续讨论或按你的想法修改内容！`;
    appendAgentMessage(userId, 'assistant', plainText);
    return { plainText, htmlText, citations: [] };
  }

  // 4. Multi-Turn Free-Chat Agent Turn with Live DB Snapshot + On-Demand DB Read & Consent-Gated Write Proposals
  const history = getAgentMessages(userId, 18);

  // Build a live database overview snapshot so Bot #4 always has immediate visibility into what exists in the DB
  const liveProjects = getUserProjects(userId);
  const livePendingTasks = getUserProjectTasks(userId).filter((t) => t.status === 'pending');
  const liveReminders = getPendingRemindersForUser(userId);
  const recentOrMatchedNotes = searchNotesForAgent(userId, trimmed, undefined, 10, true);
  let ragChunksText = '';
  try {
    const ragChunks = await retrieveRelevantChunks(userId, trimmed, 'all', 5);
    if (ragChunks.length > 0) {
      ragChunksText =
        `\n[与当前话题最相关的知识库笔记段落 (Semantic RAG Hits)]:\n` +
        ragChunks
          .map(
            (c, i) =>
              `  ${i + 1}. 《${c.noteTitle}》 [分类: ${c.collection}] (noteId: ${c.noteId}): ${c.excerpt.slice(
                0,
                320
              )}`
          )
          .join('\n');
    }
  } catch {
    // ignore RAG retrieval errors in snapshot
  }

  const dbSnapshotContext = [
    `1. 工作项目与待办 (Work Projects & To-Dos): 共 ${liveProjects.length} 个项目, ${livePendingTasks.length} 项未完成待办`,
    livePendingTasks.length > 0
      ? livePendingTasks
          .slice(0, 30)
          .map(
            (t) =>
              `   - #${t.displayCode} [${t.projectName}] ${t.title}${
                t.dueDate ? ` (截止: ${t.dueDate}${t.dueTime ? ' ' + t.dueTime : ''})` : ''
              }`
          )
          .join('\n')
      : '   (当前无未完成的工作项目待办)',
    `2. 个人日程提醒 (Personal Reminders): 共 ${liveReminders.length} 项待办提醒`,
    liveReminders.length > 0
      ? liveReminders
          .slice(0, 20)
          .map(
            (r, idx) =>
              `   - [提醒#${idx + 1}] ${r.title} — ${r.dueDate}${
                r.dueTime ? ' ' + r.dueTime : ' 全天'
              }${r.recurrence && r.recurrence !== 'none' ? ` (${r.recurrence})` : ''}`
          )
          .join('\n')
      : '   (当前无未完成的个人日程提醒)',
    `3. 知识库笔记概览 (Knowledge Base Notes):`,
    recentOrMatchedNotes.length > 0
      ? recentOrMatchedNotes
          .map(
            (n) =>
              `   - 《${n.title}》 (noteId: ${n.noteId}, 分类: ${n.collection}, 标签: ${
                n.tags.join(',') || '无'
              }): ${n.contentPreview.slice(0, 220)}`
          )
          .join('\n')
      : '   (当前知识库暂无笔记)',
    ragChunksText,
  ]
    .filter(Boolean)
    .join('\n');

  const agentResult = await runFreeChatAgentTurn({
    userMessage: trimmed,
    history: history.map((m) => ({ role: m.role, content: m.content })),
    existingPendingSummaries: pendingBefore.map((p) => p.summary),
    dbSnapshotContext,
    handlers: {
      onQueryNotes: async ({ query, collection }) => {
        const matchedNotes = searchNotesForAgent(userId, query, collection, 10);
        const collections = getUserCollectionsSummary(userId);
        return {
          totalMatched: matchedNotes.length,
          collections,
          notes: matchedNotes,
        };
      },
      onQueryWorkProjects: async ({ projectName, includeCompleted }) => {
        const projects = getUserProjects(userId);
        let tasks = getUserProjectTasks(userId);
        if (!includeCompleted) {
          tasks = tasks.filter((t) => t.status === 'pending');
        }
        if (projectName && projectName.trim()) {
          const q = projectName.trim().toLowerCase().replace(/^#/, '');
          tasks = tasks.filter(
            (t) =>
              t.projectName.toLowerCase().includes(q) ||
              String(t.projectNumber) === q
          );
        }
        return {
          projects: projects.map((p) => ({
            projectNumber: p.projectNumber,
            name: p.name,
            pendingTaskCount: p.pendingCount,
          })),
          tasks: tasks.map((t) => ({
            displayCode: t.displayCode,
            projectNumber: t.projectNumber,
            projectName: t.projectName,
            title: t.title,
            dueDate: t.dueDate,
            dueTime: t.dueTime,
            status: t.status,
          })),
        };
      },
      onQueryPersonalReminders: async ({ dateFilter }) => {
        const myt = getMalaysiaDateTime();
        const tomorrow = getTomorrowMalaysiaDate().dateStr;
        let reminders = getPendingRemindersForUser(userId);
        if (dateFilter === 'today') {
          reminders = reminders.filter((r) => r.dueDate <= myt.dateStr);
        } else if (dateFilter === 'tomorrow') {
          reminders = reminders.filter((r) => r.dueDate === tomorrow);
        } else if (dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
          reminders = reminders.filter((r) => r.dueDate === dateFilter);
        }
        return {
          currentMalaysiaDate: myt.dateStr,
          currentMalaysiaTime: myt.timeStr,
          reminders: reminders.map((r, idx) => ({
            index: idx + 1,
            title: r.title,
            dueDate: r.dueDate,
            dueTime: r.dueTime,
            recurrence: r.recurrence,
          })),
        };
      },
      onProposeAction: async (proposal) => {
        const created = createAgentPendingAction({
          userId,
          actionType: proposal.actionType,
          summary: proposal.summary,
          payload: proposal.payload,
        });
        return {
          actionId: created.id,
          summary: created.summary,
        };
      },
    },
  });

  appendAgentMessage(userId, 'user', trimmed);
  appendAgentMessage(userId, 'assistant', agentResult.replyText);

  const allPendingNow = getPendingAgentActions(userId);
  const plainParts: string[] = [agentResult.replyText];
  const htmlParts: string[] = [escapeHtml(agentResult.replyText)];

  if (allPendingNow.length > 0) {
    plainParts.push(
      '',
      '────────────────────',
      `🔒 待确认写入数据库 (${allPendingNow.length} 项 · 需你同意后才会正式存入 DB)：`,
      ...allPendingNow.map((a, idx) => `${idx + 1}. ${a.summary}`),
      '👉 请点击下方 [✅ 确认存入 DB] 按钮，或直接回复“确认”/“同意”即可落库；回复“取消”放弃。'
    );

    htmlParts.push(
      '',
      '────────────────────',
      `<b>🔒 待确认写入数据库 (${allPendingNow.length} 项 · 需你同意后才会存入 DB)：</b>`,
      ...allPendingNow.map(
        (a, idx) => `${idx + 1}. <code>${escapeHtml(a.summary)}</code>`
      ),
      '<i>👉 请点击下方按钮，或直接回复 <code>确认</code> / <code>同意</code> 即可正式写入数据库；回复 <code>取消</code> 放弃。</i>'
    );
  }

  recordTelegramActivity({
    userId,
    chatId: isSimulated ? 'sandbox' : chatId,
    question: `[🧠 Agent #4] ${trimmed}`,
    answerPreview: agentResult.replyText.slice(0, 140),
    citationCount: agentResult.dbReadsCount + agentResult.newlyProposed.length,
    isSimulated,
  });

  return {
    plainText: plainParts.join('\n'),
    htmlText: htmlParts.join('\n'),
    citations: [],
    inlineKeyboard: buildAgentConsentKeyboard(allPendingNow),
  };
}


