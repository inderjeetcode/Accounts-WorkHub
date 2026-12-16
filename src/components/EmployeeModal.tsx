import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { UserProfile, UserRole } from '../types/workhub';

interface EmployeeModalProps {
  open: boolean;
  editingEmployee?: UserProfile | null;
  onClose: () => void;
  onSaved: () => void;
}

export const EmployeeModal: React.FC<EmployeeModalProps> = ({
  open,
  editingEmployee,
  onClose,
  onSaved,
}) => {
  const { departments, refreshMeta } = useAuth();

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [role, setRole] = useState<UserRole>('TEAM_MEMBER');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingEmployee) {
      setFullName(editingEmployee.fullName);
      setUsername(editingEmployee.username);
      setPassword('');
      setDepartmentId(editingEmployee.departmentId);
      setRole(editingEmployee.role);
      setIsActive(editingEmployee.isActive);
    } else {
      setFullName('');
      setUsername('');
      setPassword('');
      setDepartmentId(departments[0]?.departmentId ?? '');
      setRole('TEAM_MEMBER');
      setIsActive(true);
    }
  }, [open, editingEmployee, departments]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      if (editingEmployee) {
        await api.updateEmployee(editingEmployee.userId, {
          fullName,
          username,
          departmentId,
          role,
          isActive,
        });
      } else {
        await api.createEmployee({
          fullName,
          username,
          password,
          departmentId,
          role,
          isActive,
        });
      }
      await refreshMeta();
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save employee account.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-[2px]">
      <div className="w-full max-w-md bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between">
          <div>
            <h3 className="font-display text-base font-bold">
              {editingEmployee ? 'Edit Team Member' : 'Add Employee Account'}
            </h3>
            <p className="text-xs text-[#85839A]">
              {editingEmployee
                ? 'Update profile, department, role, or account status.'
                : 'Provision credentials for an Accounts team member.'}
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

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1.5">Full Name *</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Priya Sharma"
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5">Username *</label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. priya.accounts"
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
            />
          </div>

          {!editingEmployee && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">Initial Password *</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold mb-1.5">Department</label>
              <select
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                {departments.map((d) => (
                  <option key={d.departmentId} value={d.departmentId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Role</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                <option value="TEAM_MEMBER">Team Member</option>
                <option value="MANAGER">Manager</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            Account Active (can sign in and receive tasks)
          </label>

          <div className="pt-3 border-t border-[#EAE7F7] dark:border-[#2E2B48] flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold"
            >
              {saving ? 'Saving...' : editingEmployee ? 'Save Changes' : 'Create Account'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
