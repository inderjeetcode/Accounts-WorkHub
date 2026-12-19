import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Edit3,
  Lock,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Repeat,
  Unlock,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { describeRecurrenceRule, getEffectiveRuleStatus } from '../lib/recurrenceFormat';
import type { RecurringRule, TaskPriority } from '../types/workhub';
import { PriorityBadge } from './BadgeHelpers';
import {
  RecurrenceScheduleFields,
  type RecurrenceScheduleState,
} from './RecurrenceScheduleFields';

interface RecurringTasksViewProps {
  refreshSignal: number;
  onMutated: () => void;
}

type EnrichedRule = RecurringRule & {
  assignedToName: string;
  createdByName: string;
  categoryName: string;
  currentOpenDueDate: string | null;
  currentCarriedForwardCount: number;
  canEdit: boolean;
};

function todayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function emptySchedule(startDate: string): RecurrenceScheduleState {
  return {
    frequency: 'DAILY',
    weekdays: [1],
    monthlyMode: 'DAY_OF_MONTH',
    monthlyDay: Number(startDate.slice(8, 10)) || 1,
    monthlyWeekOrdinal: 1,
    monthlyWeekday: 1,
    customUnit: 'DAYS',
    customInterval: 3,
    startDate,
    endDate: '',
  };
}

function scheduleFromRule(rule: RecurringRule): RecurrenceScheduleState {
  return {
    frequency: rule.frequency,
    weekdays: rule.weekdays ? [...rule.weekdays] : [],
    monthlyMode: rule.monthlyMode ?? 'DAY_OF_MONTH',
    monthlyDay: rule.monthlyDay ?? (Number(rule.startDate.slice(8, 10)) || 1),
    monthlyWeekOrdinal: rule.monthlyWeekOrdinal ?? 1,
    monthlyWeekday: rule.monthlyWeekday ?? 1,
    customUnit: rule.customUnit ?? 'DAYS',
    customInterval: rule.customInterval ?? rule.customIntervalDays ?? 1,
    startDate: rule.startDate,
    endDate: rule.endDate ?? '',
  };
}

function buildSchedulePayload(schedule: RecurrenceScheduleState) {
  const isMonthlyLike =
    schedule.frequency === 'MONTHLY' ||
    (schedule.frequency === 'CUSTOM' && schedule.customUnit === 'MONTHS');
  const isWeeklyLike =
    schedule.frequency === 'WEEKLY' ||
    (schedule.frequency === 'CUSTOM' && schedule.customUnit === 'WEEKS');

  return {
    frequency: schedule.frequency,
    weekdays: isWeeklyLike ? schedule.weekdays : [],
    monthlyMode: isMonthlyLike ? schedule.monthlyMode : undefined,
    monthlyDay:
      isMonthlyLike && schedule.monthlyMode === 'DAY_OF_MONTH' ? schedule.monthlyDay : undefined,
    monthlyWeekOrdinal:
      isMonthlyLike && schedule.monthlyMode === 'WEEKDAY_PATTERN'
        ? schedule.monthlyWeekOrdinal
        : undefined,
    monthlyWeekday:
      isMonthlyLike && schedule.monthlyMode === 'WEEKDAY_PATTERN'
        ? schedule.monthlyWeekday
        : undefined,
    customUnit: schedule.frequency === 'CUSTOM' ? schedule.customUnit : undefined,
    customInterval: schedule.frequency === 'CUSTOM' ? schedule.customInterval : undefined,
    customIntervalDays:
      schedule.frequency === 'CUSTOM' && schedule.customUnit === 'DAYS'
        ? schedule.customInterval
        : schedule.frequency === 'CUSTOM' && schedule.customUnit === 'WEEKS'
          ? Math.min(365, schedule.customInterval * 7)
          : undefined,
    startDate: schedule.startDate,
    endDate: schedule.endDate || undefined,
  };
}

