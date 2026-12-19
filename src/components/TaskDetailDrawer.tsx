import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Edit3,
  History,
  Lock,
  MessageSquare,
  Play,
  Repeat,
  RotateCcw,
  Send,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { describeRecurrenceRule } from '../lib/recurrenceFormat';
import type { ActivityLog, RecurringRule, TaskComment, TaskStatus, TaskView } from '../types/workhub';
import { PriorityBadge, StatusBadge, UserAvatar } from './BadgeHelpers';

interface TaskDetailDrawerProps {
  taskId: string | null;
  onClose: () => void;
  onEdit: (task: TaskView) => void;
  onMutated: () => void;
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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [posting, setPosting] = useState(false);
  const [activeTab, setActiveTab] = useState<'comments' | 'activity'>('comments');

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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load task details.');
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  if (!taskId) return null;

  const handleStatusChange = async (nextStatus: TaskStatus) => {
    if (!task) return;
    setError(null);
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

  const canDelete =
    task && (isManager || (!task.isLocked && !task.isRecurring && task.createdBy === user?.userId));
  const canEdit =
    task && (isManager || (!task.isLocked && task.createdBy === user?.userId));

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
      <div className="w-full max-w-xl bg-white dark:bg-[#1C1A2E] h-full border-l border-[#EAE7F7] dark:border-[#2E2B48] shadow-2xl flex flex-col">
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
                        onClick={() => handleStatusChange('IN_PROGRESS')}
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
                  {task.completedAt && (
                    <div>
                      <div className="text-[#85839A] dark:text-[#A3A0BC] mb-1">Completed Timestamp</div>
                      <div className="font-mono-num font-medium">
                        {new Date(task.completedAt).toLocaleString()}
                      </div>
                    </div>
                  )}
                </div>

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

                {/* Comments & Activity Tabs */}
                <div>
                  <div className="flex items-center gap-2 border-b border-[#EAE7F7] dark:border-[#2E2B48] mb-4">
                    <button
                      type="button"
                      onClick={() => setActiveTab('comments')}
                      className={`pb-2.5 px-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 ${
                        activeTab === 'comments'
                          ? 'border-[#6652ED] text-[#6652ED]'
                          : 'border-transparent text-[#85839A]'
                      }`}
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Work Updates & Remarks ({comments.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('activity')}
                      className={`pb-2.5 px-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 ${
                        activeTab === 'activity'
                          ? 'border-[#6652ED] text-[#6652ED]'
                          : 'border-transparent text-[#85839A]'
                      }`}
                    >
                      <History className="w-3.5 h-3.5" />
                      Activity History ({activity.length})
                    </button>
                  </div>

                  {activeTab === 'comments' ? (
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
                  ) : (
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
