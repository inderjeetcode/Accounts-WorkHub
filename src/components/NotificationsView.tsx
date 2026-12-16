import React, { useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface NotificationsViewProps {
  onOpenTask: (taskId: string) => void;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({ onOpenTask }) => {
  const { notifications, unreadCount, markNotificationRead, markAllNotificationsRead } = useAuth();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const items =
    filter === 'unread' ? notifications.filter((n) => !n.isRead) : notifications;

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Notifications</h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            Alerts for task assignments, carry-forwards, priority changes, comments, and overdue deadlines.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex p-1 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                filter === 'all' ? 'bg-[#6652ED] text-white' : 'text-[#85839A]'
              }`}
            >
              All ({notifications.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('unread')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                filter === 'unread' ? 'bg-[#6652ED] text-white' : 'text-[#85839A]'
              }`}
            >
              Unread ({unreadCount})
            </button>
          </div>

          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => markAllNotificationsRead()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              Mark All Read
            </button>
          )}
        </div>
      </div>

      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
        {items.length === 0 ? (
          <div className="p-12 text-center">
            <Bell className="w-8 h-8 text-[#6652ED] mx-auto mb-2 opacity-60" />
            <p className="text-sm font-semibold">No notifications</p>
            <p className="text-xs text-[#85839A] mt-1">You are all caught up.</p>
          </div>
        ) : (
          items.map((n) => (
            <div
              key={n.notificationId}
              onClick={() => {
                if (!n.isRead) markNotificationRead(n.notificationId);
                if (n.taskId) onOpenTask(n.taskId);
              }}
              className={`p-4 flex items-start justify-between gap-4 cursor-pointer hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/50 transition-colors ${
                !n.isRead ? 'bg-[#F5F2FF]/60 dark:bg-[#26233D]/40' : ''
              }`}
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{n.title}</span>
                  {!n.isRead && (
                    <span className="text-[11px] font-semibold text-[#6652ED]">Unread</span>
                  )}
                </div>
                <p className="text-xs text-[#54526D] dark:text-[#B3B0CA] mt-1">{n.message}</p>
              </div>
              <span className="font-mono-num text-[11px] text-[#85839A] whitespace-nowrap shrink-0">
                {new Date(n.createdAt).toLocaleString()}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
