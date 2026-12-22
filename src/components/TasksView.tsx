import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
  Plus,
  Search,
  Unlock,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { TaskPriority, TaskStatus, TaskView } from '../types/workhub';
import { DeadlineStatusBadge, PriorityBadge, StatusBadge, TaskIndicators, UserAvatar } from './BadgeHelpers';

interface TasksViewProps {
  mode: 'my_tasks' | 'team_tasks';
  globalSearch: string;
  refreshSignal: number;
  onOpenAddTask: () => void;
  onOpenTask: (taskId: string) => void;
  onMutated: () => void;
}

const TABS = [
  { id: 'all', label: 'All Tasks' },
  { id: 'not_started', label: 'Not Started' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'due_today', label: 'Due Today' },
  { id: 'due_soon', label: 'Due Soon' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'completed', label: 'Completed' },
  { id: 'completed_on_time', label: 'On Time' },
  { id: 'completed_late', label: 'Completed Late' },
  { id: 'recurring', label: 'Recurring' },
  { id: 'one_time', label: 'One-Time' },
  { id: 'created_by_me', label: 'Created by Me' },
  { id: 'carried_forward', label: 'Carried Forward' },
];

export const TasksView: React.FC<TasksViewProps> = ({
  mode,
  globalSearch,
  refreshSignal,
  onOpenAddTask,
  onOpenTask,
  onMutated,
}) => {
  const { user, users, categories, refreshNotifications } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [assignedFilter, setAssignedFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [frequencyFilter, setFrequencyFilter] = useState('');
  const [sortBy, setSortBy] = useState<'priority' | 'dueDate' | 'title' | 'status'>('priority');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);

  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  const effectiveSearch = search || globalSearch;

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const assignedParam =
        mode === 'my_tasks' ? user?.userId : assignedFilter || undefined;
      const res = await api.getTasks({
        tab: tab === 'all' ? undefined : tab,
        search: effectiveSearch || undefined,
        assignedTo: assignedParam,
        priority: priorityFilter || undefined,
        status: statusFilter || undefined,
        categoryId: categoryFilter || undefined,
        frequency: frequencyFilter || undefined,
      });
      setTasks(res.tasks);
      setPage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tasks.');
    } finally {
      setLoading(false);
    }
  }, [
    mode,
    user?.userId,
    tab,
    effectiveSearch,
    assignedFilter,
    priorityFilter,
    statusFilter,
    categoryFilter,
    frequencyFilter,
  ]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks, refreshSignal]);

  const sortedTasks = useMemo(() => {
    const rank: Record<TaskPriority, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
    const statusRank: Record<TaskStatus, number> = { TO_DO: 0, IN_PROGRESS: 1, COMPLETED: 2 };
    return [...tasks].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'priority') {
        cmp = rank[a.priority] - rank[b.priority];
        if (cmp === 0) cmp = a.dueDate.localeCompare(b.dueDate);
      } else if (sortBy === 'dueDate') {
        cmp = a.dueDate.localeCompare(b.dueDate);
      } else if (sortBy === 'title') {
        cmp = a.title.localeCompare(b.title);
      } else {
        cmp = statusRank[a.status] - statusRank[b.status];
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [tasks, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedTasks.length / pageSize));
  const pagedTasks = sortedTasks.slice((page - 1) * pageSize, page * pageSize);

  const toggleSort = (col: typeof sortBy) => {
    if (sortBy === col) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(col);
      setSortDir('asc');
    }
  };

  const handleQuickComplete = async (task: TaskView, e: React.MouseEvent) => {
    e.stopPropagation();
    if (task.status === 'COMPLETED') return;
    try {
      await api.updateTask(task.taskId, { status: 'COMPLETED' });
      await Promise.all([loadTasks(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete task.');
    }
  };

  const toggleSelect = (taskId: string) => {
    setSelectedIds((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId]
    );
  };

  const toggleSelectAllPage = () => {
    const pageIds = pagedTasks.map((t) => t.taskId);
    const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const runBulk = async (
    action: 'ASSIGN' | 'PRIORITY' | 'STATUS' | 'LOCK' | 'UNLOCK',
    extra: Partial<{ assignedTo: string; priority: TaskPriority; status: TaskStatus }> = {}
  ) => {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      await api.bulkActionTasks({ taskIds: selectedIds, action, ...extra });
      setSelectedIds([]);
      await loadTasks();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk action failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">
            {mode === 'team_tasks' ? 'Team Tasks' : 'My Tasks'}
          </h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            {mode === 'team_tasks'
              ? 'Monitor, assign, lock, and audit all Accounts Department deliverables.'
              : 'Track your daily, recurring, carried-forward, and personal tasks.'}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenAddTask}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm self-start sm:self-auto whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          Add Task
        </button>
      </div>

      {/* 11 Status / Lifecycle Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 border ${
              tab === t.id
                ? 'bg-[#6652ED] text-white border-[#6652ED]'
                : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48] text-[#54526D] dark:text-[#B3B0CA] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Filter Bar */}
      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="relative lg:col-span-2">
          <Search className="w-3.5 h-3.5 text-[#85839A] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by title, ID, category..."
            className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs focus:outline-none focus:ring-2 focus:ring-[#6652ED]/25"
          />
        </div>

        {isManager && mode === 'team_tasks' && (
          <select
            value={assignedFilter}
            onChange={(e) => setAssignedFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            <option value="">All Employees</option>
            {users.map((u) => (
              <option key={u.userId} value={u.userId}>
                {u.fullName}
              </option>
            ))}
          </select>
        )}

        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Priorities</option>
          <option value="URGENT">Urgent</option>
          <option value="HIGH">High</option>
          <option value="MEDIUM">Medium</option>
          <option value="LOW">Low</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Statuses</option>
          <option value="TO_DO">To Do</option>
          <option value="IN_PROGRESS">In Progress</option>
          <option value="COMPLETED">Completed</option>
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Categories</option>
          {categories.map((c) => (
            <option key={c.categoryId} value={c.categoryId}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={frequencyFilter}
          onChange={(e) => setFrequencyFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Frequencies</option>
          <option value="ONE_TIME">One-Time</option>
          <option value="DAILY">Daily</option>
          <option value="WEEKLY">Weekly</option>
          <option value="MONTHLY">Monthly</option>
          <option value="CUSTOM">Custom</option>
        </select>
      </div>

      {/* Bulk Manager Actions */}
      {isManager && selectedIds.length > 0 && (
        <div className="bg-[#F5F2FF] dark:bg-[#26233D] border border-[#6652ED]/30 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-semibold text-[#6652ED] dark:text-[#B3A7FF]">
            {selectedIds.length} task(s) selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <select
              disabled={bulkBusy}
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) runBulk('ASSIGN', { assignedTo: e.target.value });
              }}
              className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
            >
              <option value="" disabled>
                Reassign to...
              </option>
              {users
                .filter((u) => u.isActive)
                .map((u) => (
                  <option key={u.userId} value={u.userId}>
                    {u.fullName}
                  </option>
                ))}
            </select>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulk('STATUS', { status: 'COMPLETED' })}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
            >
              Complete Selected
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulk('LOCK')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold"
            >
              <Lock className="w-3 h-3" />
              Lock
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulk('UNLOCK')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold"
            >
              <Unlock className="w-3 h-3" />
              Unlock
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* List Table */}
      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 rounded-xl bg-[#F5F2FF] dark:bg-[#26233D] animate-pulse" />
            ))}
          </div>
        ) : sortedTasks.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm font-semibold mb-1">No matching tasks found</p>
            <p className="text-xs text-[#85839A] mb-4">
              Try clearing your filters or create a new task.
            </p>
            <button
              type="button"
              onClick={onOpenAddTask}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Task
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] font-semibold text-[#85839A] dark:text-[#A3A0BC]">
                    {isManager && (
                      <th className="py-3 pl-4 pr-2 w-8">
                        <input
                          type="checkbox"
                          checked={
                            pagedTasks.length > 0 &&
                            pagedTasks.every((t) => selectedIds.includes(t.taskId))
                          }
                          onChange={toggleSelectAllPage}
                          aria-label="Select all on page"
                        />
                      </th>
                    )}
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('title')}
                        className="inline-flex items-center gap-1 hover:text-[#25243A] dark:hover:text-[#F4F3FF]"
                      >
                        Task <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3">Assigned To</th>
                    <th className="py-3 px-3">Category</th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('priority')}
                        className="inline-flex items-center gap-1 hover:text-[#25243A] dark:hover:text-[#F4F3FF]"
                      >
                        Priority <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3">Frequency</th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('dueDate')}
                        className="inline-flex items-center gap-1 hover:text-[#25243A] dark:hover:text-[#F4F3FF]"
                      >
                        Due Date <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('status')}
                        className="inline-flex items-center gap-1 hover:text-[#25243A] dark:hover:text-[#F4F3FF]"
                      >
                        Status <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3">Type</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48] text-xs">
                  {pagedTasks.map((t) => (
                    <tr
                      key={t.taskId}
                      onClick={() => onOpenTask(t.taskId)}
                      className="hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/60 cursor-pointer transition-colors"
                    >
                      {isManager && (
                        <td className="py-3 pl-4 pr-2" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(t.taskId)}
                            onChange={() => toggleSelect(t.taskId)}
                            aria-label={`Select ${t.title}`}
                          />
                        </td>
                      )}
                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#25243A] dark:text-[#F4F3FF] flex items-center gap-2">
                          <span className="truncate max-w-[230px]">{t.title}</span>
                          <TaskIndicators
                            isLocked={t.isLocked}
                            isRecurring={t.isRecurring}
                            carriedForwardCount={t.carriedForwardCount}
                            originalDueDate={t.originalDueDate}
                          />
                        </div>
                        <div className="font-mono-num text-[11px] text-[#85839A]">
                          {t.taskId}
                          {t.carriedForwardCount > 0 && ` · Orig ${t.originalDueDate}`}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <UserAvatar name={t.assignedToName} size="sm" />
                          <span className="truncate max-w-[110px]">{t.assignedToName}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-[#54526D] dark:text-[#B3B0CA] whitespace-nowrap">
                        {t.categoryName}
                      </td>
                      <td className="py-3 px-3">
                        <PriorityBadge priority={t.priority} />
                      </td>
                      <td className="py-3 px-3 font-mono-num text-[11px] whitespace-nowrap">
                        {t.frequency.replace('_', ' ')}
                      </td>
                      <td className="py-3 px-3 font-mono-num whitespace-nowrap">
                        <div>{t.dueDate}</div>
                        {t.timeline?.estimatedDurationLabel && (
                          <div className="text-[10px] text-[#85839A]">Est. {t.timeline.estimatedDurationLabel}</div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge status={t.status} isOverdue={t.isOverdue} />
                          {t.deadlineStatus && t.deadlineStatus !== 'IN_PROGRESS' && t.deadlineStatus !== 'OVERDUE' && (
                            <DeadlineStatusBadge status={t.deadlineStatus} />
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-[#85839A]">
                        {t.isRecurring ? 'Recurring' : 'One-Time'}
                      </td>
                      <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        {t.status !== 'COMPLETED' ? (
                          <button
                            type="button"
                            onClick={(e) => handleQuickComplete(t, e)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-600 text-[11px] font-semibold transition-colors whitespace-nowrap"
                          >
                            <Check className="w-3 h-3" />
                            Complete
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Done
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="px-5 py-3 border-t border-[#EAE7F7] dark:border-[#2E2B48] flex flex-wrap items-center justify-between gap-3 text-xs text-[#85839A]">
              <div className="flex items-center gap-2">
                <span className="font-mono-num">
                  Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, sortedTasks.length)}{' '}
                  of {sortedTasks.length}
                </span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="px-2 py-1 rounded-lg bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                >
                  <option value={12}>12 / page</option>
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono-num px-2">
                  Page {page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] disabled:opacity-40"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
