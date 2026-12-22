import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  History,
  Lock,
  MessageSquare,
  Paperclip,
  Play,
  Repeat,
  RotateCcw,
  Send,
  Timer,
  Trash2,
  Unlock,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { PROOF_ACCEPT_ATTR, readProofFileToPayload } from '../lib/proofFile';
import { describeRecurrenceRule } from '../lib/recurrenceFormat';
import type {
  ActivityLog,
  RecurringRule,
  TaskComment,
  TaskDeadlineExtensionRequest,
  TaskStatus,
  TaskView,
} from '../types/workhub';
import {
  DeadlineStatusBadge,
  formatDurationCompact,
  PriorityBadge,
  StatusBadge,
  UserAvatar,
} from './BadgeHelpers';

interface TaskDetailDrawerProps {
  taskId: string | null;
  onClose: () => void;
  onEdit: (task: TaskView) => void;
  onMutated: () => void;
}

function formatDateTimeIST(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })} IST`;
}

function addDaysISO(baseIso: string | null | undefined, days: number): string {
  const d = baseIso ? new Date(baseIso) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  d.setDate(d.getDate() + days);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export const TaskDetailDrawer: React.FC<TaskDetailDrawerProps> = ({
  taskId,
  onClose,
  onEdit,
  onMutated,
}) => {
  const { user, refreshNotifications } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [task, setTask] = useState<TaskView | null>(null);
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [activity, setActivity] = useState<ActivityLog[]>([]);
  const [rule, setRule] = useState<RecurringRule | null>(null);
  const [extensions, setExtensions] = useState<TaskDeadlineExtensionRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [posting, setPosting] = useState(false);
  const [activeTab, setActiveTab] = useState<'comments' | 'extensions' | 'activity'>('comments');

  // Extension request (employee) state
  const [extFormOpen, setExtFormOpen] = useState(false);
  const [extDate, setExtDate] = useState('');
  const [extTime, setExtTime] = useState('18:00');
  const [extReason, setExtReason] = useState('');
  const [extFile, setExtFile] = useState<File | null>(null);
  const [extSubmitting, setExtSubmitting] = useState(false);

  // Manager direct extension state
  const [mgrExtOpen, setMgrExtOpen] = useState(false);
  const [mgrExtDate, setMgrExtDate] = useState('');
  const [mgrExtTime, setMgrExtTime] = useState('18:00');
  const [mgrExtReason, setMgrExtReason] = useState('');
  const [mgrExtSubmitting, setMgrExtSubmitting] = useState(false);

  // Inline review of pending extension request
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);

  const loadDetails = useCallback(async () => {
    if (!taskId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getTaskDetails(taskId);
      setTask(res.task);
      setComments(res.comments);
      setActivity(res.activity);
      setRule(res.rule);
      setExtensions(res.extensionRequests ?? []);
      const baseDeadline = res.task.currentDeadlineAt || res.task.timeline?.currentDeadlineAt || null;
      const suggested = addDaysISO(baseDeadline, 2);
      setExtDate((prev) => prev || suggested);
      setMgrExtDate((prev) => prev || suggested);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load task details.');
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    setExtFormOpen(false);
    setMgrExtOpen(false);
    setReviewingId(null);
    setReviewComment('');
    setNotice(null);
    setExtFile(null);
    setExtReason('');
    setMgrExtReason('');
    loadDetails();
  }, [loadDetails]);

  if (!taskId) return null;

  const handleStartWork = async () => {
    if (!task) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.startWorkTask(task.taskId);
      setNotice(
        res.alreadyStarted
          ? 'Work was already started; original start timestamp preserved.'
          : 'Work started and actual start timestamp recorded.'
      );
      await Promise.all([loadDetails(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start work on this task.');
    }
  };

  const handleStatusChange = async (nextStatus: TaskStatus) => {
    if (!task) return;
    setError(null);
    setNotice(null);
    try {
      await api.updateTask(task.taskId, { status: nextStatus });
      await Promise.all([loadDetails(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const handleToggleLock = async () => {
    if (!task || !isManager) return;
    try {
      await api.updateTask(task.taskId, { isLocked: !task.isLocked });
      await loadDetails();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lock state.');
    }
  };

  const handleDelete = async () => {
    if (!task) return;
    try {
      await api.deleteTask(task.taskId);
      onMutated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete task.');
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task || !commentText.trim()) return;
    setPosting(true);
    try {
      await api.addTaskComment(task.taskId, commentText.trim());
      setCommentText('');
      await Promise.all([loadDetails(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add comment.');
    } finally {
      setPosting(false);
    }
  };

  const handleSubmitExtensionRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task) return;
    if (!extDate) {
      setError('Please select the requested new deadline date.');
      return;
    }
    if (extReason.trim().length < 3) {
      setError('Please provide a reason for requesting a deadline extension.');
      return;
    }
    setExtSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const attachment = extFile ? await readProofFileToPayload(extFile) : undefined;
      await api.requestDeadlineExtension(task.taskId, {
        requestedDeadlineDate: extDate,
        requestedDeadlineTime: extTime || '18:00',
        reason: extReason.trim(),
        attachment,
      });
      setExtFormOpen(false);
      setExtReason('');
      setExtFile(null);
      setActiveTab('extensions');
      setNotice('Deadline extension request submitted for Manager review.');
      await Promise.all([loadDetails(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit extension request.');
    } finally {
      setExtSubmitting(false);
    }
  };

  const handleManagerDirectExtend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task) return;
    if (!mgrExtDate) {
      setError('Please select the new deadline date.');
      return;
    }
    if (mgrExtReason.trim().length < 3) {
      setError('A mandatory reason is required for direct deadline extension.');
      return;
    }
    setMgrExtSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await api.managerExtendTaskDeadline(task.taskId, {
        newDeadlineDate: mgrExtDate,
        newDeadlineTime: mgrExtTime || '18:00',
        reason: mgrExtReason.trim(),
      });
      setMgrExtOpen(false);
      setMgrExtReason('');
      setActiveTab('extensions');
      setNotice('Task deadline extended and recorded in immutable history.');
      await Promise.all([loadDetails(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to extend task deadline.');
    } finally {
      setMgrExtSubmitting(false);
    }
  };

  const handleReviewExtension = async (reqItem: TaskDeadlineExtensionRequest, decision: 'APPROVE' | 'REJECT') => {
    if (decision === 'REJECT' && reviewComment.trim().length < 3) {
      setError('Please provide a reason before rejecting this extension request.');
      return;
    }
    setReviewBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.reviewDeadlineExtension(reqItem.requestId, {
        decision,
        comment: reviewComment.trim() || undefined,
      });
      setReviewingId(null);
      setReviewComment('');
      setNotice(
        decision === 'APPROVE'
          ? 'Extension request approved and current deadline updated.'
          : 'Extension request rejected.'
      );
      await Promise.all([loadDetails(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process extension review.');
    } finally {
      setReviewBusy(false);
    }
  };

  const handleDownloadAttachment = async (attachmentId: string, filename: string) => {
    setError(null);
    try {
      await api.downloadProofAttachment(attachmentId, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download attachment.');
    }
  };

  const canDelete =
    task && (isManager || (!task.isLocked && !task.isRecurring && task.createdBy === user?.userId));
  const canEdit =
    task && (isManager || (!task.isLocked && task.createdBy === user?.userId));
  const hasPendingExtension = extensions.some((x) => x.status === 'PENDING');
  const canRequestExtension =
    task &&
    task.status !== 'COMPLETED' &&
    task.assignedTo === user?.userId &&
    !hasPendingExtension;
  const tl = task?.timeline;
  const effectiveOriginalDeadline =
    task?.originalDeadlineAt || tl?.originalDeadlineAt || null;
  const effectiveCurrentDeadline =
    task?.currentDeadlineAt || tl?.currentDeadlineAt || null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white dark:bg-[#1C1A2E] h-full border-l border-[#EAE7F7] dark:border-[#2E2B48] shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-mono-num text-xs text-[#85839A] dark:text-[#A3A0BC]">
              {task?.taskId || 'Loading...'}
            </div>
            <h3 className="font-display text-base font-bold text-[#25243A] dark:text-[#F4F3FF] truncate">
              {task?.title || 'Task Details'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#85839A] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
            aria-label="Close task drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          {notice && (
            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-700 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {loading && !task ? (
            <div className="space-y-3">
              <div className="h-6 bg-[#F5F2FF] dark:bg-[#26233D] rounded-lg animate-pulse w-3/4" />
              <div className="h-24 bg-[#F5F2FF] dark:bg-[#26233D] rounded-xl animate-pulse" />
            </div>
          ) : (
            task && (
              <>
                {/* Badges & Quick Status Actions */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <PriorityBadge priority={task.priority} />
                    <StatusBadge status={task.status} isOverdue={task.isOverdue} />
                    <DeadlineStatusBadge status={task.deadlineStatus} />
                    {task.isLocked && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                        <Lock className="w-3.5 h-3.5" />
                        Locked
                      </span>
                    )}
                    {task.isRecurring && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#6652ED] dark:text-[#A89BFF]">
                        <Repeat className="w-3.5 h-3.5" />
                        {task.frequency}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {task.status === 'TO_DO' && (
                      <button
                        type="button"
                        onClick={handleStartWork}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#6652ED]/30 bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] dark:text-[#B3A7FF] text-xs font-semibold hover:bg-[#EDE9FE]"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Start Work
                      </button>
                    )}
                    {task.status !== 'COMPLETED' ? (
                      <button
                        type="button"
                        onClick={() => handleStatusChange('COMPLETED')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Mark Completed
                      </button>
                    ) : (
                      isManager && (
                        <button
                          type="button"
                          onClick={() => handleStatusChange('TO_DO')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reopen Task
                        </button>
                      )
                    )}
                  </div>
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-2 gap-4 p-4 rounded-2xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs">
                  <div>
                    <div className="text-[#85839A] dark:text-[#A3A0BC] mb-1">Assigned Employee</div>
                    <div className="flex items-center gap-2 font-semibold">
                      <UserAvatar name={task.assignedToName} size="sm" />
                      <span>{task.assignedToName}</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[#85839A] dark:text-[#A3A0BC] mb-1">Category & Department</div>
                    <div className="font-semibold">
                      {task.categoryName} · {task.departmentName}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#85839A] dark:text-[#A3A0BC] mb-1">Current Due Date</div>
                    <div className="font-mono-num font-semibold flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[#6652ED]" />
                      {task.dueDate}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#85839A] dark:text-[#A3A0BC] mb-1">Original Scheduled Date</div>
                    <div className="font-mono-num font-semibold flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[#85839A]" />
                      {task.originalDueDate}
                      {task.carriedForwardCount > 0 && (
                        <span className="text-amber-600 dark:text-amber-400">
                          (Shifted +{task.carriedForwardCount}d)
                        </span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#85839A] dark:text-[#A3A0BC] mb-1">Created By</div>
                    <div className="font-medium">{task.createdByName}</div>
                  </div>
                  <div>
                    <div className="text-[#85839A] dark:text-[#A3A0BC] mb-1">Estimated Duration</div>
                    <div className="font-mono-num font-medium">
                      {tl?.estimatedDurationLabel || 'Not specified'}
                    </div>
                  </div>
                </div>

                {/* Task Timeline Panel */}
                <div className="p-4 rounded-2xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#25243A] dark:text-[#F4F3FF]">
                      <Timer className="w-4 h-4 text-[#6652ED]" />
                      Task Timeline & Deadline Tracking
                    </div>
                    <DeadlineStatusBadge status={task.deadlineStatus} />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                      <div className="text-[#85839A] dark:text-[#A3A0BC]">Created At</div>
                      <div className="font-mono-num font-semibold mt-0.5">{formatDateTimeIST(task.createdAt)}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                      <div className="text-[#85839A] dark:text-[#A3A0BC]">Actual Started</div>
                      <div className="font-mono-num font-semibold mt-0.5">
                        {task.actualStartAt ? formatDateTimeIST(task.actualStartAt) : 'Not started yet'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                      <div className="text-[#85839A] dark:text-[#A3A0BC]">Original Deadline (Permanent)</div>
                      <div className="font-mono-num font-semibold mt-0.5">
                        {effectiveOriginalDeadline ? formatDateTimeIST(effectiveOriginalDeadline) : task.originalDueDate}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                      <div className="text-[#85839A] dark:text-[#A3A0BC]">Current Approved Deadline</div>
                      <div className="font-mono-num font-semibold mt-0.5 text-[#6652ED] dark:text-[#B3A7FF]">
                        {effectiveCurrentDeadline ? formatDateTimeIST(effectiveCurrentDeadline) : task.dueDate}
                      </div>
                    </div>
                    {task.completedAt && (
                      <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] sm:col-span-2">
                        <div className="text-[#85839A] dark:text-[#A3A0BC]">Completed At</div>
                        <div className="font-mono-num font-semibold mt-0.5">{formatDateTimeIST(task.completedAt)}</div>
                      </div>
                    )}
                  </div>

                  {/* Live Durations Strip */}
                  <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                      <div className="text-[11px] text-[#85839A]">Time Remaining</div>
                      <div className="font-mono-num font-bold mt-0.5 text-[#25243A] dark:text-[#F4F3FF]">
                        {task.status === 'COMPLETED'
                          ? '—'
                          : tl?.remainingMs !== null && tl?.remainingMs !== undefined && tl.remainingMs >= 0
                            ? formatDurationCompact(tl.remainingMs)
                            : tl?.remainingMs !== null && tl?.remainingMs !== undefined
                              ? 'Overdue'
                              : 'No deadline'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                      <div className="text-[11px] text-[#85839A]">Elapsed Time</div>
                      <div className="font-mono-num font-bold mt-0.5 text-[#25243A] dark:text-[#F4F3FF]">
                        {formatDurationCompact(tl?.elapsedMs)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
                      <div className="text-[11px] text-[#85839A]">Delay Duration</div>
                      <div
                        className={`font-mono-num font-bold mt-0.5 ${
                          (tl?.delayMs ?? 0) > 0
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {(tl?.delayMs ?? 0) > 0 ? formatDurationCompact(tl?.delayMs) : 'On Track'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Extension Action Triggers */}
                {(canRequestExtension || hasPendingExtension || (isManager && task.status !== 'COMPLETED')) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {canRequestExtension && (
                      <button
                        type="button"
                        onClick={() => {
                          setExtFormOpen((o) => !o);
                          setMgrExtOpen(false);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#6652ED]/30 bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] dark:text-[#B3A7FF] text-xs font-semibold hover:bg-[#EDE9FE]"
                      >
                        <CalendarPlus className="w-3.5 h-3.5" />
                        Request Deadline Extension
                      </button>
                    )}
                    {hasPendingExtension && !isManager && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-xs font-medium text-amber-700 dark:text-amber-300">
                        <Clock className="w-3.5 h-3.5" />
                        Extension request pending Manager review
                      </span>
                    )}
                    {isManager && task.status !== 'COMPLETED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setMgrExtOpen((o) => !o);
                          setExtFormOpen(false);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold"
                      >
                        <CalendarPlus className="w-3.5 h-3.5" />
                        Extend Deadline
                      </button>
                    )}
                  </div>
                )}

                {/* Employee Extension Request Form */}
                {extFormOpen && (
                  <form
                    onSubmit={handleSubmitExtensionRequest}
                    className="p-4 rounded-2xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#6652ED]/30 space-y-3"
                  >
                    <div className="text-xs font-bold text-[#25243A] dark:text-[#F4F3FF]">
                      Request Deadline Extension
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-[#85839A] mb-1">
                          Requested New Date *
                        </label>
                        <input
                          type="date"
                          required
                          value={extDate}
                          onChange={(e) => setExtDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[#85839A] mb-1">
                          Time (IST)
                        </label>
                        <input
                          type="time"
                          value={extTime}
                          onChange={(e) => setExtTime(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#85839A] mb-1">
                        Reason for Extension *
                      </label>
                      <textarea
                        rows={2}
                        required
                        value={extReason}
                        onChange={(e) => setExtReason(e.target.value)}
                        placeholder="Explain why additional time is required..."
                        className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#85839A] mb-1">
                        Optional Supporting Proof (PDF, XLSX, XLS, CSV, JPG, PNG · max 5 MB)
                      </label>
                      <input
                        type="file"
                        accept={PROOF_ACCEPT_ATTR}
                        onChange={(e) => setExtFile(e.target.files?.[0] || null)}
                        className="block w-full text-xs text-[#54526D] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#F5F2FF] file:text-[#6652ED] file:font-semibold"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setExtFormOpen(false)}
                        className="px-3 py-1.5 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-medium"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={extSubmitting}
                        className="px-3.5 py-1.5 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-50 text-white text-xs font-semibold"
                      >
                        {extSubmitting ? 'Submitting...' : 'Submit Request'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Manager Direct Extension Form */}
                {mgrExtOpen && isManager && (
                  <form
                    onSubmit={handleManagerDirectExtend}
                    className="p-4 rounded-2xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#6652ED]/30 space-y-3"
                  >
                    <div className="text-xs font-bold text-[#25243A] dark:text-[#F4F3FF]">
                      Manager Direct Deadline Extension
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-[#85839A] mb-1">
                          New Deadline Date *
                        </label>
                        <input
                          type="date"
                          required
                          value={mgrExtDate}
                          onChange={(e) => setMgrExtDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[#85839A] mb-1">
                          Time (IST)
                        </label>
                        <input
                          type="time"
                          value={mgrExtTime}
                          onChange={(e) => setMgrExtTime(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[#85839A] mb-1">
                        Mandatory Reason *
                      </label>
                      <textarea
                        rows={2}
                        required
                        value={mgrExtReason}
                        onChange={(e) => setMgrExtReason(e.target.value)}
                        placeholder="Record reason for extending this deadline..."
                        className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setMgrExtOpen(false)}
                        className="px-3 py-1.5 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-medium"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={mgrExtSubmitting}
                        className="px-3.5 py-1.5 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-50 text-white text-xs font-semibold"
                      >
                        {mgrExtSubmitting ? 'Saving...' : 'Save Extension'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Description */}
                <div>
                  <div className="text-xs font-semibold text-[#85839A] dark:text-[#A3A0BC] mb-1.5">
                    Task Instructions
                  </div>
                  <p className="text-sm text-[#25243A] dark:text-[#F4F3FF] whitespace-pre-wrap leading-relaxed">
                    {task.description || 'No additional instructions provided.'}
                  </p>
                  {rule && (
                    <div className="mt-2 text-xs text-[#85839A] dark:text-[#A3A0BC]">
                      Recurrence Rule: {describeRecurrenceRule(rule)} · Start {rule.startDate}
                      {rule.endDate ? ` · Ends ${rule.endDate}` : ''}
                    </div>
                  )}
                </div>

                {/* Management Controls */}
                {(canEdit || canDelete || isManager) && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EAE7F7] dark:border-[#2E2B48]">
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => onEdit(task)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit Details
                      </button>
                    )}
                    {isManager && (
                      <button
                        type="button"
                        onClick={handleToggleLock}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-semibold hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
                      >
                        {task.isLocked ? (
                          <>
                            <Unlock className="w-3.5 h-3.5" />
                            Unlock Task
                          </>
                        ) : (
                          <>
                            <Lock className="w-3.5 h-3.5" />
                            Lock Task
                          </>
                        )}
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={handleDelete}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-950/30 ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    )}
                  </div>
                )}

                {/* Comments / Extensions / Activity Tabs */}
                <div>
                  <div className="flex items-center gap-2 border-b border-[#EAE7F7] dark:border-[#2E2B48] mb-4 overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setActiveTab('comments')}
                      className={`pb-2.5 px-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                        activeTab === 'comments'
                          ? 'border-[#6652ED] text-[#6652ED]'
                          : 'border-transparent text-[#85839A]'
                      }`}
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Updates ({comments.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('extensions')}
                      className={`pb-2.5 px-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                        activeTab === 'extensions'
                          ? 'border-[#6652ED] text-[#6652ED]'
                          : 'border-transparent text-[#85839A]'
                      }`}
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                      Extensions ({extensions.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('activity')}
                      className={`pb-2.5 px-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                        activeTab === 'activity'
                          ? 'border-[#6652ED] text-[#6652ED]'
                          : 'border-transparent text-[#85839A]'
                      }`}
                    >
                      <History className="w-3.5 h-3.5" />
                      Activity ({activity.length})
                    </button>
                  </div>

                  {activeTab === 'comments' && (
                    <div className="space-y-4">
                      <form onSubmit={handlePostComment} className="flex gap-2">
                        <input
                          type="text"
                          value={commentText}
                          onChange={(e) => setCommentText(e.target.value)}
                          placeholder="Add work update, delay reason, or completion remark..."
                          className="flex-1 px-3.5 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs focus:outline-none focus:ring-2 focus:ring-[#6652ED]/30"
                        />
                        <button
                          type="submit"
                          disabled={posting || !commentText.trim()}
                          className="px-3.5 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Post
                        </button>
                      </form>

                      {comments.length === 0 ? (
                        <div className="text-xs text-[#85839A] py-4 text-center">
                          No comments or work updates yet.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {comments.map((c) => (
                            <div
                              key={c.commentId}
                              className="p-3.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
                            >
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <span className="text-xs font-semibold">
                                  {c.userName}{' '}
                                  <span className="text-[11px] font-normal text-[#85839A]">
                                    · {c.userRole === 'MANAGER' ? 'Manager' : 'Team Member'}
                                  </span>
                                </span>
                                <span className="font-mono-num text-[11px] text-[#85839A]">
                                  {new Date(c.createdAt).toLocaleString()}
                                </span>
                              </div>
                              <p className="text-xs text-[#25243A] dark:text-[#F4F3FF] whitespace-pre-wrap">
                                {c.message}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {activeTab === 'extensions' && (
                    <div className="space-y-3">
                      <div className="p-3 rounded-xl bg-[#F5F2FF]/70 dark:bg-[#26233D]/60 border border-[#6652ED]/20 text-xs flex items-center justify-between gap-2">
                        <span className="font-medium text-[#54526D] dark:text-[#B3B0CA]">
                          Permanent Original Deadline
                        </span>
                        <span className="font-mono-num font-bold text-[#25243A] dark:text-[#F4F3FF]">
                          {effectiveOriginalDeadline ? formatDateTimeIST(effectiveOriginalDeadline) : task.originalDueDate}
                        </span>
                      </div>

                      {extensions.length === 0 ? (
                        <div className="text-xs text-[#85839A] py-5 text-center">
                          No deadline extension requests or manager extensions recorded.
                        </div>
                      ) : (
                        extensions.map((extItem) => {
                          const statusCls =
                            extItem.status === 'APPROVED'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50'
                              : extItem.status === 'REJECTED'
                                ? 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800/50'
                                : extItem.status === 'MANAGER_DIRECT'
                                  ? 'bg-[#F5F2FF] text-[#6652ED] border-[#6652ED]/25 dark:bg-[#26233D] dark:text-[#B3A7FF]'
                                  : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/50';
                          const statusLabel =
                            extItem.status === 'MANAGER_DIRECT'
                              ? 'Manager Direct'
                              : extItem.status === 'PENDING'
                                ? 'Pending Review'
                                : extItem.status === 'APPROVED'
                                  ? 'Approved'
                                  : 'Rejected';
                          const isReviewing = reviewingId === extItem.requestId;

                          return (
                            <div
                              key={extItem.requestId}
                              className="p-3.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] space-y-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${statusCls}`}>
                                  {statusLabel}
                                </span>
                                <span className="font-mono-num text-[11px] text-[#85839A]">
                                  {formatDateTimeIST(extItem.createdAt)}
                                </span>
                              </div>
                              <div className="text-[#25243A] dark:text-[#F4F3FF] font-medium">
                                {extItem.requestedByName} · {formatDateTimeIST(extItem.previousDeadlineAt)} →{' '}
                                <span className="text-[#6652ED] dark:text-[#B3A7FF]">
                                  {formatDateTimeIST(extItem.approvedDeadlineAt || extItem.requestedDeadlineAt)}
                                </span>
                              </div>
                              <p className="text-[#54526D] dark:text-[#B3B0CA] whitespace-pre-wrap">
                                Reason: {extItem.reason}
                              </p>
                              {extItem.attachmentId && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDownloadAttachment(
                                      extItem.attachmentId!,
                                      extItem.attachmentFilename || 'extension-proof'
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#6652ED] hover:underline"
                                >
                                  <Paperclip className="w-3.5 h-3.5" />
                                  {extItem.attachmentFilename || 'Download Proof'}
                                  <Download className="w-3 h-3" />
                                </button>
                              )}
                              {extItem.reviewComment && extItem.status !== 'MANAGER_DIRECT' && (
                                <div className="pt-1 border-t border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] text-[#85839A]">
                                  Reviewed by {extItem.reviewedByName || 'Manager'}: {extItem.reviewComment}
                                </div>
                              )}
                              {isManager && extItem.status === 'PENDING' && extItem.requestedBy !== user?.userId && (
                                <div className="pt-2 border-t border-[#EAE7F7] dark:border-[#2E2B48] space-y-2">
                                  {isReviewing ? (
                                    <>
                                      <input
                                        type="text"
                                        value={reviewComment}
                                        onChange={(e) => setReviewComment(e.target.value)}
                                        placeholder="Optional approval note, mandatory reason for rejection..."
                                        className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                                      />
                                      <div className="flex items-center justify-end gap-2">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setReviewingId(null);
                                            setReviewComment('');
                                          }}
                                          className="px-2.5 py-1 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48] text-[11px]"
                                        >
                                          Cancel
                                        </button>
                                        <button
                                          type="button"
                                          disabled={reviewBusy}
                                          onClick={() => handleReviewExtension(extItem, 'REJECT')}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold"
                                        >
                                          <XCircle className="w-3.5 h-3.5" />
                                          Reject
                                        </button>
                                        <button
                                          type="button"
                                          disabled={reviewBusy}
                                          onClick={() => handleReviewExtension(extItem, 'APPROVE')}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                                        >
                                          <CheckCircle2 className="w-3.5 h-3.5" />
                                          Approve
                                        </button>
                                      </div>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setReviewingId(extItem.requestId)}
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#6652ED] hover:bg-[#5142B9] text-white text-[11px] font-semibold"
                                    >
                                      Review Request
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}

                  {activeTab === 'activity' && (
                    <div className="space-y-2.5">
                      {activity.map((log) => (
                        <div
                          key={log.logId}
                          className="p-3 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#6652ED] dark:text-[#A89BFF]">
                              {log.action.replace(/_/g, ' ')}
                            </span>
                            <span className="font-mono-num text-[11px] text-[#85839A]">
                              {new Date(log.timestamp).toLocaleString()}
                            </span>
                          </div>
                          <div className="text-[#25243A] dark:text-[#F4F3FF] mt-1">{log.changes}</div>
                          <div className="text-[11px] text-[#85839A] mt-0.5">By {log.userName}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
};

