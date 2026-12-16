import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Lock, Repeat } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { TaskView } from '../types/workhub';
import { PriorityBadge, StatusBadge } from './BadgeHelpers';

interface CalendarViewProps {
  globalSearch: string;
  refreshSignal: number;
  onOpenTask: (taskId: string) => void;
}

function formatUTC(dt: Date): string {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

function parseUTC(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function addDaysStr(dateStr: string, days: number): string {
  const dt = parseUTC(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUTC(dt);
}

export const CalendarView: React.FC<CalendarViewProps> = ({
  globalSearch,
  refreshSignal,
  onOpenTask,
}) => {
  const { user, users } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const todayStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

  const [viewMode, setViewMode] = useState<'month' | 'week' | 'day'>('month');
  const [cursorDate, setCursorDate] = useState(todayStr);
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [loading, setLoading] = useState(true);

  const loadTasks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getTasks({
        search: globalSearch || undefined,
        assignedTo: isManager ? employeeFilter || undefined : user?.userId,
      });
      setTasks(res.tasks);
    } finally {
      setLoading(false);
    }
  }, [globalSearch, isManager, employeeFilter, user?.userId]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks, refreshSignal]);

  const navigatePeriod = (delta: number) => {
    const dt = parseUTC(cursorDate);
    if (viewMode === 'month') {
      dt.setUTCMonth(dt.getUTCMonth() + delta);
      setCursorDate(formatUTC(dt));
    } else if (viewMode === 'week') {
      setCursorDate(addDaysStr(cursorDate, delta * 7));
    } else {
      setCursorDate(addDaysStr(cursorDate, delta));
    }
  };

  const monthCells = useMemo(() => {
    const dt = parseUTC(cursorDate);
    const year = dt.getUTCFullYear();
    const month = dt.getUTCMonth();
    const first = new Date(Date.UTC(year, month, 1));
    const offset = first.getUTCDay();
    const startGrid = addDaysStr(formatUTC(first), -offset);
    return Array.from({ length: 42 }, (_, idx) => {
      const date = addDaysStr(startGrid, idx);
      return { date, inMonth: date.startsWith(`${year}-${String(month + 1).padStart(2, '0')}`) };
    });
  }, [cursorDate]);

  const weekCells = useMemo(() => {
    const dt = parseUTC(cursorDate);
    const wd = dt.getUTCDay();
    const start = addDaysStr(cursorDate, -wd);
    return Array.from({ length: 7 }, (_, i) => addDaysStr(start, i));
  }, [cursorDate]);

  const taskChipClass = (t: TaskView) => {
    if (t.status === 'COMPLETED') {
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60';
    }
    if (t.isOverdue || t.priority === 'URGENT') {
      return 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800/60';
    }
    if (t.priority === 'HIGH') {
      return 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800/60';
    }
    return 'bg-[#F5F2FF] text-[#5142B9] border-[#6652ED]/20 dark:bg-[#26233D] dark:text-[#B3A7FF] dark:border-[#6652ED]/30';
  };

  const tasksByDate = useMemo(() => {
    const map = new Map<string, TaskView[]>();
    for (const t of tasks) {
      const list = map.get(t.dueDate) ?? [];
      list.push(t);
      map.set(t.dueDate, list);
    }
    return map;
  }, [tasks]);

  const headerTitle = useMemo(() => {
    const dt = parseUTC(cursorDate);
    if (viewMode === 'month') {
      return dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    }
    if (viewMode === 'week') {
      return `Week of ${weekCells[0]} to ${weekCells[6]}`;
    }
    return cursorDate;
  }, [cursorDate, viewMode, weekCells]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Calendar</h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            Schedule view of daily, recurring, one-time, overdue, and completed tasks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isManager && (
            <select
              value={employeeFilter}
              onChange={(e) => setEmployeeFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-medium"
            >
              <option value="">All Team Calendar</option>
              {users.map((u) => (
                <option key={u.userId} value={u.userId}>
                  {u.fullName}
                </option>
              ))}
            </select>
          )}

          <div className="inline-flex p-1 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
            {(['month', 'week', 'day'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                  viewMode === m
                    ? 'bg-[#6652ED] text-white'
                    : 'text-[#85839A] hover:text-[#25243A] dark:hover:text-[#F4F3FF]'
                }`}
              >
                {m.charAt(0).toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-xl px-2 py-1">
            <button
              type="button"
              onClick={() => navigatePeriod(-1)}
              className="p-1 rounded-lg hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono-num text-xs font-semibold px-2 whitespace-nowrap">
              {headerTitle}
            </span>
            <button
              type="button"
              onClick={() => navigatePeriod(1)}
              className="p-1 rounded-lg hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setCursorDate(todayStr)}
            className="px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
          >
            Today
          </button>
        </div>
      </div>

      {loading ? (
        <div className="h-96 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] animate-pulse" />
      ) : viewMode === 'month' ? (
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl overflow-hidden">
          <div className="grid grid-cols-7 border-b border-[#EAE7F7] dark:border-[#2E2B48] text-center text-xs font-semibold text-[#85839A] py-2.5">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d}>{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
            {monthCells.map((cell) => {
              const dayTasks = tasksByDate.get(cell.date) ?? [];
              const isToday = cell.date === todayStr;
              return (
                <div
                  key={cell.date}
                  className={`min-h-[115px] p-2 ${
                    !cell.inMonth ? 'bg-[#FAF9FF]/60 dark:bg-[#11101C]/40 opacity-60' : ''
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span
                      className={`font-mono-num text-xs font-semibold w-6 h-6 rounded-full flex items-center justify-center ${
                        isToday ? 'bg-[#6652ED] text-white' : 'text-[#54526D] dark:text-[#B3B0CA]'
                      }`}
                    >
                      {Number(cell.date.slice(8, 10))}
                    </span>
                    {dayTasks.length > 0 && (
                      <span className="font-mono-num text-[10px] text-[#85839A]">
                        {dayTasks.length}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    {dayTasks.slice(0, 3).map((t) => (
                      <button
                        key={t.taskId}
                        type="button"
                        onClick={() => onOpenTask(t.taskId)}
                        className={`w-full text-left px-1.5 py-1 rounded-md border text-[11px] font-medium truncate flex items-center gap-1 ${taskChipClass(
                          t
                        )}`}
                      >
                        {t.isRecurring && <Repeat className="w-2.5 h-2.5 shrink-0" />}
                        {t.isLocked && <Lock className="w-2.5 h-2.5 shrink-0" />}
                        <span className="truncate">{t.title}</span>
                      </button>
                    ))}
                    {dayTasks.length > 3 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCursorDate(cell.date);
                          setViewMode('day');
                        }}
                        className="text-[10px] font-semibold text-[#6652ED] hover:underline pl-1"
                      >
                        +{dayTasks.length - 3} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : viewMode === 'week' ? (
        <div className="grid grid-cols-1 md:grid-cols-7 gap-3">
          {weekCells.map((dateStr) => {
            const dayTasks = tasksByDate.get(dateStr) ?? [];
            const isToday = dateStr === todayStr;
            return (
              <div
                key={dateStr}
                className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-3 min-h-[320px]"
              >
                <div className="flex items-center justify-between pb-2 mb-3 border-b border-[#EAE7F7] dark:border-[#2E2B48]">
                  <span className="font-mono-num text-xs font-bold">{dateStr}</span>
                  {isToday && (
                    <span className="text-[10px] font-semibold text-[#6652ED]">Today</span>
                  )}
                </div>
                <div className="space-y-2">
                  {dayTasks.length === 0 ? (
                    <div className="text-[11px] text-[#85839A] text-center py-6">No tasks</div>
                  ) : (
                    dayTasks.map((t) => (
                      <button
                        key={t.taskId}
                        type="button"
                        onClick={() => onOpenTask(t.taskId)}
                        className={`w-full text-left p-2 rounded-xl border text-xs space-y-1 ${taskChipClass(
                          t
                        )}`}
                      >
                        <div className="font-semibold line-clamp-2">{t.title}</div>
                        <div className="text-[10px] opacity-80">{t.assignedToName}</div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-base font-bold">Tasks Scheduled for {cursorDate}</h2>
          {(tasksByDate.get(cursorDate) ?? []).length === 0 ? (
            <div className="py-10 text-center text-xs text-[#85839A]">
              No tasks scheduled for {cursorDate}.
            </div>
          ) : (
            <div className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
              {(tasksByDate.get(cursorDate) ?? []).map((t) => (
                <div
                  key={t.taskId}
                  onClick={() => onOpenTask(t.taskId)}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/50 px-3 rounded-xl"
                >
                  <div>
                    <div className="text-sm font-semibold">{t.title}</div>
                    <div className="text-xs text-[#85839A] mt-0.5">
                      {t.assignedToName} · {t.categoryName} · {t.frequency}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <PriorityBadge priority={t.priority} />
                    <StatusBadge status={t.status} isOverdue={t.isOverdue} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
