import {
  LIMITS,
  type ChatMessage,
  type ChatThread,
  type CitationSource,
  type DatabaseEngineInfo,
  type IndexStats,
  type MalaysiaDateTimeInfo,
  type Note,
  type NoteAttachment,
  type PendingTelegramNoteSync,
  type ProjectTaskItem,
  type ReminderItem,
  type ReminderSettingsInfo,
  type TelegramStatusResponse,
  type UserProfile,
  type WorkProject,
} from '../types';

// Hold session JWT strictly in JavaScript memory (never in localStorage or sessionStorage)
let inMemorySessionToken: string | null = null;
let onSessionExpiredCallback: (() => void) | null = null;

export function setSessionAuthToken(token: string | null): void {
  inMemorySessionToken = token;
}

export function getSessionAuthToken(): string | null {
  return inMemorySessionToken;
}

export function setOnSessionExpiredHandler(handler: (() => void) | null): void {
  onSessionExpiredCallback = handler;
}

async function getBearerToken(): Promise<string> {
  if (!inMemorySessionToken) {
    throw new Error('You must be signed in to perform this action.');
  }
  return inMemorySessionToken;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await getBearerToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: ({ error?: string } & T) | null = null;
  try {
    data = text ? (JSON.parse(text) as { error?: string } & T) : null;
  } catch {
    throw new Error(`Invalid JSON response from server (${res.status})`);
  }
  if (res.status === 401 && inMemorySessionToken) {
    inMemorySessionToken = null;
    if (onSessionExpiredCallback) {
      onSessionExpiredCallback();
    }
  }
  if (!res.ok || !data) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

// --- Local Authentication & First-Run Admin Claim API ---

export async function fetchAuthStatusApi(): Promise<{
  setupRequired: boolean;
  defaultEmail: string;
  database: DatabaseEngineInfo;
}> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch('/api/auth/status');
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      return await parseJsonOrThrow(res);
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Server is temporarily unavailable.');
}

export async function claimInitialAdminApi(params: {
  email: string;
  displayName?: string;
  password: string;
}): Promise<{
  token: string;
  profile: UserProfile;
  database: DatabaseEngineInfo;
}> {
  const res = await fetch('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function loginAdminApi(params: {
  email: string;
  password: string;
}): Promise<{
  token: string;
  profile: UserProfile;
  database: DatabaseEngineInfo;
}> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function fetchUserProfileApi(): Promise<{
  profile: UserProfile;
  database: DatabaseEngineInfo;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/profile', { headers });
  return parseJsonOrThrow(res);
}

export async function updateCollectionsApi(
  collections: string[]
): Promise<{ collections: string[] }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/profile/collections', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ collections }),
  });
  return parseJsonOrThrow(res);
}

// --- Notes & Chats PostgreSQL/Local DB API ---

export async function fetchNotesApi(): Promise<{
  notes: Note[];
  collections: string[];
  stats: IndexStats;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/notes', { headers });
  return parseJsonOrThrow(res);
}

export async function createNoteApi(input: {
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments?: NoteAttachment[];
  pinned?: boolean;
}): Promise<{
  note: Note;
  notes: Note[];
  stats: IndexStats;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/notes', {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res);
}

export async function updateNoteApi(
  noteId: string,
  input: {
    title: string;
    content: string;
    collection: string;
    tags: string[];
    attachments?: NoteAttachment[];
  }
): Promise<{
  note: Note | null;
  notes: Note[];
  stats: IndexStats;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/notes/${encodeURIComponent(noteId)}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res);
}

