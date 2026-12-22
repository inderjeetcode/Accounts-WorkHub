import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileCheck2,
  Paperclip,
  Send,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { formatBytesCompact, PROOF_ACCEPT_ATTR, readProofFileToPayload } from '../lib/proofFile';
import type { ResponsibilityCycleStatus, ResponsibilityCycleView } from '../types/workhub';

interface ResponsibilityCycleDrawerProps {
  cycle: ResponsibilityCycleView | null;
  onClose: () => void;
  onMutated: () => void;
}

export const CycleStatusBadge: React.FC<{ status: ResponsibilityCycleStatus; isOverdue?: boolean }> = ({
  status,
  isOverdue,
}) => {
  const effective = status === 'PENDING' && isOverdue ? 'OVERDUE' : status;
  const styles: Record<ResponsibilityCycleStatus, { cls: string; label: string }> = {
    PENDING: {
      cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/70 dark:text-slate-300 dark:border-slate-700',
      label: 'Pending',
    },
    SUBMITTED_FOR_APPROVAL: {
      cls: 'bg-[#F5F2FF] text-[#6652ED] border-[#6652ED]/25 dark:bg-[#26233D] dark:text-[#B3A7FF]',
      label: 'Submitted',
    },
    APPROVED: {
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50',
      label: 'Approved',
    },
    REJECTED: {
      cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/50',
      label: 'Rejected',
    },
    OVERDUE: {
      cls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800/50',
      label: 'Overdue',
    },
  };
  const cfg = styles[effective];
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold whitespace-nowrap ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
};

