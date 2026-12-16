import React, { useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';

const REPORT_TYPES = [
  { id: 'daily', title: 'Daily Task Report', desc: "Today's scheduled, completed, and carried-forward tasks." },
  { id: 'weekly', title: 'Weekly Task Report', desc: 'Current Monday–Sunday deliverable summary across the team.' },
  { id: 'monthly', title: 'Monthly Task Report', desc: 'Full-month compliance and accounting task audit.' },
  { id: 'employee_performance', title: 'Employee Performance Report', desc: 'MIS completion rates, SLA on-time metrics, and average hours.' },
  { id: 'pending', title: 'Pending Task Report', desc: 'All incomplete To Do and In Progress tasks.' },
  { id: 'overdue', title: 'Overdue Task Report', desc: 'Tasks currently past their due date requiring attention.' },
  { id: 'recurring', title: 'Recurring Task Report', desc: 'All recurring schedule instances including carry-forward history.' },
];

export const ReportsView: React.FC = () => {
  const { users, categories, departments } = useAuth();
  const [reportType, setReportType] = useState('daily');
  const [dateRange, setDateRange] = useState('');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [priority, setPriority] = useState('');
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async (format: 'xlsx' | 'csv') => {
    setDownloading(true);
    try {
      await api.downloadReport({
        reportType,
        format,
        dateRange: dateRange || undefined,
        startDate: dateRange === 'custom' ? customStart : undefined,
        endDate: dateRange === 'custom' ? customEnd : undefined,
        assignedTo: assignedTo || undefined,
        departmentId: departmentId || undefined,
        categoryId: categoryId || undefined,
        priority: priority || undefined,
      });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">Reports & Export Center</h1>
        <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
          Generate Excel (.xlsx) and CSV exports respecting active filters and Asia/Kolkata date boundaries.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-2.5">
          {REPORT_TYPES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setReportType(r.id)}
              className={`w-full text-left p-4 rounded-2xl border transition-colors ${
                reportType === r.id
                  ? 'bg-[#F5F2FF] dark:bg-[#26233D] border-[#6652ED]'
                  : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48] hover:border-[#6652ED]/40'
              }`}
            >
              <div className="text-sm font-semibold">{r.title}</div>
              <div className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">{r.desc}</div>
            </button>
          ))}
        </div>

        <div className="lg:col-span-7 bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-5 h-fit">
          <div>
            <h2 className="font-display text-base font-bold">Configure Export Filters</h2>
            <p className="text-xs text-[#85839A]">
              Selected Report: {REPORT_TYPES.find((r) => r.id === reportType)?.title}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1.5">Date Range</label>
              <select
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                <option value="">Default for Report Type</option>
                <option value="today">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="this_week">This Week</option>
                <option value="last_week">Last Week</option>
                <option value="this_month">This Month</option>
                <option value="last_month">Last Month</option>
                <option value="custom">Custom Range</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Employee</label>
              <select
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                <option value="">All Employees</option>
                {users.map((u) => (
                  <option key={u.userId} value={u.userId}>
                    {u.fullName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Department</label>
              <select
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d.departmentId} value={d.departmentId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Category</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                <option value="">All Categories</option>
                {categories.map((c) => (
                  <option key={c.categoryId} value={c.categoryId}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                <option value="">All Priorities</option>
                <option value="URGENT">Urgent</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
            </div>
          </div>

          {dateRange === 'custom' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Start Date</label>
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">End Date</label>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
                />
              </div>
            </div>
          )}

          <div className="pt-4 border-t border-[#EAE7F7] dark:border-[#2E2B48] flex flex-wrap gap-3">
            <button
              type="button"
              disabled={downloading}
              onClick={() => handleDownload('xlsx')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Download Excel (.xlsx)
            </button>
            <button
              type="button"
              disabled={downloading}
              onClick={() => handleDownload('csv')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] text-xs font-semibold"
            >
              <FileText className="w-4 h-4 text-[#6652ED]" />
              <Download className="w-3.5 h-3.5" />
              Download CSV
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
