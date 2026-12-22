import React, { useState } from 'react';
import {
  Award,
  BarChart3,
  Bell,
  CalendarClock,
  CalendarDays,
  CheckCheck,
  CheckSquare,
  ChevronDown,
  ClipboardCheck,
  FileSpreadsheet,
  HelpCircle,
  History,
  Kanban,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Plus,
  Repeat,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { UserAvatar } from './BadgeHelpers';

export type NavPageId =
  | 'dashboard'
  | 'my_tasks'
  | 'team_tasks'
  | 'calendar'
  | 'kanban'
  | 'recurring'
  | 'deadline_extensions'
  | 'responsibilities'
  | 'responsibility_reviews'
  | 'responsibility_approvals'
  | 'responsibility_compliance'
  | 'responsibility_history'
  | 'employees'
  | 'mis'
  | 'reports'
  | 'notifications'
  | 'settings'
  | 'help';

interface LayoutProps {
  activePage: NavPageId;
  onNavigate: (page: NavPageId) => void;
  globalSearch: string;
  onGlobalSearchChange: (val: string) => void;
  onOpenAddTask: () => void;
  onOpenAddMember: () => void;
  onOpenTaskFromNotif: (taskId: string) => void;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({
  activePage,
  onNavigate,
  globalSearch,
  onGlobalSearchChange,
  onOpenAddTask,
  onOpenAddMember,
  onOpenTaskFromNotif,
  children,
}) => {
  const {
    user,
    settings,
    notifications,
    unreadCount,
    theme,
    toggleTheme,
    logout,
    markNotificationRead,
    markAllNotificationsRead,
  } = useAuth();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const isManager = user?.role === 'MANAGER';

  const navItems: Array<{ id: NavPageId; label: string; icon: React.ReactNode; badge?: number }> = isManager
    ? [
        { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
        { id: 'my_tasks', label: 'My Tasks', icon: <CheckSquare className="w-4 h-4" /> },
        { id: 'team_tasks', label: 'Team Tasks', icon: <Users className="w-4 h-4" /> },
        { id: 'calendar', label: 'Calendar', icon: <CalendarDays className="w-4 h-4" /> },
        { id: 'kanban', label: 'Kanban Board', icon: <Kanban className="w-4 h-4" /> },
        { id: 'recurring', label: 'Recurring Tasks', icon: <Repeat className="w-4 h-4" /> },
        { id: 'deadline_extensions', label: 'Extension Requests', icon: <CalendarClock className="w-4 h-4" /> },
        { id: 'responsibilities', label: 'Responsibilities', icon: <ShieldCheck className="w-4 h-4" /> },
        { id: 'responsibility_reviews', label: 'Review Queue', icon: <ClipboardCheck className="w-4 h-4" /> },
        { id: 'responsibility_approvals', label: 'Approval Queue', icon: <CheckCheck className="w-4 h-4" /> },
        { id: 'responsibility_compliance', label: 'Compliance', icon: <Award className="w-4 h-4" /> },
        { id: 'responsibility_history', label: 'Audit History', icon: <History className="w-4 h-4" /> },
        { id: 'employees', label: 'Employees', icon: <Users className="w-4 h-4" /> },
        { id: 'mis', label: 'Performance MIS', icon: <BarChart3 className="w-4 h-4" /> },
        { id: 'reports', label: 'Reports', icon: <FileSpreadsheet className="w-4 h-4" /> },
        {
          id: 'notifications',
          label: 'Notifications',
          icon: <Bell className="w-4 h-4" />,
          badge: unreadCount > 0 ? unreadCount : undefined,
        },
        { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
        { id: 'help', label: 'Help Center', icon: <HelpCircle className="w-4 h-4" /> },
      ]
    : [
        { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
        { id: 'my_tasks', label: 'My Tasks', icon: <CheckSquare className="w-4 h-4" /> },
        { id: 'calendar', label: 'Calendar', icon: <CalendarDays className="w-4 h-4" /> },
        { id: 'kanban', label: 'Kanban Board', icon: <Kanban className="w-4 h-4" /> },
        { id: 'recurring', label: 'Recurring Tasks', icon: <Repeat className="w-4 h-4" /> },
        { id: 'responsibilities', label: 'My Responsibilities', icon: <ShieldCheck className="w-4 h-4" /> },
        { id: 'responsibility_compliance', label: 'My Compliance', icon: <Award className="w-4 h-4" /> },
        { id: 'responsibility_history', label: 'Audit History', icon: <History className="w-4 h-4" /> },
        { id: 'mis', label: 'My Performance', icon: <BarChart3 className="w-4 h-4" /> },
        {
          id: 'notifications',
          label: 'Notifications',
          icon: <Bell className="w-4 h-4" />,
          badge: unreadCount > 0 ? unreadCount : undefined,
        },
        { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
        { id: 'help', label: 'Help Center', icon: <HelpCircle className="w-4 h-4" /> },
      ];

  const handleSelectNav = (id: NavPageId) => {
    onNavigate(id);
    setMobileOpen(false);
  };

  const SidebarContent = (
    <div className="flex flex-col h-full bg-[#F7F5FF] dark:bg-[#161426] border-r border-[#EAE7F7] dark:border-[#2E2B48] w-64 select-none">
      {/* Workspace Brand */}
      <div className="h-16 px-5 flex items-center justify-between border-b border-[#EAE7F7] dark:border-[#2E2B48] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[#6652ED] flex items-center justify-center text-white shadow-sm shrink-0">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M8 9h8M8 13h5M8 17h3" strokeLinecap="round" />
            </svg>
          </div>
          <span className="font-display font-bold text-base text-[#25243A] dark:text-[#F4F3FF] truncate">
            {settings?.workspaceName || 'Accounts WorkHub'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-[#85839A] hover:text-[#25243A] dark:hover:text-[#F4F3FF]"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {navItems.map((item) => {
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectNav(item.id)}
              className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#6652ED] text-white shadow-[0_4px_12px_rgba(102,82,237,0.22)]'
                  : 'text-[#54526D] dark:text-[#B3B0CA] hover:bg-[#EDE9FE] dark:hover:bg-[#23203B] hover:text-[#25243A] dark:hover:text-[#F4F3FF]'
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined && (
                <span
                  className={`font-mono-num text-[11px] font-semibold px-1.5 py-0.5 rounded-md ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-[#6652ED]/12 text-[#6652ED] dark:bg-[#6652ED]/25 dark:text-[#B3A7FF]'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Logout footer */}
      <div className="p-3 border-t border-[#EAE7F7] dark:border-[#2E2B48] shrink-0">
        <button
          type="button"
          onClick={() => logout()}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
        >
          <LogOut className="w-4 h-4" />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#FAF9FF] dark:bg-[#11101C] text-[#25243A] dark:text-[#F4F3FF]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block shrink-0 sticky top-0 h-screen">{SidebarContent}</aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-10 h-full">{SidebarContent}</div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Navigation Bar */}
        <header className="h-16 sticky top-0 z-30 bg-white/90 dark:bg-[#1C1A2E]/90 backdrop-blur-md border-b border-[#EAE7F7] dark:border-[#2E2B48] px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-1 min-w-0 max-w-md">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-[#25243A] dark:text-[#F4F3FF] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>

            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#85839A] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={globalSearch}
                onChange={(e) => onGlobalSearchChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && globalSearch.trim()) {
                    onNavigate(isManager ? 'team_tasks' : 'my_tasks');
                  }
                }}
                placeholder="Search tasks, IDs, categories..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-sm text-[#25243A] dark:text-[#F4F3FF] placeholder:text-[#85839A] focus:outline-none focus:ring-2 focus:ring-[#6652ED]/25 focus:border-[#6652ED]"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {isManager && (
              <button
                type="button"
                onClick={onOpenAddMember}
                className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] bg-white dark:bg-[#26233D] hover:bg-[#F5F2FF] dark:hover:bg-[#2E2B48] text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] transition-colors whitespace-nowrap shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5 text-[#6652ED]" />
                Add Member
              </button>
            )}

            <button
              type="button"
              onClick={onOpenAddTask}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden xs:inline">Add Task</span>
              <span className="xs:hidden">Task</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle Light/Dark Theme"
              className="p-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-[#54526D] dark:text-[#B3B0CA] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] transition-colors shrink-0"
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>

            {/* Notifications Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setProfileOpen(false);
                }}
                aria-label="Notifications"
                className="relative p-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-[#54526D] dark:text-[#B3B0CA] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] transition-colors shrink-0"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white font-mono-num text-[10px] font-bold flex items-center justify-center">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl shadow-xl z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between">
                    <span className="text-sm font-semibold">Notifications</span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => markAllNotificationsRead()}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#6652ED] hover:underline"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        Mark all read
                      </button>
                    )}
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-[#85839A]">No notifications yet.</div>
                    ) : (
                      notifications.slice(0, 8).map((n) => (
                        <button
                          key={n.notificationId}
                          type="button"
                          onClick={() => {
                            markNotificationRead(n.notificationId);
                            setNotifOpen(false);
                            if (n.taskId) onOpenTaskFromNotif(n.taskId);
                          }}
                          className={`w-full text-left px-4 py-3 hover:bg-[#FAF9FF] dark:hover:bg-[#26233D] transition-colors ${
                            !n.isRead ? 'bg-[#F5F2FF]/60 dark:bg-[#26233D]/60' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] truncate">
                              {n.title}
                            </span>
                            {!n.isRead && (
                              <span className="text-[10px] font-semibold text-[#6652ED] shrink-0">New</span>
                            )}
                          </div>
                          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5 line-clamp-2">
                            {n.message}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                  <div className="px-4 py-2.5 border-t border-[#EAE7F7] dark:border-[#2E2B48] text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setNotifOpen(false);
                        onNavigate('notifications');
                      }}
                      className="text-xs font-semibold text-[#6652ED] hover:underline"
                    >
                      View all notifications
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Profile Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((o) => !o);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2.5 pl-1.5 pr-2 py-1 rounded-xl hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] transition-colors"
              >
                <UserAvatar name={user?.fullName || 'User'} size="sm" />
                <div className="hidden md:block text-left leading-tight">
                  <div className="text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] max-w-[120px] truncate">
                    {user?.fullName}
                  </div>
                  <div className="text-[11px] text-[#85839A] dark:text-[#A3A0BC]">
                    {isManager ? 'Manager' : 'Team Member'}
                  </div>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-[#85839A] hidden md:block" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-56 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl shadow-xl z-50 py-1.5">
                  <div className="px-4 py-2.5 border-b border-[#EAE7F7] dark:border-[#2E2B48]">
                    <div className="text-xs font-semibold truncate">{user?.fullName}</div>
                    <div className="text-[11px] text-[#85839A] truncate">@{user?.username}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onNavigate('settings');
                    }}
                    className="w-full text-left px-4 py-2 text-xs font-medium hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] flex items-center gap-2"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    Settings & Password
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      logout();
                    }}
                    className="w-full text-left px-4 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 flex items-center gap-2"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-7 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
};
