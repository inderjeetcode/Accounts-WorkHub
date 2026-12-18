import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, api, setAuthToken, setUnauthorizedHandler } from '../lib/api';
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
  retryingConnection: boolean;
  needsSetup: boolean;
  dbError: string | null;
  sessionMessage: string | null;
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
  retryBootstrap: () => Promise<void>;
  refreshMeta: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);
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
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setUser((prev) => {
        if (prev) {
          setSessionMessage('Your session expired. Please sign in again.');
        }
        return null;
      });
      setNotifications([]);
      setUnreadCount(0);
      applyTheme('light');
    });
    return () => {
      setUnauthorizedHandler(null);
    };
  }, [applyTheme]);

  const loadBootstrap = useCallback(
    async (isRetry = false) => {
      if (isRetry) {
        setRetryingConnection(true);
      } else {
        setLoading(true);
      }
      try {
        const boot = await api.getBootstrapStatus();
        setDbError(null);
        setNeedsSetup(boot.needsSetup);
        if (!boot.needsSetup) {
          let me: { user: UserProfile } | null = null;
          try {
            me = await api.me();
          } catch (err) {
            if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
              me = null;
            } else {
              throw err;
            }
          }
          if (me?.user) {
            setUser(me.user);
            applyTheme(me.user.themePreference || 'light');
            await Promise.all([refreshMeta(), refreshNotifications()]);
          }
        }
      } catch (err) {
        let message =
          err instanceof Error ? err.message : 'Unable to connect to the database service.';
        if (err instanceof ApiError && (err.status === 0 || err.status === 502 || err.status === 504)) {
          try {
            const health = await api.getHealth();
            if (health?.error) message = health.error;
          } catch (healthErr) {
            if (healthErr instanceof ApiError && healthErr.message) {
              message = healthErr.message;
            }
          }
        }
        setDbError(message);
        setNeedsSetup(false);
      } finally {
        if (isRetry) {
          setRetryingConnection(false);
        } else {
          setLoading(false);
        }
      }
    },
    [applyTheme, refreshMeta, refreshNotifications]
  );

  const retryBootstrap = useCallback(() => loadBootstrap(true), [loadBootstrap]);

  useEffect(() => {
    loadBootstrap(false);
  }, [loadBootstrap]);

  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      refreshNotifications();
    }, 180_000);
    return () => clearInterval(timer);
  }, [user, refreshNotifications]);

  const login = async (username: string, password: string) => {
    const res = await api.login(username, password);
    setAuthToken(res.token);
    setNeedsSetup(false);
    setDbError(null);
    setSessionMessage(null);
    await Promise.all([refreshMeta(), refreshNotifications()]);
    setUser(res.user);
    applyTheme(res.user.themePreference || 'light');
  };

  const setupManager = async (payload: {
    fullName: string;
    username: string;
    password: string;
    workspaceName?: string;
  }) => {
    const res = await api.setupManager(payload);
    setAuthToken(res.token);
    setNeedsSetup(false);
    setDbError(null);
    setSessionMessage(null);
    await Promise.all([refreshMeta(), refreshNotifications()]);
    setUser(res.user);
    applyTheme('light');
  };

  const logout = async () => {
    await api.logout().catch(() => {});
    setAuthToken(null);
    setUser(null);
    setSessionMessage(null);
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
        retryingConnection,
        needsSetup,
        dbError,
        sessionMessage,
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
        retryBootstrap,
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
