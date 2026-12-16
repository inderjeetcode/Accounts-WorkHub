import React, { useEffect, useState } from 'react';
import { Lock, Repeat, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { TaskPriority, TaskView } from '../types/workhub';

interface TaskModalProps {
  open: boolean;
  editingTask?: TaskView | null;
  onClose: () => void;
  onSaved: () => void;
}

const WEEKDAYS = [
  { val: 1, label: 'Mon' },
  { val: 2, label: 'Tue' },
  { val: 3, label: 'Wed' },
  { val: 4, label: 'Thu' },
  { val: 5, label: 'Fri' },
  { val: 6, label: 'Sat' },
  { val: 0, label: 'Sun' },
];

function todayISTString(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export const TaskModal: React.FC<TaskModalProps> = ({ open, editingTask, onClose, onSaved }) => {
  const { user, users, categories } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('MEDIUM');
  const [startDate, setStartDate] = useState(todayISTString());
  const [dueDate, setDueDate] = useState(todayISTString());
  const [taskType, setTaskType] = useState<'ONE_TIME' | 'RECURRING'>('ONE_TIME');
  const [frequency, setFrequency] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM'>('DAILY');
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [monthlyDay, setMonthlyDay] = useState<number>(15);
  const [customIntervalDays, setCustomIntervalDays] = useState<number>(3);
  const [endDate, setEndDate] = useState('');
  const [isLocked, setIsLocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingTask) {
      setTitle(editingTask.title);
      setDescription(editingTask.description);
      setAssignedTo(editingTask.assignedTo);
      setCategoryId(editingTask.categoryId);
      setPriority(editingTask.priority);
      setStartDate(editingTask.startDate);
      setDueDate(editingTask.dueDate);
      setTaskType(editingTask.isRecurring ? 'RECURRING' : 'ONE_TIME');
      setIsLocked(editingTask.isLocked);
    } else {
      const today = todayISTString();
      setTitle('');
      setDescription('');
      const activeEmployees = users.filter((u) => u.isActive);
      setAssignedTo(
        isManager
          ? (activeEmployees.find((u) => u.role === 'TEAM_MEMBER')?.userId ?? user?.userId ?? '')
          : (user?.userId ?? '')
      );
      setCategoryId(categories[0]?.categoryId ?? '');
      setPriority('MEDIUM');
      setStartDate(today);
      setDueDate(today);
      setTaskType('ONE_TIME');
      setFrequency('DAILY');
      setWeekdays([1]);
      setMonthlyDay(Number(today.slice(8, 10)));
      setCustomIntervalDays(3);
      setEndDate('');
      setIsLocked(false);
    }
  }, [open, editingTask, isManager, user, users, categories]);

  if (!open) return null;

  const toggleWeekday = (d: number) => {
    setWeekdays((prev) =>
      prev.includes(d) ? (prev.length > 1 ? prev.filter((x) => x !== d) : prev) : [...prev, d]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError('Task title is required.');
      return;
    }
    if (taskType === 'ONE_TIME' && dueDate < startDate) {
      setError('Due date cannot be earlier than start date.');
      return;
    }
    setSaving(true);
    try {
      if (editingTask) {
        await api.updateTask(editingTask.taskId, {
          title: title.trim(),
          description: description.trim(),
          assignedTo: isManager ? assignedTo : undefined,
          categoryId,
          priority,
          startDate,
          dueDate,
          isLocked: isManager ? isLocked : undefined,
        });
      } else {
        await api.createTask({
          title: title.trim(),
          description: description.trim(),
          assignedTo: isManager ? assignedTo : (user?.userId ?? ''),
          categoryId,
          priority,
          startDate,
          dueDate: taskType === 'RECURRING' ? startDate : dueDate,
          taskType,
          frequency: taskType === 'RECURRING' ? frequency : 'ONE_TIME',
          weekdays: frequency === 'WEEKLY' ? weekdays : undefined,
          monthlyDay: frequency === 'MONTHLY' ? monthlyDay : undefined,
          customIntervalDays: frequency === 'CUSTOM' ? customIntervalDays : undefined,
          endDate: taskType === 'RECURRING' && endDate ? endDate : undefined,
          isLocked: isManager ? isLocked : false,
        });
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save task.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-[2px]">
      <div className="w-full max-w-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between">
          <div>
            <h3 className="font-display text-base font-bold text-[#25243A] dark:text-[#F4F3FF]">
              {editingTask ? 'Edit Task' : isManager ? 'Create & Assign Task' : 'Add Personal Task'}
            </h3>
            <p className="text-xs text-[#85839A] dark:text-[#A3A0BC]">
              {isManager
                ? 'Configure task schedule, priority, category, and lock controls.'
                : 'Personal tasks are assigned to you and visible to your Manager.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#85839A] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1.5">Task Title *</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Daily HDFC Bank Reconciliation"
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30 focus:border-[#6652ED]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5">Instructions / Description</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Add verification checklist, ledger references, or remarks..."
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30 focus:border-[#6652ED]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {isManager && (
              <div>
                <label className="block text-xs font-semibold mb-1.5">Assigned To *</label>
                <select
                  value={assignedTo}
                  onChange={(e) => setAssignedTo(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30"
                >
                  {users
                    .filter((u) => u.isActive)
                    .map((u) => (
                      <option key={u.userId} value={u.userId}>
                        {u.fullName} ({u.role === 'MANAGER' ? 'Manager' : 'Team Member'})
                      </option>
                    ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold mb-1.5">Category *</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30"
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
              <label className="block text-xs font-semibold mb-1.5">Priority *</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30"
              >
                <option value="URGENT">Urgent</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
            </div>

            {!editingTask && isManager && (
              <div>
                <label className="block text-xs font-semibold mb-1.5">Task Type</label>
                <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
                  <button
                    type="button"
                    onClick={() => setTaskType('ONE_TIME')}
                    className={`py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      taskType === 'ONE_TIME'
                        ? 'bg-[#6652ED] text-white'
                        : 'text-[#85839A] hover:text-[#25243A] dark:hover:text-[#F4F3FF]'
                    }`}
                  >
                    One-Time
                  </button>
                  <button
                    type="button"
                    onClick={() => setTaskType('RECURRING')}
                    className={`py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1 ${
                      taskType === 'RECURRING'
                        ? 'bg-[#6652ED] text-white'
                        : 'text-[#85839A] hover:text-[#25243A] dark:hover:text-[#F4F3FF]'
                    }`}
                  >
                    <Repeat className="w-3 h-3" />
                    Recurring
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1.5">Start Date *</label>
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm font-mono-num focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30"
              />
            </div>

            {taskType === 'ONE_TIME' ? (
              <div>
                <label className="block text-xs font-semibold mb-1.5">Due Date *</label>
                <input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm font-mono-num focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold mb-1.5">Optional End Date</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm font-mono-num focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30"
                />
              </div>
            )}
          </div>

          {/* Recurrence configuration */}
          {!editingTask && taskType === 'RECURRING' && isManager && (
            <div className="p-4 rounded-xl bg-[#F5F2FF]/70 dark:bg-[#26233D]/60 border border-[#EAE7F7] dark:border-[#2E2B48] space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1.5">Recurrence Frequency</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {(['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM'] as const).map((freq) => (
                    <button
                      key={freq}
                      type="button"
                      onClick={() => setFrequency(freq)}
                      className={`py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                        frequency === freq
                          ? 'bg-[#6652ED] text-white border-[#6652ED]'
                          : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48] text-[#54526D] dark:text-[#B3B0CA]'
                      }`}
                    >
                      {freq.charAt(0) + freq.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>
              </div>

              {frequency === 'WEEKLY' && (
                <div>
                  <label className="block text-xs font-semibold mb-1.5">Select Weekdays</label>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKDAYS.map((w) => (
                      <button
                        key={w.val}
                        type="button"
                        onClick={() => toggleWeekday(w.val)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${
                          weekdays.includes(w.val)
                            ? 'bg-[#6652ED] text-white border-[#6652ED]'
                            : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48]'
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
                    className="w-32 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm font-mono-num"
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
                    className="w-32 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm font-mono-num"
                  />
                </div>
              )}
            </div>
          )}

          {isManager && (
            <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] cursor-pointer">
              <input
                type="checkbox"
                checked={isLocked}
                onChange={(e) => setIsLocked(e.target.checked)}
                className="mt-0.5 rounded border-[#85839A] text-[#6652ED] focus:ring-[#6652ED]"
              />
              <div>
                <div className="text-xs font-semibold flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-amber-600" />
                  Lock Task Settings
                </div>
                <p className="text-[11px] text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
                  Employees cannot delete, reschedule, reassign, or modify priority/instructions on locked tasks.
                </p>
              </div>
            </label>
          )}

          <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-[#EAE7F7] dark:border-[#2E2B48]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-60 text-white text-xs font-semibold shadow-sm"
            >
              {saving ? 'Saving...' : editingTask ? 'Update Task' : 'Save Task'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