export const RecurringTasksView: React.FC<RecurringTasksViewProps> = ({
  refreshSignal,
  onMutated,
}) => {
  const { user, users, categories } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [rules, setRules] = useState<EnrichedRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rolloverInfo, setRolloverInfo] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingRule, setEditingRule] = useState<EnrichedRule | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('HIGH');
  const [schedule, setSchedule] = useState<RecurrenceScheduleState>(() => emptySchedule(todayIST()));
  const [isLocked, setIsLocked] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getRecurringRules();
      setRules(res.rules);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load recurring templates.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules, refreshSignal]);

  const resetFormToCreate = useCallback(() => {
    const today = todayIST();
    setEditingRule(null);
    setTitle('');
    setDescription('');
    setAssignedTo(
      isManager
        ? (users.find((u) => u.isActive && u.role === 'TEAM_MEMBER')?.userId ?? user?.userId ?? '')
        : (user?.userId ?? '')
    );
    setCategoryId(categories[0]?.categoryId ?? '');
    setPriority('HIGH');
    setSchedule(emptySchedule(today));
    setIsLocked(isManager);
  }, [isManager, users, user, categories]);

  useEffect(() => {
    if (!assignedTo && user) {
      setAssignedTo(
        isManager
          ? (users.find((u) => u.isActive && u.role === 'TEAM_MEMBER')?.userId ?? user.userId)
          : user.userId
      );
    }
    if (!categoryId && categories.length > 0) {
      setCategoryId(categories[0].categoryId);
    }
  }, [users, categories, assignedTo, categoryId, isManager, user]);

  const openCreateForm = () => {
    setError(null);
    if (showForm && !editingRule) {
      setShowForm(false);
      return;
    }
    resetFormToCreate();
    setShowForm(true);
  };

  const openEditForm = (rule: EnrichedRule) => {
    setError(null);
    setEditingRule(rule);
    setTitle(rule.title);
    setDescription(rule.description);
    setAssignedTo(rule.assignedTo);
    setCategoryId(rule.categoryId);
    setPriority(rule.priority);
    setSchedule(scheduleFromRule(rule));
    setIsLocked(rule.isLocked);
    setShowForm(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError('Recurring task name is required.');
      return;
    }
    if (schedule.endDate && schedule.endDate < schedule.startDate) {
      setError('End date must be on or after start date.');
      return;
    }

    setSaving(true);
    try {
      const schedPayload = buildSchedulePayload(schedule);
      if (editingRule) {
        await api.updateRecurringRule(editingRule.ruleId, {
          title: title.trim(),
          description: description.trim(),
          assignedTo: isManager ? assignedTo : undefined,
          categoryId,
          priority,
          ...schedPayload,
          endDate: schedule.endDate ? schedule.endDate : null,
          isLocked: isManager ? isLocked : undefined,
        });
      } else {
        await api.createRecurringRule({
          title: title.trim(),
          description: description.trim(),
          assignedTo: isManager ? assignedTo : (user?.userId ?? ''),
          priority,
          categoryId,
          ...schedPayload,
          isLocked: isManager ? isLocked : false,
        });
      }
      setShowForm(false);
      setEditingRule(null);
      await loadRules();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save recurring task.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLock = async (rule: EnrichedRule) => {
    setError(null);
    try {
      await api.updateRecurringRule(rule.ruleId, { isLocked: !rule.isLocked });
      await loadRules();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lock state.');
    }
  };

  const handleTogglePauseResume = async (rule: EnrichedRule) => {
    setError(null);
    const current = getEffectiveRuleStatus(rule);
    const nextStatus = current === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    try {
      await api.updateRecurringRule(rule.ruleId, {
        status: nextStatus,
        isActive: nextStatus === 'ACTIVE',
      });
      await loadRules();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update rule status.');
    }
  };

  const handleCancelRule = async (rule: EnrichedRule) => {
    setError(null);
    try {
      await api.deleteRecurringRule(rule.ruleId);
      await loadRules();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel recurring rule.');
    }
  };

  const handleRunRollover = async () => {
    setError(null);
    setRolloverInfo(null);
    try {
      const stats = await api.runRollover();
      setRolloverInfo(
        `Rollover synced: ${stats.shiftedCount} pending shifted, ${stats.spawnedCount} scheduled, ${stats.overdueNotifiedCount} overdue alerts.`
      );
      await loadRules();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync rollover.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Recurring Tasks</h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            {isManager
              ? 'Manage Daily, Weekly, Monthly, and Custom recurring schedules across your workspace.'
              : 'Create and manage your personal Daily, Weekly, Monthly, and Custom recurring tasks.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isManager && (
            <button
              type="button"
              onClick={handleRunRollover}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] text-xs font-semibold"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#6652ED]" />
              Sync Rollover Now
            </button>
          )}
          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm"
          >
            <Plus className="w-4 h-4" />
            New Recurring Task
          </button>
        </div>
      </div>

      {rolloverInfo && (
        <div className="px-4 py-3 rounded-xl bg-[#F5F2FF] dark:bg-[#26233D] border border-[#6652ED]/30 text-xs text-[#5142B9] dark:text-[#B3A7FF] font-medium">
          {rolloverInfo}
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleSave}
          className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold">
                {editingRule ? 'Edit Recurring Task Rule' : 'Create Recurring Task Rule'}
              </h2>
              {editingRule && (
                <p className="text-[11px] text-[#85839A] mt-0.5">
                  Created by {editingRule.createdByName}. Existing completed instances remain unchanged.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingRule(null);
              }}
              className="p-1.5 rounded-lg text-[#85839A] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
              aria-label="Close form"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1.5">Recurring Task Name *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Daily Bank Reconciliation"
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
              />
            </div>

            {isManager ? (
              <div>
                <label className="block text-xs font-semibold mb-1.5">Assigned Member *</label>
                <select
                  value={assignedTo}
                  onChange={(e) => setAssignedTo(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
                >
                  {users
                    .filter((u) => u.isActive)
                    .map((u) => (
                      <option key={u.userId} value={u.userId}>
                        {u.fullName}
                      </option>
                    ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold mb-1.5">Assigned Member</label>
                <div className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm text-[#85839A]">
                  {user?.fullName} (Self)
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold mb-1.5">Category</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
              >
                {categories
                  .filter((c) => c.isActive)
                  .map((c) => (
                    <option key={c.categoryId} value={c.categoryId}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
              >
                <option value="URGENT">Urgent</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Start Date *</label>
              <input
                type="date"
                required
                value={schedule.startDate}
                onChange={(e) => setSchedule((prev) => ({ ...prev, startDate: e.target.value }))}
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Optional End Date</label>
              <input
                type="date"
                value={schedule.endDate}
                onChange={(e) => setSchedule((prev) => ({ ...prev, endDate: e.target.value }))}
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
              />
            </div>
          </div>

          <RecurrenceScheduleFields value={schedule} onChange={setSchedule} />

          <div>
            <label className="block text-xs font-semibold mb-1.5">Instructions</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            {isManager ? (
              <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={isLocked}
                  onChange={(e) => setIsLocked(e.target.checked)}
                />
                Lock recurring task (employees can only start, complete, and comment)
              </label>
            ) : (
              <span className="text-[11px] text-[#85839A]">
                You can edit, pause, resume, or cancel recurring rules that you created.
              </span>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingRule(null);
                }}
                className="px-4 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-60 text-white text-xs font-semibold"
              >
                {saving
                  ? 'Saving...'
                  : editingRule
                    ? 'Save Changes'
                    : 'Create Recurring Rule'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Templates Table */}
      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#85839A]">Loading recurring rules...</div>
        ) : rules.length === 0 ? (
          <div className="p-12 text-center">
            <Repeat className="w-8 h-8 text-[#6652ED] mx-auto mb-2 opacity-75" />
            <p className="text-sm font-semibold">No recurring rules configured yet</p>
            <p className="text-xs text-[#85839A] mt-1">
              Create Daily, Weekly, Monthly, or Custom recurring schedules.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] font-semibold text-[#85839A]">
                  <th className="py-3 px-5">Rule</th>
                  <th className="py-3 px-3">Assigned</th>
                  <th className="py-3 px-3">Created By</th>
                  <th className="py-3 px-3">Schedule</th>
                  <th className="py-3 px-3">Priority</th>
                  <th className="py-3 px-3">Open Instance Due</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-5 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                {rules.map((r) => {
                  const effectiveStatus = getEffectiveRuleStatus(r);
                  const statusTone =
                    effectiveStatus === 'ACTIVE'
                      ? 'text-emerald-600'
                      : effectiveStatus === 'CANCELLED'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-600 dark:text-amber-400';

                  return (
                    <tr key={r.ruleId} className="hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/50">
                      <td className="py-3.5 px-5">
                        <div className="font-semibold text-[#25243A] dark:text-[#F4F3FF] flex items-center gap-1.5">
                          {r.title}
                          {r.isLocked && <Lock className="w-3.5 h-3.5 text-amber-600" />}
                        </div>
                        <div className="text-[11px] text-[#85839A]">{r.categoryName}</div>
                      </td>
                      <td className="py-3.5 px-3 font-medium">{r.assignedToName}</td>
                      <td className="py-3.5 px-3 text-[#54526D] dark:text-[#B3B0CA]">
                        {r.createdByName}
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="font-medium text-[#25243A] dark:text-[#F4F3FF]">
                          {describeRecurrenceRule(r)}
                        </div>
                        <div className="text-[11px] font-mono-num text-[#85839A]">
                          Start {r.startDate}
                          {r.endDate ? ` · End ${r.endDate}` : ''}
                        </div>
                      </td>
                      <td className="py-3.5 px-3">
                        <PriorityBadge priority={r.priority} />
                      </td>
                      <td className="py-3.5 px-3 font-mono-num">
                        {r.currentOpenDueDate ? (
                          <span>
                            {r.currentOpenDueDate}
                            {r.currentCarriedForwardCount > 0 && (
                              <span className="text-amber-600 ml-1">
                                (Shifted +{r.currentCarriedForwardCount}d)
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-[#85839A]">
                            {effectiveStatus === 'ACTIVE'
                              ? 'Awaiting next cycle'
                              : effectiveStatus === 'CANCELLED'
                                ? 'Cancelled'
                                : 'Paused'}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-3">
                        <span className={`text-xs font-semibold ${statusTone}`}>
                          {effectiveStatus === 'ACTIVE'
                            ? 'Active'
                            : effectiveStatus === 'CANCELLED'
                              ? 'Cancelled'
                              : 'Paused'}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        {r.canEdit ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditForm(r)}
                              title="Edit Rule"
                              className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            {isManager && (
                              <button
                                type="button"
                                onClick={() => handleToggleLock(r)}
                                title={r.isLocked ? 'Unlock' : 'Lock'}
                                className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                              >
                                {r.isLocked ? (
                                  <Unlock className="w-3.5 h-3.5" />
                                ) : (
                                  <Lock className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                            {effectiveStatus !== 'CANCELLED' && (
                              <button
                                type="button"
                                onClick={() => handleTogglePauseResume(r)}
                                title={effectiveStatus === 'ACTIVE' ? 'Pause' : 'Resume'}
                                className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                              >
                                {effectiveStatus === 'ACTIVE' ? (
                                  <PauseCircle className="w-3.5 h-3.5" />
                                ) : (
                                  <PlayCircle className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                            {effectiveStatus !== 'CANCELLED' && (
                              <button
                                type="button"
                                onClick={() => handleCancelRule(r)}
                                title="Cancel Recurring Rule"
                                className="p-1.5 rounded-lg border border-red-200 dark:border-red-900/50 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                              >
                                <Ban className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-[#85839A]">View only</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
