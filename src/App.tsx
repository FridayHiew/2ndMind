import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Database, Menu, MessageSquarePlus, Plus } from 'lucide-react';
import { AskWorkspace } from './components/AskWorkspace';
import { NotesWorkspace } from './components/NotesWorkspace';
import { ProjectsWorkspace } from './components/ProjectsWorkspace';
import { RemindersWorkspace } from './components/RemindersWorkspace';
import { SettingsWorkspace } from './components/SettingsWorkspace';
import { Sidebar } from './components/Sidebar';
import { SignInView } from './components/SignInView';
import { TelegramWorkspace } from './components/TelegramWorkspace';
import {
  ackPendingTelegramSyncApi,
  askKnowledgeBase,
  claimInitialAdminApi,
  createNoteApi,
  deleteChatThreadApi,
  deleteNoteApi,
  fetchAuthStatusApi,
  fetchChatMessagesApi,
  fetchChatsApi,
  fetchIndexStats,
  fetchNotesApi,
  fetchPendingTelegramSyncApi,
  fetchProjectsApi,
  fetchRemindersApi,
  loginAdminApi,
  saveChatExchangeApi,
  seedSampleNotesApi,
  setOnSessionExpiredHandler,
  setSessionAuthToken,
  syncNotesIndex,
  togglePinNoteApi,
  updateCollectionsApi,
  updateNoteApi,
} from './services/api';
import type {
  ChatMessage,
  ChatThread,
  DatabaseEngineInfo,
  IndexStats,
  Note,
  NoteAttachment,
  UserProfile,
  WorkspaceView,
} from './types';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [defaultEmail, setDefaultEmail] = useState('kenhiew03@gmail.com');
  const [databaseInfo, setDatabaseInfo] = useState<DatabaseEngineInfo | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<WorkspaceView>('notes');
  const [selectedCollection, setSelectedCollection] = useState<string>('all');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [notes, setNotes] = useState<Note[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(true);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [pendingRemindersCount, setPendingRemindersCount] = useState(0);
  const [pendingProjectTasksCount, setPendingProjectTasksCount] = useState(0);

  const [chats, setChats] = useState<ChatThread[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [askingAi, setAskingAi] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [prefilledQuestion, setPrefilledQuestion] = useState<string | null>(null);

  const [indexStats, setIndexStats] = useState<IndexStats>({
    noteCount: 0,
    chunkCount: 0,
    lastIndexedAt: null,
  });
  const [syncingIndex, setSyncingIndex] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pullingTelegramRef = useRef(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const clearSessionState = useCallback(() => {
    setProfile(null);
    setNotes([]);
    setChats([]);
    setChatMessages([]);
    setSelectedNoteId(null);
    setActiveChatId(null);
    setPendingRemindersCount(0);
    setPendingProjectTasksCount(0);
    setSelectedCollection('all');
    setActiveView('notes');
    setAskError(null);
    setPrefilledQuestion(null);
    setIndexStats({ noteCount: 0, chunkCount: 0, lastIndexedAt: null });
  }, []);

  useEffect(() => {
    setOnSessionExpiredHandler(() => {
      clearSessionState();
    });
    return () => setOnSessionExpiredHandler(null);
  }, [clearSessionState]);

  // Load initial authentication status & database engine mode from backend
  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;

    const loadAuthStatus = async () => {
      try {
        const status = await fetchAuthStatusApi();
        if (cancelled) return;
        setSetupRequired(status.setupRequired);
        setDefaultEmail(status.defaultEmail || 'kenhiew03@gmail.com');
        setDatabaseInfo(status.database);
        setAuthReady(true);
      } catch {
        if (cancelled) return;
        setAuthReady(true);
        retryTimer = window.setTimeout(() => {
          if (!cancelled) void loadAuthStatus();
        }, 2500);
      }
    };

    void loadAuthStatus();
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, []);

  // Refresh notes, collections, reminders, and Telegram updates from PostgreSQL / Local DB
  const pullPendingTelegramSync = useCallback(async (): Promise<Note[] | null> => {
    if (!profile || pullingTelegramRef.current) return null;
    pullingTelegramRef.current = true;
    let latestNotes: Note[] | null = null;
    try {
      const [notesData, remData, projData, pending] = await Promise.all([
        fetchNotesApi().catch(() => null),
        fetchRemindersApi().catch(() => null),
        fetchProjectsApi().catch(() => null),
        fetchPendingTelegramSyncApi().catch(() => null),
      ]);

      if (notesData && Array.isArray(notesData.notes)) {
        latestNotes = notesData.notes;
        setNotes(notesData.notes);
        if (notesData.stats) {
          setIndexStats(notesData.stats);
        }
        if (
          Array.isArray(notesData.collections) &&
          notesData.collections.join('|') !== (profile.collections || []).join('|')
        ) {
          setProfile((prev) =>
            prev ? { ...prev, collections: notesData.collections } : prev
          );
        }
      }

      if (remData && Array.isArray(remData.reminders)) {
        setPendingRemindersCount(
          remData.reminders.filter((r) => r.status === 'pending').length
        );
      }

      if (projData && Array.isArray(projData.tasks)) {
        setPendingProjectTasksCount(
          projData.tasks.filter((t) => t.status === 'pending').length
        );
      }

      if (
        pending &&
        Array.isArray(pending.notes) &&
        Array.isArray(pending.collections) &&
        (pending.notes.length > 0 || pending.collections.length > 0)
      ) {
        const noteIds = pending.notes.map((n) => n.id);
        await ackPendingTelegramSyncApi(noteIds, pending.collections).catch(() => undefined);
      }
    } catch (err) {
      console.warn('Background workspace refresh error:', err);
    } finally {
      pullingTelegramRef.current = false;
    }
    return latestNotes;
  }, [profile]);

  const pullSyncRef = useRef(pullPendingTelegramSync);
  pullSyncRef.current = pullPendingTelegramSync;

  // Initial load and periodic refresh once authenticated
  useEffect(() => {
    if (!profile) return;

    setLoadingNotes(true);
    void Promise.all([
      fetchNotesApi(),
      fetchChatsApi(),
      fetchRemindersApi().catch(() => null),
      fetchProjectsApi().catch(() => null),
    ])
      .then(([notesRes, chatsRes, remRes, projRes]) => {
        if (notesRes && Array.isArray(notesRes.notes)) {
          setNotes(notesRes.notes);
        }
        if (notesRes?.stats) {
          setIndexStats(notesRes.stats);
        }
        if (notesRes && Array.isArray(notesRes.collections)) {
          setProfile((prev) =>
            prev && notesRes.collections.join('|') !== prev.collections.join('|')
              ? { ...prev, collections: notesRes.collections }
              : prev
          );
        }
        if (chatsRes && Array.isArray(chatsRes.chats)) {
          setChats(chatsRes.chats);
        }
        if (remRes && Array.isArray(remRes.reminders)) {
          setPendingRemindersCount(
            remRes.reminders.filter((r) => r.status === 'pending').length
          );
        }
        if (projRes && Array.isArray(projRes.tasks)) {
          setPendingProjectTasksCount(
            projRes.tasks.filter((t) => t.status === 'pending').length
          );
        }
      })
      .catch((err) => {
        console.error('Workspace load error:', err);
        showToast('Could not load notes from database.');
      })
      .finally(() => {
        setLoadingNotes(false);
      });

    const syncTimer = window.setInterval(() => {
      void pullSyncRef.current();
    }, 8000);

    return () => {
      window.clearInterval(syncTimer);
    };
  }, [profile?.uid, showToast]);

  // Load chat messages when activeChatId changes
  useEffect(() => {
    if (!profile || !activeChatId) {
      setChatMessages([]);
      setLoadingMessages(false);
      return;
    }

    setLoadingMessages(true);
    void fetchChatMessagesApi(activeChatId)
      .then((res) => {
        if (res && Array.isArray(res.messages)) {
          setChatMessages(res.messages);
        }
      })
      .catch((err) => {
        console.error('Chat messages load error:', err);
      })
      .finally(() => {
        setLoadingMessages(false);
      });
  }, [profile?.uid, activeChatId]);

  const noteCountsByCollection = useMemo(() => {
    const counts: Record<string, number> = {};
    const safeNotes = Array.isArray(notes) ? notes : [];
    for (const n of safeNotes) {
      counts[n.collection] = (counts[n.collection] || 0) + 1;
    }
    return counts;
  }, [notes]);

  const handleClaimSetup = async (params: {
    email: string;
    displayName: string;
    password: string;
  }) => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const res = await claimInitialAdminApi(params);
      setSessionAuthToken(res.token);
      setProfile(res.profile);
      setDatabaseInfo(res.database);
      setSetupRequired(false);
      showToast('管理员密码已加密保存，已进入工作区！');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '初始化管理员密码失败。');
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogin = async (params: { email: string; password: string }) => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const res = await loginAdminApi(params);
      setSessionAuthToken(res.token);
      setProfile(res.profile);
      setDatabaseInfo(res.database);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '登录失败，请检查邮箱或密码。');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setSessionAuthToken(null);
    clearSessionState();
  };

  const handleAddCollection = async (name: string) => {
    if (!profile) return;
    try {
      const res = await updateCollectionsApi([...profile.collections, name]);
      setProfile((prev) => (prev ? { ...prev, collections: res.collections } : prev));
      showToast(`Collection "${name}" added.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not add collection.');
    }
  };

  const handleDeleteCollection = async (name: string) => {
    if (!profile || name === 'General') return;
    try {
      const res = await updateCollectionsApi(
        profile.collections.filter((c) => c !== name)
      );
      setProfile((prev) => (prev ? { ...prev, collections: res.collections } : prev));
      if (selectedCollection === name) setSelectedCollection('all');
      showToast(`Collection "${name}" removed.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not remove collection.');
    }
  };

  const handleCreateNote = async (collectionOverride?: string) => {
    if (!profile) return;
    const targetCollection =
      collectionOverride ||
      (selectedCollection !== 'all' ? selectedCollection : 'General');
    try {
      const res = await createNoteApi({
        title: 'Untitled Note',
        content: '',
        collection: targetCollection,
        tags: [],
        attachments: [],
        pinned: false,
      });
      setNotes(res.notes);
      setIndexStats(res.stats);
      setActiveView('notes');
      setSelectedNoteId(res.note.id);
      showToast('New note created.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create note.');
    }
  };

  const handleCreateNoteWithAttachment = async (params: {
    title: string;
    content: string;
    collection: string;
    tags: string[];
    attachments: NoteAttachment[];
  }) => {
    if (!profile) return;
    try {
      const res = await createNoteApi({
        title: params.title,
        content: params.content,
        collection: params.collection,
        tags: params.tags,
        attachments: params.attachments,
        pinned: false,
      });
      setNotes(res.notes);
      setIndexStats(res.stats);
      setActiveView('notes');
      setSelectedNoteId(res.note.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create note with attachment.');
    }
  };

  const handleSaveNote = async (
    noteId: string,
    payload: {
      title: string;
      content: string;
      collection: string;
      tags: string[];
      attachments: NoteAttachment[];
    }
  ) => {
    if (!profile) return;
    try {
      const res = await updateNoteApi(noteId, payload);
      setNotes(res.notes);
      setIndexStats(res.stats);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save note.');
      throw err;
    }
  };

  const handleTogglePin = async (noteId: string, pinned: boolean) => {
    if (!profile) return;
    try {
      const res = await togglePinNoteApi(noteId, pinned);
      setNotes(res.notes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update pin state.');
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!profile) return;
    try {
      const res = await deleteNoteApi(noteId);
      setNotes(res.notes);
      setIndexStats(res.stats);
      if (selectedNoteId === noteId) {
        const fallback = res.notes.find((n) => n.id !== noteId);
        setSelectedNoteId(fallback ? fallback.id : null);
      }
      showToast('Note deleted.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete note.');
    }
  };

  const handleLoadSamples = async () => {
    if (!profile) return;
    try {
      const res = await seedSampleNotesApi();
      setNotes(res.notes);
      setIndexStats(res.stats);
      showToast('Loaded 3 sample research notes.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not load sample notes.');
    }
  };

  const handleManualSync = async () => {
    if (!profile || syncingIndex) return;
    setSyncingIndex(true);
    try {
      const syncedNotes =
        (await pullPendingTelegramSync()) ??
        (await fetchNotesApi()
          .then((r) => (Array.isArray(r.notes) ? r.notes : null))
          .catch(() => null)) ??
        notes;
      const summary = await syncNotesIndex(syncedNotes);
      const latestStats = await fetchIndexStats();
      setIndexStats(latestStats);
      showToast(`Indexed ${syncedNotes.length} notes (${summary.totalChunks} passages).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Index sync failed.');
    } finally {
      setSyncingIndex(false);
    }
  };

  const handleAskQuestion = async (params: {
    question: string;
    scopeCollection: string;
    strictGrounding: boolean;
  }) => {
    if (!profile) return;
    setAskingAi(true);
    setAskError(null);
    try {
      const history = chatMessages.slice(-6).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const reply = await askKnowledgeBase({
        question: params.question,
        scopeCollection: params.scopeCollection,
        strictGrounding: params.strictGrounding,
        history,
      });

      const saved = await saveChatExchangeApi({
        chatId: activeChatId,
        question: params.question,
        answer: reply.answer,
        citations: reply.citations,
        scopeCollection: params.scopeCollection,
        strictGrounding: params.strictGrounding,
      });

      setChats(saved.chats);
      setChatMessages(saved.messages);
      if (!activeChatId) {
        setActiveChatId(saved.chatId);
      }
    } catch (err) {
      setAskError(
        err instanceof Error ? err.message : 'Unable to answer your question right now.'
      );
    } finally {
      setAskingAi(false);
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    if (!profile) return;
    try {
      const res = await deleteChatThreadApi(chatId);
      setChats(res.chats);
      if (activeChatId === chatId) {
        setActiveChatId(null);
        setChatMessages([]);
      }
      showToast('Thread deleted.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete chat thread.');
    }
  };

  const handleOpenNoteById = (noteId: string) => {
    setSelectedCollection('all');
    setSelectedNoteId(noteId);
    setActiveView('notes');
  };

  const handleAskAboutNote = (noteTitle: string) => {
    setActiveChatId(null);
    setPrefilledQuestion(`Summarize the key points and takeaways from "${noteTitle}".`);
    setActiveView('ask');
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#FAF9F6] flex items-center justify-center">
        <div className="text-center space-y-2">
          <p className="font-editorial text-2xl font-semibold text-[#1A1918]">KnowledgeBot</p>
          <p className="text-xs text-[#5E5B56]">Opening your workspace…</p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <SignInView
        setupRequired={setupRequired}
        defaultEmail={defaultEmail}
        databaseInfo={databaseInfo}
        onLogin={handleLogin}
        onClaimSetup={handleClaimSetup}
        signingIn={signingIn}
        error={authError}
      />
    );
  }

  const breadcrumbTrail =
    activeView === 'ask'
      ? ['KnowledgeBot', 'AI 知识库问答']
      : activeView === 'reminders'
      ? ['KnowledgeBot', '个人日程提醒 (UTC+8)']
      : activeView === 'projects'
      ? ['KnowledgeBot', '工作项目待办 (Project Bot #3)']
      : activeView === 'telegram'
      ? ['KnowledgeBot', 'Telegram 4-Bot 机器人中心']
      : activeView === 'settings'
      ? ['KnowledgeBot', '系统与 AI 设置']
      : selectedCollection === 'all'
      ? ['KnowledgeBot', '全部知识笔记']
      : ['KnowledgeBot', '笔记分类', selectedCollection];

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#FAF9F6] text-[#1A1918] flex">
      <Sidebar
        profile={profile}
        activeView={activeView}
        selectedCollection={selectedCollection}
        noteCountsByCollection={noteCountsByCollection}
        totalNotes={notes.length}
        pendingRemindersCount={pendingRemindersCount}
        pendingProjectTasksCount={pendingProjectTasksCount}
        indexStats={indexStats}
        syncingIndex={syncingIndex}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSelectView={setActiveView}
        onSelectCollection={setSelectedCollection}
        onAddCollection={handleAddCollection}
        onDeleteCollection={handleDeleteCollection}
        onSyncIndex={handleManualSync}
        onSignOut={handleSignOut}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Contextual Workspace Header (Breadcrumb + Database Badge + Contextual Primary Action) */}
        <header className="h-16 shrink-0 px-5 lg:px-7 border-b border-[#E5E2DC] bg-[#FAF9F6] flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="打开导航菜单"
              className="lg:hidden p-2 -ml-2 text-[#5E5B56] hover:text-[#1A1918] rounded-lg cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>

            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm truncate">
              {breadcrumbTrail.map((crumb, idx) => (
                <span key={`${idx}-${crumb}`} className="flex items-center gap-2 truncate">
                  {idx > 0 && <span className="text-[#A39F97]">/</span>}
                  <span
                    className={
                      idx === breadcrumbTrail.length - 1
                        ? 'font-semibold text-[#1A1918] truncate'
                        : 'text-[#5E5B56] truncate'
                    }
                  >
                    {crumb}
                  </span>
                </span>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] border border-[#D4E4DA] rounded-md">
              <Database className="w-3 h-3" />
              <span>
                {databaseInfo?.postgresConnected ? 'PostgreSQL 已连接' : '本地持久化存储'}
              </span>
            </div>

            {activeView === 'ask' && (
              <button
                type="button"
                onClick={() => setActiveChatId(null)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
                <span>开启新对话</span>
              </button>
            )}

            {activeView === 'notes' && (
              <button
                type="button"
                onClick={() => void handleCreateNote()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建笔记</span>
              </button>
            )}

            {activeView === 'telegram' && (
              <button
                type="button"
                onClick={() => setActiveView('settings')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>配置 Bot Token</span>
              </button>
            )}

            {activeView === 'settings' && (
              <button
                type="button"
                onClick={() => setActiveView('telegram')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#1B4332] bg-white hover:bg-[#F2F0EB] border border-[#D5D1C8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>前往 Telegram 配对中心</span>
              </button>
            )}

            {(activeView === 'reminders' || activeView === 'projects') && (
              <button
                type="button"
                onClick={() => setActiveView('telegram')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#3E3C38] bg-white hover:bg-[#F2F0EB] border border-[#D5D1C8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Telegram 绑定状态</span>
              </button>
            )}
          </div>
        </header>

        {/* Active View */}
        {activeView === 'notes' && (
          <NotesWorkspace
            notes={notes}
            collections={profile.collections}
            selectedCollection={selectedCollection}
            selectedNoteId={selectedNoteId}
            loadingNotes={loadingNotes}
            onSelectNote={setSelectedNoteId}
            onCreateNote={handleCreateNote}
            onCreateNoteWithAttachment={handleCreateNoteWithAttachment}
            onSaveNote={handleSaveNote}
            onTogglePin={handleTogglePin}
            onDeleteNote={handleDeleteNote}
            onLoadSamples={handleLoadSamples}
            onAskAboutNote={handleAskAboutNote}
            onNotify={showToast}
          />
        )}

        {activeView === 'ask' && (
          <AskWorkspace
            notes={notes}
            collections={profile.collections}
            chats={chats}
            activeChatId={activeChatId}
            messages={chatMessages}
            loadingMessages={loadingMessages}
            sending={askingAi}
            error={askError}
            prefilledQuestion={prefilledQuestion}
            onConsumePrefilled={() => setPrefilledQuestion(null)}
            onSelectChat={setActiveChatId}
            onDeleteChat={handleDeleteChat}
            onAskQuestion={handleAskQuestion}
            onOpenNote={handleOpenNoteById}
            onGoToNotes={() => setActiveView('notes')}
          />
        )}

        {activeView === 'reminders' && (
          <RemindersWorkspace
            onNotify={showToast}
            onCountChange={setPendingRemindersCount}
            onOpenNote={handleOpenNoteById}
          />
        )}

        {activeView === 'projects' && (
          <ProjectsWorkspace
            onNotify={showToast}
            onCountChange={setPendingProjectTasksCount}
          />
        )}

        {activeView === 'telegram' && (
          <TelegramWorkspace
            notes={notes}
            onOpenNote={handleOpenNoteById}
            onNotify={showToast}
            onOpenSettings={() => setActiveView('settings')}
            onSyncFromTelegram={async () => {
              await pullPendingTelegramSync();
            }}
          />
        )}

        {activeView === 'settings' && (
          <SettingsWorkspace
            profile={profile}
            indexStats={indexStats}
            syncingIndex={syncingIndex}
            onSyncIndex={handleManualSync}
            onProfileUpdated={setProfile}
            onShowToast={showToast}
          />
        )}
      </div>

      {/* Non-blocking Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 px-4 py-2.5 text-xs font-medium text-white bg-[#1A1918] rounded-lg border border-[#3E3C38]"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
