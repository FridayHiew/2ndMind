import type Database from 'better-sqlite3';
import pg from 'pg';

const { Pool } = pg;

export interface PostgresSnapshotPayload {
  users?: Array<{
    user_id: string;
    email: string;
    display_name: string;
    password_hash: string;
    collections_json: string;
    created_at: number;
    updated_at: number;
  }>;
  indexedNotes?: Array<{
    user_id: string;
    note_id: string;
    title: string;
    collection: string;
    tags_json: string;
    content_hash: string;
    updated_at: number;
    created_at: number;
    pinned: number;
    content: string;
    attachments_json: string;
  }>;
  chatThreads?: Array<{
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
  chatMessages?: Array<{
    message_id: string;
    chat_id: string;
    user_id: string;
    role: string;
    content: string;
    citations_json: string;
    created_at: number;
  }>;
  telegramLinks?: Array<{
    user_id: string;
    chat_id: string;
    username: string;
    first_name: string;
    linked_at: number;
  }>;
  reminderSettings?: Array<{
    user_id: string;
    today_digest_times_json: string;
    tomorrow_digest_time: string;
    callmebot_user: string;
    reminder_digest_enabled?: number;
    project_digest_enabled?: number;
    project_digest_times_json?: string;
    telegram_unlinked_at: number;
    updated_at: number;
  }>;
  reminders?: Array<{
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
  }>;
  workProjects?: Array<{
    project_id: string;
    user_id: string;
    project_number: number;
    name: string;
    created_at: number;
    updated_at: number;
  }>;
  projectTasks?: Array<{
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
  }>;
  agentMessages?: Array<{
    message_id: string;
    user_id: string;
    role: string;
    content: string;
    created_at: number;
  }>;
  agentPendingActions?: Array<{
    action_id: string;
    user_id: string;
    action_type: string;
    summary: string;
    payload_json: string;
    status: string;
    created_at: number;
    resolved_at: number | null;
  }>;
}

let pgPool: pg.Pool | null = null;
let pgConnected = false;
let syncInFlight = false;
let pendingSnapshot: PostgresSnapshotPayload | null = null;

export function isPostgresConfigured(): boolean {
  return Boolean((process.env.DATABASE_URL || '').trim());
}

export function isPostgresConnected(): boolean {
  return pgConnected;
}

function getPool(): pg.Pool | null {
  const connStr = (process.env.DATABASE_URL || '').trim();
  if (!connStr) return null;
  if (!pgPool) {
    pgPool = new Pool({
      connectionString: connStr,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 8000,
    });
    pgPool.on('error', (err) => {
      console.warn('PostgreSQL background pool error:', err.message);
    });
  }
  return pgPool;
}

const POSTGRES_DDL = `
CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'User',
  password_hash TEXT NOT NULL DEFAULT '',
  collections_json TEXT NOT NULL DEFAULT '["General","Research","Work","Reading Notes"]',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS indexed_notes (
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  title TEXT NOT NULL,
  collection TEXT NOT NULL DEFAULT 'General',
  tags_json TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL DEFAULT '',
  updated_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (user_id, note_id)
);

CREATE TABLE IF NOT EXISTS chat_threads (
  chat_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  scope_collection TEXT NOT NULL DEFAULT 'all',
  strict_grounding INTEGER NOT NULL DEFAULT 1,
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_preview TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pg_chat_threads_user ON chat_threads(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  message_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pg_chat_messages_chat ON chat_messages(user_id, chat_id, created_at ASC);

CREATE TABLE IF NOT EXISTS telegram_links (
  user_id TEXT NOT NULL,
  chat_id TEXT PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  linked_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pg_telegram_links_user ON telegram_links(user_id, linked_at DESC);

CREATE TABLE IF NOT EXISTS reminder_settings (
  user_id TEXT PRIMARY KEY,
  today_digest_times_json TEXT NOT NULL DEFAULT '["08:00","12:00"]',
  tomorrow_digest_time TEXT NOT NULL DEFAULT '22:00',
  callmebot_user TEXT NOT NULL DEFAULT '',
  reminder_digest_enabled INTEGER NOT NULL DEFAULT 1,
  project_digest_enabled INTEGER NOT NULL DEFAULT 1,
  project_digest_times_json TEXT NOT NULL DEFAULT '["09:00"]',
  telegram_unlinked_at BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders (
  reminder_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  due_date TEXT NOT NULL,
  due_time TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  source TEXT NOT NULL DEFAULT 'telegram',
  pre_notified INTEGER NOT NULL DEFAULT 0,
  snooze_until BIGINT,
  last_alerted_at BIGINT NOT NULL DEFAULT 0,
  auto_retry_count INTEGER NOT NULL DEFAULT 0,
  awaiting_response INTEGER NOT NULL DEFAULT 0,
  recurrence TEXT NOT NULL DEFAULT 'none',
  linked_note_id TEXT,
  linked_note_title TEXT,
  phone_call INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  completed_at BIGINT
);

CREATE INDEX IF NOT EXISTS idx_pg_reminders_user_date ON reminders(user_id, status, due_date);

CREATE TABLE IF NOT EXISTS work_projects (
  project_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  project_number INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pg_work_projects_user ON work_projects(user_id, project_number ASC);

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
  snooze_until BIGINT,
  last_alerted_at BIGINT NOT NULL DEFAULT 0,
  auto_retry_count INTEGER NOT NULL DEFAULT 0,
  awaiting_response INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  completed_at BIGINT
);

CREATE INDEX IF NOT EXISTS idx_pg_project_tasks_user ON project_tasks(user_id, project_id, status);

CREATE TABLE IF NOT EXISTS agent_messages (
  message_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pg_agent_messages_user ON agent_messages(user_id, created_at ASC);

CREATE TABLE IF NOT EXISTS agent_pending_actions (
  action_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at BIGINT NOT NULL,
  resolved_at BIGINT
);

CREATE INDEX IF NOT EXISTS idx_pg_agent_pending_actions_user ON agent_pending_actions(user_id, status, created_at ASC);
`;

export async function initPostgresAndHydrate(
  sqliteDb: Database.Database,
  onHydrated: () => void
): Promise<void> {
  const pool = getPool();
  if (!pool) return;

  try {
    const client = await pool.connect();
    try {
      await client.query(POSTGRES_DDL);
      // Migrate existing PostgreSQL telegram_links primary key from user_id to chat_id if needed so 1 user can link multiple Telegram accounts/groups
      await client
        .query(`
          DO $$
          BEGIN
            IF EXISTS (
              SELECT 1
              FROM information_schema.key_column_usage
              WHERE table_name = 'telegram_links'
                AND column_name = 'user_id'
                AND constraint_name = 'telegram_links_pkey'
            ) THEN
              ALTER TABLE telegram_links DROP CONSTRAINT telegram_links_pkey;
              ALTER TABLE telegram_links ADD PRIMARY KEY (chat_id);
            END IF;
          END $$;
        `)
        .catch(() => undefined);
      await client
        .query(`
          ALTER TABLE reminder_settings ADD COLUMN IF NOT EXISTS reminder_digest_enabled INTEGER NOT NULL DEFAULT 1;
          ALTER TABLE reminder_settings ADD COLUMN IF NOT EXISTS project_digest_enabled INTEGER NOT NULL DEFAULT 1;
          ALTER TABLE reminder_settings ADD COLUMN IF NOT EXISTS project_digest_times_json TEXT NOT NULL DEFAULT '["09:00"]';
        `)
        .catch(() => undefined);
      pgConnected = true;
      console.log('Connected to PostgreSQL and verified schema tables.');

      const [
        usersRes,
        notesRes,
        chatsRes,
        msgsRes,
        linksRes,
        settingsRes,
        remindersRes,
        projectsRes,
        projectTasksRes,
        agentMessagesRes,
        agentActionsRes,
      ] = await Promise.all([
        client.query('SELECT user_id, email, display_name, password_hash, collections_json, created_at, updated_at FROM users'),
        client.query('SELECT user_id, note_id, title, collection, tags_json, content_hash, updated_at, created_at, pinned, content, attachments_json FROM indexed_notes'),
        client.query('SELECT chat_id, user_id, title, scope_collection, strict_grounding, message_count, last_message_preview, created_at, updated_at FROM chat_threads'),
        client.query('SELECT message_id, chat_id, user_id, role, content, citations_json, created_at FROM chat_messages'),
        client.query('SELECT user_id, chat_id, username, first_name, linked_at FROM telegram_links'),
        client.query('SELECT user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, telegram_unlinked_at, updated_at FROM reminder_settings'),
        client.query('SELECT reminder_id, user_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, recurrence, linked_note_id, linked_note_title, phone_call, created_at, completed_at FROM reminders'),
        client.query('SELECT project_id, user_id, project_number, name, created_at, updated_at FROM work_projects'),
        client.query('SELECT task_id, user_id, project_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, created_at, completed_at FROM project_tasks'),
        client.query('SELECT message_id, user_id, role, content, created_at FROM agent_messages'),
        client.query('SELECT action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at FROM agent_pending_actions'),
      ]);

      const tx = sqliteDb.transaction(() => {
        for (const u of usersRes.rows) {
          sqliteDb
            .prepare(
              `INSERT INTO users (user_id, email, display_name, password_hash, collections_json, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id) DO UPDATE SET
                 email = excluded.email,
                 display_name = excluded.display_name,
                 password_hash = CASE WHEN excluded.password_hash != '' THEN excluded.password_hash ELSE users.password_hash END,
                 collections_json = CASE WHEN excluded.updated_at >= users.updated_at THEN excluded.collections_json ELSE users.collections_json END,
                 updated_at = MAX(users.updated_at, excluded.updated_at)`
            )
            .run(
              String(u.user_id),
              String(u.email),
              String(u.display_name || 'User'),
              String(u.password_hash || ''),
              String(u.collections_json || '["General","Research","Work","Reading Notes"]'),
              Number(u.created_at || Date.now()),
              Number(u.updated_at || Date.now())
            );
        }

        for (const n of notesRes.rows) {
          sqliteDb
            .prepare(
              `INSERT INTO indexed_notes (user_id, note_id, title, collection, tags_json, content_hash, updated_at, created_at, pinned, content, attachments_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, note_id) DO UPDATE SET
                 title = CASE WHEN excluded.updated_at >= indexed_notes.updated_at THEN excluded.title ELSE indexed_notes.title END,
                 collection = CASE WHEN excluded.updated_at >= indexed_notes.updated_at THEN excluded.collection ELSE indexed_notes.collection END,
                 tags_json = CASE WHEN excluded.updated_at >= indexed_notes.updated_at THEN excluded.tags_json ELSE indexed_notes.tags_json END,
                 content_hash = CASE WHEN excluded.updated_at >= indexed_notes.updated_at THEN excluded.content_hash ELSE indexed_notes.content_hash END,
                 pinned = CASE WHEN excluded.updated_at >= indexed_notes.updated_at THEN excluded.pinned ELSE indexed_notes.pinned END,
                 content = CASE WHEN excluded.updated_at >= indexed_notes.updated_at THEN excluded.content ELSE indexed_notes.content END,
                 attachments_json = CASE WHEN excluded.updated_at >= indexed_notes.updated_at THEN excluded.attachments_json ELSE indexed_notes.attachments_json END,
                 updated_at = MAX(indexed_notes.updated_at, excluded.updated_at)`
            )
            .run(
              String(n.user_id),
              String(n.note_id),
              String(n.title || 'Untitled Note'),
              String(n.collection || 'General'),
              String(n.tags_json || '[]'),
              String(n.content_hash || ''),
              Number(n.updated_at || Date.now()),
              Number(n.created_at || Date.now()),
              Number(n.pinned ? 1 : 0),
              String(n.content || ''),
              String(n.attachments_json || '[]')
            );
        }

        for (const c of chatsRes.rows) {
          sqliteDb
            .prepare(
              `INSERT INTO chat_threads (chat_id, user_id, title, scope_collection, strict_grounding, message_count, last_message_preview, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(chat_id) DO UPDATE SET
                 message_count = MAX(chat_threads.message_count, excluded.message_count),
                 last_message_preview = CASE WHEN excluded.updated_at >= chat_threads.updated_at THEN excluded.last_message_preview ELSE chat_threads.last_message_preview END,
                 updated_at = MAX(chat_threads.updated_at, excluded.updated_at)`
            )
            .run(
              String(c.chat_id),
              String(c.user_id),
              String(c.title || 'Conversation'),
              String(c.scope_collection || 'all'),
              Number(c.strict_grounding ? 1 : 0),
              Number(c.message_count || 0),
              String(c.last_message_preview || ''),
              Number(c.created_at || Date.now()),
              Number(c.updated_at || Date.now())
            );
        }

        for (const m of msgsRes.rows) {
          sqliteDb
            .prepare(
              `INSERT OR IGNORE INTO chat_messages (message_id, chat_id, user_id, role, content, citations_json, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              String(m.message_id),
              String(m.chat_id),
              String(m.user_id),
              String(m.role || 'user'),
              String(m.content || ''),
              String(m.citations_json || '[]'),
              Number(m.created_at || Date.now())
            );
        }

        for (const s of settingsRes.rows) {
          sqliteDb
            .prepare(
              `INSERT INTO reminder_settings (user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, telegram_unlinked_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id) DO UPDATE SET
                 today_digest_times_json = CASE WHEN excluded.updated_at >= reminder_settings.updated_at THEN excluded.today_digest_times_json ELSE reminder_settings.today_digest_times_json END,
                 tomorrow_digest_time = CASE WHEN excluded.updated_at >= reminder_settings.updated_at THEN excluded.tomorrow_digest_time ELSE reminder_settings.tomorrow_digest_time END,
                 callmebot_user = CASE WHEN excluded.updated_at >= reminder_settings.updated_at THEN excluded.callmebot_user ELSE reminder_settings.callmebot_user END,
                 reminder_digest_enabled = CASE WHEN excluded.updated_at >= reminder_settings.updated_at THEN excluded.reminder_digest_enabled ELSE reminder_settings.reminder_digest_enabled END,
                 project_digest_enabled = CASE WHEN excluded.updated_at >= reminder_settings.updated_at THEN excluded.project_digest_enabled ELSE reminder_settings.project_digest_enabled END,
                 project_digest_times_json = CASE WHEN excluded.updated_at >= reminder_settings.updated_at THEN excluded.project_digest_times_json ELSE reminder_settings.project_digest_times_json END,
                 telegram_unlinked_at = MAX(reminder_settings.telegram_unlinked_at, excluded.telegram_unlinked_at),
                 updated_at = MAX(reminder_settings.updated_at, excluded.updated_at)`
            )
            .run(
              String(s.user_id),
              String(s.today_digest_times_json || '["08:00","12:00"]'),
              String(s.tomorrow_digest_time ?? '22:00'),
              String(s.callmebot_user || ''),
              s.reminder_digest_enabled !== undefined ? Number(s.reminder_digest_enabled ? 1 : 0) : 1,
              s.project_digest_enabled !== undefined ? Number(s.project_digest_enabled ? 1 : 0) : 1,
              String(s.project_digest_times_json || '["09:00"]'),
              Number(s.telegram_unlinked_at || 0),
              Number(s.updated_at || Date.now())
            );
        }

        for (const l of linksRes.rows) {
          sqliteDb
            .prepare(
              `INSERT OR IGNORE INTO telegram_links (user_id, chat_id, username, first_name, linked_at)
               VALUES (?, ?, ?, ?, ?)`
            )
            .run(
              String(l.user_id),
              String(l.chat_id),
              String(l.username || ''),
              String(l.first_name || 'Telegram User'),
              Number(l.linked_at || Date.now())
            );
        }

        for (const r of remindersRes.rows) {
          sqliteDb
            .prepare(
              `INSERT OR REPLACE INTO reminders
               (reminder_id, user_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, recurrence, linked_note_id, linked_note_title, phone_call, created_at, completed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              String(r.reminder_id),
              String(r.user_id),
              String(r.title || 'Untitled Task'),
              String(r.due_date || '2026-01-01'),
              r.due_time ? String(r.due_time) : null,
              r.status === 'completed' ? 'completed' : 'pending',
              r.source === 'web' ? 'web' : 'telegram',
              Number(r.pre_notified ? 1 : 0),
              r.snooze_until !== null && r.snooze_until !== undefined ? Number(r.snooze_until) : null,
              Number(r.last_alerted_at || 0),
              Number(r.auto_retry_count || 0),
              Number(r.awaiting_response ? 1 : 0),
              String(r.recurrence || 'none'),
              r.linked_note_id ? String(r.linked_note_id) : null,
              r.linked_note_title ? String(r.linked_note_title) : null,
              Number(r.phone_call ? 1 : 0),
              Number(r.created_at || Date.now()),
              r.completed_at !== null && r.completed_at !== undefined ? Number(r.completed_at) : null
            );
        }

        for (const p of projectsRes.rows) {
          sqliteDb
            .prepare(
              `INSERT OR REPLACE INTO work_projects
               (project_id, user_id, project_number, name, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(
              String(p.project_id),
              String(p.user_id),
              Number(p.project_number || 1),
              String(p.name || 'Project'),
              Number(p.created_at || Date.now()),
              Number(p.updated_at || Date.now())
            );
        }

        for (const t of projectTasksRes.rows) {
          sqliteDb
            .prepare(
              `INSERT OR REPLACE INTO project_tasks
               (task_id, user_id, project_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, created_at, completed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              String(t.task_id),
              String(t.user_id),
              String(t.project_id),
              String(t.title || 'Untitled Task'),
              t.due_date ? String(t.due_date) : null,
              t.due_time ? String(t.due_time) : null,
              t.status === 'completed' ? 'completed' : 'pending',
              t.source === 'web' ? 'web' : 'telegram',
              Number(t.pre_notified ? 1 : 0),
              t.snooze_until !== null && t.snooze_until !== undefined ? Number(t.snooze_until) : null,
              Number(t.last_alerted_at || 0),
              Number(t.auto_retry_count || 0),
              Number(t.awaiting_response ? 1 : 0),
              Number(t.created_at || Date.now()),
              t.completed_at !== null && t.completed_at !== undefined ? Number(t.completed_at) : null
            );
        }

        for (const am of agentMessagesRes.rows) {
          sqliteDb
            .prepare(
              `INSERT OR REPLACE INTO agent_messages
               (message_id, user_id, role, content, created_at)
               VALUES (?, ?, ?, ?, ?)`
            )
            .run(
              String(am.message_id),
              String(am.user_id),
              am.role === 'assistant' ? 'assistant' : 'user',
              String(am.content || ''),
              Number(am.created_at || Date.now())
            );
        }

        for (const pa of agentActionsRes.rows) {
          sqliteDb
            .prepare(
              `INSERT OR REPLACE INTO agent_pending_actions
               (action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              String(pa.action_id),
              String(pa.user_id),
              String(pa.action_type || 'create_note'),
              String(pa.summary || ''),
              String(pa.payload_json || '{}'),
              pa.status === 'approved' || pa.status === 'rejected' ? pa.status : 'pending',
              Number(pa.created_at || Date.now()),
              pa.resolved_at !== null && pa.resolved_at !== undefined ? Number(pa.resolved_at) : null
            );
        }
      });
      tx();
      onHydrated();
    } finally {
      client.release();
    }
  } catch (err) {
    pgConnected = false;
    console.warn(
      'PostgreSQL connection skipped (falling back to local database):',
      err instanceof Error ? err.message : err
    );
  }
}

async function flushSnapshotToPostgres(snapshot: PostgresSnapshotPayload): Promise<void> {
  const pool = getPool();
  if (!pool || !pgConnected) return;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (Array.isArray(snapshot.users)) {
      for (const u of snapshot.users) {
        await client.query(
          `INSERT INTO users (user_id, email, display_name, password_hash, collections_json, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (user_id) DO UPDATE SET
             email = EXCLUDED.email,
             display_name = EXCLUDED.display_name,
             password_hash = CASE WHEN EXCLUDED.password_hash != '' THEN EXCLUDED.password_hash ELSE users.password_hash END,
             collections_json = EXCLUDED.collections_json,
             updated_at = EXCLUDED.updated_at`,
          [
            u.user_id,
            u.email,
            u.display_name,
            u.password_hash,
            u.collections_json,
            u.created_at,
            u.updated_at,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.indexedNotes)) {
      const keepIds = snapshot.indexedNotes.map((n) => n.note_id);
      if (keepIds.length > 0) {
        await client.query(
          'DELETE FROM indexed_notes WHERE NOT (note_id = ANY($1::text[]))',
          [keepIds]
        );
      } else {
        await client.query('DELETE FROM indexed_notes');
      }
      for (const n of snapshot.indexedNotes) {
        await client.query(
          `INSERT INTO indexed_notes (user_id, note_id, title, collection, tags_json, content_hash, updated_at, created_at, pinned, content, attachments_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (user_id, note_id) DO UPDATE SET
             title = EXCLUDED.title,
             collection = EXCLUDED.collection,
             tags_json = EXCLUDED.tags_json,
             content_hash = EXCLUDED.content_hash,
             updated_at = EXCLUDED.updated_at,
             created_at = EXCLUDED.created_at,
             pinned = EXCLUDED.pinned,
             content = EXCLUDED.content,
             attachments_json = EXCLUDED.attachments_json`,
          [
            n.user_id,
            n.note_id,
            n.title,
            n.collection,
            n.tags_json,
            n.content_hash,
            n.updated_at,
            n.created_at,
            n.pinned,
            n.content,
            n.attachments_json,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.chatThreads)) {
      const keepChatIds = snapshot.chatThreads.map((c) => c.chat_id);
      if (keepChatIds.length > 0) {
        await client.query(
          'DELETE FROM chat_threads WHERE NOT (chat_id = ANY($1::text[]))',
          [keepChatIds]
        );
        await client.query(
          'DELETE FROM chat_messages WHERE NOT (chat_id = ANY($1::text[]))',
          [keepChatIds]
        );
      } else {
        await client.query('DELETE FROM chat_messages');
        await client.query('DELETE FROM chat_threads');
      }

      for (const c of snapshot.chatThreads) {
        await client.query(
          `INSERT INTO chat_threads (chat_id, user_id, title, scope_collection, strict_grounding, message_count, last_message_preview, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (chat_id) DO UPDATE SET
             title = EXCLUDED.title,
             scope_collection = EXCLUDED.scope_collection,
             strict_grounding = EXCLUDED.strict_grounding,
             message_count = EXCLUDED.message_count,
             last_message_preview = EXCLUDED.last_message_preview,
             updated_at = EXCLUDED.updated_at`,
          [
            c.chat_id,
            c.user_id,
            c.title,
            c.scope_collection,
            c.strict_grounding,
            c.message_count,
            c.last_message_preview,
            c.created_at,
            c.updated_at,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.chatMessages)) {
      for (const m of snapshot.chatMessages) {
        await client.query(
          `INSERT INTO chat_messages (message_id, chat_id, user_id, role, content, citations_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (message_id) DO NOTHING`,
          [
            m.message_id,
            m.chat_id,
            m.user_id,
            m.role,
            m.content,
            m.citations_json,
            m.created_at,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.reminderSettings)) {
      for (const s of snapshot.reminderSettings) {
        await client.query(
          `INSERT INTO reminder_settings (user_id, today_digest_times_json, tomorrow_digest_time, callmebot_user, reminder_digest_enabled, project_digest_enabled, project_digest_times_json, telegram_unlinked_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (user_id) DO UPDATE SET
             today_digest_times_json = EXCLUDED.today_digest_times_json,
             tomorrow_digest_time = EXCLUDED.tomorrow_digest_time,
             callmebot_user = EXCLUDED.callmebot_user,
             reminder_digest_enabled = EXCLUDED.reminder_digest_enabled,
             project_digest_enabled = EXCLUDED.project_digest_enabled,
             project_digest_times_json = EXCLUDED.project_digest_times_json,
             telegram_unlinked_at = EXCLUDED.telegram_unlinked_at,
             updated_at = EXCLUDED.updated_at`,
          [
            s.user_id,
            s.today_digest_times_json,
            s.tomorrow_digest_time,
            s.callmebot_user,
            s.reminder_digest_enabled ?? 1,
            s.project_digest_enabled ?? 1,
            s.project_digest_times_json || '["09:00"]',
            s.telegram_unlinked_at,
            s.updated_at,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.telegramLinks)) {
      await client.query('DELETE FROM telegram_links');
      for (const l of snapshot.telegramLinks) {
        await client.query(
          `INSERT INTO telegram_links (user_id, chat_id, username, first_name, linked_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (chat_id) DO UPDATE SET
             user_id = EXCLUDED.user_id,
             username = EXCLUDED.username,
             first_name = EXCLUDED.first_name,
             linked_at = EXCLUDED.linked_at`,
          [l.user_id, l.chat_id, l.username, l.first_name, l.linked_at]
        );
      }
    }

    if (Array.isArray(snapshot.reminders)) {
      const keepRemIds = snapshot.reminders.map((r) => r.reminder_id);
      if (keepRemIds.length > 0) {
        await client.query(
          'DELETE FROM reminders WHERE NOT (reminder_id = ANY($1::text[]))',
          [keepRemIds]
        );
      } else {
        await client.query('DELETE FROM reminders');
      }

      for (const r of snapshot.reminders) {
        await client.query(
          `INSERT INTO reminders
           (reminder_id, user_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, recurrence, linked_note_id, linked_note_title, phone_call, created_at, completed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
           ON CONFLICT (reminder_id) DO UPDATE SET
             title = EXCLUDED.title,
             due_date = EXCLUDED.due_date,
             due_time = EXCLUDED.due_time,
             status = EXCLUDED.status,
             source = EXCLUDED.source,
             pre_notified = EXCLUDED.pre_notified,
             snooze_until = EXCLUDED.snooze_until,
             last_alerted_at = EXCLUDED.last_alerted_at,
             auto_retry_count = EXCLUDED.auto_retry_count,
             awaiting_response = EXCLUDED.awaiting_response,
             recurrence = EXCLUDED.recurrence,
             linked_note_id = EXCLUDED.linked_note_id,
             linked_note_title = EXCLUDED.linked_note_title,
             phone_call = EXCLUDED.phone_call,
             created_at = EXCLUDED.created_at,
             completed_at = EXCLUDED.completed_at`,
          [
            r.reminder_id,
            r.user_id,
            r.title,
            r.due_date,
            r.due_time,
            r.status,
            r.source,
            r.pre_notified,
            r.snooze_until,
            r.last_alerted_at,
            r.auto_retry_count,
            r.awaiting_response,
            r.recurrence || 'none',
            r.linked_note_id,
            r.linked_note_title,
            r.phone_call,
            r.created_at,
            r.completed_at,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.workProjects)) {
      const keepProjIds = snapshot.workProjects.map((p) => p.project_id);
      if (keepProjIds.length > 0) {
        await client.query(
          'DELETE FROM work_projects WHERE NOT (project_id = ANY($1::text[]))',
          [keepProjIds]
        );
      } else {
        await client.query('DELETE FROM work_projects');
      }

      for (const p of snapshot.workProjects) {
        await client.query(
          `INSERT INTO work_projects
           (project_id, user_id, project_number, name, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (project_id) DO UPDATE SET
             project_number = EXCLUDED.project_number,
             name = EXCLUDED.name,
             updated_at = EXCLUDED.updated_at`,
          [
            p.project_id,
            p.user_id,
            p.project_number,
            p.name,
            p.created_at,
            p.updated_at,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.projectTasks)) {
      const keepTaskIds = snapshot.projectTasks.map((t) => t.task_id);
      if (keepTaskIds.length > 0) {
        await client.query(
          'DELETE FROM project_tasks WHERE NOT (task_id = ANY($1::text[]))',
          [keepTaskIds]
        );
      } else {
        await client.query('DELETE FROM project_tasks');
      }

      for (const t of snapshot.projectTasks) {
        await client.query(
          `INSERT INTO project_tasks
           (task_id, user_id, project_id, title, due_date, due_time, status, source, pre_notified, snooze_until, last_alerted_at, auto_retry_count, awaiting_response, created_at, completed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           ON CONFLICT (task_id) DO UPDATE SET
             project_id = EXCLUDED.project_id,
             title = EXCLUDED.title,
             due_date = EXCLUDED.due_date,
             due_time = EXCLUDED.due_time,
             status = EXCLUDED.status,
             source = EXCLUDED.source,
             pre_notified = EXCLUDED.pre_notified,
             snooze_until = EXCLUDED.snooze_until,
             last_alerted_at = EXCLUDED.last_alerted_at,
             auto_retry_count = EXCLUDED.auto_retry_count,
             awaiting_response = EXCLUDED.awaiting_response,
             created_at = EXCLUDED.created_at,
             completed_at = EXCLUDED.completed_at`,
          [
            t.task_id,
            t.user_id,
            t.project_id,
            t.title,
            t.due_date,
            t.due_time,
            t.status,
            t.source,
            t.pre_notified,
            t.snooze_until,
            t.last_alerted_at,
            t.auto_retry_count,
            t.awaiting_response,
            t.created_at,
            t.completed_at,
          ]
        );
      }
    }

    if (Array.isArray(snapshot.agentMessages)) {
      const keepMsgIds = snapshot.agentMessages.map((m) => m.message_id);
      if (keepMsgIds.length > 0) {
        await client.query(
          'DELETE FROM agent_messages WHERE NOT (message_id = ANY($1::text[]))',
          [keepMsgIds]
        );
      } else {
        await client.query('DELETE FROM agent_messages');
      }

      for (const m of snapshot.agentMessages) {
        await client.query(
          `INSERT INTO agent_messages (message_id, user_id, role, content, created_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (message_id) DO UPDATE SET
             content = EXCLUDED.content`,
          [m.message_id, m.user_id, m.role, m.content, m.created_at]
        );
      }
    }

    if (Array.isArray(snapshot.agentPendingActions)) {
      const keepActIds = snapshot.agentPendingActions.map((a) => a.action_id);
      if (keepActIds.length > 0) {
        await client.query(
          'DELETE FROM agent_pending_actions WHERE NOT (action_id = ANY($1::text[]))',
          [keepActIds]
        );
      } else {
        await client.query('DELETE FROM agent_pending_actions');
      }

      for (const a of snapshot.agentPendingActions) {
        await client.query(
          `INSERT INTO agent_pending_actions
           (action_id, user_id, action_type, summary, payload_json, status, created_at, resolved_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (action_id) DO UPDATE SET
             status = EXCLUDED.status,
             resolved_at = EXCLUDED.resolved_at`,
          [
            a.action_id,
            a.user_id,
            a.action_type,
            a.summary,
            a.payload_json,
            a.status,
            a.created_at,
            a.resolved_at,
          ]
        );
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.warn('PostgreSQL state sync error:', err instanceof Error ? err.message : err);
  } finally {
    client.release();
  }
}

export function schedulePostgresSync(snapshot: PostgresSnapshotPayload): void {
  if (!isPostgresConfigured() || !pgConnected) return;
  pendingSnapshot = snapshot;
  if (syncInFlight) return;

  syncInFlight = true;
  void (async () => {
    while (pendingSnapshot) {
      const next = pendingSnapshot;
      pendingSnapshot = null;
      await flushSnapshotToPostgres(next);
    }
    syncInFlight = false;
  })();
}
