import React, { useCallback, useEffect, useState } from 'react';
import { CalendarClock, CheckCircle2, Download, ExternalLink, Paperclip, XCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import type { TaskDeadlineExtensionRequest } from '../types/workhub';

interface DeadlineExtensionsViewProps {
  refreshSignal: number;
  onOpenTask: (taskId: string) => void;
  onMutated: () => void;
}

function formatIST(iso: string): string {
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

export const DeadlineExtensionsView: React.FC<DeadlineExtensionsViewProps> = ({
  refreshSignal,
  onOpenTask,
  onMutated,
}) => {
  const { user, refreshNotifications } = useAuth();
  const [statusFilter, setStatusFilter] = useState('PENDING');
  const [requests, setRequests] = useState<TaskDeadlineExtensionRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAllDeadlineExtensions(statusFilter);
      setRequests(res.requests);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load extension requests.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  const handleReview = async (reqId: string, decision: 'APPROVE' | 'REJECT') => {
    if (decision === 'REJECT' && comment.trim().length < 3) {
      setError('Please provide a reason before rejecting this request.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.reviewDeadlineExtension(reqId, {
        decision,
        comment: comment.trim() || undefined,
      });
      setReviewingId(null);
      setComment('');
      setNotice(decision === 'APPROVE' ? 'Extension approved.' : 'Extension rejected.');
      await Promise.all([load(), refreshNotifications()]);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to review extension request.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async (attachmentId: string, filename: string) => {
    try {
      await api.downloadProofAttachment(attachmentId, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download proof attachment.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#25243A] dark:text-[#F4F3FF]">
            Task Deadline Extension Requests
          </h1>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-1">
            Review employee extension requests and audit immutable manager direct extensions.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {[
          ['PENDING', 'Pending'],
          ['APPROVED', 'Approved'],
          ['REJECTED', 'Rejected'],
          ['MANAGER_DIRECT', 'Manager Direct'],
          ['ALL', 'All History'],
        ].map(([val, label]) => (
          <button
            key={val}
            type="button"
            onClick={() => setStatusFilter(val)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
              statusFilter === val
                ? 'bg-[#6652ED] text-white border-[#6652ED]'
                : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48] text-[#54526D] dark:text-[#B3B0CA]'
            }`}
          >
            {label}
          </button>
        ))}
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

      {loading ? (
        <div className="h-28 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] animate-pulse" />
      ) : requests.length === 0 ? (
        <div className="p-10 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-center text-xs text-[#85839A]">
          No deadline extension entries found for this filter.
        </div>
      ) : (
        <div className="space-y-3">
          {requests.map((item) => {
            const isReviewing = reviewingId === item.requestId;
            return (
              <div
                key={item.requestId}
                className="p-4 rounded-2xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <CalendarClock className="w-4 h-4 text-[#6652ED] shrink-0" />
                    <button
                      type="button"
                      onClick={() => onOpenTask(item.taskId)}
                      className="font-bold text-sm text-[#25243A] dark:text-[#F4F3FF] hover:text-[#6652ED] inline-flex items-center gap-1 truncate"
                    >
                      {item.taskTitle || item.taskId}
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    </button>
                  </div>
                  <span className="font-mono-num text-[11px] text-[#85839A]">{formatIST(item.createdAt)}</span>
                </div>

                <div className="text-[#54526D] dark:text-[#B3B0CA]">
                  Requested by <strong className="text-[#25243A] dark:text-[#F4F3FF]">{item.requestedByName}</strong> ·{' '}
                  {formatIST(item.previousDeadlineAt)} →{' '}
                  <strong className="text-[#6652ED] dark:text-[#B3A7FF]">
                    {formatIST(item.approvedDeadlineAt || item.requestedDeadlineAt)}
                  </strong>
                </div>

                <p className="text-[#25243A] dark:text-[#F4F3FF] whitespace-pre-wrap">
                  Reason: {item.reason}
                </p>

                {item.attachmentId && (
                  <button
                    type="button"
                    onClick={() => handleDownload(item.attachmentId!, item.attachmentFilename || 'extension-proof')}
                    className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#6652ED] hover:underline"
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                    {item.attachmentFilename || 'Download Proof'}
                    <Download className="w-3 h-3" />
                  </button>
                )}

                {item.reviewComment && item.status !== 'MANAGER_DIRECT' && (
                  <div className="text-[11px] text-[#85839A] pt-1 border-t border-[#EAE7F7] dark:border-[#2E2B48]">
                    Reviewed by {item.reviewedByName || 'Manager'}: {item.reviewComment}
                  </div>
                )}

                {item.status === 'PENDING' && item.requestedBy !== user?.userId && (
                  <div className="pt-2 border-t border-[#EAE7F7] dark:border-[#2E2B48]">
                    {isReviewing ? (
                      <div className="space-y-2">
                        <input
                          type="text"
                          value={comment}
                          onChange={(e) => setComment(e.target.value)}
                          placeholder="Optional note for approval, mandatory reason for rejection..."
                          className="w-full px-3 py-2 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48]"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setReviewingId(null);
                              setComment('');
                            }}
                            className="px-3 py-1.5 rounded-lg border border-[#EAE7F7] dark:border-[#2E2B48]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReview(item.requestId, 'REJECT')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReview(item.requestId, 'APPROVE')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Approve
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setReviewingId(item.requestId)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#6652ED] hover:bg-[#5142B9] text-white font-semibold"
                      >
                        Review Request
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
