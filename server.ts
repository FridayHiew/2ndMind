import 'dotenv/config';
import path from 'path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  authenticateAdminCredentials,
  claimInitialAdminCredentials,
  getConfiguredAdminEmail,
  isInitialAdminSetupRequired,
  requireFirebaseAuth,
  signLocalJwt,
  updateAdminAccountCredentials,
  type AuthenticatedRequest,
} from './server/auth.ts';
import { MAX_ATTACHMENT_BYTES, parseDocumentBuffer } from './server/documentParser.ts';
import {
  fetchAndSummarizeWebUrl,
  generateGroundedAnswer,
  getMalaysiaDateTime,
  parseProjectTaskEditFromText,
  parseProjectTasksFromText,
  parseReminderEditFromText,
  parseReminderFromText,
  syncActiveGeminiModelFromSettings,
  testActiveAiConnection,
  type ConversationTurn,
  type NoteAttachmentRef,
} from './server/gemini.ts';
import {
  getActiveModelDisplaySummary,
  getPublicSystemSettings,
  updateSystemSettings,
  type UpdateSystemSettingsInput,
} from './server/systemSettings.ts';
import {
  ackPendingTelegramSync,
  acknowledgeReminderById,
  createNoteInDb,
  createPairingCode,
  createProjectTask,
  createReminder,
  deleteChatThreadInDb,
  deleteIndexedNote,
  deleteProject,
  deleteProjectTask,
  deleteReminder,
  ensureOrUpdateAdminUser,
  findOrCreateProjectByName,
  findPendingProjectTaskByCode,
  findPendingReminderByIndexOrQuery,
  getActivePairingCode,
  getAllTelegramLinks,
  getAttachmentForUser,
  getChatMessagesFromDb,
  getDatabaseEngineStatus,
  getPendingTelegramSync,
  getProjectTaskById,
  getRecentTelegramActivity,
  getReminderById,
  getTelegramLinkByUser,
  getTelegramLinksByUser,
  getUserById,
  getUserChatsFromDb,
  getUserIndexStats,
  getUserNotesFromDb,
  getUserProjectTasks,
  getUserProjects,
  getUserReminderSettings,
  getUserReminders,
  indexSingleNote,
  initDatabaseEngine,
  reconcileRemindersAndConfigWithCloud,
  renameProject,
  retrieveRelevantChunks,
  saveAttachmentFile,
  saveChatExchangeInDb,
  seedSampleNotesInDb,
  setProjectTaskStatus,
  setReminderStatus,
  snoozeProjectTaskById,
  snoozeReminderById,
  syncUserNotes,
  togglePinNoteInDb,
  unlinkTelegramByUser,
  updateNoteInDb,
  updateProjectTask,
  updateReminder,
  updateUserCollectionsInDb,
  updateUserReminderSettings,
  type CloudReminderConfigSyncInput,
  type CloudReminderSyncItem,
  type ProjectTaskRecord,
  type ReminderRecord,
  type SyncNoteInput,
} from './server/store.ts';
import {
  getAgentTelegramToken,
  getProjectTelegramToken,
  getReminderTelegramToken,
  getTelegramBotInfo,
  getTelegramToken,
  handleIncomingTelegramCallbackQuery,
  handleIncomingTelegramChatMember,
  handleIncomingTelegramPayload,
  processTelegramFileUpload,
  processTelegramMessage,
  processTelegramVoiceMessage,
  registerTelegramWebhook,
  sendImmediateProjectDigestToTelegram,
  sendImmediateReminderDigestToTelegram,
  startReminderScheduler,
  startTelegramPolling,
  stopTelegramPolling,
  verifyWebhookSecretHeader,
} from './server/telegram.ts';

const PORT = Number(process.env.PORT || 3000);
const ID_REGEX = /^[a-zA-Z0-9_\-]{1,128}$/;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_ATTACHMENT_BYTES,
    files: 1,
  },
});

function sanitizeAttachments(raw: unknown): NoteAttachmentRef[] {
  if (!Array.isArray(raw)) return [];
  const validTypes = new Set(['image', 'word', 'ppt', 'pdf', 'text', 'md']);
  const clean: NoteAttachmentRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const fileName = typeof obj.fileName === 'string' ? obj.fileName.trim().slice(0, 140) : '';
    const fileType =
      typeof obj.fileType === 'string' && validTypes.has(obj.fileType)
        ? (obj.fileType as NoteAttachmentRef['fileType'])
        : 'text';
    const mimeType =
      typeof obj.mimeType === 'string' ? obj.mimeType.trim().slice(0, 100) : 'text/plain';
    const sizeBytes =
      typeof obj.sizeBytes === 'number' && obj.sizeBytes >= 0 ? Math.floor(obj.sizeBytes) : 0;
    const source = obj.source === 'telegram' ? 'telegram' : 'web';
    const uploadedAt =
      typeof obj.uploadedAt === 'number' && obj.uploadedAt > 0 ? obj.uploadedAt : Date.now();

    if (!id || !ID_REGEX.test(id) || !fileName) continue;
    clean.push({
      id,
      fileName,
      fileType,
      mimeType,
      sizeBytes,
      source,
      uploadedAt,
    });
    if (clean.length >= 10) break;
  }
  return clean;
}

function sanitizeSyncNote(raw: unknown): SyncNoteInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 200) : '';
  const content = typeof obj.content === 'string' ? obj.content.slice(0, 120000) : '';
  const collection =
    typeof obj.collection === 'string' && obj.collection.trim()
      ? obj.collection.trim().slice(0, 60)
      : 'General';
  const tags = Array.isArray(obj.tags)
    ? obj.tags
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim().slice(0, 40))
        .slice(0, 12)
    : [];
  const attachments = sanitizeAttachments(obj.attachments);

  if (!id || !ID_REGEX.test(id) || !title) return null;
  return { id, title, content, collection, tags, attachments };
}

