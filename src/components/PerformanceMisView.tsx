import React, { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { DashboardKPIs, EmployeeStats, PerformanceChartPoint, TaskView } from '../types/workhub';
import { PriorityBadge, StatusBadge, UserAvatar } from './BadgeHelpers';

interface PerformanceMisViewProps {
  refreshSignal: number;
  onOpenTask: (taskId: string) => void;
}

export const PerformanceMisView: React.FC<PerformanceMisViewProps> = ({
  refreshSignal,
  onOpenTask,
}) => {
  const { user, users, departments, categories, theme } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [dateRange, setDateRange] = useState('');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [taskTypeFilter, setTaskTypeFilter] = useState('');
  const [misCadence, setMisCadence] = useState<'daily' | 'weekly' | 'monthly'>('weekly');

  const [kpis, setKpis] = useState<DashboardKPIs | null>(null);
  const [employees, setEmployees] = useState<EmployeeStats[]>([]);
  const [trends, setTrends] = useState<{
    daily: PerformanceChartPoint[];
    weekly: PerformanceChartPoint[];
    monthly: PerformanceChartPoint[];
  }>({ daily: [], weekly: [], monthly: [] });
  const [overdueTasks, setOverdueTasks] = useState<TaskView[]>([]);
  const [recurringTasks, setRecurringTasks] = useState<TaskView[]>([]);
  const [loading, setLoading] = useState(true);

  const loadMis = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getMis({
        dateRange: dateRange || undefined,
        startDate: dateRange === 'custom' ? customStart : undefined,
        endDate: dateRange === 'custom' ? customEnd : undefined,
        assignedTo: isManager ? employeeFilter || undefined : undefined,
        departmentId: departmentFilter || undefined,
        priority: priorityFilter || undefined,
        categoryId: categoryFilter || undefined,
        taskType: taskTypeFilter || undefined,
      });
      setKpis(res.kpis);
      setEmployees(res.employees);
      setTrends(res.trends);
      setOverdueTasks(res.overdueTasks);
      setRecurringTasks(res.recurringTasks);
    } finally {
      setLoading(false);
    }
  }, [
    dateRange,
    customStart,
    customEnd,
    isManager,
    employeeFilter,
    departmentFilter,
    priorityFilter,
    categoryFilter,
    taskTypeFilter,
  ]);

  useEffect(() => {
    loadMis();
  }, [loadMis, refreshSignal]);

  const activeTrend = trends[misCadence] ?? [];

  const handleExport = (format: 'xlsx' | 'csv') => {
    api.downloadReport({
      reportType: 'employee_performance',
      format,
      dateRange: dateRange || undefined,
      startDate: dateRange === 'custom' ? customStart : undefined,
      endDate: dateRange === 'custom' ? customEnd : undefined,
      assignedTo: employeeFilter || undefined,
      departmentId: departmentFilter || undefined,
      priority: priorityFilter || undefined,
      categoryId: categoryFilter || undefined,
      taskType: taskTypeFilter || undefined,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">
            {isManager ? 'Team Performance MIS' : 'My Performance MIS'}
          </h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
            Instance-accurate completion rate, on-time SLA, turnaround time, and carry-forward analytics.
          </p>
        </div>

        {isManager && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel
            </button>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <select
          value={dateRange}
          onChange={(e) => setDateRange(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Time</option>
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="this_week">This Week</option>
          <option value="last_week">Last Week</option>
          <option value="this_month">This Month</option>
          <option value="last_month">Last Month</option>
          <option value="custom">Custom Range</option>
        </select>

        {isManager && (
          <select
            value={employeeFilter}
            onChange={(e) => setEmployeeFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            <option value="">All Employees</option>
            {users.map((u) => (
              <option key={u.userId} value={u.userId}>
                {u.fullName}
              </option>
            ))}
          </select>
        )}

        <select
          value={departmentFilter}
          onChange={(e) => setDepartmentFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Departments</option>
          {departments.map((d) => (
            <option key={d.departmentId} value={d.departmentId}>
              {d.name}
            </option>
          ))}
        </select>

        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Priorities</option>
          <option value="URGENT">Urgent</option>
          <option value="HIGH">High</option>
          <option value="MEDIUM">Medium</option>
          <option value="LOW">Low</option>
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">All Categories</option>
          {categories.map((c) => (
            <option key={c.categoryId} value={c.categoryId}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={taskTypeFilter}
          onChange={(e) => setTaskTypeFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
        >
          <option value="">Recurring & One-Time</option>
          <option value="RECURRING">Recurring Only</option>
          <option value="ONE_TIME">One-Time Only</option>
        </select>
      </div>

      {dateRange === 'custom' && (
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={customStart}
            onChange={(e) => setCustomStart(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
          />
          <span className="text-xs text-[#85839A]">to</span>
          <input
            type="date"
            value={customEnd}
            onChange={(e) => setCustomEnd(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
          />
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-4">
          <div className="text-xs text-[#85839A]">Eligible Task Instances</div>
          <div className="font-mono-num text-2xl font-bold mt-1">{kpis?.totalTasks ?? 0}</div>
        </div>
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-4">
          <div className="text-xs text-[#85839A]">Completion Rate</div>
          <div className="font-mono-num text-2xl font-bold text-[#6652ED] mt-1">
            {kpis?.completionRate ?? 0}%
          </div>
        </div>
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-4">
          <div className="text-xs text-[#85839A]">On-Time Completion SLA</div>
          <div className="font-mono-num text-2xl font-bold text-emerald-600 mt-1">
            {kpis?.onTimeRate ?? 0}%
          </div>
        </div>
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-4">
          <div className="text-xs text-[#85839A]">Overdue Instances</div>
          <div className="font-mono-num text-2xl font-bold text-red-600 mt-1">
            {kpis?.overdueTasks ?? 0}
          </div>
        </div>
      </div>

      {/* Employee Performance Table */}
      <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between">
          <h2 className="font-display text-base font-bold">Employee Performance Matrix</h2>
          <span className="text-xs text-[#85839A]">
            Shifted tasks count once per scheduled instance
          </span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-xs text-[#85839A]">Calculating MIS...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] font-semibold text-[#85839A]">
                  <th className="py-3 px-5">Employee</th>
                  <th className="py-3 px-3 text-right">Assigned</th>
                  <th className="py-3 px-3 text-right">Completed</th>
                  <th className="py-3 px-3 text-right">Pending</th>
                  <th className="py-3 px-3 text-right">In Progress</th>
                  <th className="py-3 px-3 text-right">Overdue</th>
                  <th className="py-3 px-3 text-right">On-Time</th>
                  <th className="py-3 px-3 text-right">Completion %</th>
                  <th className="py-3 px-5 text-right">Avg Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                {employees.map((e) => (
                  <tr key={e.userId} className="hover:bg-[#FAF9FF] dark:hover:bg-[#26233D]/50">
                    <td className="py-3 px-5">
                      <div className="flex items-center gap-2">
                        <UserAvatar name={e.fullName} size="sm" />
                        <div>
                          <div className="font-semibold">{e.fullName}</div>
                          <div className="text-[11px] text-[#85839A]">{e.departmentName}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono-num font-semibold">{e.totalTasks}</td>
                    <td className="py-3 px-3 text-right font-mono-num text-emerald-600 font-semibold">
                      {e.completedTasks}
                    </td>
                    <td className="py-3 px-3 text-right font-mono-num">{e.pendingTasks}</td>
                    <td className="py-3 px-3 text-right font-mono-num">{e.inProgressTasks}</td>
                    <td className="py-3 px-3 text-right font-mono-num text-red-600 font-semibold">
                      {e.overdueTasks}
                    </td>
                    <td className="py-3 px-3 text-right font-mono-num">
                      {e.onTimeCompleted} ({e.onTimeRate}%)
                    </td>
                    <td className="py-3 px-3 text-right font-mono-num font-bold text-[#6652ED]">
                      {e.completionRate}%
                    </td>
                    <td className="py-3 px-5 text-right font-mono-num">{e.avgCompletionHours}h</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display text-base font-bold">Productivity Trends</h2>
              <p className="text-xs text-[#85839A]">Daily / Weekly / Monthly completion trend</p>
            </div>
            <div className="inline-flex p-1 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
              {(['daily', 'weekly', 'monthly'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setMisCadence(c)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                    misCadence === c ? 'bg-[#6652ED] text-white' : 'text-[#85839A]'
                  }`}
                >
                  {c.charAt(0).toUpperCase() + c.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={activeTrend} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={theme === 'dark' ? '#2E2B48' : '#EAE7F7'} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#85839A' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#85839A' }} axisLine={false} tickLine={false} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Line type="monotone" dataKey="assigned" name="Assigned" stroke="#B3A7FF" strokeWidth={2} />
                <Line type="monotone" dataKey="completed" name="Completed" stroke="#6652ED" strokeWidth={2.5} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5">
          <div className="mb-4">
            <h2 className="font-display text-base font-bold">Employee Comparison</h2>
            <p className="text-xs text-[#85839A]">Completed vs Pending vs Overdue by employee</p>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={employees} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={theme === 'dark' ? '#2E2B48' : '#EAE7F7'} />
                <XAxis dataKey="fullName" tick={{ fontSize: 11, fill: '#85839A' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#85839A' }} axisLine={false} tickLine={false} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="completedTasks" name="Completed" fill="#6652ED" radius={[4, 4, 0, 0]} />
                <Bar dataKey="pendingTasks" name="Pending" fill="#B3A7FF" radius={[4, 4, 0, 0]} />
                <Bar dataKey="overdueTasks" name="Overdue" fill="#EF4444" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Overdue Analysis & Recurring Task Performance */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5">
          <h2 className="font-display text-base font-bold mb-3">
            Overdue Analysis ({overdueTasks.length})
          </h2>
          {overdueTasks.length === 0 ? (
            <p className="text-xs text-[#85839A] py-6 text-center">Zero overdue tasks in selected scope.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {overdueTasks.map((t) => (
                <button
                  key={t.taskId}
                  type="button"
                  onClick={() => onOpenTask(t.taskId)}
                  className="w-full text-left p-3 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{t.title}</div>
                    <div className="font-mono-num text-[11px] text-[#85839A]">
                      {t.assignedToName} · Due {t.dueDate}
                    </div>
                  </div>
                  <PriorityBadge priority={t.priority} />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5">
          <h2 className="font-display text-base font-bold mb-3">
            Recurring Task Performance ({recurringTasks.length})
          </h2>
          {recurringTasks.length === 0 ? (
            <p className="text-xs text-[#85839A] py-6 text-center">No recurring instances in selected scope.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {recurringTasks.map((t) => (
                <button
                  key={t.taskId}
                  type="button"
                  onClick={() => onOpenTask(t.taskId)}
                  className="w-full text-left p-3 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{t.title}</div>
                    <div className="font-mono-num text-[11px] text-[#85839A]">
                      {t.assignedToName} · {t.frequency} · Orig {t.originalDueDate}
                      {t.carriedForwardCount > 0 ? ` · Shifted +${t.carriedForwardCount}d` : ''}
                    </div>
                  </div>
                  <StatusBadge status={t.status} isOverdue={t.isOverdue} />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
