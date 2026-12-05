// Blueprint-synchronized volumetric limits
export const LIMITS = {
  MAX_DISPLAY_NAME: 120,
  MAX_COLLECTIONS: 30,
  MAX_COLLECTION_LEN: 60,
  MAX_NOTE_TITLE: 200,
  MAX_NOTE_CONTENT: 120000,
  MAX_TAGS: 12,
  MAX_TAG_LEN: 40,
  MAX_ATTACHMENTS: 10,
  MAX_FILE_BYTES: 15 * 1024 * 1024, // 15 MB per document
  MAX_EXCERPT: 320,
  MAX_WORD_COUNT: 50000,
  MAX_CHAT_TITLE: 160,
  MAX_MESSAGE_CONTENT: 30000,
  MAX_CITATIONS: 10,
} as const;

export const DEFAULT_COLLECTIONS = ['General', 'Research', 'Work', 'Reading Notes'];

export type WorkspaceView =
  | 'ask'
  | 'notes'
  | 'reminders'
  | 'projects'
  | 'telegram'
  | 'settings';

export type AiProviderType = 'gemini' | 'deepseek' | 'local_llm' | 'openai_compatible';

export interface MaskedSecretField {
  configured: boolean;
  masked: string;
}

export interface SystemSettingsInfo {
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

export interface FullSettingsResponse {
  system: SystemSettingsInfo;
  reminderSettings: ReminderSettingsInfo;
  database: DatabaseEngineInfo;
  botInfo: TelegramStatusResponse['bot'];
  telegramReloaded?: boolean;
}

export interface DatabaseEngineInfo {
  engine: 'postgresql' | 'sqlite-local';
  postgresConfigured: boolean;
  postgresConnected: boolean;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  collections: string[];
  createdAt?: number | null;
  updatedAt?: number | null;
}

export interface NoteAttachment {
  id: string;
  fileName: string;
  fileType: 'image' | 'pdf' | 'word' | 'ppt' | 'text' | 'md';
  mimeType: string;
  sizeBytes: number;
  source: 'web' | 'telegram';
  uploadedAt: number;
}

export interface Note {
  id: string;
  ownerId: string;
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments: NoteAttachment[];
  pinned: boolean;
  wordCount: number;
  excerpt: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export type ReminderRecurrence = 'none' | 'daily' | 'weekly' | 'monthly';

export interface ReminderItem {
  id: string;
  userId: string;
  title: string;
  dueDate: string; // YYYY-MM-DD (Malaysia Time UTC+8)
  dueTime: string | null; // HH:mm (24h Malaysia Time) or null for all-day
  recurrence: ReminderRecurrence;
  status: 'pending' | 'completed';
  source: 'telegram' | 'web';
  preNotified: boolean;
  snoozeUntil: number | null;
  lastAlertedAt: number;
  autoRetryCount: number; // 0 = initial alert, 1..3 = 5-min auto-retries sent
  awaitingResponse: boolean; // true while waiting for user response (stops after 3 retries or ack/snooze/done)
  linkedNoteId: string | null;
  linkedNoteTitle: string | null;
  phoneCall: boolean; // true = trigger CallMeBot Telegram voice call when alarm rings
  createdAt: number;
  completedAt: number | null;
  nextRecurringReminder?: {
    id: string;
    dueDate: string;
    dueTime: string | null;
    recurrence: ReminderRecurrence;
  };
}

export interface ReminderSettingsInfo {
  userId: string;
  reminderDigestEnabled: boolean; // Bot #2 toggle
  todayDigestTimes: string[]; // Bot #2 today summary times e.g. ["08:00", "12:00"] (Malaysia Time UTC+8)
  tomorrowDigestTime: string; // Bot #2 tomorrow preview time e.g. "22:00" or "" to disable (MYT UTC+8)
  projectDigestEnabled: boolean; // Bot #3 toggle
  projectDigestTimes: string[]; // Bot #3 daily project summary times e.g. ["09:00"] (MYT UTC+8)
  callmebotUser: string; // e.g. "@username" for CallMeBot voice calls
  updatedAt: number;
}

export interface MalaysiaDateTimeInfo {
  dateStr: string;
  timeStr: string;
  hour: number;
  minute: number;
  totalMinutes: number;
  weekdayIndex: number;
  weekdayCn: string;
  weekdayEn: string;
  isoDisplay: string;
}

export interface CitationSource {
  index: number;
  noteId: string;
  noteTitle: string;
  collection: string;
  excerpt: string;
  score: number;
  attachments?: NoteAttachment[];
}

export interface ChatThread {
  id: string;
  ownerId: string;
  title: string;
  scopeCollection: string;
  strictGrounding: boolean;
  messageCount: number;
  lastMessagePreview: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ChatMessage {
  id: string;
  ownerId: string;
  chatId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: CitationSource[];
  createdAtMs: number;
}

export interface IndexStats {
  noteCount: number;
  chunkCount: number;
  lastIndexedAt: number | null;
}

export interface PendingTelegramNoteSync {
  id: string;
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments: NoteAttachment[];
  isUpdate: boolean;
  createdAt: number;
}

export interface WorkProject {
  id: string;
  userId: string;
  projectNumber: number; // Sequential integer ID: 1, 2, 3...
  name: string;
  pendingCount: number;
  completedCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectTaskItem {
  id: string;
  userId: string;
  projectId: string;
  projectNumber: number; // e.g. 1
  projectName: string; // e.g. "b2c"
  taskIndex?: number; // 1-based position within project
  displayCode?: string; // e.g. "#1-1"
  title: string;
  dueDate: string | null; // YYYY-MM-DD (Malaysia Time UTC+8) or null for no deadline
  dueTime: string | null; // HH:mm (24h Malaysia Time) or null
  status: 'pending' | 'completed';
  source: 'telegram' | 'web';
  preNotified: boolean;
  snoozeUntil: number | null;
  lastAlertedAt: number;
  autoRetryCount: number;
  awaitingResponse: boolean;
  createdAt: number;
  completedAt: number | null;
}

export interface SingleBotStatus {
  configured: boolean;
  role: 'unified' | 'knowledge' | 'reminder' | 'project' | 'agent';
  username: string | null;
  firstName: string | null;
  webhookUrl: string | null;
  webhookRegistered: boolean;
  pollingActive: boolean;
  lastPollError: string | null;
}

export interface TelegramStatusResponse {
  bot: SingleBotStatus & {
    dualBotMode: boolean;
    reminderBot?: SingleBotStatus;
    projectBot?: SingleBotStatus;
    agentBot?: SingleBotStatus;
  };
  stats: IndexStats;
  linkedAccount: {
    userId: string;
    chatId: string;
    username: string;
    firstName: string;
    linkedAt: number;
  } | null;
  linkedAccounts?: Array<{
    userId: string;
    chatId: string;
    username: string;
    firstName: string;
    linkedAt: number;
  }>;
  activeCode: {
    code: string;
    expiresAt: number;
  } | null;
  recentActivity: Array<{
    id: number;
    question: string;
    answerPreview: string;
    citationCount: number;
    isSimulated: boolean;
    createdAt: number;
  }>;
}