async function startServer(): Promise<void> {
  await initDatabaseEngine();

  const app = express();
  app.use(express.json({ limit: '6mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      model: syncActiveGeminiModelFromSettings(),
      activeModel: getActiveModelDisplaySummary(),
      database: getDatabaseEngineStatus(),
    });
  });

  // --- Local Authentication & First-Run Admin Claim Routes ---

  app.get('/api/auth/status', (_req, res) => {
    res.json({
      setupRequired: isInitialAdminSetupRequired(),
      defaultEmail: getConfiguredAdminEmail(),
      database: getDatabaseEngineStatus(),
    });
  });

  app.post('/api/auth/setup', async (req, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      const userRecord = claimInitialAdminCredentials({
        email,
        displayName,
        password,
      });

      const token = await signLocalJwt({
        uid: userRecord.uid,
        email: userRecord.email,
        name: userRecord.displayName,
      });

      res.json({
        token,
        profile: {
          uid: userRecord.uid,
          email: userRecord.email,
          displayName: userRecord.displayName,
          collections: userRecord.collections,
        },
        database: getDatabaseEngineStatus(),
      });
    } catch (err) {
      res.status(403).json({
        error: err instanceof Error ? err.message : 'Unable to complete initial admin setup.',
      });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      const userRecord = authenticateAdminCredentials({ email, password });

      const token = await signLocalJwt({
        uid: userRecord.uid,
        email: userRecord.email,
        name: userRecord.displayName,
      });

      res.json({
        token,
        profile: {
          uid: userRecord.uid,
          email: userRecord.email,
          displayName: userRecord.displayName,
          collections: userRecord.collections,
        },
        database: getDatabaseEngineStatus(),
      });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid login credentials.',
      });
    }
  });

  // --- User Profile, Notes, Collections & Chats CRUD Routes (PostgreSQL / Local DB) ---

  app.get('/api/profile', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const userRecord =
      getUserById(uid) ||
      ensureOrUpdateAdminUser({
        email: req.user!.email,
        displayName: req.user!.name,
      });
    res.json({
      profile: {
        uid: userRecord.uid,
        email: userRecord.email,
        displayName: userRecord.displayName,
        collections: userRecord.collections,
      },
      database: getDatabaseEngineStatus(),
    });
  });

  app.put('/api/profile/collections', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const rawCols = Array.isArray(req.body?.collections) ? req.body.collections : [];
    const collections = updateUserCollectionsInDb(uid, rawCols);
    res.json({ collections });
  });

  app.get('/api/notes', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const userRecord =
      getUserById(uid) ||
      ensureOrUpdateAdminUser({
        email: req.user!.email,
        displayName: req.user!.name,
      });
    res.json({
      notes: getUserNotesFromDb(uid),
      collections: userRecord.collections,
      stats: getUserIndexStats(uid),
    });
  });

  app.post('/api/notes', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const title =
        typeof req.body?.title === 'string' ? req.body.title.trim() : 'Untitled Note';
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      const collection =
        typeof req.body?.collection === 'string' && req.body.collection.trim()
          ? req.body.collection.trim()
          : 'General';
      const tags = Array.isArray(req.body?.tags)
        ? req.body.tags.filter((t: unknown): t is string => typeof t === 'string')
        : [];
      const attachments = sanitizeAttachments(req.body?.attachments);
      const pinned = Boolean(req.body?.pinned);

      const note = await createNoteInDb(uid, {
        title,
        content,
        collection,
        tags,
        attachments,
        pinned,
      });

      res.json({
        note,
        notes: getUserNotesFromDb(uid),
        stats: getUserIndexStats(uid),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to create note.',
      });
    }
  });

  app.post('/api/notes/seed', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const notes = await seedSampleNotesInDb(uid);
      res.json({
        notes,
        stats: getUserIndexStats(uid),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to seed sample notes.',
      });
    }
  });

  app.put('/api/notes/:noteId', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const noteId = typeof req.params.noteId === 'string' ? req.params.noteId.trim() : '';
      if (!ID_REGEX.test(noteId)) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }

      const title =
        typeof req.body?.title === 'string' ? req.body.title.trim() : 'Untitled Note';
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      const collection =
        typeof req.body?.collection === 'string' && req.body.collection.trim()
          ? req.body.collection.trim()
          : 'General';
      const tags = Array.isArray(req.body?.tags)
        ? req.body.tags.filter((t: unknown): t is string => typeof t === 'string')
        : [];
      const attachments = sanitizeAttachments(req.body?.attachments);

      const note = await updateNoteInDb(uid, noteId, {
        title,
        content,
        collection,
        tags,
        attachments,
      });

      res.json({
        note,
        notes: getUserNotesFromDb(uid),
        stats: getUserIndexStats(uid),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update note.',
      });
    }
  });

  app.patch(
    '/api/notes/:noteId/pin',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const noteId = typeof req.params.noteId === 'string' ? req.params.noteId.trim() : '';
      if (!ID_REGEX.test(noteId)) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }
      const pinned = Boolean(req.body?.pinned);
      const note = togglePinNoteInDb(uid, noteId, pinned);
      res.json({
        note,
        notes: getUserNotesFromDb(uid),
      });
    }
  );

  app.delete('/api/notes/:noteId', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const noteId = typeof req.params.noteId === 'string' ? req.params.noteId.trim() : '';
    if (!ID_REGEX.test(noteId)) {
      res.status(400).json({ error: 'Invalid note ID.' });
      return;
    }
    deleteIndexedNote(uid, noteId);
    res.json({
      ok: true,
      notes: getUserNotesFromDb(uid),
      stats: getUserIndexStats(uid),
    });
  });

  app.get('/api/chats', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    res.json({ chats: getUserChatsFromDb(uid) });
  });

  app.get(
    '/api/chats/:chatId/messages',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const chatId = typeof req.params.chatId === 'string' ? req.params.chatId.trim() : '';
      if (!ID_REGEX.test(chatId)) {
        res.status(400).json({ error: 'Invalid chat ID.' });
        return;
      }
      res.json({ messages: getChatMessagesFromDb(uid, chatId) });
    }
  );

  app.post('/api/chats/exchange', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const chatId =
      typeof req.body?.chatId === 'string' && ID_REGEX.test(req.body.chatId.trim())
        ? req.body.chatId.trim()
        : null;
    const question =
      typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    const answer = typeof req.body?.answer === 'string' ? req.body.answer : '';
    const citations = Array.isArray(req.body?.citations) ? req.body.citations : [];
    const scopeCollection =
      typeof req.body?.scopeCollection === 'string' ? req.body.scopeCollection : 'all';
    const strictGrounding = req.body?.strictGrounding !== false;

    if (!question || !answer) {
      res.status(400).json({ error: 'Question and answer are required.' });
      return;
    }

    const result = saveChatExchangeInDb({
      userId: uid,
      chatId,
      question,
      answer,
      citations,
      scopeCollection,
      strictGrounding,
    });
    res.json(result);
  });

  app.delete('/api/chats/:chatId', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const chatId = typeof req.params.chatId === 'string' ? req.params.chatId.trim() : '';
    if (!ID_REGEX.test(chatId)) {
      res.status(400).json({ error: 'Invalid chat ID.' });
      return;
    }
    const chats = deleteChatThreadInDb(uid, chatId);
    res.json({ chats });
  });

  // --- Knowledge Index Routes (Authenticated) ---

  app.get('/api/index/stats', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    res.json(getUserIndexStats(uid));
  });

  app.post('/api/index/sync', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const rawNotes: unknown[] = Array.isArray(req.body?.notes) ? req.body.notes : [];
      const sanitized = rawNotes
        .slice(0, 250)
        .map((item: unknown) => sanitizeSyncNote(item))
        .filter((n: SyncNoteInput | null): n is SyncNoteInput => n !== null);

      const summary = await syncUserNotes(uid, sanitized);
      res.json(summary);
    } catch (err) {
      console.error('Sync index error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to synchronize knowledge index.',
      });
    }
  });

  app.post('/api/index/note', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const note = sanitizeSyncNote(req.body?.note);
      if (!note) {
        res.status(400).json({ error: 'Invalid note payload for indexing.' });
        return;
      }
      const result = await indexSingleNote(uid, note);
      res.json({ ...result, stats: getUserIndexStats(uid) });
    } catch (err) {
      console.error('Index single note error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to index note.',
      });
    }
  });

  app.delete(
    '/api/index/note/:noteId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const rawNoteId = req.params.noteId;
      const noteId = typeof rawNoteId === 'string' ? rawNoteId.trim() : '';
      if (!ID_REGEX.test(noteId)) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }
      deleteIndexedNote(uid, noteId);
      res.json({ ok: true, stats: getUserIndexStats(uid) });
    }
  );

  // --- Document & Image Attachment Upload (<15MB) & Authenticated Download ---

  app.post(
    '/api/attachments/upload',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res, next) => {
      upload.single('file')(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: 'File exceeds the 15 MB per-document limit.',
          });
          return;
        }
        if (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid file upload request.',
          });
          return;
        }
        next();
      });
    },
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Please select a document or image to upload.' });
          return;
        }

        const noteId =
          typeof req.body?.noteId === 'string' && ID_REGEX.test(req.body.noteId.trim())
            ? req.body.noteId.trim()
            : '';

        const parsed = await parseDocumentBuffer(
          file.buffer,
          file.originalname,
          file.mimetype
        );

        const attachment = saveAttachmentFile({
          userId: uid,
          noteId,
          fileName: file.originalname,
          fileType: parsed.fileType,
          mimeType: parsed.normalizedMimeType,
          buffer: file.buffer,
          source: 'web',
        });

        res.json({
          attachment,
          extractedMarkdown: parsed.extractedMarkdown,
        });
      } catch (err) {
        console.error('Attachment upload error:', err);
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to parse uploaded document.',
        });
      }
    }
  );

  app.get(
    '/api/attachments/:attachmentId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const rawId = req.params.attachmentId;
      const attachmentId = typeof rawId === 'string' ? rawId.trim() : '';
      if (!ID_REGEX.test(attachmentId)) {
        res.status(400).json({ error: 'Invalid attachment ID.' });
        return;
      }

      const record = getAttachmentForUser(uid, attachmentId);
      if (!record) {
        res.status(404).json({ error: 'Attachment not found.' });
        return;
      }

      res.setHeader('Content-Type', record.mimeType);
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${record.fileName.replace(/"/g, '')}"`
      );
      res.sendFile(record.absolutePath);
    }
  );

  // --- Web URL Clipper Route (Authenticated) ---

  app.post('/api/notes/clip-url', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!rawUrl) {
        res.status(400).json({ error: 'Please enter a valid http:// or https:// URL to clip.' });
        return;
      }
      const clipped = await fetchAndSummarizeWebUrl(rawUrl);
      res.json(clipped);
    } catch (err) {
      console.error('URL clip error:', err);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to fetch and summarize webpage.',
      });
    }
  });

  // --- Reminders & Scheduled Tasks Routes (Malaysia Time UTC+8) ---

  app.get('/api/reminders', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    res.json({
      reminders: getUserReminders(uid),
      settings: getUserReminderSettings(uid),
      malaysiaTime: getMalaysiaDateTime(),
    });
  });

  app.post(
    '/api/reminders/cloud-sync',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const rawCloudReminders: unknown[] = Array.isArray(req.body?.cloudReminders)
          ? req.body.cloudReminders
          : [];
        const cloudReminders: CloudReminderSyncItem[] = [];

        for (const item of rawCloudReminders.slice(0, 500)) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const id = typeof obj.id === 'string' ? obj.id.trim() : '';
          const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 240) : '';
          if (!id || !ID_REGEX.test(id) || !title) continue;

          cloudReminders.push({
            id,
            title,
            dueDate: typeof obj.dueDate === 'string' ? obj.dueDate.trim() : '',
            dueTime:
              typeof obj.dueTime === 'string' && obj.dueTime.trim()
                ? obj.dueTime.trim()
                : null,
            recurrence:
              obj.recurrence === 'daily' ||
              obj.recurrence === 'weekly' ||
              obj.recurrence === 'monthly'
                ? obj.recurrence
                : 'none',
            status: obj.status === 'completed' ? 'completed' : 'pending',
            source: obj.source === 'web' ? 'web' : 'telegram',
            preNotified: Boolean(obj.preNotified),
            snoozeUntil:
              typeof obj.snoozeUntil === 'number' && obj.snoozeUntil > 0
                ? Math.floor(obj.snoozeUntil)
                : null,
            lastAlertedAt:
              typeof obj.lastAlertedAt === 'number' && obj.lastAlertedAt >= 0
                ? Math.floor(obj.lastAlertedAt)
                : 0,
            autoRetryCount:
              typeof obj.autoRetryCount === 'number' && obj.autoRetryCount >= 0
                ? Math.min(10, Math.floor(obj.autoRetryCount))
                : 0,
            awaitingResponse: Boolean(obj.awaitingResponse),
            linkedNoteId:
              typeof obj.linkedNoteId === 'string' && obj.linkedNoteId.trim()
                ? obj.linkedNoteId.trim().slice(0, 128)
                : null,
            linkedNoteTitle:
              typeof obj.linkedNoteTitle === 'string' && obj.linkedNoteTitle.trim()
                ? obj.linkedNoteTitle.trim().slice(0, 200)
                : null,
            phoneCall: Boolean(obj.phoneCall),
            createdAt:
              typeof obj.createdAt === 'number' && obj.createdAt > 0
                ? Math.floor(obj.createdAt)
                : Date.now(),
            completedAt:
              typeof obj.completedAt === 'number' && obj.completedAt > 0
                ? Math.floor(obj.completedAt)
                : null,
          });
        }

        let cloudConfig: CloudReminderConfigSyncInput | null = null;
        if (req.body?.cloudConfig && typeof req.body.cloudConfig === 'object') {
          const cfg = req.body.cloudConfig as Record<string, unknown>;
          const reminderDigestEnabled =
            typeof cfg.reminderDigestEnabled === 'boolean'
              ? cfg.reminderDigestEnabled
              : undefined;
          const todayDigestTimes = Array.isArray(cfg.todayDigestTimes)
            ? cfg.todayDigestTimes
                .filter((t: unknown): t is string => typeof t === 'string')
                .map((t: string) => t.trim())
            : ['08:00', '12:00'];
          const tomorrowDigestTime =
            typeof cfg.tomorrowDigestTime === 'string' ? cfg.tomorrowDigestTime.trim() : '22:00';
          const projectDigestEnabled =
            typeof cfg.projectDigestEnabled === 'boolean'
              ? cfg.projectDigestEnabled
              : undefined;
          const projectDigestTimes = Array.isArray(cfg.projectDigestTimes)
            ? cfg.projectDigestTimes
                .filter((t: unknown): t is string => typeof t === 'string')
                .map((t: string) => t.trim())
            : undefined;
          const scheduleUpdatedAtMs =
            typeof cfg.scheduleUpdatedAtMs === 'number' && cfg.scheduleUpdatedAtMs >= 0
              ? Math.floor(cfg.scheduleUpdatedAtMs)
              : 0;
          const telegramChatId =
            typeof cfg.telegramChatId === 'string' ? cfg.telegramChatId.trim().slice(0, 64) : '';
          const telegramUsername =
            typeof cfg.telegramUsername === 'string'
              ? cfg.telegramUsername.trim().slice(0, 64)
              : '';
          const telegramFirstName =
            typeof cfg.telegramFirstName === 'string'
              ? cfg.telegramFirstName.trim().slice(0, 120)
              : '';
          const telegramLinkedAtMs =
            typeof cfg.telegramLinkedAtMs === 'number' && cfg.telegramLinkedAtMs >= 0
              ? Math.floor(cfg.telegramLinkedAtMs)
              : 0;

          cloudConfig = {
            reminderDigestEnabled,
            todayDigestTimes,
            tomorrowDigestTime,
            projectDigestEnabled,
            projectDigestTimes,
            scheduleUpdatedAtMs,
            telegramChatId,
            telegramUsername,
            telegramFirstName,
            telegramLinkedAtMs,
          };
        }

        const ackDeletedReminderIds = Array.isArray(req.body?.ackDeletedReminderIds)
          ? req.body.ackDeletedReminderIds.filter(
              (id: unknown): id is string => typeof id === 'string' && ID_REGEX.test(id)
            )
          : [];

        const reconciled = reconcileRemindersAndConfigWithCloud(uid, {
          cloudReminders,
          cloudConfig,
          ackDeletedReminderIds,
        });

        res.json({
          ...reconciled,
          malaysiaTime: getMalaysiaDateTime(),
        });
      } catch (err) {
        console.error('Reminders cloud sync error:', err);
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed to synchronize reminders with cloud storage.',
        });
      }
    }
  );

  app.put('/api/reminders/settings', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const reminderDigestEnabled =
      typeof req.body?.reminderDigestEnabled === 'boolean'
        ? req.body.reminderDigestEnabled
        : undefined;
    const todayDigestTimes = Array.isArray(req.body?.todayDigestTimes)
      ? req.body.todayDigestTimes.filter((t: unknown): t is string => typeof t === 'string')
      : undefined;
    const tomorrowDigestTime =
      typeof req.body?.tomorrowDigestTime === 'string' ? req.body.tomorrowDigestTime.trim() : undefined;
    const projectDigestEnabled =
      typeof req.body?.projectDigestEnabled === 'boolean'
        ? req.body.projectDigestEnabled
        : undefined;
    const projectDigestTimes = Array.isArray(req.body?.projectDigestTimes)
      ? req.body.projectDigestTimes.filter((t: unknown): t is string => typeof t === 'string')
      : undefined;
    const callmebotUser =
      typeof req.body?.callmebotUser === 'string' ? req.body.callmebotUser.trim() : undefined;

    const settings = updateUserReminderSettings(uid, {
      reminderDigestEnabled,
      todayDigestTimes,
      tomorrowDigestTime,
      projectDigestEnabled,
      projectDigestTimes,
      callmebotUser,
    });

    res.json({
      settings,
      malaysiaTime: getMalaysiaDateTime(),
    });
  });

  app.post('/api/reminders', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const naturalText =
        typeof req.body?.naturalText === 'string' ? req.body.naturalText.trim() : '';
      const forcePhoneCall = Boolean(req.body?.phoneCall);

      // Support "/edit <编号或关键词> <新内容>" directly in the Web UI quick input box
      const editMatch = naturalText.match(/^\/(edit|modify|update|change)\b\s*(.*)$/is);
      if (editMatch) {
        const rawArg = (editMatch[2] || '').trim();
        const numPrefixMatch = rawArg.match(/^#?(\d+)(?:[:：，,\s]+(.*))?$/s);
        let targetToken = '';
        let editInstruction = '';

        if (numPrefixMatch) {
          targetToken = numPrefixMatch[1].trim();
          editInstruction = (numPrefixMatch[2] || '').trim();
        } else {
          const firstSpaceMatch = rawArg.match(/^(\S+)(?:\s+(.*))?$/s);
          targetToken = firstSpaceMatch ? firstSpaceMatch[1].trim() : rawArg;
          editInstruction = firstSpaceMatch ? (firstSpaceMatch[2] || '').trim() : '';
        }

        if (!targetToken || !editInstruction) {
          res.status(400).json({
            error: '用法: /edit <编号或名称> <新时间/新日期/新内容>（例如: /edit 1 明天 15:00）',
          });
          return;
        }

        const found = findPendingReminderByIndexOrQuery(uid, targetToken);
        if (!found) {
          res.status(404).json({
            error: `未找到编号或名称为 "${targetToken}" 的待办任务。`,
          });
          return;
        }

        const parsedEdit = await parseReminderEditFromText(
          {
            title: found.reminder.title,
            dueDate: found.reminder.dueDate,
            dueTime: found.reminder.dueTime,
            recurrence: found.reminder.recurrence,
          },
          editInstruction
        );

        const updatedRem = updateReminder(uid, found.reminder.id, {
          title: parsedEdit.title,
          dueDate: parsedEdit.dueDate,
          dueTime: parsedEdit.dueTime,
          recurrence: parsedEdit.recurrence,
        });

        res.json({
          created: updatedRem ? [updatedRem] : [],
          edited: updatedRem,
          reminders: getUserReminders(uid),
          settings: getUserReminderSettings(uid),
          malaysiaTime: getMalaysiaDateTime(),
        });
        return;
      }

      const created: ReminderRecord[] = [];

      if (naturalText) {
        const parsed = await parseReminderFromText(naturalText, true);
        for (const t of parsed.tasks) {
          created.push(
            createReminder({
              userId: uid,
              title: t.title,
              dueDate: t.dueDate,
              dueTime: t.dueTime,
              source: 'web',
              recurrence: t.recurrence,
              phoneCall: forcePhoneCall || Boolean(t.phoneCall),
            })
          );
        }
      } else {
        const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
        const dueDate = typeof req.body?.dueDate === 'string' ? req.body.dueDate.trim() : '';
        const dueTime =
          typeof req.body?.dueTime === 'string' && req.body.dueTime.trim()
            ? req.body.dueTime.trim()
            : null;
        const recurrence =
          req.body?.recurrence === 'daily' ||
          req.body?.recurrence === 'weekly' ||
          req.body?.recurrence === 'monthly'
            ? req.body.recurrence
            : 'none';
        if (!title) {
          res.status(400).json({ error: 'Please provide a reminder title or natural text.' });
          return;
        }
        created.push(
          createReminder({
            userId: uid,
            title,
            dueDate: dueDate || getMalaysiaDateTime().dateStr,
            dueTime,
            source: 'web',
            recurrence,
            phoneCall: forcePhoneCall,
          })
        );
      }

      res.json({
        created,
        reminders: getUserReminders(uid),
        settings: getUserReminderSettings(uid),
        malaysiaTime: getMalaysiaDateTime(),
      });
    } catch (err) {
      console.error('Create reminder error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to create reminder.',
      });
    }
  });

  app.post(
    '/api/reminders/:reminderId/snooze',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const rawId = req.params.reminderId;
      const reminderId = typeof rawId === 'string' ? rawId.trim() : '';
      if (!ID_REGEX.test(reminderId)) {
        res.status(400).json({ error: 'Invalid reminder ID.' });
        return;
      }

      const minutes =
        typeof req.body?.minutes === 'number' && Number.isFinite(req.body.minutes)
          ? Math.max(1, Math.min(24 * 60, Math.round(req.body.minutes)))
          : 5;

      const snoozed = snoozeReminderById(uid, reminderId, minutes);
      if (!snoozed) {
        res.status(404).json({ error: 'Pending reminder not found.' });
        return;
      }

      res.json({
        snoozed,
        reminders: getUserReminders(uid),
      });
    }
  );

  app.post(
    '/api/reminders/:reminderId/acknowledge',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const rawId = req.params.reminderId;
      const reminderId = typeof rawId === 'string' ? rawId.trim() : '';
      if (!ID_REGEX.test(reminderId)) {
        res.status(400).json({ error: 'Invalid reminder ID.' });
        return;
      }

      const acked = acknowledgeReminderById(uid, reminderId);
      if (!acked) {
        res.status(404).json({ error: 'Reminder not found.' });
        return;
      }

      res.json({
        acked,
        reminders: getUserReminders(uid),
      });
    }
  );

  app.patch(
    '/api/reminders/:reminderId',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const rawId = req.params.reminderId;
        const reminderId = typeof rawId === 'string' ? rawId.trim() : '';
        if (!ID_REGEX.test(reminderId)) {
          res.status(400).json({ error: 'Invalid reminder ID.' });
          return;
        }

        const hasFieldEdits =
          req.body?.title !== undefined ||
          req.body?.dueDate !== undefined ||
          req.body?.dueTime !== undefined ||
          req.body?.recurrence !== undefined ||
          typeof req.body?.editText === 'string';

        if (hasFieldEdits) {
          const existing = getReminderById(uid, reminderId);
          if (!existing) {
            res.status(404).json({ error: 'Reminder not found.' });
            return;
          }

          let updated: ReminderRecord | null = null;
          if (typeof req.body?.editText === 'string' && req.body.editText.trim()) {
            const parsedEdit = await parseReminderEditFromText(
              {
                title: existing.title,
                dueDate: existing.dueDate,
                dueTime: existing.dueTime,
                recurrence: existing.recurrence,
              },
              req.body.editText.trim()
            );
            updated = updateReminder(uid, reminderId, {
              title: parsedEdit.title,
              dueDate: parsedEdit.dueDate,
              dueTime: parsedEdit.dueTime,
              recurrence: parsedEdit.recurrence,
            });
          } else {
            updated = updateReminder(uid, reminderId, {
              title: typeof req.body?.title === 'string' ? req.body.title : undefined,
              dueDate: typeof req.body?.dueDate === 'string' ? req.body.dueDate : undefined,
              dueTime:
                req.body?.dueTime === null || req.body?.dueTime === ''
                  ? null
                  : typeof req.body?.dueTime === 'string'
                  ? req.body.dueTime
                  : undefined,
              recurrence:
                req.body?.recurrence === 'none' ||
                req.body?.recurrence === 'daily' ||
                req.body?.recurrence === 'weekly' ||
                req.body?.recurrence === 'monthly'
                  ? req.body.recurrence
                  : undefined,
            });
          }

          if (!updated) {
            res.status(404).json({ error: 'Reminder not found.' });
            return;
          }

          res.json({
            updated,
            reminders: getUserReminders(uid),
          });
          return;
        }

        const status = req.body?.status === 'completed' ? 'completed' : 'pending';
        const updated = setReminderStatus(uid, reminderId, status);
        if (!updated) {
          res.status(404).json({ error: 'Reminder not found.' });
          return;
        }

        res.json({
          updated,
          reminders: getUserReminders(uid),
        });
      } catch (err) {
        console.error('Update reminder error:', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update reminder.',
        });
      }
    }
  );

  app.delete(
    '/api/reminders/:reminderId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const rawId = req.params.reminderId;
      const reminderId = typeof rawId === 'string' ? rawId.trim() : '';
      if (!ID_REGEX.test(reminderId)) {
        res.status(400).json({ error: 'Invalid reminder ID.' });
        return;
      }

      deleteReminder(uid, reminderId);
      res.json({
        ok: true,
        reminders: getUserReminders(uid),
      });
    }
  );

  app.post(
    '/api/reminders/test-push',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const mode =
          req.body?.mode === 'weekly'
            ? 'weekly'
            : req.body?.mode === 'tomorrow'
            ? 'tomorrow'
            : 'today';
        const result = await sendImmediateReminderDigestToTelegram(uid, mode);
        res.json(result);
      } catch (err) {
        console.error('Test reminder push error:', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to push reminder digest.',
        });
      }
    }
  );

  // --- Work Projects & Project To-Do Routes (Bot #3 + Web Projects Workspace) ---

  app.get('/api/projects', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    res.json({
      projects: getUserProjects(uid),
      tasks: getUserProjectTasks(uid),
      malaysiaTime: getMalaysiaDateTime(),
    });
  });

  app.post('/api/projects', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name) {
        res.status(400).json({ error: '请输入项目名称（例如：b2c）。' });
        return;
      }
      const { project, createdNew } = findOrCreateProjectByName(uid, name);
      res.json({
        project,
        createdNew,
        isNew: createdNew,
        projects: getUserProjects(uid),
        tasks: getUserProjectTasks(uid),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to create project.',
      });
    }
  });

  app.patch(
    '/api/projects/:projectId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const projectId =
        typeof req.params.projectId === 'string' ? req.params.projectId.trim() : '';
      if (!ID_REGEX.test(projectId)) {
        res.status(400).json({ error: 'Invalid project ID.' });
        return;
      }
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name) {
        res.status(400).json({ error: '项目名称不能为空。' });
        return;
      }
      const updated = renameProject(uid, projectId, name);
      if (!updated) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json({
        project: updated,
        projects: getUserProjects(uid),
        tasks: getUserProjectTasks(uid),
      });
    }
  );

  app.delete(
    '/api/projects/:projectId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const projectId =
        typeof req.params.projectId === 'string' ? req.params.projectId.trim() : '';
      if (!ID_REGEX.test(projectId)) {
        res.status(400).json({ error: 'Invalid project ID.' });
        return;
      }
      deleteProject(uid, projectId);
      res.json({
        ok: true,
        projects: getUserProjects(uid),
        tasks: getUserProjectTasks(uid),
      });
    }
  );

  app.post(
    '/api/projects/tasks',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const naturalText =
          typeof req.body?.naturalText === 'string' ? req.body.naturalText.trim() : '';

        // Support "/edit 1-1 <新内容>" directly in the Web UI quick input bar
        const editMatch = naturalText.match(
          /^\/(edit|modify|update|change)\b\s*(#?p?\d+\s*[-_.]\s*\d+)\s+(.+)$/is
        );
        if (editMatch) {
          const refCode = editMatch[2].trim();
          const editInstr = editMatch[3].trim();
          const existing = findPendingProjectTaskByCode(uid, refCode);
          if (!existing) {
            res.status(404).json({ error: `未找到编号为 "${refCode}" 的项目待办。` });
            return;
          }
          const existingProjects = getUserProjects(uid);
          const parsedEdit = await parseProjectTaskEditFromText(
            {
              projectName: existing.projectName,
              title: existing.title,
              dueDate: existing.dueDate,
              dueTime: existing.dueTime,
            },
            editInstr,
            existingProjects.map((p) => p.name)
          );
          let targetProjectId = existing.projectId;
          if (
            parsedEdit.projectName &&
            parsedEdit.projectName.toLowerCase() !== existing.projectName.toLowerCase()
          ) {
            targetProjectId = findOrCreateProjectByName(uid, parsedEdit.projectName).project.id;
          }
          const updated = updateProjectTask(uid, existing.id, {
            projectId: targetProjectId,
            title: parsedEdit.title,
            dueDate: parsedEdit.dueDate,
            dueTime: parsedEdit.dueTime,
          });
          res.json({
            created: updated ? [updated] : [],
            projects: getUserProjects(uid),
            tasks: getUserProjectTasks(uid),
            malaysiaTime: getMalaysiaDateTime(),
          });
          return;
        }

        const created: ProjectTaskRecord[] = [];
        if (naturalText) {
          const existingProjects = getUserProjects(uid);
          const parsedList = await parseProjectTasksFromText(
            naturalText,
            existingProjects.map((p) => p.name)
          );
          if (parsedList.length === 0) {
            res.status(400).json({
              error:
                '未能识别项目与待办内容。请输入如：“b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。”',
            });
            return;
          }
          for (const item of parsedList) {
            const resTask = createProjectTask({
              userId: uid,
              projectName: item.projectName,
              title: item.title,
              dueDate: item.dueDate,
              dueTime: item.dueTime,
              source: 'web',
            });
            created.push(resTask.task);
          }
        } else {
          const projectId =
            typeof req.body?.projectId === 'string' && ID_REGEX.test(req.body.projectId.trim())
              ? req.body.projectId.trim()
              : undefined;
          const projectName =
            typeof req.body?.projectName === 'string' ? req.body.projectName.trim() : '';
          const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
          const dueDate =
            typeof req.body?.dueDate === 'string' && req.body.dueDate.trim()
              ? req.body.dueDate.trim()
              : null;
          const dueTime =
            typeof req.body?.dueTime === 'string' && req.body.dueTime.trim()
              ? req.body.dueTime.trim()
              : null;

          if (!title) {
            res.status(400).json({ error: '请输入待办事项内容。' });
            return;
          }
          const resTask = createProjectTask({
            userId: uid,
            projectId,
            projectName: projectName || 'General',
            title,
            dueDate,
            dueTime,
            source: 'web',
          });
          created.push(resTask.task);
        }

        res.json({
          created,
          projects: getUserProjects(uid),
          tasks: getUserProjectTasks(uid),
          malaysiaTime: getMalaysiaDateTime(),
        });
      } catch (err) {
        console.error('Create project task error:', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to create project task.',
        });
      }
    }
  );

  app.patch(
    '/api/projects/tasks/:taskId',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const taskId = typeof req.params.taskId === 'string' ? req.params.taskId.trim() : '';
        if (!ID_REGEX.test(taskId)) {
          res.status(400).json({ error: 'Invalid task ID.' });
          return;
        }

        const hasFieldEdits =
          req.body?.projectId !== undefined ||
          req.body?.title !== undefined ||
          req.body?.dueDate !== undefined ||
          req.body?.dueTime !== undefined ||
          req.body?.clearDeadline !== undefined ||
          typeof req.body?.editText === 'string';

        if (hasFieldEdits) {
          const existing = getProjectTaskById(uid, taskId);
          if (!existing) {
            res.status(404).json({ error: 'Project task not found.' });
            return;
          }

          let updated: ProjectTaskRecord | null = null;
          if (typeof req.body?.editText === 'string' && req.body.editText.trim()) {
            const projects = getUserProjects(uid);
            const parsedEdit = await parseProjectTaskEditFromText(
              {
                projectName: existing.projectName,
                title: existing.title,
                dueDate: existing.dueDate,
                dueTime: existing.dueTime,
              },
              req.body.editText.trim(),
              projects.map((p) => p.name)
            );
            let targetProjectId = existing.projectId;
            if (
              parsedEdit.projectName &&
              parsedEdit.projectName.toLowerCase() !== existing.projectName.toLowerCase()
            ) {
              targetProjectId = findOrCreateProjectByName(uid, parsedEdit.projectName).project.id;
            }
            updated = updateProjectTask(uid, taskId, {
              projectId: targetProjectId,
              title: parsedEdit.title,
              dueDate: parsedEdit.dueDate,
              dueTime: parsedEdit.dueTime,
            });
          } else {
            const shouldClearDeadline = Boolean(req.body?.clearDeadline);
            updated = updateProjectTask(uid, taskId, {
              projectId:
                typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : undefined,
              title: typeof req.body?.title === 'string' ? req.body.title : undefined,
              dueDate: shouldClearDeadline
                ? null
                : req.body?.dueDate === null || req.body?.dueDate === ''
                ? null
                : typeof req.body?.dueDate === 'string'
                ? req.body.dueDate
                : undefined,
              dueTime: shouldClearDeadline
                ? null
                : req.body?.dueTime === null || req.body?.dueTime === ''
                ? null
                : typeof req.body?.dueTime === 'string'
                ? req.body.dueTime
                : undefined,
            });
          }

          if (!updated) {
            res.status(404).json({ error: 'Project task not found.' });
            return;
          }

          res.json({
            updated,
            projects: getUserProjects(uid),
            tasks: getUserProjectTasks(uid),
          });
          return;
        }

        const status = req.body?.status === 'completed' ? 'completed' : 'pending';
        const updated = setProjectTaskStatus(uid, taskId, status);
        if (!updated) {
          res.status(404).json({ error: 'Project task not found.' });
          return;
        }

        res.json({
          updated,
          projects: getUserProjects(uid),
          tasks: getUserProjectTasks(uid),
        });
      } catch (err) {
        console.error('Update project task error:', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update project task.',
        });
      }
    }
  );

  app.delete(
    '/api/projects/tasks/:taskId',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const taskId = typeof req.params.taskId === 'string' ? req.params.taskId.trim() : '';
      if (!ID_REGEX.test(taskId)) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }
      deleteProjectTask(uid, taskId);
      res.json({
        ok: true,
        projects: getUserProjects(uid),
        tasks: getUserProjectTasks(uid),
      });
    }
  );

  app.post(
    '/api/projects/tasks/:taskId/snooze',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const taskId = typeof req.params.taskId === 'string' ? req.params.taskId.trim() : '';
      if (!ID_REGEX.test(taskId)) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }
      const minutes =
        typeof req.body?.minutes === 'number' && Number.isFinite(req.body.minutes)
          ? Math.max(1, Math.min(24 * 60, Math.round(req.body.minutes)))
          : 5;
      const snoozed = snoozeProjectTaskById(uid, taskId, minutes);
      if (!snoozed) {
        res.status(404).json({ error: 'Project task not found.' });
        return;
      }
      res.json({
        snoozed,
        projects: getUserProjects(uid),
        tasks: getUserProjectTasks(uid),
      });
    }
  );

  app.post(
    '/api/projects/test-push',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const result = await sendImmediateProjectDigestToTelegram(uid);
        res.json(result);
      } catch (err) {
        console.error('Test project digest push error:', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to push project morning digest.',
        });
      }
    }
  );

  // --- Contextual Q&A Route (Authenticated, Free-Tier gemini-3.1-flash-lite) ---

  app.post('/api/qa/ask', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      const scopeCollection =
        typeof req.body?.scopeCollection === 'string' && req.body.scopeCollection.trim()
          ? req.body.scopeCollection.trim().slice(0, 60)
          : 'all';
      const strictGrounding = req.body?.strictGrounding !== false;

      if (!question || question.length > 4000) {
        res
          .status(400)
          .json({ error: 'Please enter a question between 1 and 4,000 characters.' });
        return;
      }

      const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
      const history: ConversationTurn[] = rawHistory
        .slice(-6)
        .filter(
          (item: unknown): item is ConversationTurn =>
            Boolean(item) &&
            typeof item === 'object' &&
            ((item as ConversationTurn).role === 'user' ||
              (item as ConversationTurn).role === 'assistant') &&
            typeof (item as ConversationTurn).content === 'string'
        )
        .map((item: ConversationTurn) => ({
          role: item.role,
          content: item.content.slice(0, 2000),
        }));

      const sources = await retrieveRelevantChunks(uid, question, scopeCollection, 6);
      const { answer, usedCitationIndices, model } = await generateGroundedAnswer({
        question,
        sources,
        history,
        strictGrounding,
        channel: 'web',
      });

      const returnedCitations =
        usedCitationIndices.length > 0
          ? sources.filter((s) => usedCitationIndices.includes(s.index))
          : sources.slice(0, 3);

      res.json({
        answer,
        citations: returnedCitations,
        allRetrievedCount: sources.length,
        model,
      });
    } catch (err) {
      console.error('Q&A generation error:', err);
      const message = err instanceof Error ? err.message : 'Failed to generate answer.';
      res.status(500).json({ error: message });
    }
  });

  // --- Telegram Management & Cloud Sync Routes (Authenticated) ---

  app.get('/api/telegram/status', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const [botInfo, stats] = await Promise.all([
        getTelegramBotInfo(),
        Promise.resolve(getUserIndexStats(uid)),
      ]);
      const linkedAccounts = getTelegramLinksByUser(uid);
      const linkedAccount = linkedAccounts[0] || getTelegramLinkByUser(uid);
      const activeCode = getActivePairingCode(uid);
      const recentActivity = getRecentTelegramActivity(uid, 10);

      res.json({
        bot: botInfo,
        stats,
        linkedAccount,
        linkedAccounts,
        activeCode,
        recentActivity,
      });
    } catch (err) {
      console.error('Telegram status error:', err);
      res.status(500).json({ error: 'Unable to load Telegram bot status.' });
    }
  });

  app.get(
    '/api/telegram/pending-sync',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      res.json(getPendingTelegramSync(uid));
    }
  );

  app.post(
    '/api/telegram/ack-sync',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const noteIds = Array.isArray(req.body?.noteIds)
        ? req.body.noteIds.filter(
            (id: unknown): id is string => typeof id === 'string' && ID_REGEX.test(id)
          )
        : [];
      const collections = Array.isArray(req.body?.collections)
        ? req.body.collections
            .filter((c: unknown): c is string => typeof c === 'string' && c.trim().length > 0)
            .map((c: string) => c.trim().slice(0, 60))
        : [];

      ackPendingTelegramSync(uid, noteIds, collections);
      res.json({ ok: true });
    }
  );

  app.post('/api/telegram/register-webhook', requireFirebaseAuth, async (_req, res) => {
    try {
      const result = await registerTelegramWebhook();
      res.json(result);
    } catch (err) {
      console.error('Register webhook error:', err);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to register Telegram webhook.',
      });
    }
  });

  app.post('/api/telegram/polling', requireFirebaseAuth, async (req, res) => {
    try {
      const enabled = req.body?.enabled !== false;
      if (enabled) {
        const result = await startTelegramPolling();
        res.json(result);
      } else {
        stopTelegramPolling();
        res.json({ pollingActive: false });
      }
    } catch (err) {
      console.error('Toggle polling error:', err);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update Telegram polling state.',
      });
    }
  });

  app.post(
    '/api/telegram/pairing-code',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const pairing = createPairingCode(uid);
      res.json(pairing);
    }
  );

  app.post('/api/telegram/unlink', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const chatId =
      typeof req.body?.chatId === 'string' && req.body.chatId.trim()
        ? req.body.chatId.trim()
        : undefined;
    unlinkTelegramByUser(uid, chatId);
    const linkedAccounts = getTelegramLinksByUser(uid);
    res.json({
      ok: true,
      linkedAccount: linkedAccounts[0] || null,
      linkedAccounts,
    });
  });

  app.post(
    '/api/telegram/simulate',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
        const botRole =
          req.body?.botRole === 'agent'
            ? 'agent'
            : req.body?.botRole === 'project'
            ? 'project'
            : req.body?.botRole === 'reminder'
            ? 'reminder'
            : req.body?.botRole === 'knowledge'
            ? 'knowledge'
            : 'unified';
        if (!text || text.length > 4000) {
          res.status(400).json({ error: 'Please enter a Telegram message or command.' });
          return;
        }

        const reply = await processTelegramMessage({
          chatId: 'sandbox',
          username: req.user!.name,
          firstName: req.user!.name,
          text,
          isSimulated: true,
          simulatedUserId: uid,
          botRole,
        });

        res.json({
          replyText: reply.plainText,
          extraMessages: (reply.extraMessages || []).map((m) => m.plainText),
          citations: reply.citations,
          recentActivity: getRecentTelegramActivity(uid, 10),
        });
      } catch (err) {
        console.error('Telegram simulation error:', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Telegram simulation failed.',
        });
      }
    }
  );

  app.post(
    '/api/telegram/simulate-upload',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res, next) => {
      upload.single('file')(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: 'File exceeds the 15 MB per-document limit.',
          });
          return;
        }
        if (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid file upload request.',
          });
          return;
        }
        next();
      });
    },
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.user!.uid;
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Please choose a file (<15MB) to send to the bot.' });
          return;
        }

        const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim() : '';
        const botRole =
          req.body?.botRole === 'agent'
            ? 'agent'
            : req.body?.botRole === 'project'
            ? 'project'
            : req.body?.botRole === 'reminder'
            ? 'reminder'
            : req.body?.botRole === 'knowledge'
            ? 'knowledge'
            : 'unified';

        const lowerMime = (file.mimetype || '').toLowerCase();
        const lowerName = (file.originalname || '').toLowerCase();
        const isVoiceOrAudio =
          req.body?.isVoice === 'true' ||
          lowerMime.startsWith('audio/') ||
          /\.(ogg|oga|opus|mp3|wav|m4a|webm)$/.test(lowerName);

        const reply = isVoiceOrAudio
          ? await processTelegramVoiceMessage({
              chatId: 'sandbox',
              username: req.user!.name,
              firstName: req.user!.name,
              caption,
              mimeType: file.mimetype || 'audio/ogg',
              fileSize: file.size,
              botRole,
              isSimulated: true,
              simulatedUserId: uid,
              simulatedBuffer: file.buffer,
              simulatedFileName: file.originalname,
            })
          : await processTelegramFileUpload({
              chatId: 'sandbox',
              username: req.user!.name,
              firstName: req.user!.name,
              caption,
              botRole,
              isSimulated: true,
              simulatedUserId: uid,
              simulatedBuffer: file.buffer,
              simulatedFileName: file.originalname,
              simulatedMimeType: file.mimetype,
            });

        res.json({
          replyText: reply.plainText,
          extraMessages: (reply.extraMessages || []).map((m) => m.plainText),
          citations: reply.citations,
          recentActivity: getRecentTelegramActivity(uid, 10),
        });
      } catch (err) {
        console.error('Telegram file upload simulation error:', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Telegram file upload simulation failed.',
        });
      }
    }
  );

  // --- Live Telegram Bot #1 Webhook (Knowledge Base / Unified Bot) ---

  app.post('/api/telegram/webhook', async (req, res) => {
    const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
    const tokenValue = Array.isArray(headerSecret) ? headerSecret[0] : headerSecret;

    if (!verifyWebhookSecretHeader(tokenValue, 'primary')) {
      res.status(401).json({ error: 'Unauthorized webhook request.' });
      return;
    }

    res.status(200).json({ ok: true });

    try {
      if (req.body?.message) {
        await handleIncomingTelegramPayload(req.body.message, 'primary');
      } else if (req.body?.callback_query) {
        await handleIncomingTelegramCallbackQuery(req.body.callback_query, 'primary');
      } else if (req.body?.my_chat_member) {
        await handleIncomingTelegramChatMember(req.body.my_chat_member, 'primary');
      }
    } catch (err) {
      console.error('Telegram primary webhook handling error:', err);
    }
  });

  // --- Live Telegram Bot #2 Webhook (Dedicated Smart Reminder Bot) ---

  app.post('/api/telegram/webhook-reminder', async (req, res) => {
    const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
    const tokenValue = Array.isArray(headerSecret) ? headerSecret[0] : headerSecret;

    if (!verifyWebhookSecretHeader(tokenValue, 'reminder')) {
      res.status(401).json({ error: 'Unauthorized reminder webhook request.' });
      return;
    }

    res.status(200).json({ ok: true });

    try {
      if (req.body?.message) {
        await handleIncomingTelegramPayload(req.body.message, 'reminder');
      } else if (req.body?.callback_query) {
        await handleIncomingTelegramCallbackQuery(req.body.callback_query, 'reminder');
      } else if (req.body?.my_chat_member) {
        await handleIncomingTelegramChatMember(req.body.my_chat_member, 'reminder');
      }
    } catch (err) {
      console.error('Telegram reminder webhook handling error:', err);
    }
  });

  // --- Live Telegram Bot #3 Webhook (Dedicated Work Project To-Do Bot) ---

  app.post('/api/telegram/webhook-project', async (req, res) => {
    const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
    const tokenValue = Array.isArray(headerSecret) ? headerSecret[0] : headerSecret;

    if (!verifyWebhookSecretHeader(tokenValue, 'project')) {
      res.status(401).json({ error: 'Unauthorized project webhook request.' });
      return;
    }

    res.status(200).json({ ok: true });

    try {
      if (req.body?.message) {
        await handleIncomingTelegramPayload(req.body.message, 'project');
      } else if (req.body?.callback_query) {
        await handleIncomingTelegramCallbackQuery(req.body.callback_query, 'project');
      } else if (req.body?.my_chat_member) {
        await handleIncomingTelegramChatMember(req.body.my_chat_member, 'project');
      }
    } catch (err) {
      console.error('Telegram project webhook handling error:', err);
    }
  });

  // --- Live Telegram Bot #4 Webhook (Full-Freedom Conversational AI Agent Bot) ---

  app.post('/api/telegram/webhook-agent', async (req, res) => {
    const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
    const tokenValue = Array.isArray(headerSecret) ? headerSecret[0] : headerSecret;

    if (!verifyWebhookSecretHeader(tokenValue, 'agent')) {
      res.status(401).json({ error: 'Unauthorized agent webhook request.' });
      return;
    }

    res.status(200).json({ ok: true });

    try {
      if (req.body?.message) {
        await handleIncomingTelegramPayload(req.body.message, 'agent');
      } else if (req.body?.callback_query) {
        await handleIncomingTelegramCallbackQuery(req.body.callback_query, 'agent');
      } else if (req.body?.my_chat_member) {
        await handleIncomingTelegramChatMember(req.body.my_chat_member, 'agent');
      }
    } catch (err) {
      console.error('Telegram agent webhook handling error:', err);
    }
  });

  // --- Unified System & AI Settings Endpoints ---

  app.get('/api/settings', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.uid;
      const system = getPublicSystemSettings();
      const reminderSettings = getUserReminderSettings(userId);
      const database = getDatabaseEngineStatus();
      const botInfo = await getTelegramBotInfo();
      res.json({
        system,
        reminderSettings,
        database,
        botInfo,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not load settings.';
      res.status(500).json({ error: message });
    }
  });

  app.put('/api/settings', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.uid;
      const body = (req.body || {}) as UpdateSystemSettingsInput & {
        reminderDigestEnabled?: boolean;
        todayDigestTimes?: string[];
        tomorrowDigestTime?: string;
        projectDigestEnabled?: boolean;
        projectDigestTimes?: string[];
        callmebotUser?: string;
      };

      const { settings, telegramTokensChanged } = updateSystemSettings(body);
      syncActiveGeminiModelFromSettings();

      if (
        typeof body.reminderDigestEnabled === 'boolean' ||
        Array.isArray(body.todayDigestTimes) ||
        typeof body.tomorrowDigestTime === 'string' ||
        typeof body.projectDigestEnabled === 'boolean' ||
        Array.isArray(body.projectDigestTimes) ||
        typeof body.callmebotUser === 'string'
      ) {
        updateUserReminderSettings(userId, {
          reminderDigestEnabled:
            typeof body.reminderDigestEnabled === 'boolean'
              ? body.reminderDigestEnabled
              : undefined,
          todayDigestTimes: Array.isArray(body.todayDigestTimes)
            ? body.todayDigestTimes
            : undefined,
          tomorrowDigestTime:
            typeof body.tomorrowDigestTime === 'string'
              ? body.tomorrowDigestTime
              : undefined,
          projectDigestEnabled:
            typeof body.projectDigestEnabled === 'boolean'
              ? body.projectDigestEnabled
              : undefined,
          projectDigestTimes: Array.isArray(body.projectDigestTimes)
            ? body.projectDigestTimes
            : undefined,
          callmebotUser:
            typeof body.callmebotUser === 'string' ? body.callmebotUser : undefined,
        });
      }

      // If Telegram Bot tokens changed on a local server, hot-reload polling automatically
      const appUrl = (process.env.APP_URL || '').trim();
      const isAiStudioCloudPreview = appUrl.includes('.run.app');
      if (telegramTokensChanged && !isAiStudioCloudPreview) {
        stopTelegramPolling();
        if (
          getTelegramToken() ||
          getReminderTelegramToken() ||
          getProjectTelegramToken() ||
          getAgentTelegramToken()
        ) {
          await startTelegramPolling().catch((err) => {
            console.warn('Telegram hot-reload polling warning:', err);
          });
        }
      }

      const reminderSettings = getUserReminderSettings(userId);
      const database = getDatabaseEngineStatus();
      const botInfo = await getTelegramBotInfo();

      res.json({
        system: settings,
        reminderSettings,
        database,
        botInfo,
        telegramReloaded: telegramTokensChanged && !isAiStudioCloudPreview,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save settings.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/settings/test-ai', requireFirebaseAuth, async (_req: AuthenticatedRequest, res) => {
    try {
      const result = await testActiveAiConnection();
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI connection test failed.';
      res.status(400).json({ error: message });
    }
  });

  app.put('/api/settings/account', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { displayName, newPassword } = (req.body || {}) as {
        displayName?: string;
        newPassword?: string;
      };
      const updatedUser = updateAdminAccountCredentials({ displayName, newPassword });
      const token = await signLocalJwt({
        uid: updatedUser.uid,
        email: updatedUser.email,
        name: updatedUser.displayName,
      });
      res.json({
        token,
        user: {
          uid: updatedUser.uid,
          email: updatedUser.email,
          displayName: updatedUser.displayName,
          collections: updatedUser.collections,
          createdAt: updatedUser.createdAt,
          updatedAt: updatedUser.updatedAt,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not update account.';
      res.status(400).json({ error: message });
    }
  });

  // --- Vite Middleware / Static Production Assets ---

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KnowledgeBot server listening on http://0.0.0.0:${PORT}`);
    const appUrl = (process.env.APP_URL || '').trim();
    const isAiStudioCloudPreview = appUrl.includes('.run.app');
    const hasLinkedTelegramChats = getAllTelegramLinks().length > 0;
    const isLocalServerUrl =
      !isAiStudioCloudPreview &&
      (!appUrl ||
        appUrl.startsWith('http://localhost') ||
        appUrl.startsWith('http://127.0.0.1') ||
        appUrl.startsWith('http://192.168.') ||
        appUrl.startsWith('http://10.') ||
        process.env.TELEGRAM_USE_POLLING === 'true');

    startReminderScheduler();

    if (
      (isLocalServerUrl || hasLinkedTelegramChats) &&
      process.env.TELEGRAM_DISABLE_POLLING !== 'true' &&
      (getTelegramToken() ||
        getReminderTelegramToken() ||
        getProjectTelegramToken() ||
        getAgentTelegramToken())
    ) {
      void startTelegramPolling().catch((err) => {
        console.warn(
          'Auto-start Telegram polling skipped:',
          err instanceof Error ? err.message : err
        );
      });
    } else {
      stopTelegramPolling();
      console.log(
        '[Telegram] Auto-polling stopped in AI Studio preview (no linked chats yet) so your Local Server has exclusive Bot connection.'
      );
    }
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