export async function togglePinNoteApi(
  noteId: string,
  pinned: boolean
): Promise<{
  note: Note | null;
  notes: Note[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/notes/${encodeURIComponent(noteId)}/pin`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ pinned }),
  });
  return parseJsonOrThrow(res);
}

export async function deleteNoteApi(noteId: string): Promise<{
  ok: boolean;
  notes: Note[];
  stats: IndexStats;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/notes/${encodeURIComponent(noteId)}`, {
    method: 'DELETE',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function seedSampleNotesApi(): Promise<{
  notes: Note[];
  stats: IndexStats;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/notes/seed', {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function fetchChatsApi(): Promise<{ chats: ChatThread[] }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/chats', { headers });
  return parseJsonOrThrow(res);
}

export async function fetchChatMessagesApi(
  chatId: string
): Promise<{ messages: ChatMessage[] }> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function saveChatExchangeApi(params: {
  chatId?: string | null;
  question: string;
  answer: string;
  citations: CitationSource[];
  scopeCollection: string;
  strictGrounding: boolean;
}): Promise<{
  chatId: string;
  chats: ChatThread[];
  messages: ChatMessage[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/chats/exchange', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function deleteChatThreadApi(
  chatId: string
): Promise<{ chats: ChatThread[] }> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, {
    method: 'DELETE',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function fetchIndexStats(): Promise<IndexStats> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/index/stats', { headers });
  return parseJsonOrThrow<IndexStats>(res);
}

export async function syncNotesIndex(notes: Note[]): Promise<{
  indexedNotes: number;
  skippedNotes: number;
  totalChunks: number;
  removedNotes: number;
}> {
  const headers = await getAuthHeaders();
  const payload = notes.map((n) => ({
    id: n.id,
    title: n.title,
    content: n.content,
    collection: n.collection,
    tags: n.tags,
    attachments: n.attachments || [],
  }));
  const res = await fetch('/api/index/sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({ notes: payload }),
  });
  return parseJsonOrThrow(res);
}

export async function indexSingleNoteApi(note: {
  id: string;
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments?: NoteAttachment[];
}): Promise<{ skipped: boolean; chunkCount: number; stats: IndexStats }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/index/note', {
    method: 'POST',
    headers,
    body: JSON.stringify({ note }),
  });
  return parseJsonOrThrow(res);
}

export async function deleteIndexedNoteApi(
  noteId: string
): Promise<{ ok: boolean; stats: IndexStats }> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/index/note/${encodeURIComponent(noteId)}`, {
    method: 'DELETE',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function uploadNoteAttachmentApi(
  file: File,
  noteId?: string
): Promise<{
  attachment: NoteAttachment;
  extractedMarkdown: string;
}> {
  if (file.size > LIMITS.MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" exceeds the 15 MB per-document limit.`);
  }
  const token = await getBearerToken();
  const formData = new FormData();
  formData.append('file', file);
  if (noteId) {
    formData.append('noteId', noteId);
  }

  const res = await fetch('/api/attachments/upload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  return parseJsonOrThrow(res);
}

export async function fetchAttachmentBlobUrl(attachmentId: string): Promise<string> {
  const token = await getBearerToken();
  const res = await fetch(`/api/attachments/${encodeURIComponent(attachmentId)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new Error('Could not load attachment file.');
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function downloadAttachmentFile(attachment: NoteAttachment): Promise<void> {
  const blobUrl = await fetchAttachmentBlobUrl(attachment.id);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = attachment.fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
}

export async function clipWebUrlApi(url: string): Promise<{
  url: string;
  title: string;
  markdownContent: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/notes/clip-url', {
    method: 'POST',
    headers,
    body: JSON.stringify({ url }),
  });
  return parseJsonOrThrow(res);
}

// --- Reminders API (Malaysia Time UTC+8) ---

export async function fetchRemindersApi(): Promise<{
  reminders: ReminderItem[];
  settings: ReminderSettingsInfo;
  malaysiaTime: MalaysiaDateTimeInfo;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/reminders', { headers });
  return parseJsonOrThrow(res);
}

export async function reconcileRemindersCloudSyncApi(params: {
  cloudReminders?: Array<{
    id: string;
    title: string;
    dueDate: string;
    dueTime: string | null;
    recurrence: ReminderItem['recurrence'];
    status: 'pending' | 'completed';
    source: 'telegram' | 'web';
    preNotified: boolean;
    snoozeUntil: number | null;
    lastAlertedAt: number;
    autoRetryCount: number;
    awaitingResponse: boolean;
    linkedNoteId: string | null;
    linkedNoteTitle: string | null;
    createdAt: number;
    completedAt: number | null;
  }>;
  cloudConfig?: {
    todayDigestTimes: string[];
    tomorrowDigestTime: string;
    scheduleUpdatedAtMs: number;
    telegramChatId: string;
    telegramUsername: string;
    telegramFirstName: string;
    telegramLinkedAtMs: number;
  } | null;
  ackDeletedReminderIds?: string[];
}): Promise<{
  reminders: ReminderItem[];
  deletedReminderIds: string[];
  settings: ReminderSettingsInfo;
  linkedAccount: TelegramStatusResponse['linkedAccount'];
  malaysiaTime: MalaysiaDateTimeInfo;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/reminders/cloud-sync', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function updateReminderSettingsApi(params: {
  reminderDigestEnabled?: boolean;
  todayDigestTimes?: string[];
  tomorrowDigestTime?: string;
  projectDigestEnabled?: boolean;
  projectDigestTimes?: string[];
  callmebotUser?: string;
}): Promise<{
  settings: ReminderSettingsInfo;
  malaysiaTime: MalaysiaDateTimeInfo;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/reminders/settings', {
    method: 'PUT',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function createReminderApi(params: {
  naturalText?: string;
  title?: string;
  dueDate?: string;
  dueTime?: string | null;
  phoneCall?: boolean;
}): Promise<{
  created: ReminderItem[];
  edited?: ReminderItem | null;
  reminders: ReminderItem[];
  settings: ReminderSettingsInfo;
  malaysiaTime: MalaysiaDateTimeInfo;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/reminders', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function updateReminderApi(
  reminderId: string,
  params: {
    title?: string;
    dueDate?: string;
    dueTime?: string | null;
    recurrence?: ReminderItem['recurrence'];
    editText?: string;
  }
): Promise<{
  updated: ReminderItem;
  reminders: ReminderItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/reminders/${encodeURIComponent(reminderId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function snoozeReminderApi(
  reminderId: string,
  minutes: number
): Promise<{
  snoozed: ReminderItem;
  reminders: ReminderItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/reminders/${encodeURIComponent(reminderId)}/snooze`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ minutes }),
  });
  return parseJsonOrThrow(res);
}

