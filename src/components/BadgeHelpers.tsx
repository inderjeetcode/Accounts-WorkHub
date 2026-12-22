import React from 'react';
import {
  AlertCircle,
  AlertOctagon,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Lock,
  Minus,
  Repeat,
} from 'lucide-react';
import type { TaskPriority, TaskStatus } from '../types/workhub';

export const PriorityBadge: React.FC<{ priority: TaskPriority }> = ({ priority }) => {
  const styles: Record<TaskPriority, { cls: string; label: string; icon: React.ReactNode }> = {
    URGENT: {
      cls: 'bg-red-50 text-red-700 border-red-200/80 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800/50',
      label: 'Urgent',
      icon: <AlertOctagon className="w-3.5 h-3.5 shrink-0" />,
    },
    HIGH: {
      cls: 'bg-orange-50 text-orange-700 border-orange-200/80 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800/50',
      label: 'High',
      icon: <ArrowUp className="w-3.5 h-3.5 shrink-0" />,
    },
    MEDIUM: {
      cls: 'bg-blue-50 text-blue-700 border-blue-200/80 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800/50',
      label: 'Medium',
      icon: <Minus className="w-3.5 h-3.5 shrink-0" />,
    },
    LOW: {
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50',
      label: 'Low',
      icon: <ArrowDown className="w-3.5 h-3.5 shrink-0" />,
    },
  };
  const cfg = styles[priority];
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium whitespace-nowrap shrink-0 ${cfg.cls}`}
    >
      {cfg.icon}
      {cfg.label}
    </span>
  );
};

export const StatusBadge: React.FC<{ status: TaskStatus; isOverdue?: boolean }> = ({
  status,
  isOverdue,
}) => {
  if (isOverdue && status !== 'COMPLETED') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium whitespace-nowrap shrink-0 bg-red-50 text-red-700 border-red-200/80 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800/50">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        Overdue · {status === 'IN_PROGRESS' ? 'In Progress' : 'To Do'}
      </span>
    );
  }
  const map: Record<TaskStatus, { cls: string; label: string; icon: React.ReactNode }> = {
    TO_DO: {
      cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/70 dark:text-slate-300 dark:border-slate-700',
      label: 'To Do',
      icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
    },
    IN_PROGRESS: {
      cls: 'bg-[#F5F2FF] text-[#6652ED] border-[#6652ED]/20 dark:bg-[#26233D] dark:text-[#A89BFF] dark:border-[#6652ED]/30',
      label: 'In Progress',
      icon: <Clock className="w-3.5 h-3.5 shrink-0" />,
    },
    COMPLETED: {
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50',
      label: 'Completed',
      icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
    },
  };
  const cfg = map[status];
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium whitespace-nowrap shrink-0 ${cfg.cls}`}
    >
      {cfg.icon}
      {cfg.label}
    </span>
  );
};

export const UserAvatar: React.FC<{ name: string; size?: 'sm' | 'md' | 'lg' }> = ({
  name,
  size = 'md',
}) => {
  const parts = name.trim().split(/\s+/);
  const initials =
    parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
      : name.slice(0, 2).toUpperCase();
  const sz =
    size === 'sm'
      ? 'w-7 h-7 text-xs'
      : size === 'lg'
        ? 'w-11 h-11 text-sm'
        : 'w-9 h-9 text-xs';

  return (
    <div
      className={`${sz} rounded-full bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] dark:text-[#B3A7FF] border border-[#6652ED]/20 font-semibold flex items-center justify-center shrink-0 select-none`}
      title={name}
    >
      {initials || 'AW'}
    </div>
  );
};

export const TaskIndicators: React.FC<{
  isLocked: boolean;
  isRecurring: boolean;
  carriedForwardCount: number;
  originalDueDate?: string;
}> = ({ isLocked, isRecurring, carriedForwardCount, originalDueDate }) => {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-[#85839A] dark:text-[#A3A0BC]">
      {isRecurring && (
        <span
          className="inline-flex items-center gap-0.5 text-[#6652ED] dark:text-[#A89BFF]"
          title="Recurring Task"
        >
          <Repeat className="w-3.5 h-3.5" />
        </span>
      )}
      {isLocked && (
        <span
          className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400"
          title="Locked by Manager"
        >
          <Lock className="w-3.5 h-3.5" />
        </span>
      )}
      {carriedForwardCount > 0 && (
        <span
          className="font-mono-num text-[11px] text-amber-700 dark:text-amber-300"
          title={`Carried forward ${carriedForwardCount} day(s) from ${originalDueDate ?? ''}`}
        >
          CF+{carriedForwardCount}d
        </span>
      )}
    </span>
  );
};

export function formatDurationCompact(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const abs = Math.abs(ms);
  const mins = Math.floor(abs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

export const DeadlineStatusBadge: React.FC<{
  status?:
    | 'NOT_STARTED'
    | 'IN_PROGRESS'
    | 'DUE_TODAY'
    | 'DUE_SOON'
    | 'OVERDUE'
    | 'COMPLETED_ON_TIME'
    | 'COMPLETED_LATE';
}> = ({ status }) => {
  if (!status) return null;
  const cfgMap: Record<NonNullable<typeof status>, { cls: string; label: string }> = {
    NOT_STARTED: {
      cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/70 dark:text-slate-300 dark:border-slate-700',
      label: 'Not Started',
    },
    IN_PROGRESS: {
      cls: 'bg-[#F5F2FF] text-[#6652ED] border-[#6652ED]/20 dark:bg-[#26233D] dark:text-[#A89BFF] dark:border-[#6652ED]/30',
      label: 'In Progress',
    },
    DUE_TODAY: {
      cls: 'bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/50',
      label: 'Due Today',
    },
    DUE_SOON: {
      cls: 'bg-sky-50 text-sky-700 border-sky-200/80 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/50',
      label: 'Due Soon',
    },
    OVERDUE: {
      cls: 'bg-red-50 text-red-700 border-red-200/80 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800/50',
      label: 'Overdue',
    },
    COMPLETED_ON_TIME: {
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50',
      label: 'On Time',
    },
    COMPLETED_LATE: {
      cls: 'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/50',
      label: 'Completed Late',
    },
  };
  const cfg = cfgMap[status];
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium whitespace-nowrap shrink-0 ${cfg.cls}`}
    >
      {cfg.label}
    </span>
  );
};