function formatIST(iso: string | undefined): string {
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

export const ResponsibilityCycleDrawer: React.FC<ResponsibilityCycleDrawerProps> = ({
  cycle,
  onClose,
  onMutated,
}) => {
  const { user, refreshNotifications } = useAuth();
  const isManager = user?.role === 'MANAGER';

  const [completionNotes, setCompletionNotes] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [reviewComment, setReviewComment] = useState('');
  const [reviewing, setReviewing] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setCompletionNotes('');
    setProofFile(null);
    setReviewComment('');
    setError(null);
    setNotice(null);
  }, [cycle?.cycleId]);

  if (!cycle) return null;

  const isOwner = cycle.employeeId === user?.userId;
  const canSubmit =
    (isOwner || isManager) &&
    (cycle.status === 'PENDING' || cycle.status === 'OVERDUE' || cycle.status === 'REJECTED');
  const canReview =
    isManager && cycle.status === 'SUBMITTED_FOR_APPROVAL' && cycle.employeeId !== user?.userId;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (cycle.proofRequired && !proofFile) {
      setError('A supporting proof document is mandatory for this responsibility.');
      return;
    }
    setSubmitting(true);
    try {
      const proof = proofFile ? await readProofFileToPayload(proofFile) : undefined;
      await api.submitResponsibilityCycle(cycle.cycleId, {
        completionNotes: completionNotes.trim(),
        proof,
      });
      setNotice('Completion submitted for Manager approval.');
      await refreshNotifications();
      onMutated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit completion.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReview = async (decision: 'APPROVE' | 'REJECT') => {
    setError(null);
    setNotice(null);
    if (decision === 'REJECT' && reviewComment.trim().length < 3) {
      setError('A rejection reason is mandatory.');
      return;
    }
    setReviewing(true);
    try {
      await api.reviewResponsibilityCycle(cycle.cycleId, {
        decision,
        comment: reviewComment.trim() || undefined,
      });
      await refreshNotifications();
      onMutated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to review cycle.');
    } finally {
      setReviewing(false);
    }
  };

  const handleDownload = async (attachmentId: string, filename: string) => {
    setError(null);
    try {
      await api.downloadProofAttachment(attachmentId, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download proof file.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
      <div className="w-full max-w-xl bg-white dark:bg-[#1C1A2E] h-full border-l border-[#EAE7F7] dark:border-[#2E2B48] shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-mono-num text-xs text-[#85839A]">
              {cycle.periodLabel} · {cycle.frequency}
            </div>
            <h3 className="font-display text-base font-bold text-[#25243A] dark:text-[#F4F3FF] truncate">
              {cycle.responsibilityTitle}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#85839A] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]"
            aria-label="Close cycle drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          {notice && (
            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {/* Badges */}
          <div className="flex flex-wrap items-center gap-2">
            <CycleStatusBadge status={cycle.status} isOverdue={cycle.isOverdue} />
            <span
              className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                cycle.isMandatory
                  ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300'
                  : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800/60 dark:text-slate-300'
              }`}
            >
              {cycle.isMandatory ? 'Mandatory' : 'Optional'}
            </span>
            {cycle.proofRequired && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#6652ED]/25 bg-[#F5F2FF] dark:bg-[#26233D] text-[#6652ED] dark:text-[#B3A7FF] text-[11px] font-semibold">
                <FileCheck2 className="w-3 h-3" />
                Proof Required
              </span>
            )}
            <span className="px-2 py-0.5 rounded-md border border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] text-[#54526D] dark:text-[#B3B0CA]">
              {cycle.origin === 'SELF_ADDED' ? 'Self-Added' : 'Manager Assigned'}
            </span>
          </div>

          {/* Info Grid */}
          <div className="grid grid-cols-2 gap-3 p-4 rounded-2xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]">
            <div>
              <div className="text-[#85839A]">Employee</div>
              <div className="font-semibold mt-0.5">{cycle.employeeName}</div>
            </div>
            <div>
              <div className="text-[#85839A]">Department / Category</div>
              <div className="font-semibold mt-0.5">
                {cycle.departmentName} · {cycle.categoryName}
              </div>
            </div>
            <div>
              <div className="text-[#85839A]">Due Date & Time</div>
              <div className="font-mono-num font-semibold mt-0.5 inline-flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-[#6652ED]" />
                {formatIST(cycle.dueAt)}
              </div>
            </div>
            <div>
              <div className="text-[#85839A]">Attempts Submitted</div>
              <div className="font-mono-num font-semibold mt-0.5">{cycle.submissionCount}</div>
            </div>
          </div>

          {/* Instructions */}
          {(cycle.responsibilityDescription || cycle.instructions) && (
            <div className="space-y-2">
              {cycle.responsibilityDescription && (
                <div>
                  <div className="font-semibold text-[#85839A] mb-1">Description</div>
                  <p className="text-[#25243A] dark:text-[#F4F3FF] whitespace-pre-wrap leading-relaxed">
                    {cycle.responsibilityDescription}
                  </p>
                </div>
              )}
              {cycle.instructions && (
                <div>
                  <div className="font-semibold text-[#85839A] mb-1">Instructions</div>
                  <p className="text-[#25243A] dark:text-[#F4F3FF] whitespace-pre-wrap leading-relaxed">
                    {cycle.instructions}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Last Rejection Banner */}
          {cycle.status === 'REJECTED' && cycle.rejectionReason && (
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">Rejected by {cycle.rejectedByName || 'Manager'}</div>
                <p className="mt-0.5">{cycle.rejectionReason}</p>
                <div className="mt-1 text-[11px] opacity-80">
                  Please address the feedback and resubmit below. Previous submissions remain preserved.
                </div>
              </div>
            </div>
          )}

          {/* Submit / Resubmit Form */}
          {canSubmit && (
            <form
              onSubmit={handleSubmit}
              className="p-4 rounded-2xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#6652ED]/30 space-y-3"
            >
              <div className="font-bold text-[#25243A] dark:text-[#F4F3FF]">
                {cycle.status === 'REJECTED' ? 'Resubmit Completion for Approval' : 'Submit Completion for Approval'}
              </div>
              <div>
                <label className="block font-medium text-[#85839A] mb-1">Completion Notes</label>
                <textarea
                  rows={3}
                  value={completionNotes}
                  onChange={(e) => setCompletionNotes(e.target.value)}
                  placeholder="Summarize completed work, reconciliation figures, voucher/filing reference..."
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
                />
              </div>
              <div>
                <label className="block font-medium text-[#85839A] mb-1">
                  Proof Document {cycle.proofRequired ? '(Mandatory *)' : '(Optional)'} — PDF, XLSX, XLS, CSV, JPG, JPEG, PNG (max 5 MB)
                </label>
                <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-dashed border-[#6652ED]/40 bg-white dark:bg-[#1C1A2E] cursor-pointer hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]">
                  <Upload className="w-4 h-4 text-[#6652ED]" />
                  <span className="font-medium text-[#25243A] dark:text-[#F4F3FF] truncate">
                    {proofFile ? `${proofFile.name} (${formatBytesCompact(proofFile.size)})` : 'Choose proof file'}
                  </span>
                  <input
                    type="file"
                    accept={PROOF_ACCEPT_ATTR}
                    onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-50 text-white font-semibold"
              >
                <Send className="w-4 h-4" />
                {submitting ? 'Submitting...' : 'Submit for Approval'}
              </button>
            </form>
          )}

          {/* Manager Approval Controls */}
          {canReview && (
            <div className="p-4 rounded-2xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#6652ED]/30 space-y-3">
              <div className="font-bold text-[#25243A] dark:text-[#F4F3FF]">
                Manager Approval Review
              </div>
              <textarea
                rows={2}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder="Optional approval remark, mandatory reason when rejecting..."
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={reviewing}
                  onClick={() => handleReview('REJECT')}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold"
                >
                  <XCircle className="w-4 h-4" />
                  Reject
                </button>
                <button
                  type="button"
                  disabled={reviewing}
                  onClick={() => handleReview('APPROVE')}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Approve
                </button>
              </div>
            </div>
          )}

          {/* Self-approval prevention notice */}
          {isManager && cycle.status === 'SUBMITTED_FOR_APPROVAL' && cycle.employeeId === user?.userId && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-amber-700 dark:text-amber-300 flex items-center gap-2">
              <Clock className="w-4 h-4 shrink-0" />
              Self-approval is blocked. Another Manager must review your submission.
            </div>
          )}

          {/* Submission History */}
          <div className="space-y-2.5">
            <div className="font-bold text-[#25243A] dark:text-[#F4F3FF]">
              Submission History ({cycle.submissions.length})
            </div>
            {cycle.submissions.length === 0 ? (
              <div className="py-4 text-center text-[#85839A]">No submissions recorded for this cycle yet.</div>
            ) : (
              cycle.submissions.map((sub) => (
                <div
                  key={sub.submissionId}
                  className="p-3.5 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#25243A] dark:text-[#F4F3FF]">
                      Attempt #{sub.attemptNumber} ·{' '}
                      <span
                        className={
                          sub.status === 'APPROVED'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : sub.status === 'REJECTED'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-[#6652ED] dark:text-[#B3A7FF]'
                        }
                      >
                        {sub.status}
                      </span>
                    </span>
                    <span className="font-mono-num text-[11px] text-[#85839A]">
                      {formatIST(sub.submittedAt)}
                    </span>
                  </div>
                  {sub.completionNotes && (
                    <p className="text-[#25243A] dark:text-[#F4F3FF] whitespace-pre-wrap">
                      {sub.completionNotes}
                    </p>
                  )}
                  {sub.attachment && (
                    <button
                      type="button"
                      onClick={() => handleDownload(sub.attachment!.attachmentId, sub.attachment!.originalFilename)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-[#6652ED] font-semibold hover:bg-[#F5F2FF]"
                    >
                      <Paperclip className="w-3.5 h-3.5" />
                      {sub.attachment.originalFilename}
                      <span className="text-[#85839A] font-normal">
                        ({formatBytesCompact(sub.attachment.byteSize)})
                      </span>
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {sub.reviewComment && (
                    <div className="pt-1.5 border-t border-[#EAE7F7] dark:border-[#2E2B48] text-[11px] text-[#85839A]">
                      Reviewed by {sub.reviewedByName || 'Manager'}: {sub.reviewComment}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