export async function acknowledgeReminderApi(
  reminderId: string
): Promise<{
  acked: ReminderItem;
  reminders: ReminderItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/reminders/${encodeURIComponent(reminderId)}/acknowledge`, {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function toggleReminderStatusApi(
  reminderId: string,
  status: 'pending' | 'completed'
): Promise<{
  updated: ReminderItem;
  reminders: ReminderItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/reminders/${encodeURIComponent(reminderId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status }),
  });
  return parseJsonOrThrow(res);
}

export async function deleteReminderApi(reminderId: string): Promise<{
  ok: boolean;
  reminders: ReminderItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/reminders/${encodeURIComponent(reminderId)}`, {
    method: 'DELETE',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function triggerReminderTestPushApi(
  mode: 'today' | 'tomorrow' | 'weekly' = 'today'
): Promise<{
  sentToTelegram: boolean;
  taskCount: number;
  previewText: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/reminders/test-push', {
    method: 'POST',
    headers,
    body: JSON.stringify({ mode }),
  });
  return parseJsonOrThrow(res);
}

export async function askKnowledgeBase(params: {
  question: string;
  scopeCollection: string;
  strictGrounding: boolean;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}): Promise<{
  answer: string;
  citations: CitationSource[];
  allRetrievedCount: number;
  model: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/qa/ask', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function fetchTelegramStatus(): Promise<TelegramStatusResponse> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/status', { headers });
  return parseJsonOrThrow<TelegramStatusResponse>(res);
}

export async function fetchPendingTelegramSyncApi(): Promise<{
  notes: PendingTelegramNoteSync[];
  collections: string[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/pending-sync', { headers });
  return parseJsonOrThrow(res);
}

export async function ackPendingTelegramSyncApi(
  noteIds: string[],
  collections: string[]
): Promise<{ ok: boolean }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/ack-sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({ noteIds, collections }),
  });
  return parseJsonOrThrow(res);
}

// --- Work Projects & Project To-Dos API (Bot #3 & Web Workspace) ---

export async function fetchProjectsApi(): Promise<{
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
  malaysiaTime: MalaysiaDateTimeInfo;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/projects', { headers });
  return parseJsonOrThrow(res);
}

export async function createProjectApi(name: string): Promise<{
  project: WorkProject;
  isNew: boolean;
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/projects', {
    method: 'POST',
    headers,
    body: JSON.stringify({ name }),
  });
  return parseJsonOrThrow(res);
}

export async function renameProjectApi(
  projectId: string,
  name: string
): Promise<{
  project: WorkProject;
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ name }),
  });
  return parseJsonOrThrow(res);
}

