import React, { useState } from 'react';
import { Eye, EyeOff, Lock, RefreshCw, ShieldCheck, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const LoginScreen: React.FC = () => {
  const {
    needsSetup,
    dbError,
    retryingConnection,
    sessionMessage,
    login,
    setupManager,
    retryBootstrap,
  } = useAuth();
  const [fullName, setFullName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('Accounts WorkHub');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (needsSetup) {
      if (password.length < 8) {
        setError('Manager password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setSubmitting(true);
      try {
        await setupManager({ fullName, username, password, workspaceName });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to initialize Manager account.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      await login(username, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid username or password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF9FF] dark:bg-[#11101C] flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-3xl shadow-[0_20px_60px_rgba(102,82,237,0.08)] overflow-hidden">
        {/* Left Brand Panel */}
        <div className="lg:col-span-5 bg-[#F7F5FF] dark:bg-[#161426] p-8 sm:p-10 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-[#EAE7F7] dark:border-[#2E2B48]">
          <div>
            <div className="flex items-center gap-3 mb-8">
              <div className="w-10 h-10 rounded-xl bg-[#6652ED] flex items-center justify-center text-white shadow-sm">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <path d="M8 9h8M8 13h5M8 17h3" strokeLinecap="round" />
                </svg>
              </div>
              <span className="font-display text-xl font-bold text-[#25243A] dark:text-[#F4F3FF] tracking-tight">
                Accounts WorkHub
              </span>
            </div>

            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#25243A] dark:text-[#F4F3FF] leading-tight mb-4">
              {needsSetup
                ? 'Initialize Your Accounts Department Portal'
                : 'Structured Task & Performance Control for Accounts Teams'}
            </h1>
            <p className="text-sm text-[#85839A] dark:text-[#A3A0BC] leading-relaxed">
              {needsSetup
                ? 'Create the primary Manager account to configure departments, assign team credentials, and launch recurring compliance workflows.'
                : 'Sign in with your assigned team credentials to track daily reconciliations, payment verifications, recurring deadlines, and MIS metrics.'}
            </p>
          </div>

          <div className="mt-10 pt-6 border-t border-[#EAE7F7] dark:border-[#2E2B48] space-y-3 text-xs text-[#85839A] dark:text-[#A3A0BC]">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-4 h-4 text-[#6652ED] shrink-0" />
              <span>Role-verified internal workspace (Asia/Kolkata IST)</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Lock className="w-4 h-4 text-[#6652ED] shrink-0" />
              <span>No public registration — accounts provisioned by Manager</span>
            </div>
          </div>
        </div>

        {/* Right Form Panel */}
        <div className="lg:col-span-7 p-8 sm:p-12 flex flex-col justify-center">
          <div className="max-w-md w-full mx-auto">
            <div className="mb-7">
              <h2 className="font-display text-xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
                {needsSetup ? 'First-Run Manager Setup' : 'Sign In to WorkHub'}
              </h2>
              <p className="text-sm text-[#85839A] dark:text-[#A3A0BC] mt-1">
                {needsSetup
                  ? 'This one-time setup locks automatically once your Manager account is created.'
                  : 'Enter the username and password assigned by your Accounts Manager.'}
              </p>
            </div>

            {sessionMessage && !dbError && (
              <div className="mb-5 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-sm text-amber-800 dark:text-amber-300">
                {sessionMessage}
              </div>
            )}

            {dbError && (
              <div className="mb-5 px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-sm text-red-700 dark:text-red-300 space-y-2">
                <div className="font-semibold">Database Connection Unavailable</div>
                <div className="text-xs leading-relaxed">{dbError}</div>
                {dbError.includes('DATABASE_URL') && (
                  <div className="text-[11px] leading-relaxed opacity-90">
                    Set <code className="font-mono font-semibold">DATABASE_URL</code> (and{' '}
                    <code className="font-mono font-semibold">DB_BACKEND=postgres</code>) in server environment variables (for example, Netlify site settings or local <code className="font-mono">.env</code>) and retry.
                  </div>
                )}
                <button
                  type="button"
                  disabled={retryingConnection}
                  onClick={() => retryBootstrap()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                  {retryingConnection ? 'Retrying connection...' : 'Retry Connection'}
                </button>
              </div>
            )}

            {error && (
              <div className="mb-5 px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-sm text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {needsSetup && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] mb-1.5">
                      Workspace / Company Name
                    </label>
                    <input
                      type="text"
                      required
                      value={workspaceName}
                      onChange={(e) => setWorkspaceName(e.target.value)}
                      placeholder="e.g. Maxpetz Accounts Team"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm text-[#25243A] dark:text-[#F4F3FF] focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30 focus:border-[#6652ED]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] mb-1.5">
                      Manager Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Enter your full name"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm text-[#25243A] dark:text-[#F4F3FF] focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30 focus:border-[#6652ED]"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] mb-1.5">
                  Username
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. accounts.manager"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm text-[#25243A] dark:text-[#F4F3FF] focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30 focus:border-[#6652ED]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={needsSetup ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={needsSetup ? 'Minimum 8 characters' : 'Enter your password'}
                    className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm text-[#25243A] dark:text-[#F4F3FF] focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30 focus:border-[#6652ED]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#85839A] hover:text-[#25243A] dark:hover:text-[#F4F3FF]"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {needsSetup && (
                <div>
                  <label className="block text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] mb-1.5">
                    Confirm Password
                  </label>
                  <input
                    type="password"
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm text-[#25243A] dark:text-[#F4F3FF] focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30 focus:border-[#6652ED]"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || Boolean(dbError)}
                className="w-full mt-2 py-2.5 px-4 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-60 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2 shadow-sm"
              >
                {needsSetup && <UserPlus className="w-4 h-4" />}
                {submitting
                  ? 'Please wait...'
                  : needsSetup
                    ? 'Create Manager Account & Enter Portal'
                    : 'Sign In'}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
