import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  History,
  Plus,
  PowerOff,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type {
  Department,
  ResponsibilityAuditLog,
  ResponsibilityCycleView,
  ResponsibilityDashboardSummary,
  ResponsibilityView,
  UserProfile,
} from '../types/workhub';
import { CycleStatusBadge, ResponsibilityCycleDrawer } from './ResponsibilityCycleDrawer';
import { ResponsibilityModal } from './ResponsibilityModal';

export type ResponsibilitiesViewMode = 'main' | 'reviews' | 'approvals' | 'history';

interface ResponsibilitiesViewProps {
  mode: ResponsibilitiesViewMode;
  refreshSignal: number;
  onMutated: () => void;
}

const APPROVAL_BADGE: Record<string, { cls: string; label: string }> = {
  APPROVED: {
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300',
    label: 'Approved',
  },
  PENDING_MANAGER_REVIEW: {
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300',
    label: 'Pending Review',
  },
  CHANGES_REQUESTED: {
    cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300',
    label: 'Changes Requested',
  },
  REJECTED: {
    cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300',
    label: 'Rejected',
  },
};

export const ResponsibilitiesView: React.FC<ResponsibilitiesViewProps> = ({
  mode,
  refreshSignal,
  onMutated,
}) => {
  const { user, refreshNotifications } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [activeTab, setActiveTab] = useState<'cycles' | 'definitions' | 'audit'>(
    mode === 'history' ? 'audit' : mode === 'reviews' ? 'definitions' : 'cycles'
  );
  const [summary, setSummary] = useState<ResponsibilityDashboardSummary | null>(null);
  const [responsibilities, setResponsibilities] = useState<ResponsibilityView[]>([]);
  const [proposals, setProposals] = useState<ResponsibilityView[]>([]);
  const [cycles, setCycles] = useState<ResponsibilityCycleView[]>([]);
  const [approvalQueue, setApprovalQueue] = useState<ResponsibilityCycleView[]>([]);
  const [auditLogs, setAuditLogs] = useState<ResponsibilityAuditLog[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [employees, setEmployees] = useState<UserProfile[]>([]);

  // Filters
  const [cycleStatusFilter, setCycleStatusFilter] = useState('ALL');
  const [originFilter, setOriginFilter] = useState('');
  const [mandatoryFilter, setMandatoryFilter] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');

  // UI state
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  // Modals / Drawers
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'MANAGER_CREATE' | 'SELF_ADDED' | 'EDIT'>('MANAGER_CREATE');
  const [editingResp, setEditingResp] = useState<ResponsibilityView | null>(null);
  const [selectedCycle, setSelectedCycle] = useState<ResponsibilityCycleView | null>(null);

  // Inline proposal review state
  const [reviewingPropId, setReviewingPropId] = useState<string | null>(null);
  const [propComment, setPropComment] = useState('');
  const [confirmDeactivateId, setConfirmDeactivateId] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab(mode === 'history' ? 'audit' : mode === 'reviews' ? 'definitions' : 'cycles');
  }, [mode]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashRes, respRes, cycleRes, metaRes] = await Promise.all([
        api.getResponsibilityDashboard(),
        api.getResponsibilities({
          origin: originFilter || undefined,
          departmentId: deptFilter || undefined,
        }),
        api.getResponsibilityCycles({
          status: cycleStatusFilter !== 'ALL' ? cycleStatusFilter : undefined,
          origin: originFilter || undefined,
          mandatory: mandatoryFilter || undefined,
          employeeId: employeeFilter || undefined,
          departmentId: deptFilter || undefined,
        }),
        api.getMeta(),
      ]);
      setSummary(dashRes.summary);
      setResponsibilities(respRes.responsibilities);
      setCycles(cycleRes.cycles);
      setDepartments(metaRes.departments);
      setEmployees(metaRes.users);

      if (mode === 'history' || activeTab === 'audit') {
        const logRes = await api.getResponsibilityAuditLogs();
        setAuditLogs(logRes.logs);
      }
      if (isManager && (mode === 'reviews' || mode === 'main')) {
        const propRes = await api.getResponsibilityReviewQueue();
        setProposals(propRes.proposals);
      }
      if (isManager && (mode === 'approvals' || mode === 'main')) {
        const appRes = await api.getResponsibilityApprovalQueue();
        setApprovalQueue(appRes.cycles);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load responsibilities.');
    } finally {
      setLoading(false);
    }
  }, [
    mode,
    activeTab,
    isManager,
    cycleStatusFilter,
    originFilter,
    mandatoryFilter,
    employeeFilter,
    deptFilter,
  ]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshSignal]);

  const handleGenerateCycles = async () => {
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.generateResponsibilityCycles();
      setNotice(
        `Generated ${res.createdCycles} cycle(s), marked ${res.markedOverdue} overdue, sent ${res.notificationsCreated} notification(s).`
      );
      await Promise.all([loadData(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate cycles.');
    } finally {
      setGenerating(false);
    }
  };

  const handleReviewProposal = async (
    respId: string,
    decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES'
  ) => {
    if ((decision === 'REJECT' || decision === 'REQUEST_CHANGES') && propComment.trim().length < 3) {
      setError('Please provide a comment when rejecting or requesting changes.');
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await api.reviewResponsibilityProposal(respId, {
        decision,
        comment: propComment.trim() || undefined,
      });
      setReviewingPropId(null);
      setPropComment('');
      setNotice(`Proposal ${decision.toLowerCase().replace('_', ' ')}.`);
      await Promise.all([loadData(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to review proposal.');
    }
  };

  const handleDeactivate = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      await api.deactivateResponsibility(id);
      setConfirmDeactivateId(null);
      setNotice('Responsibility soft-deactivated. All historical cycles remain intact.');
      await loadData();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to deactivate responsibility.');
    }
  };

  const pageHeading =
    mode === 'reviews'
      ? 'Self-Added Responsibility Review Queue'
      : mode === 'approvals'
        ? 'Completion Approval Queue'
        : mode === 'history'
          ? 'Responsibility Audit History'
          : isManager
            ? 'Employee Responsibilities'
            : 'My Responsibilities';

  const pageSubtitle =
    mode === 'reviews'
      ? 'Approve, reject, or request changes on employee-proposed responsibilities.'
      : mode === 'approvals'
        ? 'Verify submitted completion notes and proof documents before approving cycles.'
        : mode === 'history'
          ? 'Complete immutable log of responsibility definitions, reviews, submissions, and approvals.'
          : 'Recurring compliance responsibilities tracked separately from ad-hoc tasks (Asia/Kolkata).';

  const displayedCycles = mode === 'approvals' ? approvalQueue : cycles;
  const displayedResps =
    mode === 'reviews'
      ? proposals
      : responsibilities.filter((r) => {
          if (mandatoryFilter === 'true' && !r.isMandatory) return false;
          if (mandatoryFilter === 'false' && r.isMandatory) return false;
          return true;
        });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
            {pageHeading}
          </h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-1">{pageSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isManager && mode === 'main' && (
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerateCycles}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] bg-white dark:bg-[#1C1A2E] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D] text-xs font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#6652ED] ${generating ? 'animate-spin' : ''}`} />
              {generating ? 'Generating...' : 'Generate Due Cycles'}
            </button>
          )}
          {!isManager && mode === 'main' && (
            <button
              type="button"
              onClick={() => {
                setEditingResp(null);
                setModalMode('SELF_ADDED');
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm"
            >
              <Plus className="w-4 h-4" />
              Add My Responsibility
            </button>
          )}
          {isManager && mode === 'main' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditingResp(null);
                  setModalMode('SELF_ADDED');
                  setModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#6652ED]/30 bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] dark:text-[#B3A7FF] text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Self Responsibility
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingResp(null);
                  setModalMode('MANAGER_CREATE');
                  setModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold shadow-sm"
              >
                <Plus className="w-4 h-4" />
                Create Responsibility
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Summary KPI Strip */}
      {summary && mode === 'main' && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {[
            { label: 'Active', val: summary.active, tone: 'text-[#25243A] dark:text-[#F4F3FF]' },
            { label: 'Due Today', val: summary.dueToday, tone: 'text-amber-600 dark:text-amber-400' },
            { label: 'Due Soon', val: summary.dueSoon, tone: 'text-sky-600 dark:text-sky-400' },
            { label: 'Submitted', val: summary.submittedForApproval, tone: 'text-[#6652ED] dark:text-[#B3A7FF]' },
            { label: 'Approved', val: summary.approved, tone: 'text-emerald-600 dark:text-emerald-400' },
            { label: 'Overdue', val: summary.overdue, tone: 'text-red-600 dark:text-red-400' },
            { label: 'Compliance', val: `${summary.compliancePercent}%`, tone: 'text-emerald-600 dark:text-emerald-400' },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="p-3.5 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
            >
              <div className="text-[11px] text-[#85839A] font-medium">{kpi.label}</div>
              <div className={`font-mono-num text-xl font-bold mt-0.5 ${kpi.tone}`}>{kpi.val}</div>
            </div>
          ))}
        </div>
      )}

      {/* Tabs (Main mode) */}
      {mode === 'main' && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[#EAE7F7] dark:border-[#2E2B48]">
          {[
            { id: 'cycles' as const, label: 'Due & Active Cycles', icon: <ClipboardCheck className="w-3.5 h-3.5" /> },
            { id: 'definitions' as const, label: `Definitions (${responsibilities.length})`, icon: <ShieldAlert className="w-3.5 h-3.5" /> },
            { id: 'audit' as const, label: 'Audit History', icon: <History className="w-3.5 h-3.5" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 pb-2.5 text-xs font-semibold border-b-2 transition-colors ${
                activeTab === t.id
                  ? 'border-[#6652ED] text-[#6652ED]'
                  : 'border-transparent text-[#85839A] hover:text-[#25243A] dark:hover:text-[#F4F3FF]'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
      )}

      {/* Filters Row */}
      {mode === 'main' && activeTab === 'cycles' && (
        <div className="flex flex-wrap items-center gap-2.5">
          {[
            ['ALL', 'All'],
            ['DUE_TODAY', 'Due Today'],
            ['DUE_SOON', 'Due Soon'],
            ['PENDING', 'Pending'],
            ['SUBMITTED_FOR_APPROVAL', 'Submitted'],
            ['APPROVED', 'Approved'],
            ['REJECTED', 'Rejected'],
            ['OVERDUE', 'Overdue'],
          ].map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setCycleStatusFilter(val)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                cycleStatusFilter === val
                  ? 'bg-[#6652ED] text-white border-[#6652ED]'
                  : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48] text-[#54526D] dark:text-[#B3B0CA]'
              }`}
            >
              {label}
            </button>
          ))}

          <select
            value={originFilter}
            onChange={(e) => setOriginFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            <option value="">All Origins</option>
            <option value="MANAGER_ASSIGNED">Manager Assigned</option>
            <option value="SELF_ADDED">Self-Added</option>
          </select>

          <select
            value={mandatoryFilter}
            onChange={(e) => setMandatoryFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            <option value="">Mandatory & Optional</option>
            <option value="true">Mandatory Only</option>
            <option value="false">Optional Only</option>
          </select>

          {isManager && (
            <>
              <select
                value={employeeFilter}
                onChange={(e) => setEmployeeFilter(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
              >
                <option value="">All Employees</option>
                {employees.map((e) => (
                  <option key={e.userId} value={e.userId}>
                    {e.fullName}
                  </option>
                ))}
              </select>
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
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
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="space-y-3">
          <div className="h-16 bg-white dark:bg-[#1C1A2E] rounded-2xl border border-[#EAE7F7] dark:border-[#2E2B48] animate-pulse" />
          <div className="h-16 bg-white dark:bg-[#1C1A2E] rounded-2xl border border-[#EAE7F7] dark:border-[#2E2B48] animate-pulse" />
        </div>
      ) : activeTab === 'cycles' ? (
        <div className="bg-white dark:bg-[#1C1A2E] rounded-2xl border border-[#EAE7F7] dark:border-[#2E2B48] overflow-hidden">
          {displayedCycles.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#85839A]">
              {mode === 'approvals'
                ? 'No responsibility submissions are awaiting approval right now.'
                : 'No responsibility cycles match the selected filters.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF9FF] dark:bg-[#11101C] border-b border-[#EAE7F7] dark:border-[#2E2B48] text-[#85839A]">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Responsibility</th>
                    <th className="py-3 px-4 font-semibold">Employee</th>
                    <th className="py-3 px-4 font-semibold">Period</th>
                    <th className="py-3 px-4 font-semibold">Due Date</th>
                    <th className="py-3 px-4 font-semibold">Type</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                  {displayedCycles.map((cycle) => (
                    <tr
                      key={cycle.cycleId}
                      className="hover:bg-[#FAF9FF]/70 dark:hover:bg-[#23203B]/50 cursor-pointer"
                      onClick={() => setSelectedCycle(cycle)}
                    >
                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#25243A] dark:text-[#F4F3FF]">
                          {cycle.responsibilityTitle}
                        </div>
                        <div className="text-[11px] text-[#85839A]">
                          {cycle.categoryName} · {cycle.frequency}
                          {cycle.proofRequired ? ' · Proof Req.' : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-medium">{cycle.employeeName}</td>
                      <td className="py-3 px-4 font-mono-num">{cycle.periodLabel}</td>
                      <td className="py-3 px-4 font-mono-num">{cycle.dueDate}</td>
                      <td className="py-3 px-4">
                        <span className="text-[11px] font-medium text-[#54526D] dark:text-[#B3B0CA]">
                          {cycle.isMandatory ? 'Mandatory' : 'Optional'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <CycleStatusBadge status={cycle.status} isOverdue={cycle.isOverdue} />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedCycle(cycle);
                          }}
                          className="px-3 py-1 rounded-lg bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] dark:text-[#B3A7FF] font-semibold hover:bg-[#EDE9FE]"
                        >
                          {mode === 'approvals' ? 'Review' : 'Open'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : activeTab === 'definitions' ? (
        <div className="space-y-3">
          {displayedResps.length === 0 ? (
            <div className="p-10 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-center text-xs text-[#85839A]">
              {mode === 'reviews'
                ? 'No self-added responsibilities are pending manager review.'
                : 'No responsibilities found.'}
            </div>
          ) : (
            displayedResps.map((r) => {
              const badge = APPROVAL_BADGE[r.approvalStatus] || APPROVAL_BADGE.APPROVED;
              const canEdit =
                isManager || (r.createdBy === user?.userId && r.approvalStatus === 'CHANGES_REQUESTED');
              const isReviewing = reviewingPropId === r.responsibilityId;

              return (
                <div
                  key={r.responsibilityId}
                  className={`p-4 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] space-y-2.5 text-xs ${
                    !r.isActive ? 'opacity-65' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[#25243A] dark:text-[#F4F3FF]">
                          {r.title}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {!r.isActive && (
                          <span className="px-2 py-0.5 rounded-md border border-slate-300 text-[11px] text-slate-600">
                            Inactive
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#85839A] mt-0.5">
                        {r.departmentName} · {r.categoryName} · {r.frequency} ·{' '}
                        {r.isMandatory ? 'Mandatory' : 'Optional'} ·{' '}
                        {r.proofRequired ? 'Proof Required' : 'Proof Optional'} · Priority {r.priority} ·{' '}
                        {r.origin === 'SELF_ADDED' ? 'Self-Added' : 'Manager Assigned'}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {canEdit && r.isActive && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingResp(r);
                            setModalMode('EDIT');
                            setModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] font-semibold hover:bg-[#F5F2FF]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          {!isManager && r.approvalStatus === 'CHANGES_REQUESTED' ? 'Revise & Resubmit' : 'Edit'}
                        </button>
                      )}
                      {isManager && r.isActive && confirmDeactivateId !== r.responsibilityId && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeactivateId(r.responsibilityId)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 font-semibold hover:bg-red-50"
                        >
                          <PowerOff className="w-3.5 h-3.5" />
                          Deactivate
                        </button>
                      )}
                      {isManager && confirmDeactivateId === r.responsibilityId && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDeactivate(r.responsibilityId)}
                            className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-semibold"
                          >
                            Confirm Deactivate
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeactivateId(null)}
                            className="px-2 py-1 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48]"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {r.description && (
                    <p className="text-[#54526D] dark:text-[#B3B0CA] whitespace-pre-wrap">{r.description}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#85839A]">
                    <span>
                      Assigned:{' '}
                      <strong className="text-[#25243A] dark:text-[#F4F3FF]">
                        {r.assignedEmployees.map((e) => e.fullName).join(', ') || r.createdByName}
                      </strong>
                    </span>
                    <span className="font-mono-num">
                      Effective: {r.effectiveFrom}
                      {r.effectiveUntil ? ` → ${r.effectiveUntil}` : ''}
                    </span>
                    <span className="font-mono-num">
                      Pending: {r.pendingCyclesCount} · Overdue: {r.overdueCyclesCount} · Approved:{' '}
                      {r.approvedCyclesCount}
                    </span>
                  </div>

                  {r.reviewComment && (
                    <div className="px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] text-[#54526D] dark:text-[#B3B0CA]">
                      Review Note ({r.reviewedByName || 'Manager'}): {r.reviewComment}
                    </div>
                  )}

                  {isManager &&
                    r.approvalStatus === 'PENDING_MANAGER_REVIEW' &&
                    r.createdBy !== user?.userId && (
                      <div className="pt-2 border-t border-[#EAE7F7] dark:border-[#2E2B48] space-y-2">
                        {isReviewing ? (
                          <>
                            <input
                              type="text"
                              value={propComment}
                              onChange={(e) => setPropComment(e.target.value)}
                              placeholder="Optional note for approval, mandatory comment for reject/request changes..."
                              className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
                            />
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewingPropId(null);
                                  setPropComment('');
                                }}
                                className="px-3 py-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48]"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReviewProposal(r.responsibilityId, 'REQUEST_CHANGES')}
                                className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold"
                              >
                                Request Changes
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReviewProposal(r.responsibilityId, 'REJECT')}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Reject
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReviewProposal(r.responsibilityId, 'APPROVE')}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Approve
                              </button>
                            </div>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setReviewingPropId(r.responsibilityId)}
                            className="px-3.5 py-1.5 rounded-lg bg-[#6652ED] hover:bg-[#5142B9] text-white font-semibold"
                          >
                            Review Proposal
                          </button>
                        )}
                      </div>
                    )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1C1A2E] rounded-2xl border border-[#EAE7F7] dark:border-[#2E2B48] divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
          {auditLogs.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#85839A]">No responsibility audit entries recorded yet.</div>
          ) : (
            auditLogs.map((log) => (
              <div key={log.auditId} className="p-4 text-xs flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="font-semibold text-[#6652ED] dark:text-[#B3A7FF]">
                    {log.action.replace(/_/g, ' ')}
                  </span>
                  <div className="text-[#25243A] dark:text-[#F4F3FF] mt-0.5">{log.details}</div>
                  <div className="text-[11px] text-[#85839A] mt-0.5">
                    By {log.actorName} ({log.actorRole === 'MANAGER' ? 'Manager' : 'Employee'})
                  </div>
                </div>
                <span className="font-mono-num text-[11px] text-[#85839A]">
                  {new Date(log.occurredAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
                </span>
              </div>
            ))
          )}
        </div>
      )}

      <ResponsibilityModal
        open={modalOpen}
        mode={modalMode}
        editingResponsibility={editingResp}
        onClose={() => {
          setModalOpen(false);
          setEditingResp(null);
        }}
        onSaved={() => {
          loadData();
          onMutated();
        }}
      />

      <ResponsibilityCycleDrawer
        cycle={selectedCycle}
        onClose={() => setSelectedCycle(null)}
        onMutated={() => {
          loadData();
          onMutated();
        }}
      />
    </div>
  );
};
