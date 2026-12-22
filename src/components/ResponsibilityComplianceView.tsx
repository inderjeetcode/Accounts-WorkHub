import React, { useCallback, useEffect, useState } from 'react';
import { Award, Filter } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type {
  ComplianceReportResponse,
  Department,
  ResponsibilityView,
  UserProfile,
} from '../types/workhub';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const ResponsibilityComplianceView: React.FC<{ refreshSignal: number }> = ({ refreshSignal }) => {
  const { user } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [employeeId, setEmployeeId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [responsibilityId, setResponsibilityId] = useState('');

  const [report, setReport] = useState<ComplianceReportResponse | null>(null);
  const [employees, setEmployees] = useState<UserProfile[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [responsibilities, setResponsibilities] = useState<ResponsibilityView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCompliance = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [repRes, metaRes, respRes] = await Promise.all([
        api.getResponsibilityCompliance({
          month,
          year,
          employeeId: isManager && employeeId ? employeeId : undefined,
          departmentId: isManager && departmentId ? departmentId : undefined,
          responsibilityId: responsibilityId || undefined,
        }),
        api.getMeta(),
        api.getResponsibilities(),
      ]);
      setReport(repRes.report);
      setEmployees(metaRes.users);
      setDepartments(metaRes.departments);
      setResponsibilities(respRes.responsibilities);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load compliance report.');
    } finally {
      setLoading(false);
    }
  }, [month, year, employeeId, departmentId, responsibilityId, isManager]);

  useEffect(() => {
    loadCompliance();
  }, [loadCompliance, refreshSignal]);

  const ov = report?.overall;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
          Monthly Compliance Dashboard
        </h1>
        <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-1">
          Formula: Approved mandatory cycles ÷ Total due mandatory cycles × 100 (Asia/Kolkata). Future cycles are excluded.
        </p>
      </div>

      {/* Filters */}
      <div className="p-4 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] flex flex-wrap items-center gap-3 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#54526D] dark:text-[#B3B0CA]">
          <Filter className="w-3.5 h-3.5 text-[#6652ED]" />
          Filters
        </span>
        <select
          value={month}
          onChange={(e) => setMonth(Number(e.target.value))}
          className="px-3 py-1.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
        >
          {MONTHS.map((m, idx) => (
            <option key={m} value={idx + 1}>
              {m}
            </option>
          ))}
        </select>
        <select
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
          className="px-3 py-1.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] font-mono-num"
        >
          {[year - 1, year, year + 1].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        {isManager && (
          <>
            <select
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
            >
              <option value="">All Employees</option>
              {employees.map((e) => (
                <option key={e.userId} value={e.userId}>
                  {e.fullName}
                </option>
              ))}
            </select>
            <select
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.departmentId} value={d.departmentId}>
                  {d.name}
                </option>
              ))}
            </select>
          </>
        )}
        <select
          value={responsibilityId}
          onChange={(e) => setResponsibilityId(e.target.value)}
          className="px-3 py-1.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] max-w-xs"
        >
          <option value="">All Responsibilities</option>
          {responsibilities.map((r) => (
            <option key={r.responsibilityId} value={r.responsibilityId}>
              {r.title}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {loading || !ov ? (
        <div className="h-32 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] animate-pulse" />
      ) : (
        <>
          {/* Headline Compliance Card */}
          <div className="p-6 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] flex flex-wrap items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-[#F5F2FF] dark:bg-[#26233D] flex items-center justify-center text-[#6652ED]">
                <Award className="w-6 h-6" />
              </div>
              <div>
                <div className="text-xs font-medium text-[#85839A]">
                  {MONTHS[month - 1]} {year} Compliance Score
                </div>
                <div className="font-mono-num text-3xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
                  {ov.compliancePercent}%
                </div>
                <div className="text-xs text-[#85839A] mt-0.5">
                  <strong className="text-emerald-600 dark:text-emerald-400">{ov.approvedMandatory}</strong> approved ÷{' '}
                  <strong>{ov.totalDueMandatory}</strong> due mandatory cycles ·{' '}
                  <span className="font-mono-num">{ov.excludedFutureCycles}</span> future cycle(s) excluded
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              {[
                { label: 'Pending', val: ov.pendingMandatory, cls: 'text-[#25243A] dark:text-[#F4F3FF]' },
                { label: 'Submitted', val: ov.submittedMandatory, cls: 'text-[#6652ED] dark:text-[#B3A7FF]' },
                { label: 'Rejected', val: ov.rejectedMandatory, cls: 'text-rose-600 dark:text-rose-400' },
                { label: 'Overdue', val: ov.overdueMandatory, cls: 'text-red-600 dark:text-red-400' },
              ].map((s) => (
                <div
                  key={s.label}
                  className="px-4 py-2.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
                >
                  <div className="text-[11px] text-[#85839A]">{s.label}</div>
                  <div className={`font-mono-num text-lg font-bold ${s.cls}`}>{s.val}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Employee-wise Table */}
          <div className="bg-white dark:bg-[#1C1A2E] rounded-2xl border border-[#EAE7F7] dark:border-[#2E2B48] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#EAE7F7] dark:border-[#2E2B48] text-sm font-bold">
              Employee-Wise Compliance
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF9FF] dark:bg-[#11101C] border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[#85839A]">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Employee</th>
                    <th className="py-3 px-4 font-semibold">Department</th>
                    <th className="py-3 px-4 font-semibold text-right">Due Mand.</th>
                    <th className="py-3 px-4 font-semibold text-right">Approved</th>
                    <th className="py-3 px-4 font-semibold text-right">Submitted</th>
                    <th className="py-3 px-4 font-semibold text-right">Overdue</th>
                    <th className="py-3 px-4 font-semibold text-right">Rejected</th>
                    <th className="py-3 px-4 font-semibold text-right">Compliance %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                  {report.byEmployee.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-[#85839A]">
                        No mandatory due cycles found for this period.
                      </td>
                    </tr>
                  ) : (
                    report.byEmployee.map((row) => (
                      <tr key={row.employeeId}>
                        <td className="py-3 px-4 font-semibold">{row.employeeName}</td>
                        <td className="py-3 px-4 text-[#54526D] dark:text-[#B3B0CA]">{row.departmentName}</td>
                        <td className="py-3 px-4 text-right font-mono-num">{row.totalDueMandatory}</td>
                        <td className="py-3 px-4 text-right font-mono-num text-emerald-600 dark:text-emerald-400">
                          {row.approvedMandatory}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num text-[#6652ED] dark:text-[#B3A7FF]">
                          {row.submittedMandatory}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num text-red-600 dark:text-red-400">
                          {row.overdueMandatory}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num text-rose-600 dark:text-rose-400">
                          {row.rejectedMandatory}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num font-bold">
                          {row.compliancePercent}%
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Department-wise Table (Managers) */}
          {isManager && report.byDepartment.length > 0 && (
            <div className="bg-white dark:bg-[#1C1A2E] rounded-2xl border border-[#EAE7F7] dark:border-[#2E2B48] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#EAE7F7] dark:border-[#2E2B48] text-sm font-bold">
                Department-Wise Compliance
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF9FF] dark:bg-[#11101C] border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[#85839A]">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Department</th>
                      <th className="py-3 px-4 font-semibold text-right">Due Mandatory</th>
                      <th className="py-3 px-4 font-semibold text-right">Approved</th>
                      <th className="py-3 px-4 font-semibold text-right">Overdue</th>
                      <th className="py-3 px-4 font-semibold text-right">Optional Approved</th>
                      <th className="py-3 px-4 font-semibold text-right">Compliance %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                    {report.byDepartment.map((dept) => (
                      <tr key={dept.departmentId}>
                        <td className="py-3 px-4 font-semibold">{dept.departmentName}</td>
                        <td className="py-3 px-4 text-right font-mono-num">{dept.totalDueMandatory}</td>
                        <td className="py-3 px-4 text-right font-mono-num text-emerald-600 dark:text-emerald-400">
                          {dept.approvedMandatory}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num text-red-600 dark:text-red-400">
                          {dept.overdueMandatory}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num">
                          {dept.approvedOptional} / {dept.totalOptionalDue}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num font-bold">
                          {dept.compliancePercent}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
