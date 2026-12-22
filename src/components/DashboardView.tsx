import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ListTodo,
  Plus,
  UserPlus,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type {
  ActivityLog,
  DashboardKPIs,
  HeatmapDay,
  PerformanceChartPoint,
  TaskView,
} from '../types/workhub';
import { PriorityBadge, StatusBadge, TaskIndicators, UserAvatar } from './BadgeHelpers';
import type { NavPageId } from './Layout';

interface DashboardViewProps {
  refreshSignal: number;
  onNavigate: (page: NavPageId) => void;
  onOpenAddTask: () => void;
  onOpenAddMember: () => void;
  onOpenTask: (taskId: string) => void;
}

const DATE_PRESETS = [
  { id: '', label: 'All Time' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'this_week', label: 'This Week' },
  { id: 'last_week', label: 'Last Week' },
  { id: 'this_month', label: 'This Month' },
  { id: 'last_month', label: 'Last Month' },
  { id: 'custom', label: 'Custom Range' },
];

export const DashboardView: React.FC<DashboardViewProps> = ({
  refreshSignal,
  onNavigate,
  onOpenAddTask,
  onOpenAddMember,
  onOpenTask,
}) => {
  const { user, theme } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [dateRange, setDateRange] = useState('');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [granularity, setGranularity] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [heatmapMonth, setHeatmapMonth] = useState(() =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date())
  );

  const [kpis, setKpis] = useState<DashboardKPIs | null>(null);
  const [chart, setChart] = useState<PerformanceChartPoint[]>([]);
  const [heatmap, setHeatmap] = useState<HeatmapDay[]>([]);
  const [recentTasks, setRecentTasks] = useState<TaskView[]>([]);
  const [recentActivity, setRecentActivity] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [dayTasks, setDayTasks] = useState<TaskView[]>([]);
  const [dayLoading, setDayLoading] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getDashboard({
        dateRange: dateRange || undefined,
        startDate: dateRange === 'custom' ? customStart : undefined,
        endDate: dateRange === 'custom' ? customEnd : undefined,
        granularity,
        heatmapMonth,
      });
      setKpis(data.kpis);
      setChart(data.chart);
      setHeatmap(data.heatmap);
      setRecentTasks(data.recentTasks);
      setRecentActivity(data.recentActivity);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard metrics.');
    } finally {
      setLoading(false);
    }
  }, [dateRange, customStart, customEnd, granularity, heatmapMonth]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard, refreshSignal]);

  const shiftHeatmapMonth = (delta: number) => {
    const [y, m] = heatmapMonth.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
    setHeatmapMonth(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`);
  };

  const openHeatmapDay = async (dateStr: string) => {
    setSelectedDay(dateStr);
    setDayLoading(true);
    try {
      const res = await api.getTasks({
        dateRange: 'custom',
        startDate: dateStr,
        endDate: dateStr,
      });
      setDayTasks(res.tasks);
    } finally {
      setDayLoading(false);
    }
  };

  const heatmapColor = (intensity: 0 | 1 | 2 | 3 | 4) => {
    const map: Record<number, string> = {
      0: 'bg-[#F5F2FF] dark:bg-[#23203B] text-[#85839A]',
      1: 'bg-[#DDD6FE] dark:bg-[#3A317A] text-[#5142B9] dark:text-[#DDD6FE]',
      2: 'bg-[#B3A7FF] dark:bg-[#4F40B5] text-[#25243A] dark:text-white',
      3: 'bg-[#8675F4] dark:bg-[#6652ED] text-white',
      4: 'bg-[#5142B9] dark:bg-[#7D6BF5] text-white',
    };
    return map[intensity];
  };

  const firstDayOffset = heatmap.length > 0 ? new Date(`${heatmap[0].date}T00:00:00Z`).getUTCDay() : 0;

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold text-[#25243A] dark:text-[#F4F3FF] tracking-tight">
            Welcome Back, {user?.fullName}
          </h1>
          <p className="text-sm text-[#85839A] dark:text-[#A3A0BC] mt-1">
            {isManager
              ? "Manage your team's work. Focus on what matters."
              : 'Stay on top of your daily reconciliations, deadlines, and recurring deliverables.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value)}
            aria-label="Date range filter"
            className="px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold text-[#25243A] dark:text-[#F4F3FF] focus:outline-none focus:ring-2 focus:ring-[#6652ED]/25"
          >
            {DATE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>

          {dateRange === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
              />
              <span className="text-xs text-[#85839A]">to</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
              />
            </div>
          )}

          {isManager && (
            <button
              type="button"
              onClick={() => api.downloadReport({ reportType: 'daily', format: 'xlsx', dateRange })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#6652ED]" />
              Export
            </button>
          )}

          {isManager && (
            <button
              type="button"
              onClick={onOpenAddMember}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5 text-[#6652ED]" />
              Add Member
            </button>
          )}

          <button
            type="button"
            onClick={onOpenAddTask}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold transition-colors shadow-sm whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Task
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadDashboard()}
            className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* 4 Primary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 shadow-[0_2px_10px_rgba(102,82,237,0.03)]">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-semibold text-[#85839A] dark:text-[#A3A0BC]">
              {isManager ? 'Total Tasks' : 'My Total Tasks'}
            </span>
            <div className="w-9 h-9 rounded-xl bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] flex items-center justify-center">
              <ListTodo className="w-4 h-4" />
            </div>
          </div>
          <div className="font-mono-num text-3xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
            {loading ? '—' : kpis?.totalTasks ?? 0}
          </div>
          <div className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-2">
            {kpis?.completionRate ?? 0}% overall completion rate
          </div>
        </div>

        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 shadow-[0_2px_10px_rgba(102,82,237,0.03)]">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-semibold text-[#85839A] dark:text-[#A3A0BC]">
              Completed Tasks
            </span>
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="font-mono-num text-3xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
            {loading ? '—' : kpis?.completedTasks ?? 0}
          </div>
          <div className="text-xs text-emerald-600 dark:text-emerald-400 mt-2">
            {kpis?.todaysCompleted ?? 0} completed today · {kpis?.onTimeRate ?? 0}% on time
          </div>
        </div>

        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 shadow-[0_2px_10px_rgba(102,82,237,0.03)]">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-semibold text-[#85839A] dark:text-[#A3A0BC]">
              Overdue Tasks
            </span>
            <div className="w-9 h-9 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center">
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <div className="font-mono-num text-3xl font-bold text-red-600 dark:text-red-400">
            {loading ? '—' : kpis?.overdueTasks ?? 0}
          </div>
          <div className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-2">
            {kpis?.carriedForwardTasks ?? 0} active carried forward
          </div>
        </div>

        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 shadow-[0_2px_10px_rgba(102,82,237,0.03)]">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-semibold text-[#85839A] dark:text-[#A3A0BC]">
              Upcoming Tasks
            </span>
            <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <Calendar className="w-4 h-4" />
            </div>
          </div>
          <div className="font-mono-num text-3xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
            {loading ? '—' : kpis?.upcomingTasks ?? 0}
          </div>
          <div className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-2">
            {kpis?.todaysTasks ?? 0} scheduled for today
          </div>
        </div>
      </div>

      {/* Secondary Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          { label: 'Not Started', value: kpis?.notStartedTasks ?? 0 },
          { label: 'Due Today', value: kpis?.dueTodayTasks ?? 0 },
          { label: 'Due Soon', value: kpis?.dueSoonTasks ?? 0 },
          { label: 'On Time', value: kpis?.completedOnTimeTasks ?? 0 },
          { label: 'Completed Late', value: kpis?.completedLateTasks ?? 0 },
          isManager
            ? { label: 'Ext. Requests', value: kpis?.pendingExtensionRequests ?? 0, nav: 'deadline_extensions' as const }
            : { label: 'Carried Forward', value: kpis?.carriedForwardTasks ?? 0 },
        ].map((stat) => (
          <button
            key={stat.label}
            type="button"
            onClick={() => {
              if ('nav' in stat && stat.nav) onNavigate(stat.nav);
            }}
            className={`bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-xl px-4 py-3 flex items-center justify-between text-left ${
              'nav' in stat && stat.nav ? 'hover:border-[#6652ED]/50 cursor-pointer' : 'cursor-default'
            }`}
          >
            <span className="text-xs text-[#85839A] dark:text-[#A3A0BC] truncate">{stat.label}</span>
            <span className="font-mono-num text-sm font-bold text-[#25243A] dark:text-[#F4F3FF]">
              {stat.value}
            </span>
          </button>
        ))}
      </div>

      {/* Analytics Split: Task Performance Chart + Productivity Heatmap */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Bar Chart */}
        <div className="xl:col-span-7 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="font-display text-base font-bold">Task Performance</h2>
              <p className="text-xs text-[#85839A] dark:text-[#A3A0BC]">
                Assigned, completed, and pending workload distribution
              </p>
            </div>
            <div className="inline-flex p-1 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
              {(['daily', 'weekly', 'monthly'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGranularity(g)}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                    granularity === g
                      ? 'bg-[#6652ED] text-white'
                      : 'text-[#85839A] hover:text-[#25243A] dark:hover:text-[#F4F3FF]'
                  }`}
                >
                  {g.charAt(0).toUpperCase() + g.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 10, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke={theme === 'dark' ? '#2E2B48' : '#EAE7F7'}
                />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: theme === 'dark' ? '#A3A0BC' : '#85839A' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: theme === 'dark' ? '#A3A0BC' : '#85839A' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: theme === 'dark' ? '#1C1A2E' : '#FFFFFF',
                    borderColor: theme === 'dark' ? '#2E2B48' : '#EAE7F7',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="assigned" name="Assigned" fill="#B3A7FF" radius={[6, 6, 0, 0]} />
                <Bar dataKey="completed" name="Completed" fill="#6652ED" radius={[6, 6, 0, 0]} />
                <Bar dataKey="pending" name="Pending" fill="#F59E0B" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Productivity Map (Calendar Heatmap) */}
        <div className="xl:col-span-5 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="font-display text-base font-bold">Productivity Map</h2>
                <p className="text-xs text-[#85839A] dark:text-[#A3A0BC]">
                  Click any date to inspect that day's tasks
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => shiftHeatmapMonth(-1)}
                  className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                  aria-label="Previous month"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono-num text-xs font-semibold px-2">{heatmapMonth}</span>
                <button
                  type="button"
                  onClick={() => shiftHeatmapMonth(1)}
                  className="p-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                  aria-label="Next month"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold text-[#85839A] mb-2">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                <div key={d}>{d}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {Array.from({ length: firstDayOffset }).map((_, i) => (
                <div key={`empty_${i}`} className="h-9" />
              ))}
              {heatmap.map((day) => {
                const dayNum = Number(day.date.slice(8, 10));
                return (
                  <button
                    key={day.date}
                    type="button"
                    onClick={() => openHeatmapDay(day.date)}
                    title={`${day.date}: ${day.completedCount} completed / ${day.totalCount} scheduled`}
                    className={`h-9 rounded-lg font-mono-num text-xs font-semibold flex flex-col items-center justify-center transition-transform hover:scale-105 ${heatmapColor(
                      day.intensity
                    )}`}
                  >
                    <span>{dayNum}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between text-[11px] text-[#85839A]">
            <span>Less</span>
            <div className="flex items-center gap-1.5">
              {([0, 1, 2, 3, 4] as const).map((lvl) => (
                <span key={lvl} className={`w-4 h-4 rounded ${heatmapColor(lvl)}`} />
              ))}
            </div>
            <span>More Completed</span>
          </div>
        </div>
      </div>

      {/* Bottom Split: Recent Tasks + Recent Activity */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-8 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-bold">
                {isManager ? 'Recent Assigned Tasks' : 'My Active & Recent Tasks'}
              </h2>
              <p className="text-xs text-[#85839A] dark:text-[#A3A0BC]">
                Prioritized by urgency and due date
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(isManager ? 'team_tasks' : 'my_tasks')}
              className="text-xs font-semibold text-[#6652ED] hover:underline whitespace-nowrap"
            >
              View All
            </button>
          </div>

          {error ? (
            <div className="p-10 text-center text-xs text-red-600 dark:text-red-400">
              Unable to load tasks right now: {error}
            </div>
          ) : recentTasks.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-medium text-[#25243A] dark:text-[#F4F3FF] mb-1">
                No tasks recorded yet
              </p>
              <p className="text-xs text-[#85839A] mb-4">
                Create your first Accounts task or recurring workflow to populate live metrics.
              </p>
              <button
                type="button"
                onClick={onOpenAddTask}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                Add First Task
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] font-semibold text-[#85839A] dark:text-[#A3A0BC]">
                    <th className="py-3 px-5">Task</th>
                    <th className="py-3 px-4">Assigned</th>
                    <th className="py-3 px-4">Due Date</th>
                    <th className="py-3 px-4">Priority</th>
                    <th className="py-3 px-4">Progress</th>
                    <th className="py-3 px-5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48] text-xs">
                  {recentTasks.map((t) => {
                    const pct = t.status === 'COMPLETED' ? 100 : t.status === 'IN_PROGRESS' ? 50 : 0;
                    return (
                      <tr
                        key={t.taskId}
                        onClick={() => onOpenTask(t.taskId)}
                        className="hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/60 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-5">
                          <div className="font-semibold text-[#25243A] dark:text-[#F4F3FF] flex items-center gap-2">
                            <span className="truncate max-w-[220px]">{t.title}</span>
                            <TaskIndicators
                              isLocked={t.isLocked}
                              isRecurring={t.isRecurring}
                              carriedForwardCount={t.carriedForwardCount}
                              originalDueDate={t.originalDueDate}
                            />
                          </div>
                          <div className="text-[11px] text-[#85839A]">{t.categoryName}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <UserAvatar name={t.assignedToName} size="sm" />
                            <span className="truncate max-w-[120px]">{t.assignedToName}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono-num whitespace-nowrap">{t.dueDate}</td>
                        <td className="py-3 px-4">
                          <PriorityBadge priority={t.priority} />
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2 w-24">
                            <div className="flex-1 h-1.5 rounded-full bg-[#F5F2FF] dark:bg-[#26233D] overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  pct === 100 ? 'bg-emerald-500' : 'bg-[#6652ED]'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="font-mono-num text-[11px] text-[#85839A]">{pct}%</span>
                          </div>
                        </td>
                        <td className="py-3 px-5">
                          <StatusBadge status={t.status} isOverdue={t.isOverdue} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Recent Activity Feed */}
        <div className="xl:col-span-4 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-base font-bold">Recent Activity</h2>
            <Clock className="w-4 h-4 text-[#85839A]" />
          </div>
          {recentActivity.length === 0 ? (
            <p className="text-xs text-[#85839A] text-center py-8">No activity recorded yet.</p>
          ) : (
            <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
              {recentActivity.map((log) => (
                <div
                  key={log.logId}
                  onClick={() => log.taskId && onOpenTask(log.taskId)}
                  className="p-3 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] cursor-pointer hover:border-[#6652ED]/40 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-[#6652ED] dark:text-[#A89BFF]">
                      {log.action.replace(/_/g, ' ')}
                    </span>
                    <span className="font-mono-num text-[#85839A]">
                      {new Date(log.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className="text-xs font-medium mt-1 truncate">
                    {log.taskTitle || log.taskId}
                  </div>
                  <div className="text-[11px] text-[#85839A] mt-0.5 line-clamp-2">{log.changes}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Heatmap Day Details Modal */}
      {selectedDay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45">
          <div className="w-full max-w-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold">Tasks for {selectedDay}</h3>
                <p className="text-xs text-[#85839A]">Daily productivity breakdown</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDay(null)}
                className="p-1.5 rounded-lg text-[#85839A] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 max-h-96 overflow-y-auto space-y-2.5">
              {dayLoading ? (
                <div className="text-xs text-[#85839A] py-6 text-center">Loading day tasks...</div>
              ) : dayTasks.length === 0 ? (
                <div className="text-xs text-[#85839A] py-6 text-center">
                  No tasks scheduled for {selectedDay}.
                </div>
              ) : (
                dayTasks.map((t) => (
                  <button
                    key={t.taskId}
                    type="button"
                    onClick={() => {
                      setSelectedDay(null);
                      onOpenTask(t.taskId);
                    }}
                    className="w-full text-left p-3.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] hover:border-[#6652ED] transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{t.title}</div>
                      <div className="text-[11px] text-[#85839A] mt-0.5">
                        {t.assignedToName} · {t.categoryName}
                      </div>
                    </div>
                    <StatusBadge status={t.status} isOverdue={t.isOverdue} />
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
