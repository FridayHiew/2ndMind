import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { embedTexts, type NoteAttachmentRef, type RetrievedSource } from './gemini.ts';
import {
  initPostgresAndHydrate,
  isPostgresConfigured,
  isPostgresConnected,
  schedulePostgresSync,
  type PostgresSnapshotPayload,
} from './pgSync.ts';

const dataDir = path.resolve(process.cwd(), 'data');
export const uploadsDir = path.resolve(dataDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });
const dbPath = path.resolve(dataDir, 'knowledge_index.db');

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS indexed_notes (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    title TEXT NOT NULL,
    collection TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    attachments_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (user_id, note_id)
  );

  CREATE TABLE IF NOT EXISTS note_chunks (
    chunk_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    note_title TEXT NOT NULL,
    collection TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    excerpt TEXT NOT NULL,
    embedding_json TEXT NOT NULL,
    attachments_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE INDEX IF NOT EXISTS idx_chunks_user ON note_chunks(user_id);
  CREATE INDEX IF NOT EXISTS idx_chunks_user_note ON note_chunks(user_id, note_id);
  CREATE INDEX IF NOT EXISTS idx_chunks_user_collection ON note_chunks(user_id, collection);

  CREATE TABLE IF NOT EXISTS note_attachments (
    attachment_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL,
    file_type TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    source TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    uploaded_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_attachments_user ON note_attachments(user_id);

  CREATE TABLE IF NOT EXISTS pending_telegram_notes (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    collection TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    attachments_json TEXT NOT NULL,
    is_update INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, note_id)
  );

  CREATE TABLE IF NOT EXISTS pending_telegram_collections (
    user_id TEXT NOT NULL,
    collection_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, collection_name)
  );

  CREATE TABLE IF NOT EXISTS telegram_links (
    user_id TEXT NOT NULL,
    chat_id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    first_name TEXT NOT NULL,
    linked_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_telegram_links_user ON telegram_links(user_id, linked_at DESC);

  CREATE TABLE IF NOT EXISTS telegram_pairing_codes (
    code TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS telegram_activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    question TEXT NOT NULL,
    answer_preview TEXT NOT NULL,
    citation_count INTEGER NOT NULL,
    is_simulated INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_tg_activity_user ON telegram_activity(user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS reminders (
    reminder_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    due_date TEXT NOT NULL,
    due_time TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    source TEXT NOT NULL DEFAULT 'telegram',
    pre_notified INTEGER NOT NULL DEFAULT 0,
    snooze_until INTEGER,
    last_alerted_at INTEGER NOT NULL DEFAULT 0,
    auto_retry_count INTEGER NOT NULL DEFAULT 0,
    awaiting_response INTEGER NOT NULL DEFAULT 0,
    recurrence TEXT NOT NULL DEFAULT 'none',
    linked_note_id TEXT,
    linked_note_title TEXT,
    phone_call INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_reminders_user_status_date ON reminders(user_id, status, due_date);

  CREATE TABLE IF NOT EXISTS reminder_digest_log (
    user_id TEXT NOT NULL,
    date_str TEXT NOT NULL,
    slot TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, date_str, slot)
  );

  CREATE TABLE IF NOT EXISTS reminder_settings (
    user_id TEXT PRIMARY KEY,
    today_digest_times_json TEXT NOT NULL DEFAULT '["08:00","12:00"]',
    tomorrow_digest_time TEXT NOT NULL DEFAULT '22:00',
    callmebot_user TEXT NOT NULL DEFAULT '',
    reminder_digest_enabled INTEGER NOT NULL DEFAULT 1,
    project_digest_enabled INTEGER NOT NULL DEFAULT 1,
    project_digest_times_json TEXT NOT NULL DEFAULT '["09:00"]',
    telegram_unlinked_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pending_deleted_reminders (
    user_id TEXT NOT NULL,
    reminder_id TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, reminder_id)
  );

  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL DEFAULT 'User',
    password_hash TEXT NOT NULL DEFAULT '',
    collections_json TEXT NOT NULL DEFAULT '["General","Research","Work","Reading Notes"]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_threads (
    chat_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    scope_collection TEXT NOT NULL DEFAULT 'all',
    strict_grounding INTEGER NOT NULL DEFAULT 1,
    message_count INTEGER NOT NULL DEFAULT 0,
    last_message_preview TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_chat_threads_user ON chat_threads(user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS chat_messages (
    message_id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_chat_messages_thread ON chat_messages(user_id, chat_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS work_projects (
    project_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    project_number INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_work_projects_user ON work_projects(user_id, project_number ASC);

  CREATE TABLE IF NOT EXISTS project_tasks (
    task_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    due_date TEXT,
    due_time TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    source TEXT NOT NULL DEFAULT 'telegram',
    pre_notified INTEGER NOT NULL DEFAULT 0,
    snooze_until INTEGER,
    last_alerted_at INTEGER NOT NULL DEFAULT 0,
    auto_retry_count INTEGER NOT NULL DEFAULT 0,
    awaiting_response INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_project_tasks_user ON project_tasks(user_id, project_id, status);

  CREATE TABLE IF NOT EXISTS agent_messages (
    message_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_agent_messages_user ON agent_messages(user_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS agent_pending_actions (
    action_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_agent_pending_actions_user ON agent_pending_actions(user_id, status, created_at ASC);
`);

// Safe schema migration for pre-existing tables
function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('indexed_notes', 'content', "TEXT NOT NULL DEFAULT ''");
ensureColumn('indexed_notes', 'attachments_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('indexed_notes', 'created_at', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('indexed_notes', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('note_chunks', 'attachments_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('reminders', 'snooze_until', 'INTEGER');
ensureColumn('reminders', 'last_alerted_at', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('reminders', 'auto_retry_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('reminders', 'awaiting_response', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('reminders', 'recurrence', "TEXT NOT NULL DEFAULT 'none'");
ensureColumn('reminders', 'linked_note_id', 'TEXT');
ensureColumn('reminders', 'linked_note_title', 'TEXT');
ensureColumn('reminders', 'phone_call', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('reminder_settings', 'callmebot_user', "TEXT NOT NULL DEFAULT ''");
ensureColumn('reminder_settings', 'reminder_digest_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('reminder_settings', 'project_digest_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('reminder_settings', 'project_digest_times_json', `TEXT NOT NULL DEFAULT '["09:00"]'`);
ensureColumn('reminder_settings', 'telegram_unlinked_at', 'INTEGER NOT NULL DEFAULT 0');

// Migrate pre-existing telegram_links table if user_id was the PRIMARY KEY (so 1 user can link multiple Telegram accounts & groups)
try {
  const tgCols = db.prepare('PRAGMA table_info(telegram_links)').all() as Array<{
    name: string;
    pk: number;
  }>;
  const userIdPk = tgCols.find((c) => c.name === 'user_id')?.pk === 1;
  if (userIdPk) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_links_v2 (
        user_id TEXT NOT NULL,
        chat_id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        first_name TEXT NOT NULL,
        linked_at INTEGER NOT NULL
      );
      INSERT OR REPLACE INTO telegram_links_v2 (user_id, chat_id, username, first_name, linked_at)
        SELECT user_id, chat_id, username, first_name, linked_at FROM telegram_links;
      DROP TABLE telegram_links;
      ALTER TABLE telegram_links_v2 RENAME TO telegram_links;
      CREATE INDEX IF NOT EXISTS idx_telegram_links_user ON telegram_links(user_id, linked_at DESC);
    `);
  }
} catch (err) {
  console.warn('telegram_links schema migration check:', err);
}

const persistentBackupPath = path.join(dataDir, 'persistent_state_backup.json');
const legacyPersistentBackupPath = path.resolve(
  process.cwd(),
  'server',
  'persistent_reminders_state.json'
);

const REMINDER_COLUMNS = `reminder_id, user_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, recurrence, linked_note_id, linked_note_title, phone_call, created_at, completed_at`;

interface PersistentBackupState extends PostgresSnapshotPayload {
  pendingDeletedReminders?: Array<{
    user_id: string;
    reminder_id: string;
    deleted_at: number;
  }>;
}

export function savePersistentBackupSnapshot(): void {
  try {
    const users = db
      .prepare(
        'SELECT user_id, email, display_name, password_hash, collections_json, created_at, updated_at FROM users'
      )
      .all() as PersistentBackupState['users'];
    const indexedNotes = db
      .prepare(
        'SELECT user_id, note_id, title, collection, tags_json, content_hash, updated_at, created_at, pinned, content, attachments_json FROM indexed_notes'
      )
      .all() as PersistentBackupState['indexedNotes'];
    const chatThreads = db
      .prepare(
        'SELECT chat_id, user_id, title, scope_collection, strict_grounding, message_count, last_message_preview, created_at, updated_at FROM chat_threads'
      )
      .all() as PersistentBackupState['chatThreads'];
    const chatMessages = db
      .prepare(
        'SELECT message_id, chat_id, user_id, role, content, citations_json, created_at FROM chat_messages'
      )
      .all() as PersistentBackupState['chatMessages'];
    const telegramLinks = db
      .prepare('SELECT user_id, chat_id, username, first_name, linked_at FROM telegram_links')
      .all() as PersistentBackupState['telegramLinks'];
    const reminderSettings = db
      .prepare(
        'SELECT user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, telegram_unlinked_at, updated_at FROM reminder_settings'
      )
      .all() as PersistentBackupState['reminderSettings'];
    const reminders = db
      .prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders`)
      .all() as RawReminderRow[];
    const pendingDeletedReminders = db
      .prepare('SELECT user_id, reminder_id, deleted_at FROM pending_deleted_reminders')
      .all() as PersistentBackupState['pendingDeletedReminders'];
    const workProjects = db
      .prepare('SELECT project_id, user_id, project_number, name, created_at, updated_at FROM work_projects')
      .all() as PersistentBackupState['workProjects'];
    const projectTasks = db
      .prepare(
        'SELECT task_id, user_id, project_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, created_at, completed_at FROM project_tasks'
      )
      .all() as PersistentBackupState['projectTasks'];
    const agentMessages = db
      .prepare('SELECT message_id, user_id, role, content, created_at FROM agent_messages')
      .all() as PersistentBackupState['agentMessages'];
    const agentPendingActions = db
      .prepare(
        'SELECT action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at FROM agent_pending_actions'
      )
      .all() as PersistentBackupState['agentPendingActions'];

    const payload: PersistentBackupState = {
      users,
      indexedNotes,
      chatThreads,
      chatMessages,
      telegramLinks,
      reminderSettings,
      reminders,
      pendingDeletedReminders,
      workProjects,
      projectTasks,
      agentMessages,
      agentPendingActions,
    };
    const tmpPath = `${persistentBackupPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, persistentBackupPath);

    schedulePostgresSync(payload);
  } catch (err) {
    console.warn('Could not write persistent state backup:', err);
  }
}

function restoreStateFromPersistentBackup(): void {
  try {
    const sourcePath = fs.existsSync(persistentBackupPath)
      ? persistentBackupPath
      : fs.existsSync(legacyPersistentBackupPath)
      ? legacyPersistentBackupPath
      : null;
    if (!sourcePath) return;
    const raw = fs.readFileSync(sourcePath, 'utf-8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw) as PersistentBackupState;

    const tx = db.transaction(() => {
      const deletedSet = new Set<string>();
      if (Array.isArray(parsed.pendingDeletedReminders)) {
        const insDel = db.prepare(
          `INSERT OR IGNORE INTO pending_deleted_reminders (user_id, reminder_id, deleted_at)
           VALUES (?, ?, ?)`
        );
        for (const d of parsed.pendingDeletedReminders) {
          if (d?.user_id && d?.reminder_id) {
            insDel.run(d.user_id, d.reminder_id, d.deleted_at || Date.now());
            deletedSet.add(`${d.user_id}:${d.reminder_id}`);
          }
        }
      }

      const existingDelRows = db
        .prepare('SELECT user_id, reminder_id FROM pending_deleted_reminders')
        .all() as Array<{ user_id: string; reminder_id: string }>;
      for (const r of existingDelRows) {
        deletedSet.add(`${r.user_id}:${r.reminder_id}`);
      }

      if (Array.isArray(parsed.reminderSettings)) {
        for (const s of parsed.reminderSettings) {
          if (!s?.user_id) continue;
          const existing = db
            .prepare('SELECT updated_at, telegram_unlinked_at FROM reminder_settings WHERE user_id = ?')
            .get(s.user_id) as { updated_at: number; telegram_unlinked_at: number } | undefined;
          if (!existing || (s.updated_at || 0) > (existing.updated_at || 0)) {
            db.prepare(
              `INSERT INTO reminder_settings (user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, telegram_unlinked_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id) DO UPDATE SET
                 today_digest_times_json = excluded.today_digest_times_json,
                 tomorrow_digest_time = excluded.tomorrow_digest_time,
                 callmebot_user = excluded.callmebot_user,
                 reminder_digest_enabled = excluded.reminder_digest_enabled,
                 project_digest_enabled = excluded.project_digest_enabled,
                 project_digest_times_json = excluded.project_digest_times_json,
                 telegram_unlinked_at = MAX(reminder_settings.telegram_unlinked_at, excluded.telegram_unlinked_at),
                 updated_at = excluded.updated_at`
            ).run(
              s.user_id,
              s.today_digest_times_json || '["08:00","12:00"]',
              s.tomorrow_digest_time ?? '22:00',
              s.callmebot_user || '',
              s.reminder_digest_enabled !== undefined ? (s.reminder_digest_enabled ? 1 : 0) : 1,
              s.project_digest_enabled !== undefined ? (s.project_digest_enabled ? 1 : 0) : 1,
              s.project_digest_times_json || '["09:00"]',
              s.telegram_unlinked_at || 0,
              s.updated_at || Date.now()
            );
          }
        }
      }

      if (Array.isArray(parsed.telegramLinks)) {
        for (const l of parsed.telegramLinks) {
          if (!l?.user_id || !l?.chat_id) continue;
          const existing = db
            .prepare('SELECT chat_id FROM telegram_links WHERE chat_id = ?')
            .get(l.chat_id) as { chat_id: string } | undefined;
          const settingsRow = db
            .prepare('SELECT telegram_unlinked_at FROM reminder_settings WHERE user_id = ?')
            .get(l.user_id) as { telegram_unlinked_at: number } | undefined;
          const unlinkedAt = settingsRow?.telegram_unlinked_at || 0;
          if (!existing && (l.linked_at || 0) > unlinkedAt) {
            db.prepare(
              `INSERT OR IGNORE INTO telegram_links (user_id, chat_id, username, first_name, linked_at)
               VALUES (?, ?, ?, ?, ?)`
            ).run(
              l.user_id,
              l.chat_id,
              l.username || '',
              l.first_name || 'Telegram User',
              l.linked_at || Date.now()
            );
          }
        }
      }

      if (Array.isArray(parsed.reminders)) {
        const insRem = db.prepare(
          `INSERT OR IGNORE INTO reminders
           (reminder_id, user_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, recurrence, linked_note_id, linked_note_title, phone_call, created_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of parsed.reminders) {
          if (!r?.reminder_id || !r?.user_id) continue;
          if (deletedSet.has(`${r.user_id}:${r.reminder_id}`)) continue;
          insRem.run(
            r.reminder_id,
            r.user_id,
            r.title || 'Untitled Task',
            r.due_date || '2026-01-01',
            r.due_time || null,
            r.status === 'completed' ? 'completed' : 'pending',
            r.source === 'web' ? 'web' : 'telegram',
            r.pre_notified ? 1 : 0,
            r.snooze_until || null,
            r.last_alerted_at || 0,
            r.auto_retry_count || 0,
            r.awaiting_response ? 1 : 0,
            r.recurrence || 'none',
            r.linked_note_id || null,
            r.linked_note_title || null,
            r.phone_call ? 1 : 0,
            r.created_at || Date.now(),
            r.completed_at || null
          );
        }
      }

      if (Array.isArray(parsed.users)) {
        const insUser = db.prepare(
          `INSERT INTO users (user_id, email, display_name, password_hash, collections_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             email = excluded.email,
             display_name = excluded.display_name,
             password_hash = CASE WHEN excluded.password_hash != '' THEN excluded.password_hash ELSE users.password_hash END,
             collections_json = CASE WHEN excluded.updated_at >= users.updated_at THEN excluded.collections_json ELSE users.collections_json END,
             updated_at = MAX(users.updated_at, excluded.updated_at)`
        );
        for (const u of parsed.users) {
          if (!u?.user_id || !u?.email) continue;
          insUser.run(
            u.user_id,
            u.email,
            u.display_name || 'User',
            u.password_hash || '',
            u.collections_json || '["General","Research","Work","Reading Notes"]',
            u.created_at || Date.now(),
            u.updated_at || Date.now()
          );
        }
      }

      if (Array.isArray(parsed.indexedNotes)) {
        const insNote = db.prepare(
          `INSERT INTO indexed_notes
           (user_id, note_id, title, collection, tags_json, content_hash, updated_at, created_at, pinned, content, attachments_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, note_id) DO UPDATE SET
             title = CASE WHEN excluded.updated_at > indexed_notes.updated_at THEN excluded.title ELSE indexed_notes.title END,
             collection = CASE WHEN excluded.updated_at > indexed_notes.updated_at THEN excluded.collection ELSE indexed_notes.collection END,
             tags_json = CASE WHEN excluded.updated_at > indexed_notes.updated_at THEN excluded.tags_json ELSE indexed_notes.tags_json END,
             content_hash = CASE WHEN excluded.updated_at > indexed_notes.updated_at THEN excluded.content_hash ELSE indexed_notes.content_hash END,
             content = CASE WHEN excluded.updated_at > indexed_notes.updated_at THEN excluded.content ELSE indexed_notes.content END,
             attachments_json = CASE WHEN excluded.updated_at > indexed_notes.updated_at THEN excluded.attachments_json ELSE indexed_notes.attachments_json END,
             pinned = CASE WHEN excluded.updated_at > indexed_notes.updated_at THEN excluded.pinned ELSE indexed_notes.pinned END,
             updated_at = MAX(indexed_notes.updated_at, excluded.updated_at)`
        );
        for (const n of parsed.indexedNotes) {
          if (!n?.user_id || !n?.note_id) continue;
          insNote.run(
            n.user_id,
            n.note_id,
            n.title || 'Untitled Note',
            n.collection || 'General',
            n.tags_json || '[]',
            n.content_hash || '',
            n.updated_at || Date.now(),
            n.created_at || n.updated_at || Date.now(),
            n.pinned ? 1 : 0,
            n.content || '',
            n.attachments_json || '[]'
          );
        }
      }

      if (Array.isArray(parsed.chatThreads)) {
        const insChat = db.prepare(
          `INSERT OR IGNORE INTO chat_threads
           (chat_id, user_id, title, scope_collection, strict_grounding, message_count, last_message_preview, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const c of parsed.chatThreads) {
          if (!c?.chat_id || !c?.user_id) continue;
          insChat.run(
            c.chat_id,
            c.user_id,
            c.title || 'Conversation',
            c.scope_collection || 'all',
            c.strict_grounding ? 1 : 0,
            c.message_count || 0,
            c.last_message_preview || '',
            c.created_at || Date.now(),
            c.updated_at || Date.now()
          );
        }
      }

      if (Array.isArray(parsed.chatMessages)) {
        const insMsg = db.prepare(
          `INSERT OR IGNORE INTO chat_messages
           (message_id, chat_id, user_id, role, content, citations_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        );
        for (const m of parsed.chatMessages) {
          if (!m?.message_id || !m?.chat_id || !m?.user_id) continue;
          insMsg.run(
            m.message_id,
            m.chat_id,
            m.user_id,
            m.role || 'user',
            m.content || '',
            m.citations_json || '[]',
            m.created_at || Date.now()
          );
        }
      }

      if (Array.isArray(parsed.workProjects)) {
        const insProj = db.prepare(
          `INSERT OR IGNORE INTO work_projects
           (project_id, user_id, project_number, name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const p of parsed.workProjects) {
          if (!p?.project_id || !p?.user_id) continue;
          insProj.run(
            p.project_id,
            p.user_id,
            Number(p.project_number || 1),
            p.name || 'Project',
            p.created_at || Date.now(),
            p.updated_at || Date.now()
          );
        }
      }

      if (Array.isArray(parsed.projectTasks)) {
        const insTask = db.prepare(
          `INSERT OR IGNORE INTO project_tasks
           (task_id, user_id, project_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, created_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const t of parsed.projectTasks) {
          if (!t?.task_id || !t?.user_id || !t?.project_id) continue;
          insTask.run(
            t.task_id,
            t.user_id,
            t.project_id,
            t.title || 'Untitled Task',
            t.due_date || null,
            t.due_time || null,
            t.status === 'completed' ? 'completed' : 'pending',
            t.source === 'web' ? 'web' : 'telegram',
            t.pre_notified ? 1 : 0,
            t.snooze_until || null,
            t.last_alerted_at || 0,
            t.auto_retry_count || 0,
            t.awaiting_response ? 1 : 0,
            t.created_at || Date.now(),
            t.completed_at || null
          );
        }
      }

      if (Array.isArray(parsed.agentMessages)) {
        const insAgentMsg = db.prepare(
          `INSERT OR IGNORE INTO agent_messages
           (message_id, user_id, role, content, created_at)
           VALUES (?, ?, ?, ?, ?)`
        );
        for (const m of parsed.agentMessages) {
          if (!m?.message_id || !m?.user_id) continue;
          insAgentMsg.run(
            m.message_id,
            m.user_id,
            m.role === 'assistant' ? 'assistant' : 'user',
            m.content || '',
            m.created_at || Date.now()
          );
        }
      }

      if (Array.isArray(parsed.agentPendingActions)) {
        const insAgentAct = db.prepare(
          `INSERT OR IGNORE INTO agent_pending_actions
           (action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const a of parsed.agentPendingActions) {
          if (!a?.action_id || !a?.user_id) continue;
          insAgentAct.run(
            a.action_id,
            a.user_id,
            a.action_type || 'create_note',
            a.summary || '',
            a.payload_json || '{}',
            a.status === 'approved' || a.status === 'rejected' ? a.status : 'pending',
            a.created_at || Date.now(),
            a.resolved_at || null
          );
        }
      }
    });
    tx();
    savePersistentBackupSnapshot();
  } catch (err) {
    console.warn('Could not restore persistent reminders backup:', err);
  }
}

restoreStateFromPersistentBackup();

export interface SyncNoteInput {
  id: string;
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments?: NoteAttachmentRef[];
}

export interface TelegramLinkRecord {
  userId: string;
  chatId: string;
  username: string;
  firstName: string;
  linkedAt: number;
}

export interface TelegramActivityRecord {
  id: number;
  question: string;
  answerPreview: string;
  citationCount: number;
  isSimulated: boolean;
  createdAt: number;
}

export interface PendingTelegramNote {
  id: string;
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments: NoteAttachmentRef[];
  isUpdate: boolean;
  createdAt: number;
}

function hashNoteContent(note: SyncNoteInput): string {
  const attachIds = (note.attachments || []).map((a) => a.id).join(',');
  return crypto
    .createHash('sha256')
    .update(`${note.title}\n${note.collection}\n${note.tags.join(',')}\n${attachIds}\n${note.content}`)
    .digest('hex');
}

export function chunkMarkdown(
  title: string,
  content: string,
  tags: string[],
  attachments: NoteAttachmentRef[] = []
): string[] {
  const cleaned = content.replace(/\r\n/g, '\n').trim();
  const tagLine = tags.length > 0 ? `Tags: ${tags.join(', ')}\n` : '';
  const attachLine =
    attachments.length > 0
      ? `Attached References: ${attachments.map((a) => `${a.fileName} (${a.fileType.toUpperCase()})`).join(', ')}\n`
      : '';

  if (!cleaned) {
    return [`${title}\n${tagLine}${attachLine}`.trim()];
  }

  const maxChunkChars = 850;
  const overlapChars = 120;
  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const rawChunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    if (para.length > maxChunkChars) {
      if (current) {
        rawChunks.push(current.trim());
        current = '';
      }
      let start = 0;
      while (start < para.length && rawChunks.length < 40) {
        const slice = para.slice(start, start + maxChunkChars).trim();
        if (slice) rawChunks.push(slice);
        start += maxChunkChars - overlapChars;
      }
      continue;
    }

    if (current.length + para.length + 2 <= maxChunkChars) {
      current = current ? `${current}\n\n${para}` : para;
    } else {
      if (current) rawChunks.push(current.trim());
      const tail = current.slice(-overlapChars).trim();
      current = tail && tail.length < 180 ? `${tail}\n\n${para}` : para;
    }

    if (rawChunks.length >= 40) break;
  }

  if (current && rawChunks.length < 40) {
    rawChunks.push(current.trim());
  }

  return rawChunks.map((chunk, idx) =>
    idx === 0
      ? `${title}\n${tagLine}${attachLine}\n${chunk}`.trim()
      : `${title} (continued)\n${attachLine}\n${chunk}`.trim()
  );
}

const stmtGetNoteHash = db.prepare(
  'SELECT content_hash FROM indexed_notes WHERE user_id = ? AND note_id = ?'
);
const stmtUpsertNote = db.prepare(`
  INSERT INTO indexed_notes (user_id, note_id, title, collection, tags_json, content_hash, updated_at, created_at, content, attachments_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(user_id, note_id) DO UPDATE SET
    title = excluded.title,
    collection = excluded.collection,
    tags_json = excluded.tags_json,
    content_hash = excluded.content_hash,
    updated_at = excluded.updated_at,
    created_at = CASE WHEN indexed_notes.created_at > 0 THEN indexed_notes.created_at ELSE excluded.created_at END,
    content = excluded.content,
    attachments_json = excluded.attachments_json
`);
const stmtDeleteNoteChunks = db.prepare(
  'DELETE FROM note_chunks WHERE user_id = ? AND note_id = ?'
);
const stmtDeleteIndexedNote = db.prepare(
  'DELETE FROM indexed_notes WHERE user_id = ? AND note_id = ?'
);
const stmtInsertChunk = db.prepare(`
  INSERT INTO note_chunks (chunk_id, user_id, note_id, note_title, collection, chunk_index, excerpt, embedding_json, attachments_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

export async function indexSingleNote(
  userId: string,
  note: SyncNoteInput
): Promise<{ skipped: boolean; chunkCount: number }> {
  const attachments = note.attachments || [];
  const contentHash = hashNoteContent(note);
  const existing = stmtGetNoteHash.get(userId, note.id) as { content_hash: string } | undefined;

  if (existing && existing.content_hash === contentHash) {
    const existingCountRow = db
      .prepare('SELECT COUNT(*) as cnt FROM note_chunks WHERE user_id = ? AND note_id = ?')
      .get(userId, note.id) as { cnt: number };
    if (existingCountRow.cnt > 0) {
      return { skipped: true, chunkCount: existingCountRow.cnt };
    }
  }

  const chunks = chunkMarkdown(note.title, note.content, note.tags, attachments);
  let embeddings: number[][] = [];
  try {
    embeddings = await embedTexts(chunks);
  } catch (err) {
    console.warn(
      'Embedding generation fell back to lexical indexing:',
      err instanceof Error ? err.message : err
    );
    embeddings = chunks.map(() => []);
  }

  const now = Date.now();
  const attachmentsJson = JSON.stringify(attachments);

  const tx = db.transaction(() => {
    stmtUpsertNote.run(
      userId,
      note.id,
      note.title,
      note.collection,
      JSON.stringify(note.tags),
      contentHash,
      now,
      now,
      note.content,
      attachmentsJson
    );
    stmtDeleteNoteChunks.run(userId, note.id);
    for (let i = 0; i < chunks.length; i++) {
      const chunkId = `${userId}:${note.id}:${i}`;
      stmtInsertChunk.run(
        chunkId,
        userId,
        note.id,
        note.title,
        note.collection,
        i,
        chunks[i],
        JSON.stringify(embeddings[i] || []),
        attachmentsJson
      );
    }
  });
  tx();
  savePersistentBackupSnapshot();

  return { skipped: false, chunkCount: chunks.length };
}

export async function syncUserNotes(
  userId: string,
  notes: SyncNoteInput[]
): Promise<{ indexedNotes: number; skippedNotes: number; totalChunks: number; removedNotes: number }> {
  const validIds = new Set(notes.map((n) => n.id));
  // Do not delete notes that are currently sitting in pending_telegram_notes waiting to be synced to Firestore
  const pendingRows = db
    .prepare('SELECT note_id FROM pending_telegram_notes WHERE user_id = ?')
    .all(userId) as Array<{ note_id: string }>;
  for (const p of pendingRows) {
    validIds.add(p.note_id);
  }

  const currentRows = db
    .prepare('SELECT note_id FROM indexed_notes WHERE user_id = ?')
    .all(userId) as { note_id: string }[];

  let removedNotes = 0;
  for (const row of currentRows) {
    if (!validIds.has(row.note_id)) {
      deleteIndexedNote(userId, row.note_id);
      removedNotes++;
    }
  }

  let indexedNotes = 0;
  let skippedNotes = 0;
  for (const note of notes) {
    const res = await indexSingleNote(userId, note);
    if (res.skipped) {
      skippedNotes++;
    } else {
      indexedNotes++;
    }
  }

  const stats = getUserIndexStats(userId);
  return {
    indexedNotes,
    skippedNotes,
    totalChunks: stats.chunkCount,
    removedNotes,
  };
}

export function deleteIndexedNote(userId: string, noteId: string): void {
  const tx = db.transaction(() => {
    stmtDeleteNoteChunks.run(userId, noteId);
    stmtDeleteIndexedNote.run(userId, noteId);
    db.prepare('DELETE FROM pending_telegram_notes WHERE user_id = ? AND note_id = ?').run(
      userId,
      noteId
    );
  });
  tx();
  savePersistentBackupSnapshot();
}

export function getUserIndexStats(userId: string): {
  noteCount: number;
  chunkCount: number;
  lastIndexedAt: number | null;
} {
  const noteRow = db
    .prepare('SELECT COUNT(*) as cnt, MAX(updated_at) as last_at FROM indexed_notes WHERE user_id = ?')
    .get(userId) as { cnt: number; last_at: number | null };
  const chunkRow = db
    .prepare('SELECT COUNT(*) as cnt FROM note_chunks WHERE user_id = ?')
    .get(userId) as { cnt: number };
  return {
    noteCount: noteRow.cnt,
    chunkCount: chunkRow.cnt,
    lastIndexedAt: noteRow.last_at ?? null,
  };
}

// --- Binary Attachment Storage & Confinement ---

export function saveAttachmentFile(params: {
  userId: string;
  noteId?: string;
  fileName: string;
  fileType: NoteAttachmentRef['fileType'];
  mimeType: string;
  buffer: Buffer;
  source: 'web' | 'telegram';
}): NoteAttachmentRef {
  const cleanUser = params.userId.replace(/[^a-zA-Z0-9_\-]/g, '');
  const attachmentId = `att_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const safeBaseName = path
    .basename(params.fileName || 'document')
    .replace(/[^a-zA-Z0-9._\-]/g, '_')
    .slice(0, 80);

  const relativePath = path.join(cleanUser, `${attachmentId}_${safeBaseName}`);
  const resolvedPath = path.resolve(uploadsDir, relativePath);

  if (!resolvedPath.startsWith(uploadsDir + path.sep)) {
    throw new Error('Invalid attachment storage path.');
  }

  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  fs.writeFileSync(resolvedPath, params.buffer);

  const now = Date.now();
  const displayFileName = path.basename(params.fileName || safeBaseName).slice(0, 140);

  db.prepare(
    `INSERT INTO note_attachments
     (attachment_id, user_id, note_id, file_name, file_type, mime_type, size_bytes, source, relative_path, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    attachmentId,
    params.userId,
    params.noteId || '',
    displayFileName,
    params.fileType,
    params.mimeType,
    params.buffer.byteLength,
    params.source,
    relativePath,
    now
  );

  return {
    id: attachmentId,
    fileName: displayFileName,
    fileType: params.fileType,
    mimeType: params.mimeType,
    sizeBytes: params.buffer.byteLength,
    source: params.source,
    uploadedAt: now,
  };
}

export function getAttachmentForUser(
  userId: string,
  attachmentId: string
): {
  attachmentId: string;
  fileName: string;
  fileType: string;
  mimeType: string;
  sizeBytes: number;
  absolutePath: string;
} | null {
  const row = db
    .prepare(
      'SELECT attachment_id, file_name, file_type, mime_type, size_bytes, relative_path FROM note_attachments WHERE attachment_id = ? AND user_id = ?'
    )
    .get(attachmentId, userId) as
    | {
        attachment_id: string;
        file_name: string;
        file_type: string;
        mime_type: string;
        size_bytes: number;
        relative_path: string;
      }
    | undefined;

  if (!row) return null;

  const resolvedPath = path.resolve(uploadsDir, row.relative_path);
  if (!resolvedPath.startsWith(uploadsDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolvedPath)) {
    return null;
  }

  return {
    attachmentId: row.attachment_id,
    fileName: row.file_name,
    fileType: row.file_type,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    absolutePath: resolvedPath,
  };
}

// --- Hybrid Retrieval ---

function dotProduct(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const asciiTokens = lower.match(/[a-z0-9_]{2,}/g) || [];
  const cjkTokens: string[] = [];
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      cjkTokens.push(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        cjkTokens.push(run.slice(i, i + 2));
      }
    }
  }
  return Array.from(new Set([...asciiTokens, ...cjkTokens]));
}

function computeLexicalScore(queryTokens: string[], title: string, excerpt: string): number {
  if (queryTokens.length === 0) return 0;
  const titleLower = title.toLowerCase();
  const bodyLower = excerpt.toLowerCase();
  let matched = 0;
  let titleBoost = 0;

  for (const token of queryTokens) {
    if (bodyLower.includes(token)) {
      matched += 1;
    }
    if (titleLower.includes(token)) {
      titleBoost += 0.35;
    }
  }

  return Math.min(1, (matched + titleBoost) / (queryTokens.length * 1.15));
}

export async function retrieveRelevantChunks(
  userId: string,
  query: string,
  scopeCollection = 'all',
  limit = 6
): Promise<RetrievedSource[]> {
  const rows =
    scopeCollection && scopeCollection !== 'all'
      ? (db
          .prepare(
            'SELECT chunk_id, note_id, note_title, collection, chunk_index, excerpt, embedding_json, attachments_json FROM note_chunks WHERE user_id = ? AND collection = ?'
          )
          .all(userId, scopeCollection) as Array<{
          chunk_id: string;
          note_id: string;
          note_title: string;
          collection: string;
          chunk_index: number;
          excerpt: string;
          embedding_json: string;
          attachments_json: string;
        }>)
      : (db
          .prepare(
            'SELECT chunk_id, note_id, note_title, collection, chunk_index, excerpt, embedding_json, attachments_json FROM note_chunks WHERE user_id = ?'
          )
          .all(userId) as Array<{
          chunk_id: string;
          note_id: string;
          note_title: string;
          collection: string;
          chunk_index: number;
          excerpt: string;
          embedding_json: string;
          attachments_json: string;
        }>);

  if (rows.length === 0) return [];

  let queryEmbedding: number[] = [];
  try {
    const vecs = await embedTexts([query]);
    queryEmbedding = vecs[0] || [];
  } catch (err) {
    console.warn(
      'Query embedding failed, using lexical retrieval:',
      err instanceof Error ? err.message : err
    );
  }

  const queryTokens = tokenize(query);

  const scored = rows.map((row) => {
    let vec: number[] = [];
    try {
      vec = JSON.parse(row.embedding_json) as number[];
    } catch {
      vec = [];
    }

    let attachments: NoteAttachmentRef[] = [];
    try {
      attachments = JSON.parse(row.attachments_json || '[]') as NoteAttachmentRef[];
    } catch {
      attachments = [];
    }

    const semanticScore =
      queryEmbedding.length > 0 && vec.length > 0 ? Math.max(0, dotProduct(queryEmbedding, vec)) : 0;
    const lexicalScore = computeLexicalScore(queryTokens, row.note_title, row.excerpt);

    const combined =
      queryEmbedding.length > 0 && vec.length > 0
        ? semanticScore * 0.72 + lexicalScore * 0.28
        : lexicalScore;

    return {
      noteId: row.note_id,
      noteTitle: row.note_title,
      collection: row.collection,
      excerpt: row.excerpt,
      score: Number(combined.toFixed(4)),
      attachments,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const perNoteCounts = new Map<string, number>();
  const selected: RetrievedSource[] = [];

  for (const item of scored) {
    if (selected.length >= limit) break;
    if (item.score < 0.14 && selected.length >= 2) break;
    const noteSeen = perNoteCounts.get(item.noteId) || 0;
    if (noteSeen >= 2) continue;
    perNoteCounts.set(item.noteId, noteSeen + 1);
    selected.push({
      index: selected.length + 1,
      noteId: item.noteId,
      noteTitle: item.noteTitle,
      collection: item.collection,
      excerpt: item.excerpt,
      score: item.score,
      attachments: item.attachments,
    });
  }

  return selected;
}

// --- Telegram Note, Tag & Collection Creation + Cloud Sync Queue ---

export async function createNoteFromTelegram(params: {
  userId: string;
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments: NoteAttachmentRef[];
}): Promise<{
  noteId: string;
  title: string;
  collection: string;
  tags: string[];
  chunkCount: number;
}> {
  const noteId = `note_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const cleanTitle = (params.title.trim() || 'Telegram Note').slice(0, 200);
  const cleanCollection = (params.collection.trim() || 'General').slice(0, 60);
  const cleanContent = params.content.slice(0, 120000);
  const cleanTags = Array.from(
    new Set(
      params.tags
        .map((t) => t.trim().replace(/^#/, '').slice(0, 40))
        .filter(Boolean)
    )
  ).slice(0, 12);
  const cleanAttachments = params.attachments.slice(0, 10);

  // Immediately index in SQLite so Telegram Q&A can query it right away
  const indexRes = await indexSingleNote(params.userId, {
    id: noteId,
    title: cleanTitle,
    content: cleanContent,
    collection: cleanCollection,
    tags: cleanTags,
    attachments: cleanAttachments,
  });

  const now = Date.now();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO pending_telegram_notes
       (user_id, note_id, title, content, collection, tags_json, attachments_json, is_update, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(
      params.userId,
      noteId,
      cleanTitle,
      cleanContent,
      cleanCollection,
      JSON.stringify(cleanTags),
      JSON.stringify(cleanAttachments),
      now
    );

    if (cleanCollection && cleanCollection !== 'General') {
      db.prepare(
        `INSERT OR IGNORE INTO pending_telegram_collections (user_id, collection_name, created_at)
         VALUES (?, ?, ?)`
      ).run(params.userId, cleanCollection, now);
    }
  });
  tx();

  return {
    noteId,
    title: cleanTitle,
    collection: cleanCollection,
    tags: cleanTags,
    chunkCount: indexRes.chunkCount,
  };
}

export function createCollectionFromTelegram(userId: string, collectionName: string): string {
  const clean = collectionName.trim().slice(0, 60);
  if (!clean) {
    throw new Error('Collection name cannot be empty.');
  }
  db.prepare(
    `INSERT OR IGNORE INTO pending_telegram_collections (user_id, collection_name, created_at)
     VALUES (?, ?, ?)`
  ).run(userId, clean, Date.now());
  return clean;
}

export async function addTagsToNoteFromTelegram(params: {
  userId: string;
  targetTitleQuery?: string;
  tagsToAdd: string[];
}): Promise<{ noteId: string; title: string; tags: string[] } | null> {
  const cleanToAdd = params.tagsToAdd
    .map((t) => t.trim().replace(/^#/, '').slice(0, 40))
    .filter(Boolean);

  if (cleanToAdd.length === 0) return null;

  const rows = db
    .prepare(
      'SELECT note_id, title, collection, tags_json, content, attachments_json, updated_at FROM indexed_notes WHERE user_id = ? ORDER BY updated_at DESC'
    )
    .all(params.userId) as Array<{
    note_id: string;
    title: string;
    collection: string;
    tags_json: string;
    content: string;
    attachments_json: string;
    updated_at: number;
  }>;

  if (rows.length === 0) return null;

  const queryLower = (params.targetTitleQuery || '').trim().toLowerCase();
  const targetRow = queryLower
    ? rows.find(
        (r) =>
          r.title.toLowerCase().includes(queryLower) || r.note_id.toLowerCase() === queryLower
      )
    : rows[0];

  if (!targetRow) return null;

  let existingTags: string[] = [];
  try {
    existingTags = JSON.parse(targetRow.tags_json || '[]') as string[];
  } catch {
    existingTags = [];
  }

  let existingAttachments: NoteAttachmentRef[] = [];
  try {
    existingAttachments = JSON.parse(targetRow.attachments_json || '[]') as NoteAttachmentRef[];
  } catch {
    existingAttachments = [];
  }

  const mergedTags: string[] = [...existingTags];
  for (const tag of cleanToAdd) {
    if (!mergedTags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      mergedTags.push(tag);
    }
    if (mergedTags.length >= 12) break;
  }

  await indexSingleNote(params.userId, {
    id: targetRow.note_id,
    title: targetRow.title,
    content: targetRow.content,
    collection: targetRow.collection,
    tags: mergedTags,
    attachments: existingAttachments,
  });

  db.prepare(
    `INSERT OR REPLACE INTO pending_telegram_notes
     (user_id, note_id, title, content, collection, tags_json, attachments_json, is_update, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    params.userId,
    targetRow.note_id,
    targetRow.title,
    targetRow.content,
    targetRow.collection,
    JSON.stringify(mergedTags),
    JSON.stringify(existingAttachments),
    Date.now()
  );

  return {
    noteId: targetRow.note_id,
    title: targetRow.title,
    tags: mergedTags,
  };
}

export function getUserCollectionsSummary(userId: string): Array<{ collection: string; count: number }> {
  const rows = db
    .prepare(
      'SELECT collection, COUNT(*) as cnt FROM indexed_notes WHERE user_id = ? GROUP BY collection ORDER BY cnt DESC, collection ASC'
    )
    .all(userId) as Array<{ collection: string; cnt: number }>;

  const pendingCols = db
    .prepare('SELECT collection_name FROM pending_telegram_collections WHERE user_id = ?')
    .all(userId) as Array<{ collection_name: string }>;

  const map = new Map<string, number>();
  for (const d of ['General', 'Research', 'Work', 'Reading Notes']) {
    map.set(d, 0);
  }
  for (const p of pendingCols) {
    if (!map.has(p.collection_name)) map.set(p.collection_name, 0);
  }
  for (const r of rows) {
    map.set(r.collection, r.cnt);
  }

  return Array.from(map.entries()).map(([collection, count]) => ({ collection, count }));
}

export function getUserTagsSummary(userId: string): Array<{ tag: string; count: number }> {
  const rows = db
    .prepare('SELECT tags_json FROM indexed_notes WHERE user_id = ?')
    .all(userId) as Array<{ tags_json: string }>;

  const counts = new Map<string, number>();
  for (const r of rows) {
    try {
      const tags = JSON.parse(r.tags_json || '[]') as string[];
      for (const t of tags) {
        counts.set(t, (counts.get(t) || 0) + 1);
      }
    } catch {
      // ignore
    }
  }

  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function getPendingTelegramSync(userId: string): {
  notes: PendingTelegramNote[];
  collections: string[];
} {
  const noteRows = db
    .prepare(
      'SELECT note_id, title, content, collection, tags_json, attachments_json, is_update, created_at FROM pending_telegram_notes WHERE user_id = ? ORDER BY created_at ASC'
    )
    .all(userId) as Array<{
    note_id: string;
    title: string;
    content: string;
    collection: string;
    tags_json: string;
    attachments_json: string;
    is_update: number;
    created_at: number;
  }>;

  const colRows = db
    .prepare('SELECT collection_name FROM pending_telegram_collections WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Array<{ collection_name: string }>;

  const notes: PendingTelegramNote[] = noteRows.map((r) => {
    let tags: string[] = [];
    let attachments: NoteAttachmentRef[] = [];
    try {
      tags = JSON.parse(r.tags_json || '[]') as string[];
    } catch {
      tags = [];
    }
    try {
      attachments = JSON.parse(r.attachments_json || '[]') as NoteAttachmentRef[];
    } catch {
      attachments = [];
    }
    return {
      id: r.note_id,
      title: r.title,
      content: r.content,
      collection: r.collection,
      tags,
      attachments,
      isUpdate: r.is_update === 1,
      createdAt: r.created_at,
    };
  });

  return {
    notes,
    collections: colRows.map((c) => c.collection_name),
  };
}

export function ackPendingTelegramSync(
  userId: string,
  noteIds: string[],
  collections: string[]
): void {
  const tx = db.transaction(() => {
    const delNoteStmt = db.prepare(
      'DELETE FROM pending_telegram_notes WHERE user_id = ? AND note_id = ?'
    );
    for (const id of noteIds) {
      delNoteStmt.run(userId, id);
    }
    const delColStmt = db.prepare(
      'DELETE FROM pending_telegram_collections WHERE user_id = ? AND collection_name = ?'
    );
    for (const col of collections) {
      delColStmt.run(userId, col);
    }
  });
  tx();
}

// --- Telegram Link & Pairing Store ---

export function createPairingCode(userId: string): { code: string; expiresAt: number } {
  const now = Date.now();
  const expiresAt = now + 10 * 60 * 1000;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  const code = `KB-${suffix}`;

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM telegram_pairing_codes WHERE user_id = ? OR expires_at < ?').run(
      userId,
      now
    );
    db.prepare(
      'INSERT INTO telegram_pairing_codes (code, user_id, expires_at) VALUES (?, ?, ?)'
    ).run(code, userId, expiresAt);
  });
  tx();

  return { code, expiresAt };
}

export function getActivePairingCode(userId: string): { code: string; expiresAt: number } | null {
  const now = Date.now();
  const row = db
    .prepare(
      'SELECT code, expires_at FROM telegram_pairing_codes WHERE user_id = ? AND expires_at > ? LIMIT 1'
    )
    .get(userId, now) as { code: string; expires_at: number } | undefined;
  return row ? { code: row.code, expiresAt: row.expires_at } : null;
}

export function redeemPairingCode(
  code: string,
  chatId: string,
  username: string,
  firstName: string
): { success: boolean; userId?: string; message: string } {
  const normalized = code.trim().toUpperCase();
  const now = Date.now();
  const row = db
    .prepare('SELECT code, user_id, expires_at FROM telegram_pairing_codes WHERE code = ?')
    .get(normalized) as { code: string; user_id: string; expires_at: number } | undefined;

  if (!row) {
    return {
      success: false,
      message: 'Invalid pairing code. Please generate a fresh code in KnowledgeBot.',
    };
  }
  if (row.expires_at < now) {
    db.prepare('DELETE FROM telegram_pairing_codes WHERE code = ?').run(normalized);
    return {
      success: false,
      message: 'That pairing code has expired. Generate a new code in KnowledgeBot.',
    };
  }

  const isGroupChat = chatId.startsWith('-');
  const displayLabel = isGroupChat
    ? firstName && !firstName.startsWith('👥')
      ? `👥 群组: ${firstName}`
      : firstName || '👥 Telegram 群组'
    : firstName || 'Telegram User';

  const tx = db.transaction(() => {
    // Only overwrite if this specific chat_id was already linked; keep other linked accounts/groups for the same user!
    db.prepare('DELETE FROM telegram_links WHERE chat_id = ?').run(chatId);
    db.prepare(
      'INSERT INTO telegram_links (user_id, chat_id, username, first_name, linked_at) VALUES (?, ?, ?, ?, ?)'
    ).run(row.user_id, chatId, username || '', displayLabel, now);
    db.prepare('DELETE FROM telegram_pairing_codes WHERE code = ?').run(normalized);
  });
  tx();
  savePersistentBackupSnapshot();

  const totalLinkedForUser = getTelegramLinksByUser(row.user_id).length;

  return {
    success: true,
    userId: row.user_id,
    message: isGroupChat
      ? `✅ 本群组 (${displayLabel}) 已成功绑定到你的 KnowledgeBot 账号！（当前共绑定 ${totalLinkedForUser} 个 Telegram 账号/群组）\n现在群成员可以直接在群里对 Bot 说话、发语音、设置提醒、管理项目待办或检索知识库。`
      : `✅ 你的 Telegram 账号 (${displayLabel}${username ? ` @${username}` : ''}) 已成功绑定到 KnowledgeBot！（当前共绑定 ${totalLinkedForUser} 个 Telegram 账号/群组，支持多个账号与群组同时连接使用）`,
  };
}

export function getTelegramLinksByUser(userId: string): TelegramLinkRecord[] {
  const rows = db
    .prepare(
      'SELECT user_id, chat_id, username, first_name, linked_at FROM telegram_links WHERE user_id = ? ORDER BY linked_at DESC'
    )
    .all(userId) as Array<{
    user_id: string;
    chat_id: string;
    username: string;
    first_name: string;
    linked_at: number;
  }>;
  return rows.map((row) => ({
    userId: row.user_id,
    chatId: row.chat_id,
    username: row.username,
    firstName: row.first_name,
    linkedAt: row.linked_at,
  }));
}

export function getTelegramLinkByUser(userId: string): TelegramLinkRecord | null {
  const links = getTelegramLinksByUser(userId);
  return links[0] || null;
}

export function getTelegramLinkByChat(chatId: string): TelegramLinkRecord | null {
  const row = db
    .prepare(
      'SELECT user_id, chat_id, username, first_name, linked_at FROM telegram_links WHERE chat_id = ?'
    )
    .get(chatId) as
    | { user_id: string; chat_id: string; username: string; first_name: string; linked_at: number }
    | undefined;
  return row
    ? {
        userId: row.user_id,
        chatId: row.chat_id,
        username: row.username,
        firstName: row.first_name,
        linkedAt: row.linked_at,
      }
    : null;
}

export function unlinkTelegramByUser(userId: string, chatId?: string): void {
  const now = Date.now();
  const tx = db.transaction(() => {
    if (chatId && chatId.trim()) {
      db.prepare('DELETE FROM telegram_links WHERE user_id = ? AND chat_id = ?').run(
        userId,
        chatId.trim()
      );
    } else {
      db.prepare('DELETE FROM telegram_links WHERE user_id = ?').run(userId);
    }
    const remaining = db
      .prepare('SELECT COUNT(*) as cnt FROM telegram_links WHERE user_id = ?')
      .get(userId) as { cnt: number };
    if (remaining.cnt === 0) {
      db.prepare(
        `INSERT INTO reminder_settings (user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, telegram_unlinked_at, updated_at)
         VALUES (?, '["08:00","12:00"]', '22:00', '', ?, 0)
         ON CONFLICT(user_id) DO UPDATE SET telegram_unlinked_at = excluded.telegram_unlinked_at`
      ).run(userId, now);
    }
  });
  tx();
  savePersistentBackupSnapshot();
}

export function syncTelegramLinkUsername(chatId: string, username: string): void {
  const clean = (username || '').trim().replace(/^@/, '');
  if (!clean || !chatId || chatId.startsWith('-')) return;
  const info = db
    .prepare('UPDATE telegram_links SET username = ? WHERE chat_id = ? AND username != ?')
    .run(clean, chatId, clean);
  if (info.changes > 0) {
    savePersistentBackupSnapshot();
  }
}

export function unlinkTelegramByChat(chatId: string): boolean {
  const row = db
    .prepare('SELECT user_id FROM telegram_links WHERE chat_id = ?')
    .get(chatId) as { user_id: string } | undefined;
  const info = db.prepare('DELETE FROM telegram_links WHERE chat_id = ?').run(chatId);
  if (row?.user_id) {
    const remaining = db
      .prepare('SELECT COUNT(*) as cnt FROM telegram_links WHERE user_id = ?')
      .get(row.user_id) as { cnt: number };
    if (remaining.cnt === 0) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO reminder_settings (user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, telegram_unlinked_at, updated_at)
         VALUES (?, '["08:00","12:00"]', '22:00', '', ?, 0)
         ON CONFLICT(user_id) DO UPDATE SET telegram_unlinked_at = excluded.telegram_unlinked_at`
      ).run(row.user_id, now);
    }
  }
  if (info.changes > 0) {
    savePersistentBackupSnapshot();
  }
  return info.changes > 0;
}

export function recordTelegramActivity(params: {
  userId: string;
  chatId: string;
  question: string;
  answerPreview: string;
  citationCount: number;
  isSimulated: boolean;
}): void {
  db.prepare(
    'INSERT INTO telegram_activity (user_id, chat_id, question, answer_preview, citation_count, is_simulated, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    params.userId,
    params.chatId,
    params.question.slice(0, 240),
    params.answerPreview.slice(0, 320),
    params.citationCount,
    params.isSimulated ? 1 : 0,
    Date.now()
  );
}

export function getRecentTelegramActivity(userId: string, limit = 10): TelegramActivityRecord[] {
  const rows = db
    .prepare(
      'SELECT id, question, answer_preview, citation_count, is_simulated, created_at FROM telegram_activity WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
    )
    .all(userId, limit) as Array<{
    id: number;
    question: string;
    answer_preview: string;
    citation_count: number;
    is_simulated: number;
    created_at: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    question: r.question,
    answerPreview: r.answer_preview,
    citationCount: r.citation_count,
    isSimulated: r.is_simulated === 1,
    createdAt: r.created_at,
  }));
}

export function getAllTelegramLinks(): TelegramLinkRecord[] {
  const rows = db
    .prepare(
      'SELECT user_id, chat_id, username, first_name, linked_at FROM telegram_links ORDER BY linked_at ASC'
    )
    .all() as Array<{
    user_id: string;
    chat_id: string;
    username: string;
    first_name: string;
    linked_at: number;
  }>;

  return rows.map((r) => ({
    userId: r.user_id,
    chatId: r.chat_id,
    username: r.username,
    firstName: r.first_name,
    linkedAt: r.linked_at,
  }));
}

// --- Reminders & Scheduled Digest Store ---

export type ReminderRecurrenceType = 'none' | 'daily' | 'weekly' | 'monthly';

export interface ReminderRecord {
  id: string;
  userId: string;
  title: string;
  dueDate: string; // YYYY-MM-DD (Malaysia Time)
  dueTime: string | null; // HH:mm (24h Malaysia Time) or null for all-day
  status: 'pending' | 'completed';
  source: 'telegram' | 'web';
  preNotified: boolean;
  snoozeUntil: number | null;
  lastAlertedAt: number;
  autoRetryCount: number; // 0 = initial alert sent, 1..3 = auto-retries sent every 5 mins
  awaitingResponse: boolean; // true while waiting for user response (stops after 3 retries or user ack/snooze/done)
  recurrence: ReminderRecurrenceType;
  linkedNoteId: string | null;
  linkedNoteTitle: string | null;
  phoneCall: boolean;
  createdAt: number;
  completedAt: number | null;
  nextRecurringReminder?: {
    id: string;
    dueDate: string;
    dueTime: string | null;
    recurrence: ReminderRecurrenceType;
  };
}

export interface ReminderSettingsRecord {
  userId: string;
  reminderDigestEnabled: boolean; // Bot #2 daily scheduled broadcast switch
  todayDigestTimes: string[]; // Bot #2 e.g. ["08:00", "12:00"]
  tomorrowDigestTime: string; // Bot #2 e.g. "22:00" or "" to disable
  projectDigestEnabled: boolean; // Bot #3 daily scheduled broadcast switch
  projectDigestTimes: string[]; // Bot #3 e.g. ["09:00"]
  callmebotUser: string; // e.g. "@username" or "+60123456789" (falls back to linked Telegram @username if empty)
  updatedAt: number;
}

interface RawReminderRow {
  reminder_id: string;
  user_id: string;
  title: string;
  due_date: string;
  due_time: string | null;
  status: string;
  source: string;
  pre_notified: number;
  snooze_until: number | null;
  last_alerted_at: number;
  auto_retry_count: number;
  awaiting_response: number;
  recurrence: string | null;
  linked_note_id: string | null;
  linked_note_title: string | null;
  phone_call: number;
  created_at: number;
  completed_at: number | null;
}

function normalizeRecurrenceType(val?: string | null): ReminderRecurrenceType {
  const clean = (val || '').trim().toLowerCase();
  if (clean === 'daily' || clean === 'weekly' || clean === 'monthly') {
    return clean;
  }
  return 'none';
}

function mapReminderRow(row: RawReminderRow): ReminderRecord {
  return {
    id: row.reminder_id,
    userId: row.user_id,
    title: row.title,
    dueDate: row.due_date,
    dueTime: row.due_time || null,
    status: row.status === 'completed' ? 'completed' : 'pending',
    source: row.source === 'web' ? 'web' : 'telegram',
    preNotified: row.pre_notified === 1,
    snoozeUntil: typeof row.snooze_until === 'number' && row.snooze_until > 0 ? row.snooze_until : null,
    lastAlertedAt: typeof row.last_alerted_at === 'number' ? row.last_alerted_at : 0,
    autoRetryCount: typeof row.auto_retry_count === 'number' ? row.auto_retry_count : 0,
    awaitingResponse: row.awaiting_response === 1,
    recurrence: normalizeRecurrenceType(row.recurrence),
    linkedNoteId: row.linked_note_id || null,
    linkedNoteTitle: row.linked_note_title || null,
    phoneCall: row.phone_call === 1,
    createdAt: row.created_at,
    completedAt: row.completed_at ?? null,
  };
}

export function getUserReminderSettings(userId: string): ReminderSettingsRecord {
  const row = db
    .prepare(
      'SELECT user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, updated_at FROM reminder_settings WHERE user_id = ?'
    )
    .get(userId) as
    | {
        user_id: string;
        today_digest_times_json: string;
        tomorrow_digest_time: string;
        callmebot_user: string;
        reminder_digest_enabled?: number;
        project_digest_enabled?: number;
        project_digest_times_json?: string;
        updated_at: number;
      }
    | undefined;

  if (!row) {
    return {
      userId,
      reminderDigestEnabled: true,
      todayDigestTimes: ['08:00', '12:00'],
      tomorrowDigestTime: '22:00',
      projectDigestEnabled: true,
      projectDigestTimes: ['09:00'],
      callmebotUser: '',
      updatedAt: 0,
    };
  }

  let todayDigestTimes: string[] = ['08:00', '12:00'];
  try {
    const parsed = JSON.parse(row.today_digest_times_json) as unknown;
    if (Array.isArray(parsed)) {
      const valid = parsed
        .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
        .map((t) => t.trim());
      todayDigestTimes = Array.from(new Set(valid)).sort();
    }
  } catch {
    todayDigestTimes = ['08:00', '12:00'];
  }

  const rawTomorrow = (row.tomorrow_digest_time ?? '22:00').trim();
  const tomorrowDigestTime =
    rawTomorrow === ''
      ? ''
      : /^\d{2}:\d{2}$/.test(rawTomorrow)
      ? rawTomorrow
      : '22:00';

  let projectDigestTimes: string[] = ['09:00'];
  try {
    if (row.project_digest_times_json) {
      const parsedProj = JSON.parse(row.project_digest_times_json) as unknown;
      if (Array.isArray(parsedProj)) {
        const validProj = parsedProj
          .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
          .map((t) => t.trim());
        projectDigestTimes = Array.from(new Set(validProj)).sort();
      }
    }
  } catch {
    projectDigestTimes = ['09:00'];
  }

  return {
    userId,
    reminderDigestEnabled: row.reminder_digest_enabled !== 0,
    todayDigestTimes,
    tomorrowDigestTime,
    projectDigestEnabled: row.project_digest_enabled !== 0,
    projectDigestTimes,
    callmebotUser: (row.callmebot_user || '').trim(),
    updatedAt: row.updated_at,
  };
}

export function updateUserReminderSettings(
  userId: string,
  params: {
    reminderDigestEnabled?: boolean;
    todayDigestTimes?: string[];
    tomorrowDigestTime?: string;
    projectDigestEnabled?: boolean;
    projectDigestTimes?: string[];
    callmebotUser?: string;
  }
): ReminderSettingsRecord {
  const current = getUserReminderSettings(userId);
  let nextReminderEnabled = current.reminderDigestEnabled;
  if (typeof params.reminderDigestEnabled === 'boolean') {
    nextReminderEnabled = params.reminderDigestEnabled;
  }

  let nextToday = current.todayDigestTimes;
  if (Array.isArray(params.todayDigestTimes)) {
    const valid = params.todayDigestTimes
      .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
      .map((t) => t.trim());
    nextToday = Array.from(new Set(valid)).sort().slice(0, 6);
  }

  let nextTomorrow = current.tomorrowDigestTime;
  if (typeof params.tomorrowDigestTime === 'string') {
    const trimmed = params.tomorrowDigestTime.trim();
    if (trimmed === '') {
      nextTomorrow = '';
    } else if (/^\d{2}:\d{2}$/.test(trimmed)) {
      nextTomorrow = trimmed;
    }
  }

  let nextProjectEnabled = current.projectDigestEnabled;
  if (typeof params.projectDigestEnabled === 'boolean') {
    nextProjectEnabled = params.projectDigestEnabled;
  }

  let nextProjectTimes = current.projectDigestTimes;
  if (Array.isArray(params.projectDigestTimes)) {
    const validProj = params.projectDigestTimes
      .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
      .map((t) => t.trim());
    nextProjectTimes = Array.from(new Set(validProj)).sort().slice(0, 6);
  }

  let nextCallmebotUser = current.callmebotUser;
  if (typeof params.callmebotUser === 'string') {
    nextCallmebotUser = params.callmebotUser.trim().slice(0, 80);
  }

  const now = Date.now();
  db.prepare(
    `INSERT INTO reminder_settings (user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       today_digest_times_json = excluded.today_digest_times_json,
       tomorrow_digest_time = excluded.tomorrow_digest_time,
       callmebot_user = excluded.callmebot_user,
       reminder_digest_enabled = excluded.reminder_digest_enabled,
       project_digest_enabled = excluded.project_digest_enabled,
       project_digest_times_json = excluded.project_digest_times_json,
       updated_at = excluded.updated_at`
  ).run(
    userId,
    JSON.stringify(nextToday),
    nextTomorrow,
    nextCallmebotUser,
    nextReminderEnabled ? 1 : 0,
    nextProjectEnabled ? 1 : 0,
    JSON.stringify(nextProjectTimes),
    now
  );
  savePersistentBackupSnapshot();

  return {
    userId,
    reminderDigestEnabled: nextReminderEnabled,
    todayDigestTimes: nextToday,
    tomorrowDigestTime: nextTomorrow,
    projectDigestEnabled: nextProjectEnabled,
    projectDigestTimes: nextProjectTimes,
    callmebotUser: nextCallmebotUser,
    updatedAt: now,
  };
}

/**
 * Automatically finds the best-matching note in the user's Knowledge Base for a reminder title
 * so reminders like "提醒我下午3点看Q3报告" or "准备Project Alpha周会" automatically attach a direct reference.
 */
export function findBestMatchingNoteForReminder(
  userId: string,
  reminderTitle: string
): { noteId: string; title: string } | null {
  const cleanedQuery = reminderTitle
    .replace(/(提醒我|提醒|记得|要做|去|做|开会|查看|看|复习|准备|整理|提交|检查|发|写)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanedQuery.length < 2) return null;

  const notes = db
    .prepare(
      'SELECT note_id, title, tags_json, content FROM indexed_notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 80'
    )
    .all(userId) as Array<{
    note_id: string;
    title: string;
    tags_json: string;
    content: string;
  }>;

  if (notes.length === 0) return null;

  const queryLower = cleanedQuery.toLowerCase();
  const wordTokens = queryLower
    .split(/[^a-z0-9\u4e00-\u9fa5]+/)
    .filter((t) => t.length >= 2);

  // Extract 2-char CJK bigrams for Chinese fuzzy matching
  const cjkRuns = cleanedQuery.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  const cjkBigrams: string[] = [];
  for (const run of cjkRuns) {
    for (let i = 0; i <= run.length - 2; i++) {
      cjkBigrams.push(run.slice(i, i + 2));
    }
  }

  let bestNote: { noteId: string; title: string } | null = null;
  let bestScore = 0;

  for (const n of notes) {
    const titleLower = (n.title || '').trim().toLowerCase();
    if (!titleLower) continue;

    let score = 0;
    if (titleLower.length >= 2 && (queryLower.includes(titleLower) || titleLower.includes(queryLower))) {
      score += 5;
    }

    for (const tok of wordTokens) {
      if (titleLower.includes(tok)) {
        score += 2.5;
      } else if ((n.tags_json || '').toLowerCase().includes(tok)) {
        score += 1.5;
      } else if ((n.content || '').toLowerCase().includes(tok)) {
        score += 0.8;
      }
    }

    for (const bg of cjkBigrams) {
      if (titleLower.includes(bg)) {
        score += 1.5;
      } else if ((n.tags_json || '').includes(bg)) {
        score += 1.0;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestNote = { noteId: n.note_id, title: n.title };
    }
  }

  return bestScore >= 2.2 ? bestNote : null;
}

export function computeNextRecurringDueDate(
  currentDueDate: string,
  recurrence: ReminderRecurrenceType
): string {
  const todayMyt = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const baseDateStr =
    /^\d{4}-\d{2}-\d{2}$/.test(currentDueDate) && currentDueDate >= todayMyt
      ? currentDueDate
      : todayMyt;

  const [y, m, d] = baseDateStr.split('-').map((n) => Number.parseInt(n, 10));

  if (recurrence === 'daily') {
    const next = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
    return next.toISOString().slice(0, 10);
  }

  if (recurrence === 'weekly') {
    const next = new Date(Date.UTC(y, m - 1, d + 7, 12, 0, 0));
    return next.toISOString().slice(0, 10);
  }

  if (recurrence === 'monthly') {
    let nextY = y;
    let nextM = m + 1;
    if (nextM > 12) {
      nextM = 1;
      nextY += 1;
    }
    const maxDay = new Date(Date.UTC(nextY, nextM, 0)).getUTCDate();
    const clampedD = Math.min(d, maxDay);
    return `${nextY}-${String(nextM).padStart(2, '0')}-${String(clampedD).padStart(2, '0')}`;
  }

  return baseDateStr;
}

export function createReminder(params: {
  userId: string;
  title: string;
  dueDate: string;
  dueTime: string | null;
  source: 'telegram' | 'web';
  recurrence?: ReminderRecurrenceType;
  linkedNoteId?: string | null;
  linkedNoteTitle?: string | null;
  phoneCall?: boolean;
}): ReminderRecord {
  const reminderId = `rem_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const cleanTitle = (params.title.trim() || 'Untitled Task').slice(0, 200);
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(params.dueDate.trim())
    ? params.dueDate.trim()
    : new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const cleanTime =
    params.dueTime && /^\d{2}:\d{2}$/.test(params.dueTime.trim()) ? params.dueTime.trim() : null;
  const cleanRecurrence = normalizeRecurrenceType(params.recurrence);
  const phoneCallFlag = params.phoneCall ? 1 : 0;

  let linkedNoteId = params.linkedNoteId ?? null;
  let linkedNoteTitle = params.linkedNoteTitle ?? null;
  if (linkedNoteId === undefined || (linkedNoteId === null && params.linkedNoteId === undefined)) {
    const matchedNote = findBestMatchingNoteForReminder(params.userId, cleanTitle);
    if (matchedNote) {
      linkedNoteId = matchedNote.noteId;
      linkedNoteTitle = matchedNote.title;
    }
  }

  const now = Date.now();

  db.prepare(
    `INSERT INTO reminders
     (reminder_id, user_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, recurrence, linked_note_id, linked_note_title, phone_call, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, 0, NULL, 0, 0, 0, ?, ?, ?, ?, ?, NULL)`
  ).run(
    reminderId,
    params.userId,
    cleanTitle,
    cleanDate,
    cleanTime,
    params.source,
    cleanRecurrence,
    linkedNoteId,
    linkedNoteTitle,
    phoneCallFlag,
    now
  );
  savePersistentBackupSnapshot();

  return {
    id: reminderId,
    userId: params.userId,
    title: cleanTitle,
    dueDate: cleanDate,
    dueTime: cleanTime,
    status: 'pending',
    source: params.source,
    preNotified: false,
    snoozeUntil: null,
    lastAlertedAt: 0,
    autoRetryCount: 0,
    awaitingResponse: false,
    recurrence: cleanRecurrence,
    linkedNoteId,
    linkedNoteTitle,
    phoneCall: Boolean(params.phoneCall),
    createdAt: now,
    completedAt: null,
  };
}

export function getUserReminders(userId: string): ReminderRecord[] {
  const rows = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE user_id = ?
       ORDER BY
         CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
         due_date ASC,
         COALESCE(due_time, '23:59') ASC,
         created_at ASC`
    )
    .all(userId) as RawReminderRow[];

  return rows.map(mapReminderRow);
}

export function getPendingRemindersForUser(userId: string): ReminderRecord[] {
  const rows = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE user_id = ? AND status = 'pending'
       ORDER BY due_date ASC, COALESCE(due_time, '23:59') ASC, created_at ASC`
    )
    .all(userId) as RawReminderRow[];

  return rows.map(mapReminderRow);
}

export function getPendingRemindersDueOnOrBefore(
  userId: string,
  maxDateStr: string
): ReminderRecord[] {
  const rows = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE user_id = ? AND status = 'pending' AND due_date <= ?
       ORDER BY due_date ASC, COALESCE(due_time, '23:59') ASC, created_at ASC`
    )
    .all(userId, maxDateStr) as RawReminderRow[];

  return rows.map(mapReminderRow);
}

export function getPendingRemindersForExactDate(
  userId: string,
  dateStr: string
): ReminderRecord[] {
  const rows = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE user_id = ? AND status = 'pending' AND due_date = ?
       ORDER BY COALESCE(due_time, '23:59') ASC, created_at ASC`
    )
    .all(userId, dateStr) as RawReminderRow[];

  return rows.map(mapReminderRow);
}

export function getPendingRemindersInDateRange(
  userId: string,
  startDateStr: string,
  endDateStr: string
): ReminderRecord[] {
  const rows = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE user_id = ? AND status = 'pending' AND due_date >= ? AND due_date <= ?
       ORDER BY due_date ASC, COALESCE(due_time, '23:59') ASC, created_at ASC`
    )
    .all(userId, startDateStr, endDateStr) as RawReminderRow[];

  return rows.map(mapReminderRow);
}

export function getCompletedRemindersInLastDays(
  userId: string,
  days = 7
): ReminderRecord[] {
  const cutoffMs = Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000;
  const rows = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE user_id = ? AND status = 'completed' AND COALESCE(completed_at, created_at) >= ?
       ORDER BY COALESCE(completed_at, created_at) DESC`
    )
    .all(userId, cutoffMs) as RawReminderRow[];

  return rows.map(mapReminderRow);
}

export function setReminderStatus(
  userId: string,
  reminderId: string,
  status: 'pending' | 'completed'
): ReminderRecord | null {
  const existingRow = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  if (!existingRow) return null;
  const existing = mapReminderRow(existingRow);

  const completedAt = status === 'completed' ? Date.now() : null;
  const info = db
    .prepare(
      `UPDATE reminders
       SET status = ?, completed_at = ?, snooze_until = NULL, awaiting_response = 0, auto_retry_count = 0
       WHERE reminder_id = ? AND user_id = ?`
    )
    .run(status, completedAt, reminderId, userId);

  if (info.changes === 0) return null;

  const row = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  if (!row) return null;
  const updated = mapReminderRow(row);

  // If transitioning from pending -> completed on a recurring reminder, automatically schedule the next cycle
  if (existing.status === 'pending' && status === 'completed' && existing.recurrence !== 'none') {
    const nextDueDate = computeNextRecurringDueDate(existing.dueDate, existing.recurrence);
    const duplicateCheck = db
      .prepare(
        `SELECT reminder_id FROM reminders
         WHERE user_id = ? AND status = 'pending' AND title = ? AND due_date = ?`
      )
      .get(userId, existing.title, nextDueDate) as { reminder_id: string } | undefined;

    if (!duplicateCheck) {
      const nextCreated = createReminder({
        userId,
        title: existing.title,
        dueDate: nextDueDate,
        dueTime: existing.dueTime,
        source: existing.source,
        recurrence: existing.recurrence,
        linkedNoteId: existing.linkedNoteId,
        linkedNoteTitle: existing.linkedNoteTitle,
        phoneCall: existing.phoneCall,
      });
      updated.nextRecurringReminder = {
        id: nextCreated.id,
        dueDate: nextCreated.dueDate,
        dueTime: nextCreated.dueTime,
        recurrence: nextCreated.recurrence,
      };
    }
  }

  savePersistentBackupSnapshot();
  return updated;
}

export function snoozeReminderById(
  userId: string,
  reminderId: string,
  minutes: number
): ReminderRecord | null {
  const clampedMinutes = Math.max(1, Math.min(720, Math.round(minutes)));
  const snoozeUntil = Date.now() + clampedMinutes * 60 * 1000;
  const info = db
    .prepare(
      `UPDATE reminders
       SET snooze_until = ?, status = 'pending', completed_at = NULL, awaiting_response = 0, auto_retry_count = 0
       WHERE reminder_id = ? AND user_id = ?`
    )
    .run(snoozeUntil, reminderId, userId);

  if (info.changes === 0) return null;
  savePersistentBackupSnapshot();

  const row = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  return row ? mapReminderRow(row) : null;
}

export function snoozeReminderByQueryOrLatest(
  userId: string,
  targetQuery: string,
  minutes: number
): ReminderRecord | null {
  const pending = getPendingRemindersForUser(userId);
  if (pending.length === 0) return null;

  const cleaned = targetQuery.trim().replace(/^#/, '');
  if (cleaned) {
    const numericIndex = Number.parseInt(cleaned, 10);
    if (
      !Number.isNaN(numericIndex) &&
      String(numericIndex) === cleaned &&
      numericIndex >= 1 &&
      numericIndex <= pending.length
    ) {
      return snoozeReminderById(userId, pending[numericIndex - 1].id, minutes);
    }

    const lower = cleaned.toLowerCase();
    const matched = pending.find(
      (r) => r.id.toLowerCase() === lower || r.title.toLowerCase().includes(lower)
    );
    if (matched) {
      return snoozeReminderById(userId, matched.id, minutes);
    }
  }

  // If no explicit title was provided (e.g. "我还在忙，要多5分钟再提醒一次"),
  // pick the most recently alerted pending task, or the next due timed task, or the first pending task!
  const sortedByRecentAlert = [...pending].sort((a, b) => {
    if (b.lastAlertedAt !== a.lastAlertedAt) return b.lastAlertedAt - a.lastAlertedAt;
    if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    return (a.dueTime || '23:59').localeCompare(b.dueTime || '23:59');
  });

  const bestTarget = sortedByRecentAlert[0];
  return snoozeReminderById(userId, bestTarget.id, minutes);
}

/**
 * Called when a Snooze timer expires and fires an alert:
 * Resets auto_retry_count = 0 and sets awaiting_response = 1 so if the user does not respond
 * within 5 minutes, it will auto-remind up to 3 times (every 5 minutes) and then stop.
 */
export function clearReminderSnoozeAndMarkAlerted(
  userId: string,
  reminderId: string
): void {
  db.prepare(
    `UPDATE reminders
     SET snooze_until = NULL, last_alerted_at = ?, auto_retry_count = 0, awaiting_response = 1
     WHERE reminder_id = ? AND user_id = ?`
  ).run(Date.now(), reminderId, userId);
  savePersistentBackupSnapshot();
}

/**
 * Called when the initial 5-minute advance alert fires for a timed task:
 * Sets pre_notified = 1, last_alerted_at = now, auto_retry_count = 0, awaiting_response = 1.
 */
export function markReminderPreNotified(userId: string, reminderId: string): void {
  db.prepare(
    `UPDATE reminders
     SET pre_notified = 1, last_alerted_at = ?, auto_retry_count = 0, awaiting_response = 1
     WHERE reminder_id = ? AND user_id = ?`
  ).run(Date.now(), reminderId, userId);
  savePersistentBackupSnapshot();
}

/**
 * Called by the scheduler when 5 minutes pass without a user response while awaiting_response = 1.
 * Increments auto_retry_count (1 -> 2 -> 3). Once auto_retry_count reaches 3, sets awaiting_response = 0
 * so it will NOT remind a 4th time.
 */
export function recordReminderAutoRetry(
  userId: string,
  reminderId: string
): ReminderRecord | null {
  const row = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  if (!row) return null;

  const nextCount = (typeof row.auto_retry_count === 'number' ? row.auto_retry_count : 0) + 1;
  const stillAwaiting = nextCount < 3 ? 1 : 0;
  const now = Date.now();

  db.prepare(
    `UPDATE reminders
     SET auto_retry_count = ?, awaiting_response = ?, last_alerted_at = ?
     WHERE reminder_id = ? AND user_id = ?`
  ).run(nextCount, stillAwaiting, now, reminderId, userId);
  savePersistentBackupSnapshot();

  const updated = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  return updated ? mapReminderRow(updated) : null;
}

/**
 * Acknowledges an active reminder alert (stops the 5-min x3 auto-retry loop without marking the task completed).
 */
export function acknowledgeReminderById(
  userId: string,
  reminderId: string
): ReminderRecord | null {
  const info = db
    .prepare(
      `UPDATE reminders
       SET awaiting_response = 0
       WHERE reminder_id = ? AND user_id = ?`
    )
    .run(reminderId, userId);

  if (info.changes === 0) return null;
  savePersistentBackupSnapshot();

  const row = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  return row ? mapReminderRow(row) : null;
}

/**
 * Acknowledges all currently awaiting-response reminders for a user (e.g. when the user replies in Telegram).
 */
export function acknowledgeAllAwaitingReminders(userId: string): number {
  const info = db
    .prepare(
      `UPDATE reminders
       SET awaiting_response = 0
       WHERE user_id = ? AND awaiting_response = 1`
    )
    .run(userId);
  if (info.changes > 0) {
    savePersistentBackupSnapshot();
  }
  return info.changes;
}

export function completeReminderByIndexOrQuery(
  userId: string,
  queryOrIndex: string
): ReminderRecord | null {
  const pending = getPendingRemindersForUser(userId);
  if (pending.length === 0) return null;

  const cleaned = queryOrIndex.trim().replace(/^#/, '');
  if (cleaned) {
    const numericIndex = Number.parseInt(cleaned, 10);
    if (
      !Number.isNaN(numericIndex) &&
      String(numericIndex) === cleaned &&
      numericIndex >= 1 &&
      numericIndex <= pending.length
    ) {
      const target = pending[numericIndex - 1];
      return setReminderStatus(userId, target.id, 'completed');
    }

    const lower = cleaned.toLowerCase();
    const matched = pending.find(
      (r) =>
        r.id.toLowerCase() === lower ||
        r.title.toLowerCase().includes(lower) ||
        lower.includes(r.title.toLowerCase())
    );
    if (matched) {
      return setReminderStatus(userId, matched.id, 'completed');
    }
    return null;
  }

  // When no specific task is named (e.g. user says "做完了" / "已经完成了" after an alert),
  // pick the task currently awaiting response or most recently alerted
  const sortedByAlert = [...pending].sort((a, b) => {
    if (a.awaitingResponse !== b.awaitingResponse) return a.awaitingResponse ? -1 : 1;
    if (b.lastAlertedAt !== a.lastAlertedAt) return b.lastAlertedAt - a.lastAlertedAt;
    if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    return (a.dueTime || '23:59').localeCompare(b.dueTime || '23:59');
  });

  return setReminderStatus(userId, sortedByAlert[0].id, 'completed');
}

export function deleteReminder(userId: string, reminderId: string): boolean {
  const now = Date.now();
  let deleted = false;
  const tx = db.transaction(() => {
    const info = db
      .prepare('DELETE FROM reminders WHERE reminder_id = ? AND user_id = ?')
      .run(reminderId, userId);
    deleted = info.changes > 0;
    db.prepare(
      `INSERT OR REPLACE INTO pending_deleted_reminders (user_id, reminder_id, deleted_at)
       VALUES (?, ?, ?)`
    ).run(userId, reminderId, now);
  });
  tx();
  savePersistentBackupSnapshot();
  return deleted;
}

export function getReminderById(userId: string, reminderId: string): ReminderRecord | null {
  const row = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;
  return row ? mapReminderRow(row) : null;
}

export function findPendingReminderByIndexOrQuery(
  userId: string,
  queryOrIndex: string
): { reminder: ReminderRecord; index: number } | null {
  const pending = getPendingRemindersForUser(userId);
  if (pending.length === 0) return null;

  const cleaned = queryOrIndex.trim().replace(/^#/, '');
  if (!cleaned) return null;

  const numericIndex = Number.parseInt(cleaned, 10);
  if (
    !Number.isNaN(numericIndex) &&
    String(numericIndex) === cleaned &&
    numericIndex >= 1 &&
    numericIndex <= pending.length
  ) {
    return {
      reminder: pending[numericIndex - 1],
      index: numericIndex,
    };
  }

  const lower = cleaned.toLowerCase();
  const matchedIdx = pending.findIndex(
    (r) =>
      r.id.toLowerCase() === lower ||
      r.title.toLowerCase().includes(lower) ||
      lower.includes(r.title.toLowerCase())
  );
  if (matchedIdx !== -1) {
    return {
      reminder: pending[matchedIdx],
      index: matchedIdx + 1,
    };
  }

  return null;
}

export function updateReminder(
  userId: string,
  reminderId: string,
  updates: {
    title?: string;
    dueDate?: string;
    dueTime?: string | null;
    recurrence?: ReminderRecurrenceType;
  }
): ReminderRecord | null {
  const existingRow = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  if (!existingRow) return null;
  const existing = mapReminderRow(existingRow);

  const nextTitle =
    typeof updates.title === 'string' && updates.title.trim()
      ? updates.title.trim().slice(0, 200)
      : existing.title;

  const nextDueDate =
    typeof updates.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(updates.dueDate.trim())
      ? updates.dueDate.trim()
      : existing.dueDate;

  let nextDueTime: string | null = existing.dueTime;
  if (updates.dueTime === null || updates.dueTime === '') {
    nextDueTime = null;
  } else if (typeof updates.dueTime === 'string' && /^\d{2}:\d{2}$/.test(updates.dueTime.trim())) {
    nextDueTime = updates.dueTime.trim();
  }

  const nextRecurrence =
    updates.recurrence !== undefined
      ? normalizeRecurrenceType(updates.recurrence)
      : existing.recurrence;

  let nextLinkedNoteId = existing.linkedNoteId;
  let nextLinkedNoteTitle = existing.linkedNoteTitle;
  if (nextTitle !== existing.title) {
    const matchedNote = findBestMatchingNoteForReminder(userId, nextTitle);
    nextLinkedNoteId = matchedNote ? matchedNote.noteId : null;
    nextLinkedNoteTitle = matchedNote ? matchedNote.title : null;
  }

  const scheduleChanged =
    nextDueDate !== existing.dueDate || nextDueTime !== existing.dueTime;

  if (scheduleChanged) {
    db.prepare(
      `UPDATE reminders
       SET title = ?, due_date = ?, due_time = ?, recurrence = ?, linked_note_id = ?, linked_note_title = ?,
           pre_notified = 0, snooze_until = NULL, last_alerted_at = 0, auto_retry_count = 0, awaiting_response = 0
       WHERE reminder_id = ? AND user_id = ?`
    ).run(
      nextTitle,
      nextDueDate,
      nextDueTime,
      nextRecurrence,
      nextLinkedNoteId,
      nextLinkedNoteTitle,
      reminderId,
      userId
    );
  } else {
    db.prepare(
      `UPDATE reminders
       SET title = ?, due_date = ?, due_time = ?, recurrence = ?, linked_note_id = ?, linked_note_title = ?
       WHERE reminder_id = ? AND user_id = ?`
    ).run(
      nextTitle,
      nextDueDate,
      nextDueTime,
      nextRecurrence,
      nextLinkedNoteId,
      nextLinkedNoteTitle,
      reminderId,
      userId
    );
  }

  savePersistentBackupSnapshot();

  const updatedRow = db
    .prepare(
      `SELECT ${REMINDER_COLUMNS}
       FROM reminders
       WHERE reminder_id = ? AND user_id = ?`
    )
    .get(reminderId, userId) as RawReminderRow | undefined;

  return updatedRow ? mapReminderRow(updatedRow) : null;
}

export interface CloudReminderSyncItem {
  id: string;
  title: string;
  dueDate: string;
  dueTime: string | null;
  recurrence: ReminderRecurrenceType;
  status: 'pending' | 'completed';
  source: 'telegram' | 'web';
  preNotified: boolean;
  snoozeUntil: number | null;
  lastAlertedAt: number;
  autoRetryCount: number;
  awaitingResponse: boolean;
  linkedNoteId: string | null;
  linkedNoteTitle: string | null;
  phoneCall?: boolean;
  createdAt: number;
  completedAt: number | null;
}

export interface CloudReminderConfigSyncInput {
  reminderDigestEnabled?: boolean;
  todayDigestTimes: string[];
  tomorrowDigestTime: string;
  projectDigestEnabled?: boolean;
  projectDigestTimes?: string[];
  scheduleUpdatedAtMs: number;
  telegramChatId: string;
  telegramUsername: string;
  telegramFirstName: string;
  telegramLinkedAtMs: number;
}

/**
 * Bidirectional reconciliation between SQLite (used by the live Telegram Bot & 15s Scheduler)
 * and Firebase Cloud Firestore (persistent cloud storage across container restarts).
 */
export function reconcileRemindersAndConfigWithCloud(
  userId: string,
  params: {
    cloudReminders?: CloudReminderSyncItem[];
    cloudConfig?: CloudReminderConfigSyncInput | null;
    ackDeletedReminderIds?: string[];
  }
): {
  reminders: ReminderRecord[];
  deletedReminderIds: string[];
  settings: ReminderSettingsRecord;
  linkedAccount: TelegramLinkRecord | null;
} {
  const tx = db.transaction(() => {
    // 1. Acknowledge any deleted reminder IDs that the client has already removed from Firestore
    if (Array.isArray(params.ackDeletedReminderIds) && params.ackDeletedReminderIds.length > 0) {
      const delPendingStmt = db.prepare(
        'DELETE FROM pending_deleted_reminders WHERE user_id = ? AND reminder_id = ?'
      );
      for (const remId of params.ackDeletedReminderIds) {
        if (typeof remId === 'string' && remId.trim()) {
          delPendingStmt.run(userId, remId.trim());
        }
      }
    }

    // 2. Load remaining pending deleted IDs for this user
    const pendingDeletedRows = db
      .prepare('SELECT reminder_id FROM pending_deleted_reminders WHERE user_id = ?')
      .all(userId) as Array<{ reminder_id: string }>;
    const pendingDeletedSet = new Set(pendingDeletedRows.map((r) => r.reminder_id));

    // 3. Reconcile cloud reminders into SQLite (restores any reminders missing in SQLite after a sandbox restart)
    if (Array.isArray(params.cloudReminders) && params.cloudReminders.length > 0) {
      const existsStmt = db.prepare(
        'SELECT reminder_id FROM reminders WHERE reminder_id = ? AND user_id = ?'
      );
      const insertCloudRemStmt = db.prepare(
        `INSERT INTO reminders
         (reminder_id, user_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, recurrence, linked_note_id, linked_note_title, phone_call, created_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const item of params.cloudReminders) {
        if (!item || typeof item.id !== 'string' || !item.id.trim()) continue;
        const cleanId = item.id.trim();
        if (pendingDeletedSet.has(cleanId)) continue;

        const existing = existsStmt.get(cleanId, userId) as { reminder_id: string } | undefined;
        if (!existing) {
          const cleanTitle = (item.title || 'Untitled Task').trim().slice(0, 200);
          const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test((item.dueDate || '').trim())
            ? item.dueDate.trim()
            : new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
          const cleanTime =
            item.dueTime && /^\d{2}:\d{2}$/.test(item.dueTime.trim())
              ? item.dueTime.trim()
              : null;
          const cleanStatus = item.status === 'completed' ? 'completed' : 'pending';
          const cleanSource = item.source === 'web' ? 'web' : 'telegram';
          const cleanRecurrence = normalizeRecurrenceType(item.recurrence);
          const snoozeUntil =
            typeof item.snoozeUntil === 'number' && item.snoozeUntil > 0
              ? Math.floor(item.snoozeUntil)
              : null;
          const lastAlertedAt =
            typeof item.lastAlertedAt === 'number' && item.lastAlertedAt >= 0
              ? Math.floor(item.lastAlertedAt)
              : 0;
          const autoRetryCount =
            typeof item.autoRetryCount === 'number' && item.autoRetryCount >= 0
              ? Math.min(10, Math.floor(item.autoRetryCount))
              : 0;
          const createdAt =
            typeof item.createdAt === 'number' && item.createdAt > 0
              ? Math.floor(item.createdAt)
              : Date.now();
          const completedAt =
            cleanStatus === 'completed' &&
            typeof item.completedAt === 'number' &&
            item.completedAt > 0
              ? Math.floor(item.completedAt)
              : cleanStatus === 'completed'
              ? createdAt
              : null;

          insertCloudRemStmt.run(
            cleanId,
            userId,
            cleanTitle,
            cleanDate,
            cleanTime,
            cleanStatus,
            cleanSource,
            item.preNotified ? 1 : 0,
            snoozeUntil,
            lastAlertedAt,
            autoRetryCount,
            item.awaitingResponse ? 1 : 0,
            cleanRecurrence,
            item.linkedNoteId || null,
            item.linkedNoteTitle || null,
            item.phoneCall ? 1 : 0,
            createdAt,
            completedAt
          );
        }
      }
    }

    // 4. Reconcile Personal Daily Reminder Schedule & Telegram Bot Link from Cloud Config
    if (params.cloudConfig) {
      const cfg = params.cloudConfig;
      const settingsRow = db
        .prepare(
          'SELECT today_digest_times_json, tomorrow_digest_time, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, telegram_unlinked_at, updated_at FROM reminder_settings WHERE user_id = ?'
        )
        .get(userId) as
        | {
            today_digest_times_json: string;
            tomorrow_digest_time: string;
            reminder_digest_enabled?: number;
            project_digest_enabled?: number;
            project_digest_times_json?: string;
            telegram_unlinked_at: number;
            updated_at: number;
          }
        | undefined;

      const sqliteUpdatedAt = settingsRow ? settingsRow.updated_at : 0;
      const telegramUnlinkedAt = settingsRow ? settingsRow.telegram_unlinked_at || 0 : 0;
      const cloudScheduleUpdatedAt =
        typeof cfg.scheduleUpdatedAtMs === 'number' && cfg.scheduleUpdatedAtMs > 0
          ? Math.floor(cfg.scheduleUpdatedAtMs)
          : 0;

      if (cloudScheduleUpdatedAt > sqliteUpdatedAt) {
        const validToday = Array.isArray(cfg.todayDigestTimes)
          ? cfg.todayDigestTimes
              .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
              .map((t) => t.trim())
          : [];
        const nextToday = Array.isArray(cfg.todayDigestTimes)
          ? Array.from(new Set(validToday)).sort().slice(0, 6)
          : ['08:00', '12:00'];
        const rawTomorrow = typeof cfg.tomorrowDigestTime === 'string' ? cfg.tomorrowDigestTime.trim() : '';
        const nextTomorrow =
          rawTomorrow === ''
            ? ''
            : /^\d{2}:\d{2}$/.test(rawTomorrow)
            ? rawTomorrow
            : '22:00';
        const nextReminderEnabled =
          typeof cfg.reminderDigestEnabled === 'boolean'
            ? cfg.reminderDigestEnabled
              ? 1
              : 0
            : settingsRow?.reminder_digest_enabled ?? 1;
        const nextProjectEnabled =
          typeof cfg.projectDigestEnabled === 'boolean'
            ? cfg.projectDigestEnabled
              ? 1
              : 0
            : settingsRow?.project_digest_enabled ?? 1;
        const validProj = Array.isArray(cfg.projectDigestTimes)
          ? cfg.projectDigestTimes
              .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
              .map((t) => t.trim())
          : null;
        const nextProjTimesJson = validProj
          ? JSON.stringify(Array.from(new Set(validProj)).sort().slice(0, 6))
          : settingsRow?.project_digest_times_json || '["09:00"]';

        db.prepare(
          `INSERT INTO reminder_settings (user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, telegram_unlinked_at, updated_at)
           VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             today_digest_times_json = excluded.today_digest_times_json,
             tomorrow_digest_time = excluded.tomorrow_digest_time,
             reminder_digest_enabled = excluded.reminder_digest_enabled,
             project_digest_enabled = excluded.project_digest_enabled,
             project_digest_times_json = excluded.project_digest_times_json,
             updated_at = excluded.updated_at`
        ).run(
          userId,
          JSON.stringify(nextToday),
          nextTomorrow,
          nextReminderEnabled,
          nextProjectEnabled,
          nextProjTimesJson,
          telegramUnlinkedAt,
          cloudScheduleUpdatedAt
        );
      }

      // Restore Telegram Link if SQLite does not have this specific chat_id yet and it wasn't explicitly unlinked after linking
      const cleanChatId = (cfg.telegramChatId || '').trim();
      const existingChatLink = cleanChatId ? getTelegramLinkByChat(cleanChatId) : null;
      const cloudLinkedAt =
        typeof cfg.telegramLinkedAtMs === 'number' && cfg.telegramLinkedAtMs > 0
          ? Math.floor(cfg.telegramLinkedAtMs)
          : 0;

      if (!existingChatLink && cleanChatId && cloudLinkedAt > telegramUnlinkedAt) {
        db.prepare('DELETE FROM telegram_links WHERE chat_id = ?').run(cleanChatId);
        db.prepare(
          'INSERT INTO telegram_links (user_id, chat_id, username, first_name, linked_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          userId,
          cleanChatId,
          (cfg.telegramUsername || '').trim().slice(0, 64),
          (cfg.telegramFirstName || 'Telegram User').trim().slice(0, 120),
          cloudLinkedAt
        );
      }
    }
  });
  tx();
  savePersistentBackupSnapshot();

  const remainingDeletedRows = db
    .prepare('SELECT reminder_id FROM pending_deleted_reminders WHERE user_id = ?')
    .all(userId) as Array<{ reminder_id: string }>;

  return {
    reminders: getUserReminders(userId),
    deletedReminderIds: remainingDeletedRows.map((r) => r.reminder_id),
    settings: getUserReminderSettings(userId),
    linkedAccount: getTelegramLinkByUser(userId),
  };
}

export function deleteReminderByIndexOrQuery(
  userId: string,
  queryOrIndex: string
): ReminderRecord | null {
  const pending = getPendingRemindersForUser(userId);
  if (pending.length === 0) return null;

  const cleaned = queryOrIndex.trim().replace(/^#/, '');
  if (!cleaned) return null;

  const numericIndex = Number.parseInt(cleaned, 10);
  if (
    !Number.isNaN(numericIndex) &&
    String(numericIndex) === cleaned &&
    numericIndex >= 1 &&
    numericIndex <= pending.length
  ) {
    const target = pending[numericIndex - 1];
    deleteReminder(userId, target.id);
    return target;
  }

  const lower = cleaned.toLowerCase();
  const matched = pending.find(
    (r) =>
      r.id.toLowerCase() === lower ||
      r.title.toLowerCase().includes(lower) ||
      lower.includes(r.title.toLowerCase())
  );
  if (matched) {
    deleteReminder(userId, matched.id);
    return matched;
  }

  return null;
}

export function hasDigestBeenSent(
  userId: string,
  dateStr: string,
  slot: string
): boolean {
  const row = db
    .prepare(
      'SELECT 1 FROM reminder_digest_log WHERE user_id = ? AND date_str = ? AND slot = ?'
    )
    .get(userId, dateStr, slot);
  return Boolean(row);
}

export function markDigestSent(
  userId: string,
  dateStr: string,
  slot: string
): void {
  db.prepare(
    `INSERT OR REPLACE INTO reminder_digest_log (user_id, date_str, slot, sent_at)
     VALUES (?, ?, ?, ?)`
  ).run(userId, dateStr, slot, Date.now());
}

// ============================================================================
// PostgreSQL + Local Auth User, Note, Collection & Chat Persistence Layer
// ============================================================================

export const PRIMARY_OWNER_UID = 'iOKVAjNQk3eQmU3G7cp1XLGPw3v1';
const DEFAULT_COLLECTIONS_LIST = ['General', 'Research', 'Work', 'Reading Notes'];

export interface StoredUserRecord {
  uid: string;
  email: string;
  displayName: string;
  passwordHash: string;
  collections: string[];
  createdAt: number;
  updatedAt: number;
}

export interface StoredNoteRecord {
  id: string;
  ownerId: string;
  title: string;
  content: string;
  collection: string;
  tags: string[];
  attachments: NoteAttachmentRef[];
  pinned: boolean;
  wordCount: number;
  excerpt: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StoredChatThreadRecord {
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

export interface StoredChatMessageRecord {
  id: string;
  ownerId: string;
  chatId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: unknown[];
  createdAtMs: number;
}

function sanitizeCollectionsArray(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : DEFAULT_COLLECTIONS_LIST;
  const cleaned = arr
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim().slice(0, 60))
    .filter(Boolean);
  if (!cleaned.includes('General')) {
    cleaned.unshift('General');
  }
  return Array.from(new Set(cleaned)).slice(0, 30);
}

function computeWordCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.min(50000, trimmed.split(/\s+/).length);
}

function computeExcerpt(text: string): string {
  const plain = text
    .replace(/[#*`>_~\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.slice(0, 320);
}

export async function initDatabaseEngine(): Promise<void> {
  await initPostgresAndHydrate(db, () => {
    savePersistentBackupSnapshot();
  });
}

export function getDatabaseEngineStatus(): {
  engine: 'postgresql' | 'sqlite-local';
  postgresConfigured: boolean;
  postgresConnected: boolean;
} {
  const configured = isPostgresConfigured();
  const connected = isPostgresConnected();
  return {
    engine: configured && connected ? 'postgresql' : 'sqlite-local',
    postgresConfigured: configured,
    postgresConnected: connected,
  };
}

function mapUserRow(row: {
  user_id: string;
  email: string;
  display_name: string;
  password_hash: string;
  collections_json: string;
  created_at: number;
  updated_at: number;
}): StoredUserRecord {
  let parsedCols: string[] = DEFAULT_COLLECTIONS_LIST;
  try {
    parsedCols = sanitizeCollectionsArray(JSON.parse(row.collections_json));
  } catch {
    parsedCols = DEFAULT_COLLECTIONS_LIST;
  }

  // Merge any collections discovered from existing notes or pending telegram collections
  const noteCols = db
    .prepare('SELECT DISTINCT collection FROM indexed_notes WHERE user_id = ?')
    .all(row.user_id) as Array<{ collection: string }>;
  const pendingCols = db
    .prepare('SELECT collection_name FROM pending_telegram_collections WHERE user_id = ?')
    .all(row.user_id) as Array<{ collection_name: string }>;

  const merged = sanitizeCollectionsArray([
    ...parsedCols,
    ...noteCols.map((n) => n.collection),
    ...pendingCols.map((p) => p.collection_name),
  ]);

  return {
    uid: row.user_id,
    email: row.email,
    displayName: row.display_name || row.email.split('@')[0] || 'User',
    passwordHash: row.password_hash || '',
    collections: merged,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getPrimaryAdminUser(): StoredUserRecord | null {
  const row = db
    .prepare(
      'SELECT user_id, email, display_name, password_hash, collections_json, created_at, updated_at FROM users WHERE user_id = ? LIMIT 1'
    )
    .get(PRIMARY_OWNER_UID) as
    | {
        user_id: string;
        email: string;
        display_name: string;
        password_hash: string;
        collections_json: string;
        created_at: number;
        updated_at: number;
      }
    | undefined;
  if (row) return mapUserRow(row);

  const anyRow = db
    .prepare(
      'SELECT user_id, email, display_name, password_hash, collections_json, created_at, updated_at FROM users ORDER BY created_at ASC LIMIT 1'
    )
    .get() as
    | {
        user_id: string;
        email: string;
        display_name: string;
        password_hash: string;
        collections_json: string;
        created_at: number;
        updated_at: number;
      }
    | undefined;
  return anyRow ? mapUserRow(anyRow) : null;
}

export function getUserById(userId: string): StoredUserRecord | null {
  const row = db
    .prepare(
      'SELECT user_id, email, display_name, password_hash, collections_json, created_at, updated_at FROM users WHERE user_id = ?'
    )
    .get(userId) as
    | {
        user_id: string;
        email: string;
        display_name: string;
        password_hash: string;
        collections_json: string;
        created_at: number;
        updated_at: number;
      }
    | undefined;
  return row ? mapUserRow(row) : null;
}

export function ensureOrUpdateAdminUser(params: {
  email: string;
  displayName?: string;
  passwordHash?: string;
}): StoredUserRecord {
  const now = Date.now();
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = (params.displayName || cleanEmail.split('@')[0] || 'User')
    .trim()
    .slice(0, 120);

  const existing = getPrimaryAdminUser();
  const nextHash =
    params.passwordHash !== undefined ? params.passwordHash : existing?.passwordHash || '';
  const nextCols = existing?.collections || DEFAULT_COLLECTIONS_LIST;

  db.prepare(
    `INSERT INTO users (user_id, email, display_name, password_hash, collections_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       email = excluded.email,
       display_name = excluded.display_name,
       password_hash = CASE WHEN excluded.password_hash != '' THEN excluded.password_hash ELSE users.password_hash END,
       updated_at = excluded.updated_at`
  ).run(
    PRIMARY_OWNER_UID,
    cleanEmail,
    cleanName,
    nextHash,
    JSON.stringify(nextCols),
    existing?.createdAt || now,
    now
  );

  savePersistentBackupSnapshot();
  return getUserById(PRIMARY_OWNER_UID)!;
}

export function updateUserCollectionsInDb(userId: string, collections: string[]): string[] {
  const cleaned = sanitizeCollectionsArray(collections);
  const now = Date.now();
  const existing = getUserById(userId);
  if (existing) {
    db.prepare('UPDATE users SET collections_json = ?, updated_at = ? WHERE user_id = ?').run(
      JSON.stringify(cleaned),
      now,
      userId
    );
  } else {
    db.prepare(
      `INSERT INTO users (user_id, email, display_name, password_hash, collections_json, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, ?, ?)`
    ).run(userId, 'kenhiew03@gmail.com', 'User', JSON.stringify(cleaned), now, now);
  }
  db.prepare('DELETE FROM pending_telegram_collections WHERE user_id = ?').run(userId);
  savePersistentBackupSnapshot();
  return cleaned;
}

function mapNoteRowToStoredNote(row: {
  user_id: string;
  note_id: string;
  title: string;
  collection: string;
  tags_json: string;
  updated_at: number;
  created_at: number;
  pinned: number;
  content: string;
  attachments_json: string;
}): StoredNoteRecord {
  let tags: string[] = [];
  let attachments: NoteAttachmentRef[] = [];
  try {
    tags = JSON.parse(row.tags_json || '[]') as string[];
  } catch {
    tags = [];
  }
  try {
    attachments = JSON.parse(row.attachments_json || '[]') as NoteAttachmentRef[];
  } catch {
    attachments = [];
  }

  return {
    id: row.note_id,
    ownerId: row.user_id,
    title: row.title || 'Untitled Note',
    content: row.content || '',
    collection: row.collection || 'General',
    tags: Array.isArray(tags) ? tags : [],
    attachments: Array.isArray(attachments) ? attachments : [],
    pinned: row.pinned === 1,
    wordCount: computeWordCount(row.content || ''),
    excerpt: computeExcerpt(row.content || ''),
    createdAtMs: row.created_at > 0 ? row.created_at : row.updated_at,
    updatedAtMs: row.updated_at,
  };
}

export function getUserNotesFromDb(userId: string): StoredNoteRecord[] {
  const rows = db
    .prepare(
      `SELECT user_id, note_id, title, collection, tags_json, updated_at, created_at, pinned, content, attachments_json
       FROM indexed_notes
       WHERE user_id = ?
       ORDER BY pinned DESC, updated_at DESC`
    )
    .all(userId) as Array<{
    user_id: string;
    note_id: string;
    title: string;
    collection: string;
    tags_json: string;
    updated_at: number;
    created_at: number;
    pinned: number;
    content: string;
    attachments_json: string;
  }>;

  return rows.map(mapNoteRowToStoredNote);
}

export async function createNoteInDb(
  userId: string,
  input: {
    id?: string;
    title: string;
    content: string;
    collection: string;
    tags: string[];
    attachments?: NoteAttachmentRef[];
    pinned?: boolean;
  }
): Promise<StoredNoteRecord> {
  const noteId =
    input.id && /^[a-zA-Z0-9_\-]{3,128}$/.test(input.id)
      ? input.id
      : `note_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const title = (input.title.trim() || 'Untitled Note').slice(0, 200);
  const content = input.content.slice(0, 120000);
  const collection = (input.collection.trim() || 'General').slice(0, 60);
  const tags = Array.from(
    new Set(
      (input.tags || [])
        .map((t) => String(t).trim().replace(/^#/, '').slice(0, 40))
        .filter(Boolean)
    )
  ).slice(0, 12);
  const attachments = (input.attachments || []).slice(0, 10);
  const pinned = input.pinned ? 1 : 0;
  const now = Date.now();

  await indexSingleNote(userId, {
    id: noteId,
    title,
    content,
    collection,
    tags,
    attachments,
  });

  db.prepare(
    'UPDATE indexed_notes SET created_at = CASE WHEN created_at > 0 THEN created_at ELSE ? END, pinned = ?, updated_at = ? WHERE user_id = ? AND note_id = ?'
  ).run(now, pinned, now, userId, noteId);

  savePersistentBackupSnapshot();

  const row = db
    .prepare(
      'SELECT user_id, note_id, title, collection, tags_json, updated_at, created_at, pinned, content, attachments_json FROM indexed_notes WHERE user_id = ? AND note_id = ?'
    )
    .get(userId, noteId) as {
    user_id: string;
    note_id: string;
    title: string;
    collection: string;
    tags_json: string;
    updated_at: number;
    created_at: number;
    pinned: number;
    content: string;
    attachments_json: string;
  };
  return mapNoteRowToStoredNote(row);
}

export async function updateNoteInDb(
  userId: string,
  noteId: string,
  input: {
    title: string;
    content: string;
    collection: string;
    tags: string[];
    attachments?: NoteAttachmentRef[];
  }
): Promise<StoredNoteRecord | null> {
  const existing = db
    .prepare('SELECT created_at, pinned FROM indexed_notes WHERE user_id = ? AND note_id = ?')
    .get(userId, noteId) as { created_at: number; pinned: number } | undefined;

  const title = (input.title.trim() || 'Untitled Note').slice(0, 200);
  const content = input.content.slice(0, 120000);
  const collection = (input.collection.trim() || 'General').slice(0, 60);
  const tags = Array.from(
    new Set(
      (input.tags || [])
        .map((t) => String(t).trim().replace(/^#/, '').slice(0, 40))
        .filter(Boolean)
    )
  ).slice(0, 12);
  const attachments = (input.attachments || []).slice(0, 10);
  const now = Date.now();

  await indexSingleNote(userId, {
    id: noteId,
    title,
    content,
    collection,
    tags,
    attachments,
  });

  db.prepare(
    'UPDATE indexed_notes SET created_at = ?, pinned = ?, updated_at = ? WHERE user_id = ? AND note_id = ?'
  ).run(existing?.created_at || now, existing?.pinned || 0, now, userId, noteId);

  savePersistentBackupSnapshot();

  const row = db
    .prepare(
      'SELECT user_id, note_id, title, collection, tags_json, updated_at, created_at, pinned, content, attachments_json FROM indexed_notes WHERE user_id = ? AND note_id = ?'
    )
    .get(userId, noteId) as
    | {
        user_id: string;
        note_id: string;
        title: string;
        collection: string;
        tags_json: string;
        updated_at: number;
        created_at: number;
        pinned: number;
        content: string;
        attachments_json: string;
      }
    | undefined;
  return row ? mapNoteRowToStoredNote(row) : null;
}

export function togglePinNoteInDb(
  userId: string,
  noteId: string,
  pinned: boolean
): StoredNoteRecord | null {
  const now = Date.now();
  db.prepare(
    'UPDATE indexed_notes SET pinned = ?, updated_at = ? WHERE user_id = ? AND note_id = ?'
  ).run(pinned ? 1 : 0, now, userId, noteId);
  savePersistentBackupSnapshot();

  const row = db
    .prepare(
      'SELECT user_id, note_id, title, collection, tags_json, updated_at, created_at, pinned, content, attachments_json FROM indexed_notes WHERE user_id = ? AND note_id = ?'
    )
    .get(userId, noteId) as
    | {
        user_id: string;
        note_id: string;
        title: string;
        collection: string;
        tags_json: string;
        updated_at: number;
        created_at: number;
        pinned: number;
        content: string;
        attachments_json: string;
      }
    | undefined;
  return row ? mapNoteRowToStoredNote(row) : null;
}

export async function seedSampleNotesInDb(userId: string): Promise<StoredNoteRecord[]> {
  const samples = [
    {
      title: 'Hybrid Retrieval Architecture for Personal Knowledge Bases',
      collection: 'Research',
      tags: ['rag', 'embeddings', 'architecture'],
      pinned: true,
      content: `## Why Pure Vector Search Is Not Enough

Dense embeddings excel at semantic similarity (matching *"deployment pipeline"* with *"CI/CD release flow"*), but they can struggle on exact identifiers, acronyms, or rare product names.

### Recommended Blending Formula
1. **Chunking Strategy**: Split markdown notes by paragraph boundaries around 750–900 characters with a 120-character overlap so headings remain attached to context.
2. **Scoring Blend**: Combine \`0.72 * cosine_similarity\` with \`0.28 * lexical_overlap\` (with a title-match boost).
3. **Strict Citation Discipline**: Pass numbered passages \`[1]\` through \`[6]\` to the language model and require inline citations immediately after supported statements.

> Grounding beats eloquence: a concise answer that points to the exact source paragraph saves 10 minutes of manual digging.`,
    },
    {
      title: 'Q4 Engineering Reliability Checklist',
      collection: 'Work',
      tags: ['reliability', 'ops', 'launch'],
      pinned: false,
      content: `## Pre-Release Verification

Before promoting any service update to production, confirm the following guardrails:

- **Database Indexes & Budgets**: Verify query limits and ensure no unbounded scans occur on hot paths.
- **Webhook Security**: Every external webhook (such as Telegram Bot API callbacks) must verify its secret token header using constant-time comparison and return \`200 OK\` within 2 seconds.
- **Zero Client Secrets**: Keep API keys and bot tokens exclusively in server environment variables.
- **Rollback Plan**: Tag the previous container revision and verify automated health checks at \`/api/health\`.

### On-Call Escalation Notes
Primary contact rotates every Monday at 09:00 UTC. Post-mortems are due within 48 hours of incident resolution and should emphasize systemic prevention rather than individual blame.`,
    },
    {
      title: 'Reading Notes: How to Take Smart Notes (Zettelkasten)',
      collection: 'Reading Notes',
      tags: ['writing', 'learning', 'zettelkasten'],
      pinned: false,
      content: `## Core Principles from Sönke Ahrens

The secret of a durable personal knowledge system is **writing in your own words** rather than copy-pasting highlights.

### Three Types of Notes
1. **Fleeting Notes**: Quick reminders captured during the day (ideal for mobile capture or quick drafts) and reviewed within 48 hours.
2. **Literature Notes**: Brief, selective summaries of what you read, always keeping bibliographic context intact.
3. **Permanent Notes**: Atomic, evergreen explanations written as if for a reader who does not share your current context.

### Making Notes Discoverable Later
Instead of asking *"Under which folder should I file this?"*, ask *"In which context will I want to stumble upon this again?"* Good collections and concise tags turn an archive into a thinking partner.`,
    },
  ];

  for (const sample of samples) {
    await createNoteInDb(userId, sample);
  }
  return getUserNotesFromDb(userId);
}

export function getUserChatsFromDb(userId: string): StoredChatThreadRecord[] {
  const rows = db
    .prepare(
      `SELECT chat_id, user_id, title, scope_collection, strict_grounding, message_count, last_message_preview, created_at, updated_at
       FROM chat_threads
       WHERE user_id = ?
       ORDER BY updated_at DESC`
    )
    .all(userId) as Array<{
    chat_id: string;
    user_id: string;
    title: string;
    scope_collection: string;
    strict_grounding: number;
    message_count: number;
    last_message_preview: string;
    created_at: number;
    updated_at: number;
  }>;

  return rows.map((r) => ({
    id: r.chat_id,
    ownerId: r.user_id,
    title: r.title || 'Conversation',
    scopeCollection: r.scope_collection || 'all',
    strictGrounding: r.strict_grounding !== 0,
    messageCount: r.message_count || 0,
    lastMessagePreview: r.last_message_preview || '',
    createdAtMs: r.created_at,
    updatedAtMs: r.updated_at,
  }));
}

export function getChatMessagesFromDb(
  userId: string,
  chatId: string
): StoredChatMessageRecord[] {
  const rows = db
    .prepare(
      `SELECT message_id, chat_id, user_id, role, content, citations_json, created_at
       FROM chat_messages
       WHERE user_id = ? AND chat_id = ?
       ORDER BY created_at ASC`
    )
    .all(userId, chatId) as Array<{
    message_id: string;
    chat_id: string;
    user_id: string;
    role: string;
    content: string;
    citations_json: string;
    created_at: number;
  }>;

  return rows.map((m) => {
    let citations: unknown[] = [];
    try {
      citations = JSON.parse(m.citations_json || '[]') as unknown[];
    } catch {
      citations = [];
    }
    return {
      id: m.message_id,
      ownerId: m.user_id,
      chatId: m.chat_id,
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
      citations: Array.isArray(citations) ? citations : [],
      createdAtMs: m.created_at,
    };
  });
}

export function saveChatExchangeInDb(params: {
  userId: string;
  chatId?: string | null;
  question: string;
  answer: string;
  citations: unknown[];
  scopeCollection: string;
  strictGrounding: boolean;
}): {
  chatId: string;
  chats: StoredChatThreadRecord[];
  messages: StoredChatMessageRecord[];
} {
  const now = Date.now();
  const chatId =
    params.chatId && /^[a-zA-Z0-9_\-]{3,128}$/.test(params.chatId)
      ? params.chatId
      : `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const userMsgId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const botMsgId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

  const safeQuestion = params.question.trim().slice(0, 30000);
  const safeAnswer = params.answer.slice(0, 30000);
  const preview = safeAnswer.replace(/\s+/g, ' ').slice(0, 260);
  const citationsJson = JSON.stringify((params.citations || []).slice(0, 10));

  const tx = db.transaction(() => {
    const existing = db
      .prepare('SELECT message_count FROM chat_threads WHERE chat_id = ? AND user_id = ?')
      .get(chatId, params.userId) as { message_count: number } | undefined;

    if (!existing) {
      db.prepare(
        `INSERT INTO chat_threads
         (chat_id, user_id, title, scope_collection, strict_grounding, message_count, last_message_preview, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 2, ?, ?, ?)`
      ).run(
        chatId,
        params.userId,
        safeQuestion.slice(0, 90),
        (params.scopeCollection || 'all').slice(0, 60),
        params.strictGrounding ? 1 : 0,
        preview,
        now,
        now + 1
      );
    } else {
      db.prepare(
        `UPDATE chat_threads
         SET message_count = ?, last_message_preview = ?, updated_at = ?
         WHERE chat_id = ? AND user_id = ?`
      ).run(
        Math.min(500, (existing.message_count || 0) + 2),
        preview,
        now + 1,
        chatId,
        params.userId
      );
    }

    db.prepare(
      `INSERT INTO chat_messages (message_id, chat_id, user_id, role, content, citations_json, created_at)
       VALUES (?, ?, ?, 'user', ?, '[]', ?)`
    ).run(userMsgId, chatId, params.userId, safeQuestion, now);

    db.prepare(
      `INSERT INTO chat_messages (message_id, chat_id, user_id, role, content, citations_json, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?)`
    ).run(botMsgId, chatId, params.userId, safeAnswer, citationsJson, now + 1);
  });
  tx();

  savePersistentBackupSnapshot();

  return {
    chatId,
    chats: getUserChatsFromDb(params.userId),
    messages: getChatMessagesFromDb(params.userId, chatId),
  };
}

export function deleteChatThreadInDb(
  userId: string,
  chatId: string
): StoredChatThreadRecord[] {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM chat_messages WHERE user_id = ? AND chat_id = ?').run(userId, chatId);
    db.prepare('DELETE FROM chat_threads WHERE user_id = ? AND chat_id = ?').run(userId, chatId);
  });
  tx();
  savePersistentBackupSnapshot();
  return getUserChatsFromDb(userId);
}

// ============================================================================
// Work Projects & Project To-Do Management (Telegram Bot #3 + Web Workspace)
// ============================================================================

export interface WorkProjectRecord {
  id: string;
  userId: string;
  projectNumber: number; // 1, 2, 3...
  name: string;
  pendingCount: number;
  completedCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectTaskRecord {
  id: string;
  userId: string;
  projectId: string;
  projectNumber: number;
  projectName: string;
  taskIndex: number; // 1-based index among pending tasks in this project (or 0 if completed)
  displayCode: string; // e.g. "#1-1", "#1-2"
  title: string;
  dueDate: string | null; // YYYY-MM-DD or null for pure list items
  dueTime: string | null; // HH:mm or null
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

interface RawWorkProjectRow {
  project_id: string;
  user_id: string;
  project_number: number;
  name: string;
  created_at: number;
  updated_at: number;
}

interface RawProjectTaskRow {
  task_id: string;
  user_id: string;
  project_id: string;
  title: string;
  due_date: string | null;
  due_time: string | null;
  status: string;
  source: string;
  pre_notified: number;
  snooze_until: number | null;
  last_alerted_at: number;
  auto_retry_count: number;
  awaiting_response: number;
  created_at: number;
  completed_at: number | null;
}

const PROJECT_TASK_COLUMNS = `task_id, user_id, project_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, created_at, completed_at`;

export function getUserProjects(userId: string): WorkProjectRecord[] {
  const projectRows = db
    .prepare(
      `SELECT project_id, user_id, project_number, name, created_at, updated_at
       FROM work_projects
       WHERE user_id = ?
       ORDER BY project_number ASC, created_at ASC`
    )
    .all(userId) as RawWorkProjectRow[];

  const countRows = db
    .prepare(
      `SELECT project_id,
              SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_cnt,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_cnt
       FROM project_tasks
       WHERE user_id = ?
       GROUP BY project_id`
    )
    .all(userId) as Array<{
    project_id: string;
    pending_cnt: number | null;
    completed_cnt: number | null;
  }>;

  const countMap = new Map<string, { pending: number; completed: number }>();
  for (const c of countRows) {
    countMap.set(c.project_id, {
      pending: Number(c.pending_cnt || 0),
      completed: Number(c.completed_cnt || 0),
    });
  }

  return projectRows.map((p) => {
    const counts = countMap.get(p.project_id) || { pending: 0, completed: 0 };
    return {
      id: p.project_id,
      userId: p.user_id,
      projectNumber: p.project_number,
      name: p.name,
      pendingCount: counts.pending,
      completedCount: counts.completed,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    };
  });
}

export function getProjectByNumber(
  userId: string,
  projectNumber: number
): WorkProjectRecord | null {
  const projects = getUserProjects(userId);
  return projects.find((p) => p.projectNumber === projectNumber) || null;
}

export function getProjectById(userId: string, projectId: string): WorkProjectRecord | null {
  const projects = getUserProjects(userId);
  return projects.find((p) => p.id === projectId) || null;
}

export function findOrCreateProjectByName(
  userId: string,
  rawName: string
): { project: WorkProjectRecord; createdNew: boolean } {
  const cleanName = rawName.trim().slice(0, 60);
  if (!cleanName) {
    throw new Error('Project name cannot be empty.');
  }

  const projects = getUserProjects(userId);
  // Also allow matching by "#1" or "1" if the user typed the project number as the prefix
  const numMatch = cleanName.match(/^#?(\d+)$/);
  if (numMatch) {
    const num = Number.parseInt(numMatch[1], 10);
    const byNum = projects.find((p) => p.projectNumber === num);
    if (byNum) {
      return { project: byNum, createdNew: false };
    }
  }

  const lower = cleanName.toLowerCase();
  const existing = projects.find((p) => p.name.toLowerCase() === lower);
  if (existing) {
    return { project: existing, createdNew: false };
  }

  const maxNumber = projects.reduce((max, p) => Math.max(max, p.projectNumber), 0);
  const nextNumber = maxNumber + 1;
  const projectId = `proj_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const now = Date.now();

  db.prepare(
    `INSERT INTO work_projects (project_id, user_id, project_number, name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(projectId, userId, nextNumber, cleanName, now, now);

  savePersistentBackupSnapshot();

  const created: WorkProjectRecord = {
    id: projectId,
    userId,
    projectNumber: nextNumber,
    name: cleanName,
    pendingCount: 0,
    completedCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  return { project: created, createdNew: true };
}

export function renameProject(
  userId: string,
  projectId: string,
  newName: string
): WorkProjectRecord | null {
  const cleanName = newName.trim().slice(0, 60);
  if (!cleanName) return null;

  const now = Date.now();
  const info = db
    .prepare(
      `UPDATE work_projects
       SET name = ?, updated_at = ?
       WHERE project_id = ? AND user_id = ?`
    )
    .run(cleanName, now, projectId, userId);

  if (info.changes === 0) return null;
  savePersistentBackupSnapshot();
  return getProjectById(userId, projectId);
}

export function deleteProject(userId: string, projectId: string): boolean {
  let deleted = false;
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM project_tasks WHERE project_id = ? AND user_id = ?').run(
      projectId,
      userId
    );
    const info = db
      .prepare('DELETE FROM work_projects WHERE project_id = ? AND user_id = ?')
      .run(projectId, userId);
    deleted = info.changes > 0;
  });
  tx();
  if (deleted) {
    savePersistentBackupSnapshot();
  }
  return deleted;
}

/**
 * Deterministic ordering of tasks inside a project so that #1-1, #1-2, #1-3 stay consistent
 * between Telegram commands (/1, /0, /done 1-1) and the Web UI Projects board:
 * 1. Pending tasks come before completed tasks.
 * 2. Among pending tasks: tasks WITH a due_date come first (sorted by due_date ASC, due_time ASC),
 *    followed by pure To-Do list tasks without a due_date (sorted by created_at ASC).
 */
export function getUserProjectTasks(
  userId: string,
  filterProjectId?: string
): ProjectTaskRecord[] {
  const projects = getUserProjects(userId);
  const projectMap = new Map<string, WorkProjectRecord>();
  for (const p of projects) {
    projectMap.set(p.id, p);
  }

  const rows = filterProjectId
    ? (db
        .prepare(
          `SELECT ${PROJECT_TASK_COLUMNS}
           FROM project_tasks
           WHERE user_id = ? AND project_id = ?
           ORDER BY
             CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
             CASE WHEN due_date IS NOT NULL AND due_date != '' THEN 0 ELSE 1 END ASC,
             COALESCE(due_date, '9999-12-31') ASC,
             COALESCE(due_time, '23:59') ASC,
             created_at ASC`
        )
        .all(userId, filterProjectId) as RawProjectTaskRow[])
    : (db
        .prepare(
          `SELECT ${PROJECT_TASK_COLUMNS}
           FROM project_tasks
           WHERE user_id = ?
           ORDER BY
             CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
             CASE WHEN due_date IS NOT NULL AND due_date != '' THEN 0 ELSE 1 END ASC,
             COALESCE(due_date, '9999-12-31') ASC,
             COALESCE(due_time, '23:59') ASC,
             created_at ASC`
        )
        .all(userId) as RawProjectTaskRow[]);

  // Track 1-based pending task index per project
  const pendingCounterByProject = new Map<string, number>();

  const mapped: ProjectTaskRecord[] = [];
  for (const row of rows) {
    const proj = projectMap.get(row.project_id);
    const projectNumber = proj ? proj.projectNumber : 0;
    const projectName = proj ? proj.name : 'Unknown';
    const isPending = row.status !== 'completed';

    let taskIndex = 0;
    if (isPending) {
      taskIndex = (pendingCounterByProject.get(row.project_id) || 0) + 1;
      pendingCounterByProject.set(row.project_id, taskIndex);
    }

    const displayCode = isPending
      ? `#${projectNumber}-${taskIndex}`
      : `#${projectNumber}-✓`;

    mapped.push({
      id: row.task_id,
      userId: row.user_id,
      projectId: row.project_id,
      projectNumber,
      projectName,
      taskIndex,
      displayCode,
      title: row.title,
      dueDate: row.due_date || null,
      dueTime: row.due_time || null,
      status: isPending ? 'pending' : 'completed',
      source: row.source === 'web' ? 'web' : 'telegram',
      preNotified: row.pre_notified === 1,
      snoozeUntil:
        typeof row.snooze_until === 'number' && row.snooze_until > 0
          ? row.snooze_until
          : null,
      lastAlertedAt: typeof row.last_alerted_at === 'number' ? row.last_alerted_at : 0,
      autoRetryCount: typeof row.auto_retry_count === 'number' ? row.auto_retry_count : 0,
      awaitingResponse: row.awaiting_response === 1,
      createdAt: row.created_at,
      completedAt: row.completed_at ?? null,
    });
  }

  // Sort by projectNumber ASC first, then pending status, then taskIndex
  mapped.sort((a, b) => {
    if (a.projectNumber !== b.projectNumber) return a.projectNumber - b.projectNumber;
    if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
    if (a.status === 'pending' && b.status === 'pending') return a.taskIndex - b.taskIndex;
    return (b.completedAt || b.createdAt) - (a.completedAt || a.createdAt);
  });

  return mapped;
}

export function createProjectTask(params: {
  userId: string;
  projectId?: string;
  projectName?: string;
  title: string;
  dueDate?: string | null;
  dueTime?: string | null;
  source: 'telegram' | 'web';
}): { task: ProjectTaskRecord; project: WorkProjectRecord; createdNewProject: boolean } {
  let project: WorkProjectRecord | null = null;
  let createdNewProject = false;

  if (params.projectId) {
    project = getProjectById(params.userId, params.projectId);
  }
  if (!project) {
    const res = findOrCreateProjectByName(
      params.userId,
      (params.projectName || 'General').trim() || 'General'
    );
    project = res.project;
    createdNewProject = res.createdNew;
  }

  const taskId = `ptask_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const cleanTitle = (params.title.trim() || 'Untitled Task').slice(0, 200);
  const rawTime = typeof params.dueTime === 'string' ? params.dueTime.trim() : '';
  const timeMatch = rawTime.match(/^(\d{1,2}):(\d{2})$/);
  let cleanTime: string | null = null;
  if (timeMatch) {
    const hh = Number(timeMatch[1]);
    const mm = Number(timeMatch[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      cleanTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
  }
  let cleanDate =
    params.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(params.dueDate.trim())
      ? params.dueDate.trim()
      : null;
  if (cleanTime && !cleanDate) {
    cleanDate = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
  const now = Date.now();

  db.prepare(
    `INSERT INTO project_tasks
     (task_id, user_id, project_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, 0, NULL, 0, 0, 0, ?, NULL)`
  ).run(taskId, params.userId, project.id, cleanTitle, cleanDate, cleanTime, params.source, now);

  db.prepare('UPDATE work_projects SET updated_at = ? WHERE project_id = ? AND user_id = ?').run(
    now,
    project.id,
    params.userId
  );

  savePersistentBackupSnapshot();

  const allTasks = getUserProjectTasks(params.userId, project.id);
  const createdTask = allTasks.find((t) => t.id === taskId)!;
  const updatedProject = getProjectById(params.userId, project.id)!;

  return {
    task: createdTask,
    project: updatedProject,
    createdNewProject,
  };
}

/**
 * Parses a task code like "#1-2", "1-2", "p1_2", "1 2" into { projectNumber, taskIndex }
 * and locates the matching pending ProjectTaskRecord.
 */
export function findPendingProjectTaskByCode(
  userId: string,
  rawRef: string
): ProjectTaskRecord | null {
  const clean = rawRef.trim();
  if (!clean) return null;

  // Match patterns: "#1-2", "1-2", "1_2", "1.2", "p1-2", "p1_2", "1 2"
  const m = clean.match(/^#?p?(\d+)\s*[-_.\s]\s*(\d+)$/i);
  if (m) {
    const projectNumber = Number.parseInt(m[1], 10);
    const taskIndex = Number.parseInt(m[2], 10);
    const allTasks = getUserProjectTasks(userId);
    return (
      allTasks.find(
        (t) =>
          t.status === 'pending' &&
          t.projectNumber === projectNumber &&
          t.taskIndex === taskIndex
      ) || null
    );
  }

  // Fallback: match by task ID or exact/substring title among pending project tasks
  const lower = clean.toLowerCase();
  const pending = getUserProjectTasks(userId).filter((t) => t.status === 'pending');
  return (
    pending.find(
      (t) =>
        t.id.toLowerCase() === lower ||
        t.displayCode.toLowerCase() === lower ||
        t.title.toLowerCase().includes(lower)
    ) || null
  );
}

export function getProjectTaskById(
  userId: string,
  taskId: string
): ProjectTaskRecord | null {
  const all = getUserProjectTasks(userId);
  return all.find((t) => t.id === taskId) || null;
}

export function setProjectTaskStatus(
  userId: string,
  taskId: string,
  status: 'pending' | 'completed'
): ProjectTaskRecord | null {
  const existing = getProjectTaskById(userId, taskId);
  if (!existing) return null;

  const completedAt = status === 'completed' ? Date.now() : null;
  const info = db
    .prepare(
      `UPDATE project_tasks
       SET status = ?, completed_at = ?, snooze_until = NULL, awaiting_response = 0, auto_retry_count = 0
       WHERE task_id = ? AND user_id = ?`
    )
    .run(status, completedAt, taskId, userId);

  if (info.changes === 0) return null;
  savePersistentBackupSnapshot();

  return getProjectTaskById(userId, taskId);
}

export function completeProjectTaskByCode(
  userId: string,
  rawRef: string
): { task: ProjectTaskRecord; oldDisplayCode: string } | null {
  const target = findPendingProjectTaskByCode(userId, rawRef);
  if (!target) return null;
  const oldDisplayCode = target.displayCode;
  const updated = setProjectTaskStatus(userId, target.id, 'completed');
  if (!updated) return null;
  return { task: updated, oldDisplayCode };
}

export function updateProjectTask(
  userId: string,
  taskId: string,
  updates: {
    projectId?: string;
    title?: string;
    dueDate?: string | null;
    dueTime?: string | null;
  }
): ProjectTaskRecord | null {
  const existing = getProjectTaskById(userId, taskId);
  if (!existing) return null;

  let nextProjectId = existing.projectId;
  if (updates.projectId && getProjectById(userId, updates.projectId)) {
    nextProjectId = updates.projectId;
  }

  const nextTitle =
    typeof updates.title === 'string' && updates.title.trim()
      ? updates.title.trim().slice(0, 200)
      : existing.title;

  let nextDueDate: string | null = existing.dueDate;
  if (updates.dueDate === null || updates.dueDate === '') {
    nextDueDate = null;
  } else if (
    typeof updates.dueDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(updates.dueDate.trim())
  ) {
    nextDueDate = updates.dueDate.trim();
  }

  let nextDueTime: string | null = existing.dueTime;
  if (updates.dueTime === null || updates.dueTime === '') {
    nextDueTime = null;
  } else if (typeof updates.dueTime === 'string') {
    const m = updates.dueTime.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        nextDueTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      }
    }
  }

  if (nextDueTime && !nextDueDate) {
    if (updates.dueDate === null || updates.dueDate === '') {
      nextDueTime = null;
    } else {
      nextDueDate = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    }
  }

  const scheduleChanged =
    nextDueDate !== existing.dueDate || nextDueTime !== existing.dueTime;

  if (scheduleChanged) {
    db.prepare(
      `UPDATE project_tasks
       SET project_id = ?, title = ?, due_date = ?, due_time = ?,
           pre_notified = 0, snooze_until = NULL, last_alerted_at = 0, auto_retry_count = 0, awaiting_response = 0
       WHERE task_id = ? AND user_id = ?`
    ).run(nextProjectId, nextTitle, nextDueDate, nextDueTime, taskId, userId);
  } else {
    db.prepare(
      `UPDATE project_tasks
       SET project_id = ?, title = ?, due_date = ?, due_time = ?
       WHERE task_id = ? AND user_id = ?`
    ).run(nextProjectId, nextTitle, nextDueDate, nextDueTime, taskId, userId);
  }

  savePersistentBackupSnapshot();
  return getProjectTaskById(userId, taskId);
}

export function deleteProjectTask(userId: string, taskId: string): boolean {
  const info = db
    .prepare('DELETE FROM project_tasks WHERE task_id = ? AND user_id = ?')
    .run(taskId, userId);
  if (info.changes > 0) {
    savePersistentBackupSnapshot();
    return true;
  }
  return false;
}

export function deleteProjectTaskByCode(
  userId: string,
  rawRef: string
): ProjectTaskRecord | null {
  const target = findPendingProjectTaskByCode(userId, rawRef);
  if (!target) return null;
  const ok = deleteProjectTask(userId, target.id);
  return ok ? target : null;
}

export function snoozeProjectTaskById(
  userId: string,
  taskId: string,
  minutes: number
): ProjectTaskRecord | null {
  const clampedMinutes = Math.max(1, Math.min(720, Math.round(minutes)));
  const snoozeUntil = Date.now() + clampedMinutes * 60 * 1000;
  const info = db
    .prepare(
      `UPDATE project_tasks
       SET snooze_until = ?, status = 'pending', completed_at = NULL, awaiting_response = 0, auto_retry_count = 0
       WHERE task_id = ? AND user_id = ?`
    )
    .run(snoozeUntil, taskId, userId);

  if (info.changes === 0) return null;
  savePersistentBackupSnapshot();
  return getProjectTaskById(userId, taskId);
}

export function clearProjectTaskSnoozeAndMarkAlerted(
  userId: string,
  taskId: string
): void {
  db.prepare(
    `UPDATE project_tasks
     SET snooze_until = NULL, last_alerted_at = ?, auto_retry_count = 0, awaiting_response = 1
     WHERE task_id = ? AND user_id = ?`
  ).run(Date.now(), taskId, userId);
  savePersistentBackupSnapshot();
}

export function markProjectTaskPreNotified(userId: string, taskId: string): void {
  db.prepare(
    `UPDATE project_tasks
     SET pre_notified = 1, last_alerted_at = ?, auto_retry_count = 0, awaiting_response = 1
     WHERE task_id = ? AND user_id = ?`
  ).run(Date.now(), taskId, userId);
  savePersistentBackupSnapshot();
}

export function recordProjectTaskAutoRetry(
  userId: string,
  taskId: string
): ProjectTaskRecord | null {
  const existing = getProjectTaskById(userId, taskId);
  if (!existing) return null;

  const nextCount = existing.autoRetryCount + 1;
  const stillAwaiting = nextCount < 3 ? 1 : 0;
  const now = Date.now();

  db.prepare(
    `UPDATE project_tasks
     SET auto_retry_count = ?, awaiting_response = ?, last_alerted_at = ?
     WHERE task_id = ? AND user_id = ?`
  ).run(nextCount, stillAwaiting, now, taskId, userId);
  savePersistentBackupSnapshot();

  return getProjectTaskById(userId, taskId);
}

export function acknowledgeAllAwaitingProjectTasks(userId: string): number {
  const info = db
    .prepare(
      `UPDATE project_tasks
       SET awaiting_response = 0
       WHERE user_id = ? AND awaiting_response = 1`
    )
    .run(userId);
  if (info.changes > 0) {
    savePersistentBackupSnapshot();
  }
  return info.changes;
}

// ============================================================================
// Bot #4: Conversational AI Agent Memory (agent_messages) & Consent Queue (agent_pending_actions)
// ============================================================================

export type AgentActionType =
  | 'create_note'
  | 'update_note'
  | 'delete_note'
  | 'create_project_task'
  | 'update_project_task'
  | 'complete_project_task'
  | 'delete_project_task'
  | 'create_reminder'
  | 'update_reminder'
  | 'complete_reminder'
  | 'delete_reminder';

export interface AgentMessageRecord {
  id: string;
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface AgentPendingActionRecord {
  id: string;
  userId: string;
  actionType: AgentActionType;
  summary: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  resolvedAt: number | null;
}

export function getAgentMessages(userId: string, limit = 20): AgentMessageRecord[] {
  const rows = db
    .prepare(
      `SELECT message_id, user_id, role, content, created_at
       FROM agent_messages
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(userId, limit) as Array<{
    message_id: string;
    user_id: string;
    role: string;
    content: string;
    created_at: number;
  }>;

  return rows.reverse().map((r) => ({
    id: r.message_id,
    userId: r.user_id,
    role: r.role === 'assistant' ? 'assistant' : 'user',
    content: r.content,
    createdAt: r.created_at,
  }));
}

export function appendAgentMessage(
  userId: string,
  role: 'user' | 'assistant',
  content: string
): AgentMessageRecord {
  const id = `agmsg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = Date.now();
  db.prepare(
    `INSERT INTO agent_messages (message_id, user_id, role, content, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, userId, role, content, createdAt);

  // Keep most recent 80 messages per user so table stays compact
  db.prepare(
    `DELETE FROM agent_messages
     WHERE user_id = ? AND message_id NOT IN (
       SELECT message_id FROM agent_messages
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 80
     )`
  ).run(userId, userId);

  savePersistentBackupSnapshot();
  return { id, userId, role, content, createdAt };
}

export function clearAgentMessages(userId: string): number {
  const info = db.prepare('DELETE FROM agent_messages WHERE user_id = ?').run(userId);
  db.prepare(
    `UPDATE agent_pending_actions
     SET status = 'rejected', resolved_at = ?
     WHERE user_id = ? AND status = 'pending'`
  ).run(Date.now(), userId);
  savePersistentBackupSnapshot();
  return info.changes;
}

export function createAgentPendingAction(params: {
  userId: string;
  actionType: AgentActionType;
  summary: string;
  payload: Record<string, unknown>;
}): AgentPendingActionRecord {
  const id = `agact_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = Date.now();
  const payloadJson = JSON.stringify(params.payload || {});

  db.prepare(
    `INSERT INTO agent_pending_actions
     (action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL)`
  ).run(id, params.userId, params.actionType, params.summary, payloadJson, createdAt);

  savePersistentBackupSnapshot();
  return {
    id,
    userId: params.userId,
    actionType: params.actionType,
    summary: params.summary,
    payload: params.payload,
    status: 'pending',
    createdAt,
    resolvedAt: null,
  };
}

function mapRawAgentActionRow(row: {
  action_id: string;
  user_id: string;
  action_type: string;
  summary: string;
  payload_json: string;
  status: string;
  created_at: number;
  resolved_at: number | null;
}): AgentPendingActionRecord {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payload_json || '{}');
  } catch {
    payload = {};
  }
  return {
    id: row.action_id,
    userId: row.user_id,
    actionType: row.action_type as AgentActionType,
    summary: row.summary,
    payload,
    status:
      row.status === 'approved' || row.status === 'rejected' ? row.status : 'pending',
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

export function getPendingAgentActions(userId: string): AgentPendingActionRecord[] {
  const rows = db
    .prepare(
      `SELECT action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at
       FROM agent_pending_actions
       WHERE user_id = ? AND status = 'pending'
       ORDER BY created_at ASC`
    )
    .all(userId) as Array<{
    action_id: string;
    user_id: string;
    action_type: string;
    summary: string;
    payload_json: string;
    status: string;
    created_at: number;
    resolved_at: number | null;
  }>;

  return rows.map(mapRawAgentActionRow);
}

export function getAgentPendingActionById(
  userId: string,
  actionId: string
): AgentPendingActionRecord | null {
  const row = db
    .prepare(
      `SELECT action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at
       FROM agent_pending_actions
       WHERE user_id = ? AND action_id = ?`
    )
    .get(userId, actionId) as
    | {
        action_id: string;
        user_id: string;
        action_type: string;
        summary: string;
        payload_json: string;
        status: string;
        created_at: number;
        resolved_at: number | null;
      }
    | undefined;

  return row ? mapRawAgentActionRow(row) : null;
}

export function rejectAgentPendingAction(
  userId: string,
  actionId: string
): AgentPendingActionRecord | null {
  const existing = getAgentPendingActionById(userId, actionId);
  if (!existing || existing.status !== 'pending') return null;

  const now = Date.now();
  db.prepare(
    `UPDATE agent_pending_actions
     SET status = 'rejected', resolved_at = ?
     WHERE user_id = ? AND action_id = ?`
  ).run(now, userId, actionId);

  savePersistentBackupSnapshot();
  return getAgentPendingActionById(userId, actionId);
}

export function rejectAllPendingAgentActions(userId: string): number {
  const info = db
    .prepare(
      `UPDATE agent_pending_actions
       SET status = 'rejected', resolved_at = ?
       WHERE user_id = ? AND status = 'pending'`
    )
    .run(Date.now(), userId);

  if (info.changes > 0) {
    savePersistentBackupSnapshot();
  }
  return info.changes;
}

export async function executeAndApproveAgentPendingAction(
  userId: string,
  actionId: string
): Promise<{
  action: AgentPendingActionRecord;
  resultPlain: string;
} | null> {
  const existing = getAgentPendingActionById(userId, actionId);
  if (!existing || existing.status !== 'pending') return null;

  const p = existing.payload;
  let resultPlain = '';

  if (existing.actionType === 'create_note') {
    const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : 'AI 整理笔记';
    const content = typeof p.content === 'string' ? p.content.trim() : '';
    const collection =
      typeof p.collection === 'string' && p.collection.trim()
        ? p.collection.trim()
        : 'General';
    const tags = Array.isArray(p.tags)
      ? p.tags.map((t) => String(t).replace(/^#+/, '').trim()).filter(Boolean)
      : ['agent-note'];

    const created = await createNoteFromTelegram({
      userId,
      title,
      content,
      collection,
      tags,
      attachments: [],
    });
    resultPlain = `📝 已存入知识库笔记：《${created.title}》 (分类: ${created.collection} · 已建立 ${created.chunkCount} 个检索段落)`;
  } else if (existing.actionType === 'update_note') {
    const rawNoteId = typeof p.noteId === 'string' ? p.noteId.trim() : '';
    const noteId = rawNoteId.replace(/^[\[("'「《]+|[\])"'」》]+$/g, '').trim();
    const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : '';
    const content = typeof p.content === 'string' ? p.content.trim() : '';
    const collection = typeof p.collection === 'string' ? p.collection.trim() : undefined;
    const tags = Array.isArray(p.tags)
      ? p.tags.map((t) => String(t).replace(/^#+/, '').trim()).filter(Boolean)
      : undefined;

    const allNotes = getUserNotesFromDb(userId);
    const existingNote =
      (noteId ? allNotes.find((n) => n.id === noteId) : null) ||
      (title
        ? allNotes.find((n) => n.title.toLowerCase() === title.toLowerCase()) ||
          allNotes.find((n) => n.title.toLowerCase().includes(title.toLowerCase()))
        : null) ||
      null;
    if (existingNote) {
      const updated = await updateNoteInDb(userId, existingNote.id, {
        title: title || existingNote.title,
        content: content || existingNote.content,
        collection: collection || existingNote.collection,
        tags: tags || existingNote.tags,
      });
      resultPlain = `📝 已更新知识库笔记：《${updated?.title || title}》`;
    } else {
      const created = await createNoteFromTelegram({
        userId,
        title: title || 'AI 更新笔记',
        content,
        collection: collection || 'General',
        tags: tags || ['agent-note'],
        attachments: [],
      });
      resultPlain = `📝 已新建并存入知识库笔记：《${created.title}》 (分类: ${created.collection})`;
    }
  } else if (existing.actionType === 'delete_note') {
    const rawNoteId = typeof p.noteId === 'string' ? p.noteId.trim() : '';
    const noteId = rawNoteId.replace(/^[\[("'「《]+|[\])"'」》]+$/g, '').trim();
    const rawQuery =
      typeof p.queryOrTitle === 'string' && p.queryOrTitle.trim()
        ? p.queryOrTitle
        : typeof p.title === 'string'
        ? p.title
        : '';
    const titleQuery = rawQuery.replace(/^[《"']|[》"']$/g, '').trim().toLowerCase();
    const allNotes = getUserNotesFromDb(userId);
    const searchFallbackHit = titleQuery
      ? searchNotesForAgent(userId, titleQuery, undefined, 1)[0]
      : undefined;
    const target =
      (noteId ? allNotes.find((n) => n.id === noteId) : null) ||
      (titleQuery
        ? allNotes.find(
            (n) =>
              n.title.toLowerCase() === titleQuery ||
              n.title.toLowerCase().includes(titleQuery)
          ) ||
          (searchFallbackHit
            ? allNotes.find((n) => n.id === searchFallbackHit.noteId)
            : null)
        : null);
    if (target) {
      deleteIndexedNote(userId, target.id);
      resultPlain = `🗑️ 已从数据库删除知识库笔记：《${target.title}》`;
    } else {
      resultPlain = `⚠️ 未找到要删除的笔记 "${rawQuery.trim() || noteId}"`;
    }
  } else if (existing.actionType === 'create_project_task') {
    const projectName =
      typeof p.projectName === 'string' && p.projectName.trim()
        ? p.projectName.trim()
        : 'General';
    const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : '工作待办';
    const dueDate =
      typeof p.dueDate === 'string' && p.dueDate.trim() ? p.dueDate.trim() : null;
    const dueTime =
      typeof p.dueTime === 'string' && p.dueTime.trim() ? p.dueTime.trim() : null;

    const created = createProjectTask({
      userId,
      projectName,
      title,
      dueDate,
      dueTime,
      source: 'telegram',
    });
    const dl = created.task.dueDate
      ? ` (${created.task.dueDate}${created.task.dueTime ? ' ' + created.task.dueTime : ''})`
      : '';
    resultPlain = `🗂️ 已存入工作项目待办：${created.task.displayCode} [#${created.project.projectNumber} ${created.project.name}] ${created.task.title}${dl}`;
  } else if (existing.actionType === 'update_project_task') {
    const taskCode = typeof p.taskCode === 'string' ? p.taskCode.trim() : '';
    const target = findPendingProjectTaskByCode(userId, taskCode);
    if (!target) {
      resultPlain = `⚠️ 未找到编号为 "${taskCode}" 的未完成工作项目待办`;
    } else {
      let targetProjectId = target.projectId;
      if (
        typeof p.projectName === 'string' &&
        p.projectName.trim() &&
        p.projectName.trim().toLowerCase() !== target.projectName.toLowerCase()
      ) {
        targetProjectId = findOrCreateProjectByName(userId, p.projectName.trim()).project.id;
      }
      const nextTitle =
        typeof p.title === 'string' && p.title.trim() ? p.title.trim() : target.title;
      const clearDl = Boolean(p.clearDeadline);
      const nextDueDate = clearDl
        ? null
        : typeof p.dueDate === 'string' && p.dueDate.trim()
        ? p.dueDate.trim()
        : p.dueDate === null
        ? null
        : target.dueDate;
      const nextDueTime = clearDl
        ? null
        : typeof p.dueTime === 'string' && p.dueTime.trim()
        ? p.dueTime.trim()
        : p.dueTime === null
        ? null
        : target.dueTime;

      const updated = updateProjectTask(userId, target.id, {
        projectId: targetProjectId,
        title: nextTitle,
        dueDate: nextDueDate,
        dueTime: nextDueTime,
      });
      resultPlain = updated
        ? `✏️ 已更新工作项目待办：${updated.displayCode} [${updated.projectName}] ${updated.title}${
            updated.dueDate
              ? ` (${updated.dueDate}${updated.dueTime ? ' ' + updated.dueTime : ''})`
              : ' (无截止)'
          }`
        : `⚠️ 更新工作项目待办失败`;
    }
  } else if (existing.actionType === 'complete_project_task') {
    const taskCode = typeof p.taskCode === 'string' ? p.taskCode.trim() : '';
    const completed = completeProjectTaskByCode(userId, taskCode);
    resultPlain = completed
      ? `✅ 已标记工作项目待办完成：${completed.oldDisplayCode} [${completed.task.projectName}] ${completed.task.title}`
      : `⚠️ 未找到编号为 "${taskCode}" 的未完成项目待办`;
  } else if (existing.actionType === 'delete_project_task') {
    const taskCode = typeof p.taskCode === 'string' ? p.taskCode.trim() : '';
    const deleted = deleteProjectTaskByCode(userId, taskCode);
    resultPlain = deleted
      ? `🗑️ 已删除工作项目待办：${deleted.displayCode} [${deleted.projectName}] ${deleted.title}`
      : `⚠️ 未找到编号为 "${taskCode}" 的项目待办`;
  } else if (existing.actionType === 'create_reminder') {
    const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : '提醒事项';
    const dueDate =
      typeof p.dueDate === 'string' && p.dueDate.trim()
        ? p.dueDate.trim()
        : new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const dueTime =
      typeof p.dueTime === 'string' && p.dueTime.trim() ? p.dueTime.trim() : null;
    const recurrence =
      p.recurrence === 'daily' || p.recurrence === 'weekly' || p.recurrence === 'monthly'
        ? p.recurrence
        : 'none';

    const created = createReminder({
      userId,
      title,
      dueDate,
      dueTime,
      recurrence,
      source: 'telegram',
    });
    resultPlain = `⏰ 已存入个人日程提醒：${created.title} — ${created.dueDate}${
      created.dueTime ? ' ' + created.dueTime : ' 全天'
    }`;
  } else if (existing.actionType === 'update_reminder') {
    const queryOrNumber =
      typeof p.queryOrNumber === 'string' ? p.queryOrNumber.trim() : '';
    const target = findPendingReminderByIndexOrQuery(userId, queryOrNumber);
    if (!target) {
      resultPlain = `⚠️ 未找到匹配 "${queryOrNumber}" 的未完成个人提醒`;
    } else {
      const rem = target.reminder;
      const updated = updateReminder(userId, rem.id, {
        title: typeof p.title === 'string' && p.title.trim() ? p.title.trim() : rem.title,
        dueDate:
          typeof p.dueDate === 'string' && p.dueDate.trim()
            ? p.dueDate.trim()
            : rem.dueDate,
        dueTime:
          typeof p.dueTime === 'string' && p.dueTime.trim()
            ? p.dueTime.trim()
            : p.dueTime === null
            ? null
            : rem.dueTime,
      });
      resultPlain = updated
        ? `✏️ 已修改个人日程提醒：${updated.title} — ${updated.dueDate}${
            updated.dueTime ? ' ' + updated.dueTime : ' 全天'
          }`
        : `⚠️ 修改个人提醒失败`;
    }
  } else if (existing.actionType === 'complete_reminder') {
    const queryOrNumber =
      typeof p.queryOrNumber === 'string' ? p.queryOrNumber.trim() : '';
    const completed = completeReminderByIndexOrQuery(userId, queryOrNumber);
    resultPlain = completed
      ? `✅ 已标记个人提醒完成：${completed.title}`
      : `⚠️ 未找到匹配 "${queryOrNumber}" 的未完成个人提醒`;
  } else if (existing.actionType === 'delete_reminder') {
    const queryOrNumber =
      typeof p.queryOrNumber === 'string' ? p.queryOrNumber.trim() : '';
    const deleted = deleteReminderByIndexOrQuery(userId, queryOrNumber);
    resultPlain = deleted
      ? `🗑️ 已删除个人日程提醒：${deleted.title}`
      : `⚠️ 未找到匹配 "${queryOrNumber}" 的个人提醒`;
  }

  const now = Date.now();
  db.prepare(
    `UPDATE agent_pending_actions
     SET status = 'approved', resolved_at = ?
     WHERE user_id = ? AND action_id = ?`
  ).run(now, userId, actionId);

  savePersistentBackupSnapshot();
  const updatedAction = getAgentPendingActionById(userId, actionId)!;
  return {
    action: updatedAction,
    resultPlain,
  };
}

export function searchNotesForAgent(
  userId: string,
  query?: string,
  collection?: string,
  limit = 10,
  fallbackToRecent = false
): Array<{
  noteId: string;
  title: string;
  collection: string;
  tags: string[];
  contentPreview: string;
  updatedAt: number;
}> {
  const allNotes = getUserNotesFromDb(userId);
  const q = (query || '').trim().toLowerCase();
  const col = (collection || '').trim().toLowerCase();

  const pool = allNotes.filter((n) => {
    if (col && col !== 'all' && n.collection.toLowerCase() !== col) {
      return false;
    }
    return true;
  });

  if (!q) {
    return pool.slice(0, limit).map((n) => ({
      noteId: n.id,
      title: n.title,
      collection: n.collection,
      tags: n.tags,
      contentPreview: n.content.length > 1500 ? `${n.content.slice(0, 1500)}...` : n.content,
      updatedAt: n.updatedAtMs,
    }));
  }

  // Extract both alphanumeric tokens and CJK 2-char / 1-char tokens so Chinese queries without spaces always match
  const wordTokens = q.match(/[a-z0-9_\-]{2,}/g) || [];
  const cjkChars = q.match(/[\u4e00-\u9fff]/g) || [];
  const cjkBigrams: string[] = [];
  for (let i = 0; i < cjkChars.length - 1; i++) {
    cjkBigrams.push(cjkChars[i] + cjkChars[i + 1]);
  }
  const searchTerms = Array.from(
    new Set([q, ...wordTokens, ...cjkBigrams, ...cjkChars])
  ).filter(Boolean);

  const scored = pool.map((n) => {
    const titleLower = n.title.toLowerCase();
    const hay = `${titleLower} ${n.collection.toLowerCase()} ${n.tags
      .join(' ')
      .toLowerCase()} ${n.content.toLowerCase()}`;
    let score = 0;
    if (hay.includes(q)) score += 10;
    for (const term of searchTerms) {
      if (titleLower.includes(term)) score += term.length >= 2 ? 4 : 1;
      else if (hay.includes(term)) score += term.length >= 2 ? 2 : 0.5;
    }
    return { note: n, score };
  });

  const matched = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.note.updatedAtMs - a.note.updatedAtMs)
    .map((item) => item.note);

  const finalNotes = matched.length > 0 ? matched : fallbackToRecent ? pool : [];

  return finalNotes.slice(0, limit).map((n) => ({
    noteId: n.id,
    title: n.title,
    collection: n.collection,
    tags: n.tags,
    contentPreview: n.content.length > 1500 ? `${n.content.slice(0, 1500)}...` : n.content,
    updatedAt: n.updatedAtMs,
  }));
}
