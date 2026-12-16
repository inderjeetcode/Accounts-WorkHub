import React, { useCallback, useEffect, useState } from 'react';
import { Calendar, Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { TaskStatus, TaskView } from '../types/workhub';
import { PriorityBadge, TaskIndicators, UserAvatar } from './BadgeHelpers';

interface KanbanViewProps {
  globalSearch: string;
  refreshSignal: number;
  onOpenAddTask: () => void;
  onOpenTask: (taskId: string) => void;
  onMutated: () => void;
}

const COLUMNS: Array<{ id: TaskStatus; title: string; accent: string }> = [
  { id: 'TO_DO', title: 'TO DO', accent: 'bg-slate-400' },
  { id: 'IN_PROGRESS', title: 'IN PROGRESS', accent: 'bg-[#6652ED]' },
  { id: 'COMPLETED', title: 'COMPLETED', accent: 'bg-emerald-500' },
];

export const KanbanView: React.FC<KanbanViewProps> = ({
  globalSearch,
  refreshSignal,
  onOpenAddTask,
  onOpenTask,
  onMutated,
}) => {
  const { user, users, categories, refreshNotifications } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [assignedFilter, setAssignedFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getTasks({
        search: globalSearch || undefined,
        assignedTo: isManager ? assignedFilter || undefined : user?.userId,
        priority: priorityFilter || undefined,
        categoryId: categoryFilter || undefined,
      });
      setTasks(res.tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Kanban tasks.');
    } finally {
      setLoading(false);
    }
  }, [globalSearch, isManager, assignedFilter, user?.userId, priorityFilter, categoryFilter]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks, refreshSignal]);

  const handleDropToColumn = async (targetStatus: TaskStatus) => {
    if (!draggedTaskId) return;
    const task = tasks.find((t) => t.taskId === draggedTaskId);
    setDraggedTaskId(null);
    if (!task || task.status === targetStatus) return;

    if (!isManager && task.status === 'COMPLETED') {
      setError('Completed tasks can only be reopened by a Manager.');
      return;
    }

    setError(null);
    try {
      await api.updateTask(task.taskId, { status: targetStatus });
      await Promise.all([loadTasks(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update rejected.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Kanban Board</h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            Drag and drop permitted tasks across workflow columns; synced live with List view.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isManager && (
            <select
              value={assignedFilter}
              onChange={(e) => setAssignedFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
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
            className="px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            <option value="">All Priorities</option>
            <option value="URGENT">Urgent</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </select>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.categoryId} value={c.categoryId}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onOpenAddTask}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm"
          >
            <Plus className="w-4 h-4" />
            Add Task
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {COLUMNS.map((col) => {
          const colTasks = tasks.filter((t) => t.status === col.id);
          return (
            <div
              key={col.id}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => handleDropToColumn(col.id)}
              className="bg-[#F7F5FF] dark:bg-[#161426] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-4 flex flex-col min-h-[460px]"
            >
              <div className="flex items-center justify-between mb-3.5 px-1">
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${col.accent}`} />
                  <h2 className="font-display text-xs font-bold tracking-wider text-[#25243A] dark:text-[#F4F3FF]">
                    {col.title}
                  </h2>
                </div>
                <span className="font-mono-num text-xs font-semibold px-2 py-0.5 rounded-md bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                  {colTasks.length}
                </span>
              </div>

              <div className="space-y-3 flex-1">
                {loading ? (
                  <div className="h-28 rounded-xl bg-white/70 dark:bg-[#1C1A2E] animate-pulse" />
                ) : colTasks.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#85839A]">
                    Drop tasks here or click Add Task
                  </div>
                ) : (
                  colTasks.map((t) => (
                    <div
                      key={t.taskId}
                      draggable={isManager || t.status !== 'COMPLETED'}
                      onDragStart={() => setDraggedTaskId(t.taskId)}
                      onClick={() => onOpenTask(t.taskId)}
                      className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] hover:border-[#6652ED]/50 rounded-xl p-4 cursor-pointer shadow-sm transition-colors space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <PriorityBadge priority={t.priority} />
                        <TaskIndicators
                          isLocked={t.isLocked}
                          isRecurring={t.isRecurring}
                          carriedForwardCount={t.carriedForwardCount}
                          originalDueDate={t.originalDueDate}
                        />
                      </div>

                      <div>
                        <h3 className="text-sm font-semibold text-[#25243A] dark:text-[#F4F3FF] leading-snug">
                          {t.title}
                        </h3>
                        <div className="text-[11px] text-[#85839A] mt-1">{t.categoryName}</div>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-[#EAE7F7] dark:border-[#2E2B48] text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <UserAvatar name={t.assignedToName} size="sm" />
                          <span className="truncate max-w-[110px] text-[#54526D] dark:text-[#B3B0CA]">
                            {t.assignedToName}
                          </span>
                        </div>
                        <span
                          className={`font-mono-num text-[11px] inline-flex items-center gap-1 ${
                            t.isOverdue ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-[#85839A]'
                          }`}
                        >
                          <Calendar className="w-3 h-3" />
                          {t.dueDate}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
