import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlarmClock,
  BarChart3,
  BellRing,
  Calendar,
  Check,
  Clock,
  FileText,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  Repeat,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  createReminderApi,
  deleteReminderApi,
  fetchRemindersApi,
  snoozeReminderApi,
  toggleReminderStatusApi,
  triggerReminderTestPushApi,
  updateReminderApi,
  updateReminderSettingsApi,
} from '../services/api';
import type { MalaysiaDateTimeInfo, ReminderItem, ReminderSettingsInfo } from '../types';

interface RemindersWorkspaceProps {
  onNotify: (message: string) => void;
  onCountChange?: (pendingCount: number) => void;
  onOpenNote?: (noteId: string) => void;
}

const WEEKDAYS_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function getWeekdayCn(dateStr: string): string {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  return WEEKDAYS_CN[d.getUTCDay()] || '';
}

function subtractFiveMinutes(timeStr: string): string {
  const match = timeStr.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return timeStr;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const total = (h * 60 + m - 5 + 24 * 60) % (24 * 60);
  const rh = Math.floor(total / 60);
  const rm = total % 60;
  return `${String(rh).padStart(2, '0')}:${String(rm).padStart(2, '0')}`;
}

function formatSnoozeTimeMyt(epochMs: number): string {
  const myt = new Date(epochMs + 8 * 3600000);
  const hh = String(myt.getUTCHours()).padStart(2, '0');
  const mm = String(myt.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function RemindersWorkspace({
  onNotify,
  onCountChange,
  onOpenNote,
}: RemindersWorkspaceProps) {
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [settings, setSettings] = useState<ReminderSettingsInfo>({
    userId: '',
    reminderDigestEnabled: true,
    todayDigestTimes: ['08:00', '12:00'],
    tomorrowDigestTime: '22:00',
    projectDigestEnabled: true,
    projectDigestTimes: ['09:00'],
    callmebotUser: '',
    updatedAt: 0,
  });
  const [malaysiaTime, setMalaysiaTime] = useState<MalaysiaDateTimeInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [naturalInput, setNaturalInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pushingMode, setPushingMode] = useState<'today' | 'tomorrow' | 'weekly' | null>(null);
  const [lastPushPreview, setLastPushPreview] = useState<string | null>(null);

  // Schedule editor state
  const [editingSchedule, setEditingSchedule] = useState(false);
  const editingScheduleRef = useRef(false);
  editingScheduleRef.current = editingSchedule;
  const [todayTimesInput, setTodayTimesInput] = useState('08:00, 12:00');
  const [tomorrowTimeInput, setTomorrowTimeInput] = useState('22:00');
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Reminder item editor state
  const [editingReminderId, setEditingReminderId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editDueTime, setEditDueTime] = useState('');
  const [editRecurrence, setEditRecurrence] = useState<ReminderItem['recurrence']>('none');
  const [savingReminderEdit, setSavingReminderEdit] = useState(false);

  // Filter & UI state
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'today' | 'upcoming' | 'completed'>('all');
  const [showHelpRules, setShowHelpRules] = useState(false);

  const loadReminders = async () => {
    setLoading(true);
    try {
      const data = await fetchRemindersApi();
      setReminders(data.reminders);
      if (data.settings) {
        setSettings(data.settings);
        setTodayTimesInput(data.settings.todayDigestTimes.join(', '));
        setTomorrowTimeInput(data.settings.tomorrowDigestTime);
      }
      setMalaysiaTime(data.malaysiaTime);
      const pendingCnt = data.reminders.filter((r) => r.status === 'pending').length;
      onCountChange?.(pendingCnt);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load reminders.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadReminders();
    const interval = window.setInterval(() => {
      void fetchRemindersApi()
        .then((data) => {
          setReminders(data.reminders);
          if (data.settings) {
            setSettings(data.settings);
            if (!editingScheduleRef.current) {
              setTodayTimesInput(data.settings.todayDigestTimes.join(', '));
              setTomorrowTimeInput(data.settings.tomorrowDigestTime);
            }
          }
          setMalaysiaTime(data.malaysiaTime);
          onCountChange?.(data.reminders.filter((r) => r.status === 'pending').length);
        })
        .catch(() => undefined);
    }, 10000);
    return () => window.clearInterval(interval);
  }, []);

  const handleSaveScheduleSettings = async () => {
    const normalizeHhMm = (raw: string): string | null => {
      const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!m) return null;
      const h = Number.parseInt(m[1], 10);
      const min = Number.parseInt(m[2], 10);
      if (h < 0 || h > 23 || min < 0 || min > 59) return null;
      return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    };

    const rawTodayParts = todayTimesInput
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedTodayTimes: string[] = [];
    for (const part of rawTodayParts) {
      const normalized = normalizeHhMm(part);
      if (!normalized) {
        onNotify(`今日待办时间格式无效："${part}"，请使用 24 小时制 HH:mm（如 08:00, 12:30）。`);
        return;
      }
      if (!parsedTodayTimes.includes(normalized)) {
        parsedTodayTimes.push(normalized);
      }
    }

    const rawTomorrow = tomorrowTimeInput.trim();
    let normalizedTomorrow = '';
    if (rawTomorrow) {
      const norm = normalizeHhMm(rawTomorrow);
      if (!norm) {
        onNotify(`明日预告时间格式无效："${rawTomorrow}"，请使用 24 小时制 HH:mm（如 22:00）或留空关闭。`);
        return;
      }
      normalizedTomorrow = norm;
    }

    setSavingSchedule(true);
    try {
      const res = await updateReminderSettingsApi({
        todayDigestTimes: parsedTodayTimes,
        tomorrowDigestTime: normalizedTomorrow,
      });
      setSettings(res.settings);
      setTodayTimesInput(res.settings.todayDigestTimes.join(', '));
      setTomorrowTimeInput(res.settings.tomorrowDigestTime);
      setEditingSchedule(false);
      onNotify(
        `⏰ 已更新 Bot #2 推送时间：今日待办 (${res.settings.todayDigestTimes.join(' & ') || '关闭'}) · 明日预告 (${res.settings.tomorrowDigestTime || '关闭'})`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update schedule.');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleAddNaturalReminder = async (textToSubmit?: string) => {
    const text = (textToSubmit ?? naturalInput).trim();
    if (!text || submitting) return;
    if (!textToSubmit) {
      setNaturalInput('');
    }
    setSubmitting(true);
    try {
      const res = await createReminderApi({ naturalText: text });
      setReminders(res.reminders);
      if (res.settings) setSettings(res.settings);
      setMalaysiaTime(res.malaysiaTime);
      onCountChange?.(res.reminders.filter((r) => r.status === 'pending').length);
      if (res.edited) {
        onNotify(
          `✏️ 已修改提醒并保存至数据库: ${res.edited.title} (${res.edited.dueDate}${
            res.edited.dueTime ? ' ' + res.edited.dueTime : ' 全天'
          })`
        );
      } else if (res.created.length > 0) {
        const desc = res.created
          .map((c) => `${c.title} (${c.dueDate}${c.dueTime ? ' ' + c.dueTime : ' 全天'})`)
          .join(', ');
        onNotify(`已添加提醒并保存至数据库: ${desc}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create reminder.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartEditReminder = (item: ReminderItem) => {
    setEditingReminderId(item.id);
    setEditTitle(item.title);
    setEditDueDate(item.dueDate);
    setEditDueTime(item.dueTime || '');
    setEditRecurrence(item.recurrence || 'none');
  };

  const handleCancelEditReminder = () => {
    setEditingReminderId(null);
  };

  const handleSaveEditReminder = async (reminderId: string) => {
    if (!editTitle.trim() || savingReminderEdit) return;
    setSavingReminderEdit(true);
    try {
      const res = await updateReminderApi(reminderId, {
        title: editTitle.trim(),
        dueDate: editDueDate.trim(),
        dueTime: editDueTime.trim() ? editDueTime.trim() : null,
        recurrence: editRecurrence,
      });
      setReminders(res.reminders);
      setEditingReminderId(null);
      onCountChange?.(res.reminders.filter((r) => r.status === 'pending').length);
      onNotify(
        `✏️ 已保存修改至数据库：${res.updated.title} (${res.updated.dueDate}${
          res.updated.dueTime ? ' ' + res.updated.dueTime : ' 全天'
        })`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update reminder.');
    } finally {
      setSavingReminderEdit(false);
    }
  };

  const handleSnoozeReminder = async (item: ReminderItem, minutes: number) => {
    try {
      const res = await snoozeReminderApi(item.id, minutes);
      setReminders(res.reminders);
      const nextTime = res.snoozed.snoozeUntil
        ? formatSnoozeTimeMyt(res.snoozed.snoozeUntil)
        : '';
      onNotify(`⏰ 已将「${item.title}」延后 ${minutes} 分钟（将于 ${nextTime} MYT 再次提醒）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not snooze reminder.');
    }
  };

  const handleToggleStatus = async (item: ReminderItem) => {
    const nextStatus = item.status === 'completed' ? 'pending' : 'completed';
    try {
      const res = await toggleReminderStatusApi(item.id, nextStatus);
      setReminders(res.reminders);
      onCountChange?.(res.reminders.filter((r) => r.status === 'pending').length);
      if (nextStatus === 'completed' && res.updated?.nextRecurringReminder) {
        const nextRec = res.updated.nextRecurringReminder;
        onNotify(
          `✅ 已完成 "${item.title}" · 🔁 周期任务已自动生成下一期 (${nextRec.dueDate}${nextRec.dueTime ? ' ' + nextRec.dueTime : ''})`
        );
      } else {
        onNotify(
          nextStatus === 'completed'
            ? `✅ 已完成 "${item.title}"（后续提醒不再打扰）`
            : `已恢复待办 "${item.title}"`
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update reminder.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await deleteReminderApi(id);
      setReminders(res.reminders);
      onCountChange?.(res.reminders.filter((r) => r.status === 'pending').length);
      onNotify('提醒已从数据库中删除');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete reminder.');
    }
  };

  const handleTestTelegramPush = async (mode: 'today' | 'tomorrow' | 'weekly') => {
    setPushingMode(mode);
    try {
      const res = await triggerReminderTestPushApi(mode);
      setLastPushPreview(res.previewText);
      const label =
        mode === 'weekly'
          ? '本周完成总结 & 下周日程预览'
          : mode === 'tomorrow'
          ? '明日待办晚间预告'
          : '今日待办提醒';
      if (res.sentToTelegram) {
        onNotify(`已推送${label}到你的 Telegram！`);
      } else {
        onNotify(`已生成${label}预览（绑定 Telegram 后将直接推送到手机）`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Telegram push failed.');
    } finally {
      setPushingMode(null);
    }
  };

  const todayDateStr =
    malaysiaTime?.dateStr || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

  const grouped = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const overdue: ReminderItem[] = [];
    const today: ReminderItem[] = [];
    const upcomingByDate = new Map<string, ReminderItem[]>();
    const completed: ReminderItem[] = [];
    let upcomingTotal = 0;

    for (const r of reminders) {
      if (q && !r.title.toLowerCase().includes(q) && !r.dueDate.includes(q)) {
        continue;
      }
      if (r.status === 'completed') {
        completed.push(r);
        continue;
      }
      if (r.dueDate < todayDateStr) {
        overdue.push(r);
      } else if (r.dueDate === todayDateStr) {
        today.push(r);
      } else {
        const list = upcomingByDate.get(r.dueDate) || [];
        list.push(r);
        upcomingByDate.set(r.dueDate, list);
        upcomingTotal += 1;
      }
    }

    return {
      overdue,
      today,
      upcomingTotal,
      upcomingEntries: Array.from(upcomingByDate.entries()).sort((a, b) =>
        a[0].localeCompare(b[0])
      ),
      completed,
    };
  }, [reminders, todayDateStr, searchQuery]);

  const pendingNumberMap = useMemo(() => {
    const map = new Map<string, number>();
    let idx = 1;
    for (const r of reminders) {
      if (r.status === 'pending') {
        map.set(r.id, idx++);
      }
    }
    return map;
  }, [reminders]);

  const renderTaskRow = (item: ReminderItem, isOverdue = false) => {
    const wk = getWeekdayCn(item.dueDate);
    const isCompleted = item.status === 'completed';
    const pendingNum = pendingNumberMap.get(item.id);
    const isEditing = editingReminderId === item.id;
    const hasActiveSnooze =
      !isCompleted && typeof item.snoozeUntil === 'number' && item.snoozeUntil > Date.now();

    return (
      <div
        key={item.id}
        className={`flex flex-col gap-3 p-3.5 rounded-lg border transition-colors ${
          isCompleted
            ? 'bg-[#FAF9F6] border-[#E5E2DC] opacity-65'
            : isOverdue
            ? 'bg-[#FEF2F2]/60 border-[#FECACA]'
            : 'bg-white border-[#E5E2DC] hover:border-[#C8C3B8]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => void handleToggleStatus(item)}
              aria-label={isCompleted ? 'Mark as pending' : 'Mark as completed'}
              className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                isCompleted
                  ? 'bg-[#1B4332] border-[#1B4332] text-white'
                  : 'bg-white border-[#C8C3B8] hover:border-[#1B4332]'
              }`}
            >
              {isCompleted && <Check className="w-3.5 h-3.5" />}
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {pendingNum !== undefined && (
                  <span className="font-mono text-xs font-semibold text-[#1B4332] bg-[#EEF4F0] px-1.5 py-0.5 rounded">
                    #{pendingNum}
                  </span>
                )}
                <p
                  className={`text-sm font-medium ${
                    isCompleted ? 'line-through text-[#7A766F]' : 'text-[#1A1918]'
                  }`}
                >
                  {item.title}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-[#5E5B56]">
                <span className="inline-flex items-center gap-1 font-mono">
                  <Calendar className="w-3 h-3 text-[#1B4332]" />
                  <span>
                    {item.dueDate} ({wk})
                  </span>
                </span>

                {item.dueTime ? (
                  <span className="inline-flex items-center gap-1 font-mono text-[#1B4332] bg-[#EEF4F0] px-2 py-0.5 rounded">
                    <Clock className="w-3 h-3" />
                    <span>
                      {item.dueTime} (提前5分钟于 {subtractFiveMinutes(item.dueTime)} 提醒)
                    </span>
                  </span>
                ) : (
                  <span className="font-mono text-[11px] text-[#7A766F] bg-[#F2F0EB] px-2 py-0.5 rounded">
                    全天 ({settings.todayDigestTimes.join(' & ')} 提醒)
                  </span>
                )}

                {item.recurrence && item.recurrence !== 'none' && (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[#1B4332] bg-[#DCFCE7] px-2 py-0.5 rounded">
                    <Repeat className="w-3 h-3" />
                    <span>
                      {item.recurrence === 'daily'
                        ? '每天重复'
                        : item.recurrence === 'weekly'
                        ? '每周重复'
                        : '每月重复'}
                    </span>
                  </span>
                )}

                {item.linkedNoteId && item.linkedNoteTitle && (
                  <button
                    type="button"
                    onClick={() => onOpenNote?.(item.linkedNoteId!)}
                    className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-[#1E40AF] bg-[#DBEAFE] hover:bg-[#BFDBFE] px-2 py-0.5 rounded transition-colors cursor-pointer"
                    title="点击打开知识库中的关联笔记"
                  >
                    <FileText className="w-3 h-3" />
                    <span>📎 关联笔记：《{item.linkedNoteTitle}》</span>
                  </button>
                )}

                {hasActiveSnooze && item.snoozeUntil && (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[#92400E] bg-[#FEF3C7] px-2 py-0.5 rounded">
                    <AlarmClock className="w-3 h-3" />
                    <span>延后至 {formatSnoozeTimeMyt(item.snoozeUntil)} MYT 再次提醒</span>
                  </span>
                )}

                {!isCompleted && item.awaitingResponse && (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[#B45309] bg-[#FEF3C7] px-2 py-0.5 rounded">
                    <BellRing className="w-3 h-3" />
                    <span>
                      等待回应 · 每5分钟自动追呼 ({item.autoRetryCount}/3 次)
                    </span>
                  </span>
                )}

                {!isCompleted && !item.awaitingResponse && item.autoRetryCount >= 3 && (
                  <span className="font-mono text-[11px] text-[#7A766F] bg-[#F2F0EB] px-2 py-0.5 rounded">
                    已自动追呼 3/3 次后停止
                  </span>
                )}

                {isOverdue && !isCompleted && (
                  <span className="text-[11px] font-semibold text-[#991B1B] bg-[#FEE2E2] px-2 py-0.5 rounded">
                    逾期未完成 · 今日继续提醒
                  </span>
                )}

                <span className="text-[11px] text-[#8A867E]">
                  via {item.source === 'telegram' ? 'Telegram' : 'Web'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                isEditing ? handleCancelEditReminder() : handleStartEditReminder(item)
              }
              title="编辑提醒 (Edit reminder)"
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono font-medium rounded-md transition-colors cursor-pointer ${
                isEditing
                  ? 'text-white bg-[#1B4332]'
                  : 'text-[#3E3C38] bg-[#F2F0EB] hover:bg-[#E5E2DC]'
              }`}
            >
              <Pencil className="w-3 h-3" />
              <span>{isEditing ? '取消' : '编辑'}</span>
            </button>

            {!isCompleted && (
              <>
                <button
                  type="button"
                  onClick={() => void handleSnoozeReminder(item, 5)}
                  title="Snooze +5 minutes (再过5分钟提醒)"
                  className="px-2 py-1 text-[11px] font-mono font-medium text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md transition-colors cursor-pointer"
                >
                  ⏰ +5分
                </button>
                <button
                  type="button"
                  onClick={() => void handleSnoozeReminder(item, 15)}
                  title="Snooze +15 minutes (再过15分钟提醒)"
                  className="px-2 py-1 text-[11px] font-mono font-medium text-[#3E3C38] bg-[#F2F0EB] hover:bg-[#E5E2DC] rounded-md transition-colors cursor-pointer"
                >
                  +15分
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void handleDelete(item.id)}
              title="Delete reminder"
              aria-label="Delete reminder"
              className="p-1.5 text-[#8A867E] hover:text-[#B91C1C] rounded-md transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isEditing && (
          <div className="pt-3 border-t border-[#E5E2DC] grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end bg-[#FAF9F6] p-3 rounded-lg">
            <div className="sm:col-span-4">
              <label className="block text-[11px] font-medium text-[#5E5B56] mb-1">
                任务内容 (Title)
              </label>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-md text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-[11px] font-medium text-[#5E5B56] mb-1">
                日期 (Date MYT)
              </label>
              <input
                type="date"
                value={editDueDate}
                onChange={(e) => setEditDueDate(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-[#D5D1C8] rounded-md text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
              />
            </div>

            <div className="sm:col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label className="block text-[11px] font-medium text-[#5E5B56]">
                  时间 (留空=全天)
                </label>
                {editDueTime && (
                  <button
                    type="button"
                    onClick={() => setEditDueTime('')}
                    className="text-[10px] text-[#1B4332] hover:underline cursor-pointer"
                  >
                    设为全天
                  </button>
                )}
              </div>
              <input
                type="time"
                value={editDueTime}
                onChange={(e) => setEditDueTime(e.target.value)}
                className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-[#D5D1C8] rounded-md text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
              />
            </div>

            <div className="sm:col-span-3 flex items-center gap-1.5">
              <select
                value={editRecurrence}
                onChange={(e) =>
                  setEditRecurrence(e.target.value as ReminderItem['recurrence'])
                }
                aria-label="重复周期"
                className="px-2 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-md text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
              >
                <option value="none">单次</option>
                <option value="daily">每天</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
              </select>

              <button
                type="button"
                onClick={() => void handleSaveEditReminder(item.id)}
                disabled={savingReminderEdit || !editTitle.trim()}
                className="flex-1 px-3 py-1.5 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                {savingReminderEdit ? '保存…' : '保存'}
              </button>

              <button
                type="button"
                onClick={handleCancelEditReminder}
                title="取消编辑"
                className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] bg-white border border-[#D5D1C8] rounded-md cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#FAF9F6] px-6 lg:px-10 py-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[#E5E2DC]">
          <div>
            <h1 className="font-editorial text-3xl font-semibold text-[#1A1918] mb-1.5">
              个人日程提醒 (Smart Reminders)
            </h1>
            <p className="text-sm text-[#5E5B56] max-w-2xl leading-relaxed">
              与 Telegram 实时双向同步（马来西亚时间 <code className="font-mono text-[#1B4332]">UTC+8</code>）。
              支持自然语言添加、到点闹钟提醒、5 分钟未回应自动追呼（最多 3 次）与贪睡延后。
            </p>
            {malaysiaTime && (
              <p className="text-xs font-mono tabular-nums text-[#1B4332] mt-1.5">
                当前马来西亚时间：{malaysiaTime.isoDisplay}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleTestTelegramPush('today')}
              disabled={pushingMode !== null}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {pushingMode === 'today' ? '推送中…' : '推送今日提醒'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleTestTelegramPush('tomorrow')}
              disabled={pushingMode !== null}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Moon className="w-3.5 h-3.5" />
              <span>
                {pushingMode === 'tomorrow' ? '推送中…' : '明日待办预告'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleTestTelegramPush('weekly')}
              disabled={pushingMode !== null}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>
                {pushingMode === 'weekly' ? '推送中…' : '本周总结 & 下周预览'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void loadReminders()}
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
          <button
            type="button"
            onClick={() => setActiveTab('today')}
            className={`text-left bg-white border rounded-xl p-4 transition-colors cursor-pointer ${
              activeTab === 'today'
                ? 'border-[#1B4332] bg-[#EEF4F0]/40'
                : 'border-[#E5E2DC] hover:border-[#C8C3B8]'
            }`}
          >
            <p className="text-xs text-[#5E5B56] mb-1">🌅 今日待办 ({todayDateStr})</p>
            <p className="font-editorial text-2xl font-semibold tabular-nums text-[#1A1918]">
              {grouped.today.length}
            </p>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('all')}
            className={`text-left bg-white border rounded-xl p-4 transition-colors cursor-pointer ${
              grouped.overdue.length > 0
                ? 'border-[#F5D0C5] bg-[#FEF2F2]/50'
                : 'border-[#E5E2DC] hover:border-[#C8C3B8]'
            }`}
          >
            <p className="text-xs text-[#5E5B56] mb-1">⚠️ 逾期未完成</p>
            <p
              className={`font-editorial text-2xl font-semibold tabular-nums ${
                grouped.overdue.length > 0 ? 'text-[#991B1B]' : 'text-[#1A1918]'
              }`}
            >
              {grouped.overdue.length}
            </p>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('upcoming')}
            className={`text-left bg-white border rounded-xl p-4 transition-colors cursor-pointer ${
              activeTab === 'upcoming'
                ? 'border-[#1B4332] bg-[#EEF4F0]/40'
                : 'border-[#E5E2DC] hover:border-[#C8C3B8]'
            }`}
          >
            <p className="text-xs text-[#5E5B56] mb-1">📅 未来日程安排</p>
            <p className="font-editorial text-2xl font-semibold tabular-nums text-[#1A1918]">
              {grouped.upcomingTotal}
            </p>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('completed')}
            className={`text-left bg-white border rounded-xl p-4 transition-colors cursor-pointer ${
              activeTab === 'completed'
                ? 'border-[#1B4332] bg-[#EEF4F0]/40'
                : 'border-[#E5E2DC] hover:border-[#C8C3B8]'
            }`}
          >
            <p className="text-xs text-[#5E5B56] mb-1">✅ 已完成任务</p>
            <p className="font-editorial text-2xl font-semibold tabular-nums text-[#1B4332]">
              {grouped.completed.length}
            </p>
          </button>
        </div>

        {/* Natural-Language Quick Add Composer (Front & Center) */}
        <section className="bg-white border border-[#E5E2DC] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#1A1918]">
              ✨ 快速添加提醒（支持自然语言自动识别日期、时间与重复周期）
            </span>
            <button
              type="button"
              onClick={() => setShowHelpRules((prev) => !prev)}
              className="text-xs font-medium text-[#1B4332] hover:underline cursor-pointer"
            >
              {showHelpRules ? '收起 Telegram 提醒规则 ▲' : '💡 查看 Telegram 快捷指令与闹钟规则 ▼'}
            </button>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAddNaturalReminder();
            }}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
          >
            <input
              type="text"
              value={naturalInput}
              onChange={(e) => setNaturalInput(e.target.value)}
              placeholder="直接输入，例如：提醒我1230吃饭 / 明天早上9点开会 / 每天早上8点吃药…"
              className="flex-1 px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
            />
            <button
              type="submit"
              disabled={submitting || !naturalInput.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>{submitting ? 'AI 解析中…' : '添加提醒'}</span>
            </button>
          </form>

          {/* Quick Scenario Test Buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <span className="text-xs text-[#5E5B56]">点击示例快速填入：</span>
            <button
              type="button"
              onClick={() => void handleAddNaturalReminder('提醒我今天1230吃饭')}
              disabled={submitting}
              className="px-2.5 py-1 text-xs font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer"
            >
              + “提醒我今天1230吃饭”
            </button>
            <button
              type="button"
              onClick={() => void handleAddNaturalReminder('每天早上9点提醒我吃药')}
              disabled={submitting}
              className="px-2.5 py-1 text-xs font-mono text-[#166534] bg-[#DCFCE7] hover:bg-[#BBF7D0] rounded-md cursor-pointer"
            >
              + “每天早上9点提醒我吃药” (🔁 周期重复)
            </button>
            <button
              type="button"
              onClick={() => void handleAddNaturalReminder('提醒我明天早上9点准备会议材料')}
              disabled={submitting}
              className="px-2.5 py-1 text-xs font-mono text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md cursor-pointer"
            >
              + “提醒我明天早上9点准备会议材料”
            </button>
          </div>
        </section>

        {/* Collapsible 4 Active Rules Guide */}
        {showHelpRules && (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3.5">
            <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#1B4332] mb-1">
                <BellRing className="w-4 h-4" />
                <span>快捷指令 1 · 2 · 3 · 0</span>
              </div>
              <p className="text-xs text-[#5E5B56] leading-relaxed">
                在 Telegram 发送 <code className="font-mono">1</code>(今天)、<code className="font-mono">2</code>(明天)、<code className="font-mono">3</code>(后天)，或 <code className="font-mono">0</code>(未来7天分7条消息发送)；无任务显示<strong>暂时无待办</strong>。
              </p>
            </div>

            <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#1B4332] mb-1">
                <Moon className="w-4 h-4" />
                <span>仅闹钟响时显示 3 个按钮</span>
              </div>
              <p className="text-xs text-[#5E5B56] leading-relaxed">
                只有<strong>闹钟响起时</strong>才显示 <code className="font-mono">[✅ 完成] [⏰ +5分钟] [⏰ +15分钟]</code>；平时列表支持 <code className="font-mono">/done</code> 与 <code className="font-mono">/delete</code>。
              </p>
            </div>

            <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#1B4332] mb-1">
                <AlarmClock className="w-4 h-4" />
                <span>提前5分钟 + 未回应追呼3次</span>
              </div>
              <p className="text-xs text-[#5E5B56] leading-relaxed">
                特定时间任务提前5分钟提醒；若<strong>5分钟内没回应</strong>（未点完成或延后），每隔5分钟自动再提醒一次，<strong>重复3次后停止</strong>。
              </p>
            </div>

            <div className="bg-white border border-[#E5E2DC] rounded-xl p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#1B4332] mb-1">
                <Clock className="w-4 h-4" />
                <span>完成、修改 (/edit) 与删除</span>
              </div>
              <p className="text-xs text-[#5E5B56] leading-relaxed">
                支持通过 <code className="font-mono">/edit &lt;编号&gt; &lt;新时间/新内容&gt;</code> 修改提醒，<code className="font-mono">/done &lt;编号&gt;</code> 完成任务，或 <code className="font-mono">/delete &lt;编号&gt;</code> 删除任务。
              </p>
            </div>
          </div>
        )}

        {/* Custom Schedule Config Panel (Editable in Web or via Telegram Bot) */}
        <section className="bg-white border border-[#E5E2DC] rounded-xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#1A1918]">
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#1B4332]" />
                <span>Bot #2 自动推送时间 (MYT UTC+8)：</span>
              </span>
              {settings.reminderDigestEnabled ? (
                <>
                  <span className="font-mono tabular-nums bg-[#EEF4F0] text-[#1B4332] px-2.5 py-1 rounded-md">
                    🌅 今日待办: {settings.todayDigestTimes.join(', ') || '未设置'}
                  </span>
                  <span className="font-mono tabular-nums bg-[#EEF4F0] text-[#1B4332] px-2.5 py-1 rounded-md">
                    🌙 明日待办预告: {settings.tomorrowDigestTime || '已关闭'}
                  </span>
                </>
              ) : (
                <span className="font-mono bg-[#E9E6DE] text-[#5E5B56] px-2.5 py-1 rounded-md">
                  ⏸️ Bot #2 每日汇总已关闭（可在系统设置开启）
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setEditingSchedule((prev) => !prev)}
              className="px-3 py-1.5 text-xs font-medium text-[#1B4332] bg-[#FAF9F6] border border-[#D5D1C8] hover:border-[#1B4332] rounded-lg transition-colors cursor-pointer"
            >
              {editingSchedule ? '收起时间设置' : '修改推送时间'}
            </button>
          </div>

          {editingSchedule && (
            <div className="mt-4 pt-4 border-t border-[#E5E2DC] grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  🌅 今日待办提醒时间（多个时间用逗号隔开，24小时制）
                </label>
                <input
                  type="text"
                  value={todayTimesInput}
                  onChange={(e) => setTodayTimesInput(e.target.value)}
                  placeholder="08:00, 12:00"
                  className="w-full px-3 py-2 text-xs font-mono bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                  🌙 明日待办晚间预告时间（例如 22:00）
                </label>
                <input
                  type="text"
                  value={tomorrowTimeInput}
                  onChange={(e) => setTomorrowTimeInput(e.target.value)}
                  placeholder="22:00"
                  className="w-full px-3 py-2 text-xs font-mono bg-[#FAF9F6] border border-[#D5D1C8] rounded-lg text-[#1A1918] focus:outline-none focus:border-[#1B4332]"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveScheduleSettings()}
                  disabled={savingSchedule}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  {savingSchedule ? '保存中…' : '保存提醒时间'}
                </button>
              </div>
            </div>
          )}
        </section>

        {lastPushPreview && (
          <div className="p-4 bg-[#EEF4F0]/70 border border-[#1B4332]/25 rounded-xl text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#1B4332]">最近一次 Telegram 提醒推送内容预览</span>
              <button
                type="button"
                onClick={() => setLastPushPreview(null)}
                className="text-[#5E5B56] hover:text-[#1A1918] cursor-pointer"
              >
                关闭
              </button>
            </div>
            <pre className="whitespace-pre-wrap font-mono text-[11px] text-[#1A1918] leading-relaxed">
              {lastPushPreview}
            </pre>
          </div>
        )}

        {/* Filter Tabs & Search Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="inline-flex items-center bg-[#EAE7E0] p-1 rounded-lg">
            {(
              [
                { id: 'all', label: `全部视图 (${grouped.overdue.length + grouped.today.length + grouped.upcomingTotal})` },
                { id: 'today', label: `今日待办 (${grouped.today.length})` },
                { id: 'upcoming', label: `未来日程 (${grouped.upcomingTotal})` },
                { id: 'completed', label: `已完成 (${grouped.completed.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-white text-[#1A1918] font-semibold'
                    : 'text-[#5E5B56] hover:text-[#1A1918]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 min-w-[220px]">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索提醒标题或日期 (YYYY-MM-DD)…"
              className="w-full px-3 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs text-[#5E5B56] hover:text-[#1A1918] whitespace-nowrap cursor-pointer"
              >
                清除
              </button>
            )}
          </div>
        </div>

        {/* Grouped Task Lists */}
        <div className="space-y-6">
          {/* 1. Overdue */}
          {(activeTab === 'all' || activeTab === 'today') && grouped.overdue.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="font-editorial text-lg font-semibold text-[#991B1B] flex items-center gap-2">
                <span>⚠️ 昨日及之前未完成 ({grouped.overdue.length})</span>
              </h2>
              <div className="space-y-2">
                {grouped.overdue.map((item) => renderTaskRow(item, true))}
              </div>
            </section>
          )}

          {/* 2. Today */}
          {(activeTab === 'all' || activeTab === 'today') && (
            <section className="space-y-2.5">
              <h2 className="font-editorial text-lg font-semibold text-[#1A1918] flex items-center gap-2">
                <span>
                  🌅 今日待办 · {todayDateStr} ({getWeekdayCn(todayDateStr)}) ({grouped.today.length})
                </span>
              </h2>
              {grouped.today.length > 0 ? (
                <div className="space-y-2">
                  {grouped.today.map((item) => renderTaskRow(item))}
                </div>
              ) : (
                <div className="p-5 bg-white border border-[#E5E2DC] rounded-xl text-xs text-[#5E5B56]">
                  今天 ({todayDateStr}) 暂无未完成待办。可以在上方输入框用自然语言添加新提醒。
                </div>
              )}
            </section>
          )}

          {/* 3. Upcoming grouped by Date */}
          {(activeTab === 'all' || activeTab === 'upcoming') && (
            <section className="space-y-4">
              <h2 className="font-editorial text-lg font-semibold text-[#1A1918]">
                📅 未来日程安排（按日期自动归类汇总）
              </h2>
              {grouped.upcomingEntries.length > 0 ? (
                grouped.upcomingEntries.map(([dateStr, items]) => (
                  <div
                    key={dateStr}
                    className="bg-white border border-[#E5E2DC] rounded-xl p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between border-b border-[#E5E2DC] pb-2">
                      <span className="font-semibold text-sm text-[#1B4332]">
                        {dateStr} ({getWeekdayCn(dateStr)})
                      </span>
                      <span className="text-xs font-mono tabular-nums text-[#5E5B56]">
                        当天共 {items.length} 项任务
                      </span>
                    </div>
                    <div className="space-y-2">
                      {items.map((item) => renderTaskRow(item))}
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-5 bg-white border border-[#E5E2DC] rounded-xl text-xs text-[#5E5B56]">
                  暂无未来日期的提醒安排。
                </div>
              )}
            </section>
          )}

          {/* 4. Completed */}
          {(activeTab === 'all' || activeTab === 'completed') && grouped.completed.length > 0 && (
            <section className="space-y-2.5 pt-2">
              <h2 className="font-editorial text-base font-semibold text-[#5E5B56]">
                ✅ 已完成任务（后续时段不再提醒）({grouped.completed.length})
              </h2>
              <div className="space-y-2">
                {grouped.completed.map((item) => renderTaskRow(item))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
