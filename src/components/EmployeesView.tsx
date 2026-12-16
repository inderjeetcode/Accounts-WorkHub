import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  Edit3,
  Eye,
  KeyRound,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { EmployeeStats, TaskView, UserProfile } from '../types/workhub';
import { PriorityBadge, StatusBadge, UserAvatar } from './BadgeHelpers';

interface EmployeesViewProps {
  refreshSignal: number;
  onOpenAddMember: () => void;
  onEditEmployee: (emp: UserProfile) => void;
  onOpenTask: (taskId: string) => void;
  onMutated: () => void;
}

export const EmployeesView: React.FC<EmployeesViewProps> = ({
  refreshSignal,
  onOpenAddMember,
  onEditEmployee,
  onOpenTask,
  onMutated,
}) => {
  const { user, refreshMeta } = useAuth();
  const [employees, setEmployees] = useState<EmployeeStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [resetTarget, setResetTarget] = useState<EmployeeStats | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const [reassignTarget, setReassignTarget] = useState<EmployeeStats | null>(null);
  const [toUserId, setToUserId] = useState('');

  const [profileData, setProfileData] = useState<{
    employee: EmployeeStats;
    tasks: TaskView[];
  } | null>(null);

  const loadEmployees = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getEmployees();
      setEmployees(res.employees);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load employees.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEmployees();
  }, [loadEmployees, refreshSignal]);

  const handleToggleActive = async (emp: EmployeeStats) => {
    setError(null);
    setFeedback(null);
    try {
      await api.updateEmployee(emp.userId, { isActive: !emp.isActive });
      await Promise.all([loadEmployees(), refreshMeta()]);
      setFeedback(
        `${emp.fullName} is now ${!emp.isActive ? 'active' : 'deactivated'}. Historical records preserved.`
      );
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status.');
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setError(null);
    try {
      await api.resetEmployeePassword(resetTarget.userId, newPassword);
      setFeedback(`Password updated for ${resetTarget.fullName}.`);
      setResetTarget(null);
      setNewPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed.');
    }
  };

  const handleReassign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reassignTarget || !toUserId) return;
    setError(null);
    try {
      const res = await api.reassignEmployeeTasks(reassignTarget.userId, toUserId);
      setFeedback(`Reassigned ${res.reassignedCount} open task(s) from ${reassignTarget.fullName}.`);
      setReassignTarget(null);
      setToUserId('');
      await loadEmployees();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reassign tasks.');
    }
  };

  const openProfile = async (emp: EmployeeStats) => {
    const res = await api.getEmployeeProfile(emp.userId);
    setProfileData(res);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Employees & Team Access</h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            Provision Accounts team credentials, monitor individual completion rates, and reassign workload.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenAddMember}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm self-start sm:self-auto"
        >
          <UserPlus className="w-4 h-4" />
          Add Employee
        </button>
      </div>

      {feedback && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}
      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#85839A]">Loading employees...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] font-semibold text-[#85839A]">
                  <th className="py-3 px-5">Employee</th>
                  <th className="py-3 px-3">Username</th>
                  <th className="py-3 px-3">Department</th>
                  <th className="py-3 px-3 text-right">Total</th>
                  <th className="py-3 px-3 text-right">Completed</th>
                  <th className="py-3 px-3 text-right">Pending</th>
                  <th className="py-3 px-3 text-right">Overdue</th>
                  <th className="py-3 px-3 text-right">Completion Rate</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                {employees.map((emp) => (
                  <tr key={emp.userId} className="hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/50">
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-2.5">
                        <UserAvatar name={emp.fullName} size="sm" />
                        <div>
                          <div className="font-semibold text-[#25243A] dark:text-[#F4F3FF]">
                            {emp.fullName}
                          </div>
                          <div className="text-[11px] text-[#85839A]">
                            {emp.role === 'MANAGER' ? 'Manager' : 'Team Member'}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-3 font-mono-num">@{emp.username}</td>
                    <td className="py-3.5 px-3">{emp.departmentName}</td>
                    <td className="py-3.5 px-3 text-right font-mono-num font-semibold">
                      {emp.totalTasks}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono-num text-emerald-600 font-semibold">
                      {emp.completedTasks}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono-num">{emp.pendingTasks}</td>
                    <td className="py-3.5 px-3 text-right font-mono-num text-red-600 font-semibold">
                      {emp.overdueTasks}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono-num font-semibold">
                      {emp.completionRate}%
                    </td>
                    <td className="py-3.5 px-3">
                      <span
                        className={`text-xs font-semibold ${
                          emp.isActive ? 'text-emerald-600' : 'text-[#85839A]'
                        }`}
                      >
                        {emp.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openProfile(emp)}
                          title="View Profile & Task History"
                          className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditEmployee(emp)}
                          title="Edit Details"
                          className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setResetTarget(emp)}
                          title="Reset Password"
                          className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setReassignTarget(emp);
                            const other = employees.find((e) => e.userId !== emp.userId && e.isActive);
                            setToUserId(other?.userId ?? '');
                          }}
                          title="Reassign Open Tasks"
                          className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                        </button>
                        {emp.userId !== user?.userId && (
                          <button
                            type="button"
                            onClick={() => handleToggleActive(emp)}
                            title={emp.isActive ? 'Deactivate' : 'Activate'}
                            className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                          >
                            {emp.isActive ? (
                              <UserX className="w-3.5 h-3.5 text-red-600" />
                            ) : (
                              <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                            )}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45">
          <form
            onSubmit={handleResetPassword}
            className="w-full max-w-sm bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold">Reset Password</h3>
              <button type="button" onClick={() => setResetTarget(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#85839A]">
              Set a new login password for <strong>{resetTarget.fullName}</strong>.
            </p>
            <input
              type="password"
              required
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New password (min 6 chars)"
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold"
              >
                Update Password
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reassign Tasks Modal */}
      {reassignTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45">
          <form
            onSubmit={handleReassign}
            className="w-full max-w-sm bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold">Reassign Open Tasks</h3>
              <button type="button" onClick={() => setReassignTarget(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#85839A]">
              Transfer all active pending/in-progress tasks and recurring rules from{' '}
              <strong>{reassignTarget.fullName}</strong> to:
            </p>
            <select
              required
              value={toUserId}
              onChange={(e) => setToUserId(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
            >
              <option value="">Select target employee...</option>
              {employees
                .filter((e) => e.userId !== reassignTarget.userId && e.isActive)
                .map((e) => (
                  <option key={e.userId} value={e.userId}>
                    {e.fullName}
                  </option>
                ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReassignTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold"
              >
                Reassign Tasks
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Employee Detail & Task History Drawer */}
      {profileData && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="w-full max-w-xl bg-white dark:bg-[#1C1A2E] h-full border-l border-[#EAE7F7] dark:border-[#2E2B48] p-6 overflow-y-auto space-y-5">
            <div className="flex items-center justify-between border-b border-[#EAE7F7] dark:border-[#2E2B48] pb-4">
              <div className="flex items-center gap-3">
                <UserAvatar name={profileData.employee.fullName} size="lg" />
                <div>
                  <h3 className="font-display text-lg font-bold">{profileData.employee.fullName}</h3>
                  <p className="text-xs text-[#85839A]">
                    @{profileData.employee.username} · {profileData.employee.departmentName}
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setProfileData(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="p-3 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
                <div className="font-mono-num text-xl font-bold">{profileData.employee.completionRate}%</div>
                <div className="text-[11px] text-[#85839A]">Completion Rate</div>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
                <div className="font-mono-num text-xl font-bold">{profileData.employee.onTimeRate}%</div>
                <div className="text-[11px] text-[#85839A]">On-Time Rate</div>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
                <div className="font-mono-num text-xl font-bold">{profileData.employee.avgCompletionHours}h</div>
                <div className="text-[11px] text-[#85839A]">Avg Turnaround</div>
              </div>
            </div>

            <div>
              <h4 className="font-display text-sm font-bold mb-3">
                Task History ({profileData.tasks.length})
              </h4>
              <div className="space-y-2.5">
                {profileData.tasks.length === 0 ? (
                  <p className="text-xs text-[#85839A] py-6 text-center">No tasks assigned yet.</p>
                ) : (
                  profileData.tasks.map((t) => (
                    <button
                      key={t.taskId}
                      type="button"
                      onClick={() => {
                        setProfileData(null);
                        onOpenTask(t.taskId);
                      }}
                      className="w-full text-left p-3.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] hover:border-[#6652ED] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{t.title}</div>
                        <div className="font-mono-num text-[11px] text-[#85839A]">
                          Due {t.dueDate} · {t.categoryName}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <PriorityBadge priority={t.priority} />
                        <StatusBadge status={t.status} isOverdue={t.isOverdue} />
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
