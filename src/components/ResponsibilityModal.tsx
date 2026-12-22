import React, { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type {
  Category,
  Department,
  ResponsibilityFrequency,
  ResponsibilityMonthlyMode,
  ResponsibilityPriority,
  ResponsibilityView,
  UserProfile,
} from '../types/workhub';

interface ResponsibilityModalProps {
  open: boolean;
  mode: 'MANAGER_CREATE' | 'SELF_ADDED' | 'EDIT';
  editingResponsibility?: ResponsibilityView | null;
  onClose: () => void;
  onSaved: () => void;
}

const WEEKDAY_LABELS = [
  { val: 0, label: 'Sun' },
  { val: 1, label: 'Mon' },
  { val: 2, label: 'Tue' },
  { val: 3, label: 'Wed' },
  { val: 4, label: 'Thu' },
  { val: 5, label: 'Fri' },
  { val: 6, label: 'Sat' },
];

const FREQUENCY_OPTIONS: Array<{ value: ResponsibilityFrequency; label: string }> = [
  { value: 'DAILY', label: 'Daily' },
  { value: 'WEEKLY', label: 'Weekly' },
  { value: 'MONTHLY', label: 'Monthly' },
  { value: 'QUARTERLY', label: 'Quarterly' },
  { value: 'HALF_YEARLY', label: 'Half-Yearly' },
  { value: 'YEARLY', label: 'Yearly' },
  { value: 'CUSTOM', label: 'Custom Interval' },
];

function todayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export const ResponsibilityModal: React.FC<ResponsibilityModalProps> = ({
  open,
  mode,
  editingResponsibility,
  onClose,
  onSaved,
}) => {
  const { user } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [departments, setDepartments] = useState<Department[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [employees, setEmployees] = useState<UserProfile[]>([]);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([]);
  const [frequency, setFrequency] = useState<ResponsibilityFrequency>('MONTHLY');
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [monthlyMode, setMonthlyMode] = useState<ResponsibilityMonthlyMode>('DAY_OF_MONTH');
  const [monthlyDay, setMonthlyDay] = useState<number>(5);
  const [customIntervalDays, setCustomIntervalDays] = useState<number>(15);
  const [deadlineTime, setDeadlineTime] = useState('18:00');
  const [isMandatory, setIsMandatory] = useState(true);
  const [proofRequired, setProofRequired] = useState(false);
  const [priority, setPriority] = useState<ResponsibilityPriority>('MEDIUM');
  const [effectiveFrom, setEffectiveFrom] = useState(todayIST());
  const [effectiveUntil, setEffectiveUntil] = useState('');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    (async () => {
      try {
        const meta = await api.getMeta();
        if (!active) return;
        setDepartments(meta.departments);
        setCategories(meta.categories);
        const activeUsers = meta.users.filter((u) => u.isActive);
        setEmployees(activeUsers);

        if (mode === 'EDIT' && editingResponsibility) {
          setTitle(editingResponsibility.title);
          setDescription(editingResponsibility.description);
          setInstructions(editingResponsibility.instructions);
          setDepartmentId(editingResponsibility.departmentId);
          setCategoryId(editingResponsibility.categoryId);
          setSelectedEmpIds(editingResponsibility.assignedEmployees.map((e) => e.userId));
          setFrequency(editingResponsibility.frequency);
          setWeekdays(editingResponsibility.weekdays?.length ? editingResponsibility.weekdays : [1]);
          setMonthlyMode(editingResponsibility.monthlyMode || 'DAY_OF_MONTH');
          setMonthlyDay(editingResponsibility.monthlyDay || 5);
          setCustomIntervalDays(editingResponsibility.customIntervalDays || 15);
          setDeadlineTime(editingResponsibility.deadlineTime || '18:00');
          setIsMandatory(editingResponsibility.isMandatory);
          setProofRequired(editingResponsibility.proofRequired);
          setPriority(editingResponsibility.priority);
          setEffectiveFrom(editingResponsibility.effectiveFrom || todayIST());
          setEffectiveUntil(editingResponsibility.effectiveUntil || '');
        } else {
          setTitle('');
          setDescription('');
          setInstructions('');
          setDepartmentId(user?.departmentId || meta.departments[0]?.departmentId || '');
          setCategoryId(meta.categories[0]?.categoryId || '');
          setSelectedEmpIds(
            mode === 'MANAGER_CREATE' && activeUsers[0] ? [activeUsers[0].userId] : []
          );
          setFrequency('MONTHLY');
          setWeekdays([1]);
          setMonthlyMode('DAY_OF_MONTH');
          setMonthlyDay(5);
          setCustomIntervalDays(15);
          setDeadlineTime('18:00');
          setIsMandatory(true);
          setProofRequired(false);
          setPriority('MEDIUM');
          setEffectiveFrom(todayIST());
          setEffectiveUntil('');
        }
        setError(null);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load form options.');
      }
    })();
    return () => {
      active = false;
    };
  }, [open, mode, editingResponsibility, user?.departmentId]);

  if (!open) return null;

  const toggleEmployee = (empId: string) => {
    setSelectedEmpIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId]
    );
  };

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) =>
      prev.includes(day)
        ? prev.length > 1
          ? prev.filter((d) => d !== day)
          : prev
        : [...prev, day].sort()
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2) {
      setError('Please enter a responsibility title.');
      return;
    }
    if (mode === 'MANAGER_CREATE' && selectedEmpIds.length === 0) {
      setError('Select at least one active employee to assign.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const schedule = {
        frequency,
        weekdays: frequency === 'WEEKLY' ? weekdays : [],
        monthlyMode: frequency === 'MONTHLY' ? monthlyMode : 'DAY_OF_MONTH',
        monthlyDay: frequency === 'MONTHLY' && monthlyMode === 'DAY_OF_MONTH' ? monthlyDay : undefined,
        customIntervalDays: frequency === 'CUSTOM' ? Math.max(1, customIntervalDays) : undefined,
        deadlineTime: deadlineTime || '18:00',
        effectiveFrom,
        effectiveUntil: effectiveUntil || undefined,
      };

      if (mode === 'SELF_ADDED') {
        await api.createSelfAddedResponsibility({
          title: title.trim(),
          description: description.trim(),
          instructions: instructions.trim(),
          categoryId,
          ...schedule,
          isMandatory,
          proofRequired,
          priority,
        });
      } else if (mode === 'EDIT' && editingResponsibility) {
        const resubmit =
          !isManager && editingResponsibility.approvalStatus === 'CHANGES_REQUESTED';
        await api.updateResponsibility(editingResponsibility.responsibilityId, {
          title: title.trim(),
          description: description.trim(),
          instructions: instructions.trim(),
          categoryId,
          ...(isManager ? { departmentId, employeeIds: selectedEmpIds } : {}),
          ...schedule,
          isMandatory,
          proofRequired,
          priority,
          ...(resubmit ? { resubmit: true } : {}),
        });
      } else {
        await api.createResponsibility({
          title: title.trim(),
          description: description.trim(),
          instructions: instructions.trim(),
          departmentId,
          categoryId,
          employeeIds: selectedEmpIds,
          ...schedule,
          isMandatory,
          proofRequired,
          priority,
        });
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save responsibility.');
    } finally {
      setSaving(false);
    }
  };

  const modalTitle =
    mode === 'SELF_ADDED'
      ? 'Add My Responsibility (For Manager Review)'
      : mode === 'EDIT'
        ? editingResponsibility?.approvalStatus === 'CHANGES_REQUESTED' && !isManager
          ? 'Revise & Resubmit Responsibility'
          : 'Edit Responsibility'
        : 'Create & Assign Responsibility';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl max-h-[92vh] bg-white dark:bg-[#1C1A2E] rounded-2xl border border-[#EAE7F7] dark:border-[#2E2B48] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#6652ED]" />
            <h2 className="font-display text-base font-bold text-[#25243A] dark:text-[#F4F3FF]">
              {modalTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#85839A] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {mode === 'SELF_ADDED' && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#F5F2FF] dark:bg-[#26233D] border border-[#6652ED]/20 text-[#54526D] dark:text-[#B3B0CA]">
              Self-added responsibilities are assigned strictly to you and stay in{' '}
              <span className="font-semibold text-[#6652ED] dark:text-[#B3A7FF]">
                Pending Manager Review
              </span>{' '}
              until approved.
            </div>
          )}

          <div>
            <label className="block font-semibold text-[#54526D] dark:text-[#B3B0CA] mb-1">
              Responsibility Title *
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Monthly GST GSTR-3B Reconciliation"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-[#54526D] dark:text-[#B3B0CA] mb-1">
                Category *
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
              >
                {categories.map((c) => (
                  <option key={c.categoryId} value={c.categoryId}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-[#54526D] dark:text-[#B3B0CA] mb-1">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as ResponsibilityPriority)}
                className="w-full px-3 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
          </div>

          {isManager && mode !== 'SELF_ADDED' && (
            <div className="space-y-3">
              <div>
                <label className="block font-semibold text-[#54526D] dark:text-[#B3B0CA] mb-1">
                  Department
                </label>
                <select
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
                >
                  {departments.map((d) => (
                    <option key={d.departmentId} value={d.departmentId}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#54526D] dark:text-[#B3B0CA] mb-1.5">
                  Assign Employees ({selectedEmpIds.length} selected) *
                </label>
                <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
                  {employees.map((emp) => {
                    const checked = selectedEmpIds.includes(emp.userId);
                    return (
                      <label
                        key={emp.userId}
                        className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer ${
                          checked ? 'bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] dark:text-[#B3A7FF]' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleEmployee(emp.userId)}
                          className="accent-[#6652ED]"
                        />
                        <span className="truncate font-medium">
                          {emp.fullName}{' '}
                          <span className="text-[10px] text-[#85839A]">
                            ({emp.role === 'MANAGER' ? 'Mgr' : 'Emp'})
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          <div>
            <label className="block font-semibold text-[#54526D] dark:text-[#B3B0CA] mb-1">
              Description
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Summary of responsibility scope and expected outcome..."
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
            />
          </div>

          <div>
            <label className="block font-semibold text-[#54526D] dark:text-[#B3B0CA] mb-1">
              Execution Instructions / Checklist
            </label>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Step-by-step SOP or proof requirements..."
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
            />
          </div>

          {/* Schedule */}
          <div className="p-4 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] space-y-3">
            <div className="font-bold text-[#25243A] dark:text-[#F4F3FF]">
              Frequency & Deadline Schedule (Asia/Kolkata)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-[#85839A] mb-1">Frequency</label>
                <select
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as ResponsibilityFrequency)}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
                >
                  {FREQUENCY_OPTIONS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#85839A] mb-1">Deadline Time (IST)</label>
                <input
                  type="time"
                  value={deadlineTime}
                  onChange={(e) => setDeadlineTime(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
                />
              </div>
            </div>

            {frequency === 'WEEKLY' && (
              <div>
                <label className="block font-medium text-[#85839A] mb-1.5">Select Weekdays</label>
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAY_LABELS.map((d) => {
                    const active = weekdays.includes(d.val);
                    return (
                      <button
                        key={d.val}
                        type="button"
                        onClick={() => toggleWeekday(d.val)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                          active
                            ? 'bg-[#6652ED] text-white border-[#6652ED]'
                            : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48]'
                        }`}
                      >
                        {d.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {frequency === 'MONTHLY' && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMonthlyMode('DAY_OF_MONTH')}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                      monthlyMode === 'DAY_OF_MONTH'
                        ? 'bg-[#6652ED] text-white border-[#6652ED]'
                        : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48]'
                    }`}
                  >
                    Specific Day (1–31)
                  </button>
                  <button
                    type="button"
                    onClick={() => setMonthlyMode('LAST_DAY')}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                      monthlyMode === 'LAST_DAY'
                        ? 'bg-[#6652ED] text-white border-[#6652ED]'
                        : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48]'
                    }`}
                  >
                    Last Day of Month
                  </button>
                </div>
                {monthlyMode === 'DAY_OF_MONTH' && (
                  <div className="flex flex-wrap items-center gap-2">
                    {[5, 10, 15, 25].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setMonthlyDay(preset)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                          monthlyDay === preset
                            ? 'bg-[#F5F2FF] border-[#6652ED] text-[#6652ED]'
                            : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48]'
                        }`}
                      >
                        {preset}th
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={monthlyDay}
                      onChange={(e) => setMonthlyDay(Math.min(31, Math.max(1, Number(e.target.value) || 1)))}
                      className="w-20 px-2.5 py-1 rounded-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] font-mono-num"
                    />
                  </div>
                )}
              </div>
            )}

            {frequency === 'CUSTOM' && (
              <div className="flex items-center gap-2">
                <span className="text-[#85839A]">Repeat every</span>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={customIntervalDays}
                  onChange={(e) => setCustomIntervalDays(Math.max(1, Number(e.target.value) || 1))}
                  className="w-24 px-3 py-1.5 rounded-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] font-mono-num"
                />
                <span className="text-[#85839A]">day(s)</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-[#85839A] mb-1">Effective From *</label>
                <input
                  type="date"
                  required
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
                />
              </div>
              <div>
                <label className="block font-medium text-[#85839A] mb-1">Effective Until (Optional)</label>
                <input
                  type="date"
                  value={effectiveUntil}
                  onChange={(e) => setEffectiveUntil(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
                />
              </div>
            </div>
          </div>

          {/* Flags */}
          <div className="flex flex-wrap items-center gap-6">
            <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={isMandatory}
                onChange={(e) => setIsMandatory(e.target.checked)}
                className="accent-[#6652ED] w-4 h-4"
              />
              Mandatory for Compliance Score
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={proofRequired}
                onChange={(e) => setProofRequired(e.target.checked)}
                className="accent-[#6652ED] w-4 h-4"
              />
              Proof Document Required
            </label>
          </div>

          <div className="pt-3 border-t border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-50 text-white font-semibold"
            >
              {saving
                ? 'Saving...'
                : mode === 'SELF_ADDED'
                  ? 'Submit for Review'
                  : mode === 'EDIT' && editingResponsibility?.approvalStatus === 'CHANGES_REQUESTED' && !isManager
                    ? 'Resubmit Proposal'
                    : mode === 'EDIT'
                      ? 'Save Changes'
                      : 'Create & Assign'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
