import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlarmClock,
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Edit3,
  FolderKanban,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  createProjectApi,
  createProjectTaskApi,
  deleteProjectApi,
  deleteProjectTaskApi,
  fetchProjectsApi,
  renameProjectApi,
  snoozeProjectTaskApi,
  toggleProjectTaskStatusApi,
  triggerProjectDigestTestPushApi,
  updateProjectTaskApi,
} from '../services/api';
import type { MalaysiaDateTimeInfo, ProjectTaskItem, WorkProject } from '../types';

interface ProjectsWorkspaceProps {
  onNotify: (message: string) => void;
  onCountChange?: (pendingCount: number) => void;
}

export function ProjectsWorkspace({ onNotify, onCountChange }: ProjectsWorkspaceProps) {
  const [projects, setProjects] = useState<WorkProject[]>([]);
  const [tasks, setTasks] = useState<ProjectTaskItem[]>([]);
  const [malaysiaTime, setMalaysiaTime] = useState<MalaysiaDateTimeInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filter state: 'all' (/0) or specific projectId (/1, /2...)
  const [selectedProjectId, setSelectedProjectId] = useState<string>('all');
  const [showCompleted, setShowCompleted] = useState(false);

  // Natural-language quick composer vs structured manual form
  const [inputMode, setInputMode] = useState<'natural' | 'manual'>('natural');
  const [naturalInput, setNaturalInput] = useState('');
  const [manualProjectName, setManualProjectName] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualDueDate, setManualDueDate] = useState('');
  const [manualDueTime, setManualDueTime] = useState('');
  const [submittingTask, setSubmittingTask] = useState(false);

  // Manual new project creation
  const [addingProject, setAddingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [savingProject, setSavingProject] = useState(false);

  // Project inline rename
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [renameProjectText, setRenameProjectText] = useState('');

  // Task inline editing
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editProjectId, setEditProjectId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editDueTime, setEditDueTime] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // 08:00 AM Digest Test Push preview
  const [pushingDigest, setPushingDigest] = useState(false);
  const [digestPreviewMessages, setDigestPreviewMessages] = useState<string[] | null>(null);

  // Task search & collapsible help state
  const [taskSearchQuery, setTaskSearchQuery] = useState('');
  const [showBotHelp, setShowBotHelp] = useState(false);

  const syncCounts = useCallback(
    (nextTasks: ProjectTaskItem[]) => {
      if (onCountChange) {
        const pending = nextTasks.filter((t) => t.status === 'pending').length;
        onCountChange(pending);
      }
    },
    [onCountChange]
  );

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchProjectsApi();
      setProjects(res.projects);
      setTasks(res.tasks);
      setMalaysiaTime(res.malaysiaTime);
      syncCounts(res.tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法加载工作项目列表。');
    } finally {
      setLoading(false);
    }
  }, [syncCounts]);

  useEffect(() => {
    void loadProjects();
    const timer = window.setInterval(() => {
      if (submittingTask || Boolean(editingTaskId) || savingEdit) return;
      void fetchProjectsApi()
        .then((res) => {
          setProjects(res.projects);
          setTasks(res.tasks);
          setMalaysiaTime(res.malaysiaTime);
          syncCounts(res.tasks);
        })
        .catch(() => undefined);
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loadProjects, syncCounts, submittingTask, editingTaskId, savingEdit]);

  const handleNaturalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = naturalInput.trim();
    if (!trimmed || submittingTask) return;
    setSubmittingTask(true);
    setError(null);
    try {
      const res = await createProjectTaskApi({ naturalText: trimmed });
      setProjects(res.projects);
      setTasks(res.tasks);
      if (res.malaysiaTime) setMalaysiaTime(res.malaysiaTime);
      syncCounts(res.tasks);
      setNaturalInput('');
      const createdSummary = res.created
        .map((c) => `${c.displayCode || `#${c.projectNumber}`} [${c.projectName}] ${c.title}`)
        .join('；');
      onNotify(`已添加 ${res.created.length} 条项目待办：${createdSummary}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析并创建项目待办失败。');
    } finally {
      setSubmittingTask(false);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const projName = manualProjectName.trim();
    const title = manualTitle.trim();
    if (!projName || !title || submittingTask) return;
    setSubmittingTask(true);
    setError(null);
    try {
      const res = await createProjectTaskApi({
        projectName: projName,
        title,
        dueDate: manualDueDate.trim() || null,
        dueTime: manualDueTime.trim() || null,
      });
      setProjects(res.projects);
      setTasks(res.tasks);
      if (res.malaysiaTime) setMalaysiaTime(res.malaysiaTime);
      syncCounts(res.tasks);
      setManualTitle('');
      setManualDueDate('');
      setManualDueTime('');
      onNotify(`已添加至项目 [${projName}]：${title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建项目待办失败。');
    } finally {
      setSubmittingTask(false);
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed || savingProject) return;
    setSavingProject(true);
    setError(null);
    try {
      const res = await createProjectApi(trimmed);
      setProjects(res.projects);
      setTasks(res.tasks);
      syncCounts(res.tasks);
      setNewProjectName('');
      setAddingProject(false);
      setSelectedProjectId(res.project.id);
      onNotify(
        res.isNew
          ? `已创建项目 #${res.project.projectNumber} ${res.project.name}（Telegram 输入 /${res.project.projectNumber} 即可查看）`
          : `项目 #${res.project.projectNumber} ${res.project.name} 已存在`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建项目失败。');
    } finally {
      setSavingProject(false);
    }
  };

  const handleRenameProject = async (projectId: string) => {
    const trimmed = renameProjectText.trim();
    if (!trimmed) return;
    try {
      const res = await renameProjectApi(projectId, trimmed);
      setProjects(res.projects);
      setTasks(res.tasks);
      setRenamingProjectId(null);
      setRenameProjectText('');
      onNotify(`项目已重命名为 #${res.project.projectNumber} ${res.project.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名项目失败。');
    }
  };

  const handleDeleteProject = async (proj: WorkProject) => {
    try {
      const res = await deleteProjectApi(proj.id);
      setProjects(res.projects);
      setTasks(res.tasks);
      syncCounts(res.tasks);
      if (selectedProjectId === proj.id) {
        setSelectedProjectId('all');
      }
      onNotify(`已删除项目 #${proj.projectNumber} ${proj.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除项目失败。');
    }
  };

  const handleToggleTaskStatus = async (task: ProjectTaskItem) => {
    const nextStatus = task.status === 'pending' ? 'completed' : 'pending';
    try {
      const res = await toggleProjectTaskStatusApi(task.id, nextStatus);
      setProjects(res.projects);
      setTasks(res.tasks);
      syncCounts(res.tasks);
      onNotify(
        nextStatus === 'completed'
          ? `已完成 ${task.displayCode || `#${task.projectNumber}`} ${task.title}`
          : `已恢复为待办：${task.title}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败。');
    }
  };

  const handleStartEditTask = (task: ProjectTaskItem) => {
    setEditingTaskId(task.id);
    setEditProjectId(task.projectId);
    setEditTitle(task.title);
    setEditDueDate(task.dueDate || '');
    setEditDueTime(task.dueTime || '');
  };

  const handleSaveTaskEdit = async (taskId: string, clearDeadline = false) => {
    if (!editTitle.trim() || savingEdit) return;
    setSavingEdit(true);
    try {
      const res = await updateProjectTaskApi(taskId, {
        projectId: editProjectId,
        title: editTitle.trim(),
        dueDate: clearDeadline ? null : editDueDate.trim() || null,
        dueTime: clearDeadline ? null : editDueTime.trim() || null,
        clearDeadline,
      });
      setProjects(res.projects);
      setTasks(res.tasks);
      syncCounts(res.tasks);
      setEditingTaskId(null);
      onNotify(`已更新项目待办：${res.updated.title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存修改失败。');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSnoozeTask = async (task: ProjectTaskItem, minutes: number) => {
    try {
      const res = await snoozeProjectTaskApi(task.id, minutes);
      setProjects(res.projects);
      setTasks(res.tasks);
      onNotify(`已延后 ${minutes} 分钟：${task.title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '延后提醒失败。');
    }
  };

  const handleDeleteTask = async (task: ProjectTaskItem) => {
    try {
      const res = await deleteProjectTaskApi(task.id);
      setProjects(res.projects);
      setTasks(res.tasks);
      syncCounts(res.tasks);
      onNotify(`已删除 ${task.displayCode || ''} ${task.title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除待办失败。');
    }
  };

  const handleTestMorningDigestPush = async () => {
    if (pushingDigest) return;
    setPushingDigest(true);
    setError(null);
    try {
      const res = await triggerProjectDigestTestPushApi();
      setDigestPreviewMessages(Array.isArray(res.messages) ? res.messages : []);
      onNotify(
        res.sentToTelegram
          ? `已按“1个Project 1条Message”推送 ${res.projectCount} 个项目的早 08:00 汇总到 Telegram！`
          : `已生成 ${res.projectCount} 个项目的早 08:00 汇总预览（未绑定 Telegram 或 Bot 未开启）。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '测试推送失败。');
    } finally {
      setPushingDigest(false);
    }
  };

  const searchLower = taskSearchQuery.trim().toLowerCase();

  const pendingTasks = useMemo(
    () =>
      tasks.filter((t) => {
        if (t.status !== 'pending') return false;
        if (!searchLower) return true;
        return (
          t.title.toLowerCase().includes(searchLower) ||
          (t.projectName || '').toLowerCase().includes(searchLower) ||
          (t.displayCode || '').toLowerCase().includes(searchLower)
        );
      }),
    [tasks, searchLower]
  );

  const completedTasks = useMemo(
    () =>
      tasks.filter((t) => {
        if (t.status !== 'completed') return false;
        if (!searchLower) return true;
        return (
          t.title.toLowerCase().includes(searchLower) ||
          (t.projectName || '').toLowerCase().includes(searchLower) ||
          (t.displayCode || '').toLowerCase().includes(searchLower)
        );
      }),
    [tasks, searchLower]
  );

  const timedPendingCount = useMemo(
    () => pendingTasks.filter((t) => Boolean(t.dueDate || t.dueTime)).length,
    [pendingTasks]
  );

  // Group pending tasks by project
  const visibleProjects = useMemo(() => {
    if (selectedProjectId === 'all') {
      return projects;
    }
    return projects.filter((p) => p.id === selectedProjectId);
  }, [projects, selectedProjectId]);

  const formatDeadlineLabel = (task: ProjectTaskItem): { text: string; isUrgent: boolean; hasTime: boolean } => {
    if (!task.dueDate && !task.dueTime) {
      return { text: '清单待办 · 无截止', isUrgent: false, hasTime: false };
    }
    const today = malaysiaTime?.dateStr || '';
    let datePrefix = task.dueDate || '';
    if (task.dueDate === today) {
      datePrefix = `今天 (${task.dueDate})`;
    }
    const isOverdueOrToday = Boolean(task.dueDate && today && task.dueDate <= today);
    return {
      text: task.dueTime ? `${datePrefix} ${task.dueTime}` : `${datePrefix} 全天`,
      isUrgent: isOverdueOrToday,
      hasTime: Boolean(task.dueTime),
    };
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#FAF9F6] px-6 lg:px-10 py-8">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header Bar */}
        <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[#E5E2DC]">
          <div>
            <div className="flex items-center gap-2.5 mb-1.5">
              <h1 className="font-editorial text-3xl font-semibold text-[#1A1918]">
                工作项目待办 (Work Projects)
              </h1>
              <span className="px-2.5 py-0.5 text-xs font-mono font-semibold text-[#1B4332] bg-[#EEF4F0] border border-[#D4E4DA] rounded-md">
                Bot #3 · /0 全部 · /1 单项目
              </span>
            </div>
            <p className="text-sm text-[#5E5B56] max-w-3xl leading-relaxed">
              以 <strong>Project (编号 #1, #2…)</strong> 管理工作待办：支持<strong>无截止日期的纯清单</strong>与<strong>带具体时间的闹钟待办</strong>。每天早上{' '}
              <span className="font-mono font-semibold text-[#1A1918]">08:00 (UTC+8)</span>{' '}
              自动按「一个 Project 一条 Message」推送今日全部待办；有具体时间的任务到点自动响闹钟并支持 5 分钟 x 3 次追呼。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleTestMorningDigestPush()}
              disabled={pushingDigest}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] border border-[#D4E4DA] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {pushingDigest ? '正在推送早报…' : '测试推送 08:00 全部项目早报 (/0)'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void loadProjects()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#1A1918] bg-white border border-[#E5E2DC] hover:border-[#C8C3B8] rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {/* 4-Card KPI Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
            <p className="text-xs text-[#5E5B56] mb-1">🗂️ 活跃工作项目</p>
            <p className="font-editorial text-2xl font-semibold tabular-nums text-[#1A1918]">
              {projects.length}
            </p>
          </div>
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
            <p className="text-xs text-[#5E5B56] mb-1">📋 未完成项目待办</p>
            <p className="font-editorial text-2xl font-semibold tabular-nums text-[#1A1918]">
              {pendingTasks.length}
            </p>
          </div>
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
            <p className="text-xs text-[#5E5B56] mb-1">⏰ 带截止时间待办</p>
            <p className="font-editorial text-2xl font-semibold tabular-nums text-[#B45309]">
              {timedPendingCount}
            </p>
          </div>
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
            <p className="text-xs text-[#5E5B56] mb-1">✅ 已完成项目待办</p>
            <p className="font-editorial text-2xl font-semibold tabular-nums text-[#1B4332]">
              {completedTasks.length}
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="px-4 py-3 text-sm text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg flex items-center justify-between"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-xs underline ml-4 cursor-pointer"
            >
              关闭
            </button>
          </div>
        )}

        {/* 08:00 AM Digest Multi-Message Preview Drawer */}
        {digestPreviewMessages && (
          <div className="bg-white border border-[#1B4332]/30 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Send className="w-4 h-4 text-[#1B4332]" />
                <h3 className="text-sm font-semibold text-[#1A1918]">
                  早 08:00 或是输入 <code className="font-mono text-[#1B4332]">/0</code> 时的 Telegram 独立消息预览（共 {digestPreviewMessages.length} 条独立 Message）
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDigestPreviewMessages(null)}
                className="p-1 text-[#5E5B56] hover:text-[#1A1918] rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {digestPreviewMessages.map((msg, idx) => (
                <div
                  key={idx}
                  className="p-3.5 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg text-xs font-mono whitespace-pre-wrap text-[#1A1918] leading-relaxed"
                >
                  <div className="text-[10px] text-[#5E5B56] mb-1.5 font-sans font-semibold">
                    Telegram Message #{idx + 1}
                  </div>
                  {msg}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Quick Task Composer (Natural Language + Structured Mode) */}
        <section className="bg-white border border-[#E5E2DC] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#1B4332]" />
              <h2 className="text-sm font-semibold text-[#1A1918]">
                快速添加工作 Project 待办（一句话可同时录入多个待办，新项目名自动分配 ID）
              </h2>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setShowBotHelp((prev) => !prev)}
                className="text-xs font-medium text-[#1B4332] hover:underline cursor-pointer"
              >
                {showBotHelp ? '收起 Telegram 指令说明 ▲' : '💡 查看 Telegram 指令说明 ▼'}
              </button>

              <div className="flex items-center gap-1 bg-[#F2F0EB] p-1 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setInputMode('natural')}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                    inputMode === 'natural'
                      ? 'bg-white text-[#1B4332] font-semibold'
                      : 'text-[#5E5B56] hover:text-[#1A1918]'
                  }`}
                >
                  AI 自然语言识别
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('manual');
                    if (!manualProjectName && projects.length > 0) {
                      const current = projects.find((p) => p.id === selectedProjectId);
                      setManualProjectName(current ? current.name : projects[0].name);
                    }
                  }}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                    inputMode === 'manual'
                      ? 'bg-white text-[#1B4332] font-semibold'
                      : 'text-[#5E5B56] hover:text-[#1A1918]'
                  }`}
                >
                  手动指定字段
                </button>
              </div>
            </div>
          </div>

          {inputMode === 'natural' ? (
            <form onSubmit={handleNaturalSubmit} className="space-y-2.5">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={naturalInput}
                  onChange={(e) => setNaturalInput(e.target.value)}
                  placeholder="例如：b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。"
                  className="flex-1 px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
                />
                <button
                  type="submit"
                  disabled={submittingTask || !naturalInput.trim()}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>{submittingTask ? 'AI 解析添加中…' : '解析并添加待办'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-[#5E5B56]">
                {projects.length > 0 && (
                  <>
                    <span>点击项目名带入前缀：</span>
                    {projects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          setNaturalInput((prev) =>
                            prev.trim() ? `${prev.trim()} ${p.name} ` : `${p.name} `
                          )
                        }
                        className="px-2 py-0.5 font-mono text-[11px] font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded cursor-pointer"
                      >
                        +{p.name}
                      </button>
                    ))}
                    <span className="text-[#D5D1C8]">|</span>
                  </>
                )}
                <span>快捷示例：</span>
                <button
                  type="button"
                  onClick={() =>
                    setNaturalInput('b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。')
                  }
                  className="px-2 py-0.5 font-mono text-[11px] text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded cursor-pointer"
                >
                  “b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。”
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setNaturalInput('ota 核对 API 价格列表。ota 跟进酒店合同，今天16:30')
                  }
                  className="px-2 py-0.5 font-mono text-[11px] text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded cursor-pointer"
                >
                  “ota 核对 API 价格列表。ota 跟进酒店合同，今天16:30”
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleManualSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <div className="sm:col-span-3">
                <input
                  type="text"
                  list="existing-project-names"
                  value={manualProjectName}
                  onChange={(e) => setManualProjectName(e.target.value)}
                  placeholder="项目名 (如 b2c)"
                  className="w-full px-3 py-2 text-xs bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
                <datalist id="existing-project-names">
                  {projects.map((p) => (
                    <option key={p.id} value={p.name}>
                      #{p.projectNumber} {p.name}
                    </option>
                  ))}
                </datalist>
              </div>
              <div className="sm:col-span-4">
                <input
                  type="text"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="待办内容 (如 查看 themepark 问题)"
                  className="w-full px-3 py-2 text-xs bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
              </div>
              <div className="sm:col-span-2">
                <input
                  type="date"
                  value={manualDueDate}
                  onChange={(e) => setManualDueDate(e.target.value)}
                  title="可选截止日期（留空则为无截止纯清单）"
                  className="w-full px-2.5 py-2 text-xs font-mono bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
              </div>
              <div className="sm:col-span-1">
                <input
                  type="time"
                  value={manualDueTime}
                  onChange={(e) => setManualDueTime(e.target.value)}
                  title="可选闹钟时间"
                  className="w-full px-2 py-2 text-xs font-mono bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={submittingTask || !manualProjectName.trim() || !manualTitle.trim()}
                  className="w-full h-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>添加待办</span>
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Project Filter Bar (/0 All Projects + /1, /2 Individual Projects + New Project button) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedProjectId('all')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs rounded-lg border transition-colors cursor-pointer ${
                selectedProjectId === 'all'
                  ? 'bg-[#1B4332] text-white font-semibold border-[#1B4332]'
                  : 'bg-white text-[#3E3C38] hover:bg-[#F2F0EB] border-[#E5E2DC] font-medium'
              }`}
            >
              <span className="font-mono">/0</span>
              <span>全部项目</span>
              <span
                className={`font-mono text-[11px] tabular-nums px-1.5 py-0.2 rounded ${
                  selectedProjectId === 'all'
                    ? 'bg-white/20 text-white'
                    : 'bg-[#F2F0EB] text-[#5E5B56]'
                }`}
              >
                {pendingTasks.length}
              </span>
            </button>

            {projects.map((proj) => {
              const isSelected = selectedProjectId === proj.id;
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => setSelectedProjectId(proj.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs rounded-lg border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#1B4332] text-white font-semibold border-[#1B4332]'
                      : 'bg-white text-[#3E3C38] hover:bg-[#F2F0EB] border-[#E5E2DC] font-medium'
                  }`}
                >
                  <span className="font-mono font-semibold">/{proj.projectNumber}</span>
                  <span>{proj.name}</span>
                  <span
                    className={`font-mono text-[11px] tabular-nums px-1.5 py-0.2 rounded ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-[#EEF4F0] text-[#1B4332]'
                    }`}
                  >
                    {proj.pendingCount}
                  </span>
                </button>
              );
            })}

            {addingProject ? (
              <form onSubmit={handleCreateProject} className="inline-flex items-center gap-1.5">
                <input
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="新项目名 (如 b2c)…"
                  autoFocus
                  className="px-2.5 py-1.5 text-xs bg-white border border-[#1B4332] rounded-lg text-[#1A1918] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingProject || !newProjectName.trim()}
                  className="px-2.5 py-1.5 text-xs font-semibold text-white bg-[#1B4332] rounded-lg cursor-pointer"
                >
                  创建
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddingProject(false);
                    setNewProjectName('');
                  }}
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setAddingProject(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#1B4332] bg-white border border-dashed border-[#1B4332]/50 hover:bg-[#EEF4F0] rounded-lg transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建 Project</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-[#5E5B56]">
            <input
              type="text"
              value={taskSearchQuery}
              onChange={(e) => setTaskSearchQuery(e.target.value)}
              placeholder="搜索任务或编号 (#1-1)…"
              className="px-3 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
            />
            <button
              type="button"
              onClick={() => setShowCompleted((v) => !v)}
              className="text-xs font-medium text-[#1B4332] hover:underline cursor-pointer whitespace-nowrap"
            >
              {showCompleted
                ? `隐藏已完成 (${completedTasks.length})`
                : `显示已完成 (${completedTasks.length})`}
            </button>
          </div>
        </div>

        {/* Project Cards Grid */}
        {loading ? (
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-10 text-center text-sm text-[#5E5B56]">
            正在加载工作项目与待办列表…
          </div>
        ) : visibleProjects.length === 0 ? (
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-10 text-center space-y-3">
            <FolderKanban className="w-8 h-8 text-[#1B4332] mx-auto opacity-80" />
            <h3 className="font-editorial text-xl font-semibold text-[#1A1918]">
              还没有任何工作 Project
            </h3>
            <p className="text-xs text-[#5E5B56] max-w-md mx-auto leading-relaxed">
              你可以在上方输入框直接输入{' '}
              <code className="font-mono text-[#1B4332]">
                b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。
              </code>{' '}
              系统会自动创建 <strong>#1 b2c</strong> 并加入 2 条待办！
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {visibleProjects.map((proj) => {
              const projPending = pendingTasks.filter((t) => t.projectId === proj.id);
              const projCompleted = completedTasks.filter((t) => t.projectId === proj.id);

              return (
                <section
                  key={proj.id}
                  className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden"
                >
                  {/* Project Card Header */}
                  <div className="px-5 py-3.5 bg-[#FAF9F6] border-b border-[#E5E2DC] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span className="px-2.5 py-1 text-xs font-mono font-semibold text-white bg-[#1B4332] rounded-md">
                        #{proj.projectNumber}
                      </span>

                      {renamingProjectId === proj.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={renameProjectText}
                            onChange={(e) => setRenameProjectText(e.target.value)}
                            className="px-2.5 py-1 text-sm bg-white border border-[#1B4332] rounded-md text-[#1A1918]"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => void handleRenameProject(proj.id)}
                            className="px-2.5 py-1 text-xs font-semibold text-white bg-[#1B4332] rounded-md cursor-pointer"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingProjectId(null)}
                            className="p-1 text-[#5E5B56] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <h3 className="font-editorial text-lg font-semibold text-[#1A1918]">
                            {proj.name}
                          </h3>
                          <span className="text-xs font-mono text-[#5E5B56]">
                            (Telegram 指令: <code className="text-[#1B4332]">/{proj.projectNumber}</code>)
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono tabular-nums text-[#5E5B56]">
                        {projPending.length} 待办 · {projCompleted.length} 完成
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingProjectId(proj.id);
                          setRenameProjectText(proj.name);
                        }}
                        title="重命名项目"
                        className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] rounded-md hover:bg-[#E9E6DE]/60 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProject(proj)}
                        title="删除整个项目及其待办"
                        className="p-1.5 text-[#8A867E] hover:text-[#B91C1C] rounded-md hover:bg-[#FEE2E2]/50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Pending Tasks List */}
                  <div className="divide-y divide-[#E5E2DC]">
                    {projPending.length === 0 ? (
                      <div className="px-5 py-6 text-xs text-[#7A766F] flex items-center justify-between">
                        <span>🎉 此项目目前没有未完成待办。</span>
                        <button
                          type="button"
                          onClick={() => {
                            setInputMode('manual');
                            setManualProjectName(proj.name);
                          }}
                          className="text-[#1B4332] font-medium hover:underline cursor-pointer"
                        >
                          + 给 {proj.name} 添加待办
                        </button>
                      </div>
                    ) : (
                      projPending.map((task, idx) => {
                        const code = task.displayCode || `#${proj.projectNumber}-${idx + 1}`;
                        const deadlineInfo = formatDeadlineLabel(task);
                        const isEditing = editingTaskId === task.id;

                        return (
                          <div
                            key={task.id}
                            className="px-5 py-3.5 hover:bg-[#FAF9F6]/70 transition-colors"
                          >
                            {isEditing ? (
                              <div className="space-y-3 py-1">
                                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                                  <div className="sm:col-span-3">
                                    <label className="block text-[11px] text-[#5E5B56] mb-1">
                                      所属 Project
                                    </label>
                                    <select
                                      value={editProjectId}
                                      onChange={(e) => setEditProjectId(e.target.value)}
                                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-md text-[#1A1918]"
                                    >
                                      {projects.map((p) => (
                                        <option key={p.id} value={p.id}>
                                          #{p.projectNumber} {p.name}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div className="sm:col-span-5">
                                    <label className="block text-[11px] text-[#5E5B56] mb-1">
                                      待办内容
                                    </label>
                                    <input
                                      type="text"
                                      value={editTitle}
                                      onChange={(e) => setEditTitle(e.target.value)}
                                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-md text-[#1A1918]"
                                    />
                                  </div>
                                  <div className="sm:col-span-2">
                                    <label className="block text-[11px] text-[#5E5B56] mb-1">
                                      截止日期 (可选)
                                    </label>
                                    <input
                                      type="date"
                                      value={editDueDate}
                                      onChange={(e) => setEditDueDate(e.target.value)}
                                      className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-[#D5D1C8] rounded-md text-[#1A1918]"
                                    />
                                  </div>
                                  <div className="sm:col-span-2">
                                    <label className="block text-[11px] text-[#5E5B56] mb-1">
                                      具体时间 (可选)
                                    </label>
                                    <input
                                      type="time"
                                      value={editDueTime}
                                      onChange={(e) => setEditDueTime(e.target.value)}
                                      className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-[#D5D1C8] rounded-md text-[#1A1918]"
                                    />
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveTaskEdit(task.id, true)}
                                    disabled={savingEdit}
                                    className="px-2.5 py-1 text-xs font-medium text-[#5E5B56] bg-[#F2F0EB] hover:bg-[#E5E2DC] rounded-md cursor-pointer"
                                  >
                                    清除截止时间（设为纯清单待办）
                                  </button>

                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setEditingTaskId(null)}
                                      className="px-3 py-1 text-xs text-[#5E5B56] hover:text-[#1A1918] cursor-pointer"
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleSaveTaskEdit(task.id, false)}
                                      disabled={savingEdit || !editTitle.trim()}
                                      className="inline-flex items-center gap-1 px-3 py-1 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-md cursor-pointer"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                      <span>保存修改</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="flex items-start gap-3 min-w-0 flex-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleTaskStatus(task)}
                                    title={`标记 ${code} 完成`}
                                    className="mt-0.5 text-[#8A867E] hover:text-[#1B4332] transition-colors cursor-pointer shrink-0"
                                  >
                                    <Circle className="w-4 h-4" />
                                  </button>

                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-xs font-semibold tabular-nums px-1.5 py-0.5 rounded bg-[#EEF4F0] text-[#1B4332]">
                                        {code}
                                      </span>
                                      <span className="text-sm font-medium text-[#1A1918] break-words">
                                        {task.title}
                                      </span>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                      <span
                                        className={`inline-flex items-center gap-1 font-mono tabular-nums px-2 py-0.5 rounded ${
                                          !task.dueDate && !task.dueTime
                                            ? 'bg-[#F2F0EB] text-[#5E5B56]'
                                            : deadlineInfo.isUrgent
                                            ? 'bg-[#FEF3C7] text-[#B45309] font-semibold'
                                            : 'bg-[#EEF4F0] text-[#1B4332]'
                                        }`}
                                      >
                                        {deadlineInfo.hasTime ? (
                                          <AlarmClock className="w-3 h-3" />
                                        ) : (
                                          <Calendar className="w-3 h-3" />
                                        )}
                                        <span>{deadlineInfo.text}</span>
                                      </span>

                                      {task.awaitingResponse && (
                                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#FEE2E2] text-[#B91C1C]">
                                          闹钟追呼中 ({task.autoRetryCount}/3)
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {/* Task Action Buttons */}
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {task.dueDate && task.dueTime && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => void handleSnoozeTask(task, 5)}
                                        title="延后 5 分钟提醒"
                                        className="px-2 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded cursor-pointer"
                                      >
                                        +5m
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleSnoozeTask(task, 15)}
                                        title="延后 15 分钟提醒"
                                        className="px-2 py-1 text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded cursor-pointer"
                                      >
                                        +15m
                                      </button>
                                    </>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => handleStartEditTask(task)}
                                    title="编辑待办或截止时间"
                                    className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#E9E6DE]/60 rounded-md cursor-pointer"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteTask(task)}
                                    title="删除此条待办"
                                    className="p-1.5 text-[#8A867E] hover:text-[#B91C1C] hover:bg-[#FEE2E2]/50 rounded-md cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}

                    {/* Completed tasks inside project if toggled on */}
                    {showCompleted && projCompleted.length > 0 && (
                      <div className="bg-[#FAF9F6] px-5 py-3 space-y-2">
                        <div className="text-[11px] font-semibold text-[#7A766F]">
                          已完成 ({projCompleted.length})
                        </div>
                        {projCompleted.map((task) => (
                          <div
                            key={task.id}
                            className="flex items-center justify-between gap-2 text-xs text-[#7A766F] py-1"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <button
                                type="button"
                                onClick={() => void handleToggleTaskStatus(task)}
                                className="text-[#166534] hover:text-[#1B4332] cursor-pointer shrink-0"
                                title="点击恢复为未完成"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                              </button>
                              <span className="line-through truncate">{task.title}</span>
                              {task.dueDate && (
                                <span className="font-mono text-[11px] tabular-nums">
                                  ({task.dueDate} {task.dueTime || ''})
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleDeleteTask(task)}
                              className="p-1 text-[#8A867E] hover:text-[#B91C1C] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {/* Collapsible Telegram Bot #3 Command Reference Footer */}
        <section className="bg-white border border-[#E5E2DC] rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#1B4332]" />
              <h3 className="text-sm font-semibold text-[#1A1918]">
                Telegram Bot #3 (Project To-Do Bot) 快捷指令说明
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowBotHelp((prev) => !prev)}
              className="text-xs font-medium text-[#1B4332] hover:underline cursor-pointer"
            >
              {showBotHelp ? '收起说明 ▲' : '展开查看 ▼'}
            </button>
          </div>
          {showBotHelp && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs text-[#3E3C38] pt-1">
              <div className="p-3 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg space-y-1">
                <p className="font-semibold text-[#1A1918]">1. 一句话新增多个待办</p>
                <code className="font-mono text-[11px] text-[#1B4332] block">
                  b2c 查看 themepark 问题。b2c 查看 comp room 问题，明天12点。
                </code>
                <p className="text-[11px] text-[#5E5B56]">
                  自动识别项目名 <code className="font-mono">b2c</code>，未提时间的作为纯清单，提到时间的自动设闹钟。
                </p>
              </div>

              <div className="p-3 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg space-y-1">
                <p className="font-semibold text-[#1A1918]">2. 按项目 ID 查看待办 (/1, /0)</p>
                <code className="font-mono text-[11px] text-[#1B4332] block">
                  /1 (查项目#1) · /2 (查项目#2) · /0 (全部项目，1个项目1条Message)
                </code>
                <p className="text-[11px] text-[#5E5B56]">
                  每天早上 <strong>08:00</strong> 也会自动按 <code className="font-mono">/0</code> 格式推送所有未完成项目待办。
                </p>
              </div>

              <div className="p-3 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg space-y-1">
                <p className="font-semibold text-[#1A1918]">3. 完成 / 修改 / 删除指定待办</p>
                <code className="font-mono text-[11px] text-[#1B4332] block">
                  /done 1-1 · /edit 1-2 明天15:00 · /delete 1-1
                </code>
                <p className="text-[11px] text-[#5E5B56]">
                  也支持 <code className="font-mono">/p1_done 1</code> 或中文 <code className="font-mono">完成 1-1</code>、<code className="font-mono">修改 1-2 无截止</code>。
                </p>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
