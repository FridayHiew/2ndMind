import { useState } from 'react';
import {
  BellRing,
  BookOpen,
  Folder,
  FolderKanban,
  LogOut,
  MessageSquareText,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { IndexStats, UserProfile, WorkspaceView } from '../types';

interface SidebarProps {
  profile: UserProfile;
  activeView: WorkspaceView;
  selectedCollection: string;
  noteCountsByCollection: Record<string, number>;
  totalNotes: number;
  pendingRemindersCount: number;
  pendingProjectTasksCount: number;
  indexStats: IndexStats;
  syncingIndex: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectView: (view: WorkspaceView) => void;
  onSelectCollection: (collection: string) => void;
  onAddCollection: (name: string) => Promise<void>;
  onDeleteCollection: (name: string) => Promise<void>;
  onSyncIndex: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function Sidebar({
  profile,
  activeView,
  selectedCollection,
  noteCountsByCollection,
  totalNotes,
  pendingRemindersCount,
  pendingProjectTasksCount,
  indexStats,
  syncingIndex,
  mobileOpen,
  onCloseMobile,
  onSelectView,
  onSelectCollection,
  onAddCollection,
  onDeleteCollection,
  onSyncIndex,
  onSignOut,
}: SidebarProps) {
  const [addingCollection, setAddingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [savingCollection, setSavingCollection] = useState(false);

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCollectionName.trim();
    if (!trimmed) return;
    setSavingCollection(true);
    try {
      await onAddCollection(trimmed);
      setNewCollectionName('');
      setAddingCollection(false);
    } finally {
      setSavingCollection(false);
    }
  };

  const initials = (profile.displayName || 'U')
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  const navContent = (
    <aside className="w-64 shrink-0 h-full bg-[#F2F0EB] border-r border-[#E5E2DC] flex flex-col">
      {/* Brand Wordmark */}
      <div className="h-16 px-5 flex items-center justify-between border-b border-[#E5E2DC]">
        <span className="font-editorial text-xl font-semibold tracking-tight text-[#1A1918] whitespace-nowrap">
          KnowledgeBot
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="lg:hidden p-1.5 text-[#5E5B56] hover:text-[#1A1918] rounded-md cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Primary Workspace Navigation */}
      <div className="p-3 space-y-1">
        <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[#8A867E]">
          核心工作区
        </div>
        <button
          type="button"
          onClick={() => {
            onSelectView('notes');
            onSelectCollection('all');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors cursor-pointer ${
            activeView === 'notes' && selectedCollection === 'all'
              ? 'bg-white text-[#1B4332] font-semibold border border-[#E5E2DC]'
              : 'text-[#3E3C38] hover:bg-[#E9E6DE]/70 font-medium border border-transparent'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <BookOpen className="w-4 h-4 shrink-0" />
            <span className="truncate">全部知识笔记</span>
          </span>
          <span className="font-mono text-xs tabular-nums text-[#5E5B56]">{totalNotes}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectView('ask');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors cursor-pointer ${
            activeView === 'ask'
              ? 'bg-white text-[#1B4332] font-semibold border border-[#E5E2DC]'
              : 'text-[#3E3C38] hover:bg-[#E9E6DE]/70 font-medium border border-transparent'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <MessageSquareText className="w-4 h-4 shrink-0" />
            <span className="truncate">AI 知识库问答</span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectView('reminders');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors cursor-pointer ${
            activeView === 'reminders'
              ? 'bg-white text-[#1B4332] font-semibold border border-[#E5E2DC]'
              : 'text-[#3E3C38] hover:bg-[#E9E6DE]/70 font-medium border border-transparent'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <BellRing className="w-4 h-4 shrink-0" />
            <span className="truncate">个人日程提醒</span>
          </span>
          {pendingRemindersCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-[#EEF4F0] font-mono text-xs tabular-nums text-[#1B4332] font-semibold">
              {pendingRemindersCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectView('projects');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors cursor-pointer ${
            activeView === 'projects'
              ? 'bg-white text-[#1B4332] font-semibold border border-[#E5E2DC]'
              : 'text-[#3E3C38] hover:bg-[#E9E6DE]/70 font-medium border border-transparent'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <FolderKanban className="w-4 h-4 shrink-0" />
            <span className="truncate">工作项目待办</span>
          </span>
          {pendingProjectTasksCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-[#EEF4F0] font-mono text-xs tabular-nums text-[#1B4332] font-semibold">
              {pendingProjectTasksCount}
            </span>
          )}
        </button>

        <div className="pt-2 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[#8A867E]">
          连接与管理
        </div>

        <button
          type="button"
          onClick={() => {
            onSelectView('telegram');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors cursor-pointer ${
            activeView === 'telegram'
              ? 'bg-white text-[#1B4332] font-semibold border border-[#E5E2DC]'
              : 'text-[#3E3C38] hover:bg-[#E9E6DE]/70 font-medium border border-transparent'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <Send className="w-4 h-4 shrink-0" />
            <span className="truncate">Telegram 机器人</span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectView('settings');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors cursor-pointer ${
            activeView === 'settings'
              ? 'bg-white text-[#1B4332] font-semibold border border-[#E5E2DC]'
              : 'text-[#3E3C38] hover:bg-[#E9E6DE]/70 font-medium border border-transparent'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <Settings className="w-4 h-4 shrink-0" />
            <span className="truncate">系统与 AI 设置</span>
          </span>
        </button>
      </div>

      {/* Collections Directory */}
      <div className="flex-1 overflow-y-auto px-3 pt-3 pb-3 border-t border-[#E5E2DC]/80">
        <div className="flex items-center justify-between px-3 mb-2">
          <span className="text-xs font-semibold text-[#5E5B56]">笔记分类文件夹</span>
          <button
            type="button"
            onClick={() => setAddingCollection((v) => !v)}
            title="新建分类文件夹"
            aria-label="新建分类文件夹"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium text-[#1B4332] hover:bg-[#E9E6DE] rounded transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>新建</span>
          </button>
        </div>

        {addingCollection && (
          <form onSubmit={handleCreateCollection} className="px-2 mb-2.5">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newCollectionName}
                onChange={(e) => setNewCollectionName(e.target.value)}
                maxLength={60}
                placeholder="输入分类名称…"
                autoFocus
                className="w-full min-w-0 px-2.5 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-md text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
              />
              <button
                type="submit"
                disabled={savingCollection || !newCollectionName.trim()}
                className="px-2.5 py-1.5 text-xs font-medium bg-[#1B4332] text-white rounded-md hover:bg-[#2D6A4F] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                添加
              </button>
            </div>
          </form>
        )}

        <div className="space-y-0.5">
          {profile.collections.map((col) => {
            const count = noteCountsByCollection[col] || 0;
            const isSelected = activeView === 'notes' && selectedCollection === col;
            const canDelete = col !== 'General' && count === 0;
            return (
              <div
                key={col}
                className={`group flex items-center justify-between rounded-lg transition-colors ${
                  isSelected
                    ? 'bg-white text-[#1B4332] font-semibold border border-[#E5E2DC]'
                    : 'text-[#3E3C38] hover:bg-[#E9E6DE]/70 border border-transparent'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectView('notes');
                    onSelectCollection(col);
                    onCloseMobile();
                  }}
                  className="flex-1 flex items-center gap-2.5 px-3 py-1.5 text-sm min-w-0 text-left cursor-pointer"
                >
                  <Folder className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  <span className="truncate">{col}</span>
                </button>
                <div className="flex items-center gap-1 pr-2.5 shrink-0">
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => void onDeleteCollection(col)}
                      title={`删除空分类 ${col}`}
                      aria-label={`Remove ${col}`}
                      className="opacity-0 group-hover:opacity-100 p-1 text-[#8A867E] hover:text-[#B91C1C] transition-opacity cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                  <span className="font-mono text-xs tabular-nums text-[#5E5B56]">{count}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Quiet Semantic Index Readout */}
      <div className="px-4 py-3 border-t border-[#E5E2DC] text-xs text-[#5E5B56]">
        <div className="flex items-center justify-between mb-1">
          <span className="font-medium text-[#3E3C38]">RAG 检索索引</span>
          <button
            type="button"
            onClick={() => void onSyncIndex()}
            disabled={syncingIndex}
            className="inline-flex items-center gap-1 text-[#1B4332] hover:text-[#2D6A4F] font-medium disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3 h-3 ${syncingIndex ? 'animate-spin' : ''}`} />
            <span>{syncingIndex ? '同步中' : '重建索引'}</span>
          </button>
        </div>
        <p className="font-mono text-[11px] tabular-nums text-[#5E5B56]">
          {indexStats.noteCount} 篇笔记 · {indexStats.chunkCount} 个语义切片
        </p>
      </div>

      {/* User Account Footer */}
      <div className="p-3 border-t border-[#E5E2DC] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          {profile.photoURL ? (
            <img
              src={profile.photoURL}
              alt={profile.displayName}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-full object-cover border border-[#D5D1C8] shrink-0"
            />
          ) : (
            <div className="w-8 h-8 rounded-full bg-[#1B4332] text-white text-xs font-semibold flex items-center justify-center shrink-0">
              {initials}
            </div>
          )}
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#1A1918] truncate">{profile.displayName}</p>
            <p className="text-[11px] text-[#5E5B56] truncate">{profile.email}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void onSignOut()}
          title="退出登录"
          aria-label="退出登录"
          className="p-2 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#E9E6DE] rounded-lg transition-colors shrink-0 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block h-full">{navContent}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-[#1A1918]/30" onClick={onCloseMobile} />
          <div className="relative z-10 h-full">{navContent}</div>
        </div>
      )}
    </>
  );
}
