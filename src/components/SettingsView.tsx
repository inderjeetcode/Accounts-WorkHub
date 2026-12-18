import React, { useState } from 'react';
import { Download, Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';

export const SettingsView: React.FC = () => {
  const { user, settings, departments, categories, theme, setTheme, refreshMeta } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [workspaceName, setWorkspaceName] = useState(settings?.workspaceName || 'Accounts WorkHub');
  const [timezone, setTimezone] = useState(settings?.timezone || 'Asia/Kolkata');
  const [autoRolloverEnabled, setAutoRolloverEnabled] = useState(
    settings?.autoRolloverEnabled ?? true
  );

  const [newDeptName, setNewDeptName] = useState('');
  const [newCatName, setNewCatName] = useState('');
  const [newCatColor, setNewCatColor] = useState('#6652ED');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    user?.notificationsEnabled ?? true
  );

  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSaveWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await api.updateSettings({
        workspaceName,
        timezone,
        defaultTheme: theme,
        autoRolloverEnabled,
      });
      await refreshMeta();
      setFeedback('Workspace settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  const handleAddDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeptName.trim()) return;
    setError(null);
    try {
      await api.createDepartment(newDeptName.trim());
      setNewDeptName('');
      await refreshMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create department.');
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setError(null);
    try {
      await api.createCategory(newCatName.trim(), newCatColor);
      setNewCatName('');
      await refreshMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create category.');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setFeedback('Your password has been updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change password.');
    }
  };

  const handleDownloadBackup = async () => {
    setError(null);
    setFeedback(null);
    try {
      await api.downloadBackupJson();
      setFeedback('Workspace JSON backup downloaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export workspace backup.');
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="font-display text-2xl font-bold">Settings</h1>
        <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
          Manage your profile, theme, password, and Accounts WorkHub configuration.
        </p>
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

      {/* Personal Preferences & Password */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4">
          <h2 className="font-display text-base font-bold">Profile & Appearance</h2>
          <div className="text-xs space-y-1.5 text-[#54526D] dark:text-[#B3B0CA]">
            <div>
              <strong>Full Name:</strong> {user?.fullName}
            </div>
            <div>
              <strong>Username:</strong> @{user?.username}
            </div>
            <div>
              <strong>Role:</strong> {isManager ? 'Manager' : 'Team Member'}
            </div>
          </div>

          <div className="pt-2">
            <label className="block text-xs font-semibold mb-2">Theme Preference</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`py-2 rounded-xl border text-xs font-semibold ${
                  theme === 'light'
                    ? 'bg-[#6652ED] text-white border-[#6652ED]'
                    : 'bg-[#FAF9FF] dark:bg-[#11101C] border-[#EAE7F7] dark:border-[#2E2B48]'
                }`}
              >
                Light Mode (Default)
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`py-2 rounded-xl border text-xs font-semibold ${
                  theme === 'dark'
                    ? 'bg-[#6652ED] text-white border-[#6652ED]'
                    : 'bg-[#FAF9FF] dark:bg-[#11101C] border-[#EAE7F7] dark:border-[#2E2B48]'
                }`}
              >
                Dark Mode
              </button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold pt-2 cursor-pointer">
            <input
              type="checkbox"
              checked={notificationsEnabled}
              onChange={async (e) => {
                const nextVal = e.target.checked;
                setNotificationsEnabled(nextVal);
                try {
                  await api.updatePreferences({ notificationsEnabled: nextVal });
                } catch (err) {
                  setNotificationsEnabled(!nextVal);
                  setError(err instanceof Error ? err.message : 'Failed to update notification preference.');
                }
              }}
            />
            Enable in-app task & reminder notifications
          </label>
        </div>

        <form
          onSubmit={handleChangePassword}
          className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4"
        >
          <h2 className="font-display text-base font-bold">Change Password</h2>
          <div>
            <label className="block text-xs font-semibold mb-1.5">Current Password</label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1.5">New Password (min 8 chars)</label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold"
          >
            Update Password
          </button>
        </form>
      </div>

      {/* Manager-Only Workspace Settings */}
      {isManager && (
        <>
          <form
            onSubmit={handleSaveWorkspace}
            className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4"
          >
            <h2 className="font-display text-base font-bold">Workspace & Recurrence Settings</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold mb-1.5">Company / Workspace Name</label>
                <input
                  type="text"
                  value={workspaceName}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1.5">Recurrence Timezone</label>
                <select
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm"
                >
                  <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                  <option value="UTC">UTC</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={autoRolloverEnabled}
                onChange={(e) => setAutoRolloverEnabled(e.target.checked)}
              />
              Enable automatic shift-based midnight carry-forward rollover
            </label>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold"
            >
              Save Workspace Preferences
            </button>
          </form>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Departments */}
            <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4">
              <h2 className="font-display text-base font-bold">Departments</h2>
              <form onSubmit={handleAddDepartment} className="flex gap-2">
                <input
                  type="text"
                  value={newDeptName}
                  onChange={(e) => setNewDeptName(e.target.value)}
                  placeholder="New department name..."
                  className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </form>
              <div className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48] text-xs">
                {departments.map((d) => (
                  <div key={d.departmentId} className="py-2.5 flex items-center justify-between">
                    <span className={d.isActive ? 'font-medium' : 'line-through text-[#85839A]'}>
                      {d.name}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateDepartment(d.departmentId, { isActive: !d.isActive });
                        await refreshMeta();
                      }}
                      className="text-[11px] font-semibold text-[#6652ED] hover:underline"
                    >
                      {d.isActive ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Categories */}
            <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-4">
              <h2 className="font-display text-base font-bold">Task Categories</h2>
              <form onSubmit={handleAddCategory} className="flex gap-2">
                <input
                  type="color"
                  value={newCatColor}
                  onChange={(e) => setNewCatColor(e.target.value)}
                  className="w-9 h-9 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] cursor-pointer"
                />
                <input
                  type="text"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="New category name..."
                  className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </form>
              <div className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48] text-xs max-h-64 overflow-y-auto">
                {categories.map((c) => (
                  <div key={c.categoryId} className="py-2.5 flex items-center justify-between">
                    <span className="flex items-center gap-2">
                      <span
                        className="w-3 h-3 rounded-sm inline-block"
                        style={{ backgroundColor: c.color }}
                      />
                      <span className={c.isActive ? 'font-medium' : 'line-through text-[#85839A]'}>
                        {c.name}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateCategory(c.categoryId, { isActive: !c.isActive });
                        await refreshMeta();
                      }}
                      className="text-[11px] font-semibold text-[#6652ED] hover:underline"
                    >
                      {c.isActive ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-bold">Workspace Database Backup (JSON)</h2>
              <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-1">
                Download a complete snapshot of departments, categories, team profiles, tasks, recurring rules, comments, notifications, and activity logs. Password hashes are excluded for security.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownloadBackup}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shrink-0 transition-colors"
            >
              <Download className="w-4 h-4" />
              Export JSON Backup
            </button>
          </div>
        </>
      )}
    </div>
  );
};
