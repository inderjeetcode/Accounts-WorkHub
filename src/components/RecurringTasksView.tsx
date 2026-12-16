import React, { useCallback, useEffect, useState } from 'react';
import { Lock, PauseCircle, PlayCircle, Plus, RefreshCw, Repeat, Trash2, Unlock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { RecurringRule, TaskPriority } from '../types/workhub';
import { PriorityBadge } from './BadgeHelpers';

interface RecurringTasksViewProps {
  refreshSignal: number;
  onMutated: () => void;
}

type EnrichedRule = RecurringRule & {
  assignedToName: string;
  categoryName: string;
  currentOpenDueDate: string | null;
  currentCarriedForwardCount: number;
};

const WEEKDAYS = [
  { val: 1, label: 'Mon' },
  { val: 2, label: 'Tue' },
  { val: 3, label: 'Wed' },
  { val: 4, label: 'Thu' },
  { val: 5, label: 'Fri' },
  { val: 6, label: 'Sat' },
  { val: 0, label: 'Sun' },
];

export const RecurringTasksView: React.FC<RecurringTasksViewProps> = ({
  refreshSignal,
  onMutated,
}) => {
  const { users, categories } = useAuth();
  const [rules, setRules] = useState<EnrichedRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rolloverInfo, setRolloverInfo] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('HIGH');
  const [frequency, setFrequency] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM'>('DAILY');
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [monthlyDay, setMonthlyDay] = useState(15);
  const [customIntervalDays, setCustomIntervalDays] = useState(3);
  const [startDate, setStartDate] = useState(() =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
  );
  const [endDate, setEndDate] = useState('');
  const [isLocked, setIsLocked] = useState(true);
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

  useEffect(() => {
    if (!assignedTo && users.length > 0) {
      setAssignedTo(users.find((u) => u.isActive && u.role === 'TEAM_MEMBER')?.userId ?? users[0].userId);
    }
    if (!categoryId && categories.length > 0) {
      setCategoryId(categories[0].categoryId);
    }
  }, [users, categories, assignedTo, categoryId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.createRecurringRule({
        title,
        description,
        assignedTo,
        priority,
        categoryId,
        frequency,
        weekdays: frequency === 'WEEKLY' ? weekdays : undefined,
        monthlyDay: frequency === 'MONTHLY' ? monthlyDay : undefined,
        customIntervalDays: frequency === 'CUSTOM' ? customIntervalDays : undefined,
        startDate,
        endDate: endDate || undefined,
        isLocked,
      });
      setTitle('');
      setDescription('');
      setShowCreate(false);
      await loadRules();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create recurring task.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLock = async (rule: EnrichedRule) => {
    await api.updateRecurringRule(rule.ruleId, { isLocked: !rule.isLocked });
    await loadRules();
    onMutated();
  };

  const handleToggleActive = async (rule: EnrichedRule) => {
    await api.updateRecurringRule(rule.ruleId, { isActive: !rule.isActive });
    await loadRules();
    onMutated();
  };

  const handleDelete = async (rule: EnrichedRule) => {
    await api.deleteRecurringRule(rule.ruleId);
    await loadRules();
    onMutated();
  };

  const handleRunRollover = async () => {
    setRolloverInfo(null);
    const stats = await api.runRollover();
    setRolloverInfo(
      `Rollover synced: ${stats.shiftedCount} pending shifted, ${stats.spawnedCount} scheduled, ${stats.overdueNotifiedCount} overdue alerts.`
    );
    await loadRules();
    onMutated();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Recurring Tasks Engine</h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            Shift-based carry-forward templates anchored in Asia/Kolkata (IST) with zero duplicate generation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRunRollover}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] text-xs font-semibold"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#6652ED]" />
            Sync Rollover Now
          </button>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm"
          >
            <Plus className="w-4 h-4" />
            New Recurring Template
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

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4"
        >
          <h2 className="font-display text-base font-bold">Create Recurring Task Template</h2>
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
            <div>
              <label className="block text-xs font-semibold mb-1.5">Assigned Employee *</label>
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
              <label className="block text-xs font-semibold mb-1.5">Frequency</label>
              <select
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as typeof frequency)}
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
              >
                <option value="DAILY">Daily</option>
                <option value="WEEKLY">Weekly</option>
                <option value="MONTHLY">Monthly</option>
                <option value="CUSTOM">Custom Interval</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1.5">Start Date *</label>
                <input
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1.5">End Date</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
                />
              </div>
            </div>
          </div>

          {frequency === 'WEEKLY' && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">Selected Weekdays</label>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((w) => (
                  <button
                    key={w.val}
                    type="button"
                    onClick={() =>
                      setWeekdays((prev) =>
                        prev.includes(w.val)
                          ? prev.length > 1
                            ? prev.filter((x) => x !== w.val)
                            : prev
                          : [...prev, w.val]
                      )
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                      weekdays.includes(w.val)
                        ? 'bg-[#6652ED] text-white border-[#6652ED]'
                        : 'bg-[#FAF9FF] dark:bg-[#11101C] border-[#EAE7F7] dark:border-[#2E2B48]'
                    }`}
                  >
                    {w.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {frequency === 'MONTHLY' && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">Monthly Day (1–31)</label>
              <input
                type="number"
                min={1}
                max={31}
                value={monthlyDay}
                onChange={(e) => setMonthlyDay(Number(e.target.value))}
                className="w-32 px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
              />
            </div>
          )}

          {frequency === 'CUSTOM' && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">Repeat Every N Days</label>
              <input
                type="number"
                min={1}
                max={365}
                value={customIntervalDays}
                onChange={(e) => setCustomIntervalDays(Number(e.target.value))}
                className="w-32 px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
              />
            </div>
          )}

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
            <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={isLocked}
                onChange={(e) => setIsLocked(e.target.checked)}
              />
              Lock recurring task (employees can only start, complete, and comment)
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold"
              >
                {saving ? 'Creating...' : 'Create Template'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Templates Table */}
      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#85839A]">Loading templates...</div>
        ) : rules.length === 0 ? (
          <div className="p-12 text-center">
            <Repeat className="w-8 h-8 text-[#6652ED] mx-auto mb-2 opacity-75" />
            <p className="text-sm font-semibold">No recurring templates configured yet</p>
            <p className="text-xs text-[#85839A] mt-1">
              Create daily, weekly, monthly, or custom schedules for your Accounts team.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] font-semibold text-[#85839A]">
                  <th className="py-3 px-5">Template</th>
                  <th className="py-3 px-3">Employee</th>
                  <th className="py-3 px-3">Schedule</th>
                  <th className="py-3 px-3">Priority</th>
                  <th className="py-3 px-3">Current Instance Due</th>
                  <th className="py-3 px-3">State</th>
                  <th className="py-3 px-5 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                {rules.map((r) => (
                  <tr key={r.ruleId} className="hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/50">
                    <td className="py-3.5 px-5">
                      <div className="font-semibold text-[#25243A] dark:text-[#F4F3FF] flex items-center gap-1.5">
                        {r.title}
                        {r.isLocked && <Lock className="w-3.5 h-3.5 text-amber-600" />}
                      </div>
                      <div className="text-[11px] text-[#85839A]">{r.categoryName}</div>
                    </td>
                    <td className="py-3.5 px-3 font-medium">{r.assignedToName}</td>
                    <td className="py-3.5 px-3 font-mono-num">
                      {r.frequency} · Start {r.startDate}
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
                        <span className="text-[#85839A]">Awaiting next cycle</span>
                      )}
                    </td>
                    <td className="py-3.5 px-3">
                      <span
                        className={`text-xs font-semibold ${
                          r.isActive ? 'text-emerald-600' : 'text-[#85839A]'
                        }`}
                      >
                        {r.isActive ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggleLock(r)}
                          title={r.isLocked ? 'Unlock' : 'Lock'}
                          className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                        >
                          {r.isLocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleActive(r)}
                          title={r.isActive ? 'Pause' : 'Resume'}
                          className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                        >
                          {r.isActive ? (
                            <PauseCircle className="w-3.5 h-3.5" />
                          ) : (
                            <PlayCircle className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(r)}
                          title="Deactivate Template"
                          className="p-1.5 rounded-lg border border-red-200 dark:border-red-900/50 text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