export async function deleteProjectApi(projectId: string): Promise<{
  ok: boolean;
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function createProjectTaskApi(params: {
  naturalText?: string;
  projectId?: string;
  projectName?: string;
  title?: string;
  dueDate?: string | null;
  dueTime?: string | null;
}): Promise<{
  created: ProjectTaskItem[];
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
  malaysiaTime: MalaysiaDateTimeInfo;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/projects/tasks', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function updateProjectTaskApi(
  taskId: string,
  params: {
    title?: string;
    dueDate?: string | null;
    dueTime?: string | null;
    clearDeadline?: boolean;
    projectId?: string;
    projectName?: string;
    status?: 'pending' | 'completed';
    editText?: string;
  }
): Promise<{
  updated: ProjectTaskItem;
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/projects/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(res);
}

export async function toggleProjectTaskStatusApi(
  taskId: string,
  status: 'pending' | 'completed'
): Promise<{
  updated: ProjectTaskItem;
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
}> {
  return updateProjectTaskApi(taskId, { status });
}

export async function deleteProjectTaskApi(taskId: string): Promise<{
  ok: boolean;
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/projects/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function snoozeProjectTaskApi(
  taskId: string,
  minutes: number
): Promise<{
  snoozed: ProjectTaskItem;
  projects: WorkProject[];
  tasks: ProjectTaskItem[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/projects/tasks/${encodeURIComponent(taskId)}/snooze`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ minutes }),
    }
  );
  return parseJsonOrThrow(res);
}

export async function triggerProjectDigestTestPushApi(): Promise<{
  sentToTelegram: boolean;
  projectCount: number;
  taskCount: number;
  messages: string[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/projects/test-push', {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function registerTelegramWebhookApi(): Promise<{
  ok: boolean;
  webhookUrl: string;
  reminderWebhookUrl?: string;
  projectWebhookUrl?: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/register-webhook', {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function setTelegramPollingApi(
  enabled: boolean
): Promise<{ pollingActive: boolean }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/polling', {
    method: 'POST',
    headers,
    body: JSON.stringify({ enabled }),
  });
  return parseJsonOrThrow(res);
}

export async function generatePairingCodeApi(): Promise<{ code: string; expiresAt: number }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/pairing-code', {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function unlinkTelegramApi(chatId?: string): Promise<{
  ok: boolean;
  linkedAccount?: TelegramStatusResponse['linkedAccount'];
  linkedAccounts?: TelegramStatusResponse['linkedAccounts'];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/unlink', {
    method: 'POST',
    headers,
    body: JSON.stringify(chatId ? { chatId } : {}),
  });
  return parseJsonOrThrow(res);
}

export async function simulateTelegramApi(
  text: string,
  botRole: 'unified' | 'knowledge' | 'reminder' | 'project' | 'agent' = 'unified'
): Promise<{
  replyText: string;
  extraMessages?: string[];
  citations: CitationSource[];
  recentActivity: TelegramStatusResponse['recentActivity'];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/telegram/simulate', {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, botRole }),
  });
  return parseJsonOrThrow(res);
}

export async function simulateTelegramFileUploadApi(
  file: File,
  caption: string,
  botRole: 'unified' | 'knowledge' | 'reminder' | 'project' | 'agent' = 'unified',
  isVoice = false
): Promise<{
  replyText: string;
  extraMessages?: string[];
  citations: CitationSource[];
  recentActivity: TelegramStatusResponse['recentActivity'];
}> {
  if (file.size > LIMITS.MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" exceeds the 15 MB per-document limit.`);
  }
  const token = await getBearerToken();
  const formData = new FormData();
  formData.append('file', file);
  formData.append('botRole', botRole);
  if (isVoice) {
    formData.append('isVoice', 'true');
  }
  if (caption.trim()) {
    formData.append('caption', caption.trim());
  }

  const res = await fetch('/api/telegram/simulate-upload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  return parseJsonOrThrow(res);
}

export async function fetchSettingsApi(): Promise<
  import('../types').FullSettingsResponse
> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/settings', { headers });
  return parseJsonOrThrow(res);
}

export async function updateSettingsApi(
  payload: Record<string, unknown>
): Promise<import('../types').FullSettingsResponse> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/settings', {
    method: 'PUT',
    headers,
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow(res);
}

export async function testAiConnectionApi(): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  reply: string;
  latencyMs: number;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/settings/test-ai', {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow(res);
}

export async function updateAccountCredentialsApi(params: {
  displayName?: string;
  newPassword?: string;
}): Promise<{
  token: string;
  user: import('../types').UserProfile;
}> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/settings/account', {
    method: 'PUT',
    headers,
    body: JSON.stringify(params),
  });
  const data = await parseJsonOrThrow<{
    token: string;
    user: import('../types').UserProfile;
  }>(res);
  if (data.token) {
    setSessionAuthToken(data.token);
  }
  return data;
}


