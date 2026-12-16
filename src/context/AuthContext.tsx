import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, setAuthToken } from '../lib/api';
import type {
  AppNotification,
  Category,
  Department,
  ThemePreference,
  UserProfile,
  WorkspaceSettings,
} from '../types/workhub';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  needsSetup: boolean;
  departments: Department[];
  categories: Category[];
  users: UserProfile[];
  settings: WorkspaceSettings | null;
  notifications: AppNotification[];
  unreadCount: number;
  theme: ThemePreference;
  toggleTheme: () => void;
  setTheme: (t: ThemePreference) => void;
  login: (username: string, password: string) => Promise<void>;
  setupManager: (payload: {
    fullName: string;
    username: string;
    password: string;
    workspaceName?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  refreshMeta: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [theme, setThemeState] = useState<ThemePreference>('light');

  const applyTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    if (next === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, []);

  const refreshMeta = useCallback(async () => {
    const meta = await api.getMeta();
    setDepartments(meta.departments);
    setCategories(meta.categories);
    setSettings(meta.settings);
    setUsers(meta.users);
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const data = await api.getNotifications();
      setNotifications(data.notifications);
      setUnreadCount(data.unreadCount);
    } catch {
      // ignore transient notification polling errors
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const boot = await api.getBootstrapStatus();
        if (!active) return;
        setNeedsSetup(boot.needsSetup);
        if (!boot.needsSetup) {
          const me = await api.me().catch(() => null);
          if (me?.user && active) {
            setUser(me.user);
            applyTheme(me.user.themePreference || 'light');
            await Promise.all([refreshMeta(), refreshNotifications()]);
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    init();
    return () => {
      active = false;
    };
  }, [applyTheme, refreshMeta, refreshNotifications]);

  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      refreshNotifications();
    }, 30_000);
    return () => clearInterval(timer);
  }, [user, refreshNotifications]);

  const login = async (username: string, password: string) => {
    const res = await api.login(username, password);
    setAuthToken(res.token);
    setUser(res.user);
    setNeedsSetup(false);
    applyTheme(res.user.themePreference || 'light');
    await Promise.all([refreshMeta(), refreshNotifications()]);
  };

  const setupManager = async (payload: {
    fullName: string;
    username: string;
    password: string;
    workspaceName?: string;
  }) => {
    const res = await api.setupManager(payload);
    setAuthToken(res.token);
    setUser(res.user);
    setNeedsSetup(false);
    applyTheme('light');
    await Promise.all([refreshMeta(), refreshNotifications()]);
  };

  const logout = async () => {
    await api.logout().catch(() => {});
    setAuthToken(null);
    setUser(null);
    setNotifications([]);
    setUnreadCount(0);
    applyTheme('light');
  };

  const setTheme = (t: ThemePreference) => {
    applyTheme(t);
    if (user) {
      api.updatePreferences({ themePreference: t }).catch(() => {});
    }
  };

  const toggleTheme = () => {
    setTheme(theme === 'light' ? 'dark' : 'light');
  };

  const markNotificationRead = async (id: string) => {
    await api.markNotificationRead(id);
    await refreshNotifications();
  };

  const markAllNotificationsRead = async () => {
    await api.markAllNotificationsRead();
    await refreshNotifications();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        needsSetup,
        departments,
        categories,
        users,
        settings,
        notifications,
        unreadCount,
        theme,
        toggleTheme,
        setTheme,
        login,
        setupManager,
        logout,
        refreshMeta,
        refreshNotifications,
        markNotificationRead,
        markAllNotificationsRead,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
