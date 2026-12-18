import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  DatabaseBackup,
  Download,
  Eye,
  History,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  BackupHistoryRecord,
  BackupPreviewResponse,
  BackupRestoreResponse,
  RestoreMode,
} from '../types/workhub';

const MAX_CLIENT_BACKUP_BYTES = 10 * 1024 * 1024; // 10 MB

interface BackupRestoreSectionProps {
  onWorkspaceRestored: () => Promise<void>;
}

type ValidationStage = 'idle' | 'reading' | 'ready' | 'validating' | 'validated' | 'error';

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not recorded yet';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function operationLabel(op: BackupHistoryRecord['operationType']): string {
  switch (op) {
    case 'EXPORT':
      return 'Backup Export';
    case 'SAFETY_BACKUP':
      return 'Safety Snapshot';
    case 'RESTORE_MERGE':
      return 'Restore (Merge)';
    case 'RESTORE_REPLACE':
      return 'Restore (Replace)';
  }
}

function restoreModeLabel(item: BackupHistoryRecord): string {
  if (item.restoreMode === 'MERGE') return 'Merge Restore';
  if (item.restoreMode === 'REPLACE') return 'Replace Workspace';
  if (item.operationType === 'RESTORE_MERGE') return 'Merge Restore';
  if (item.operationType === 'RESTORE_REPLACE') return 'Replace Workspace';
  return '—';
}

export const BackupRestoreSection: React.FC<BackupRestoreSectionProps> = ({
  onWorkspaceRestored,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [history, setHistory] = useState<BackupHistoryRecord[]>([]);
  const [lastBackupDate, setLastBackupDate] = useState<string | null>(null);
  const [lastRestoreDate, setLastRestoreDate] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);

  const [selectedFile, setSelectedFile] = useState<{
    filename: string;
    byteSize: number;
    parsedBackup: unknown;
  } | null>(null);
  const [validationStage, setValidationStage] = useState<ValidationStage>('idle');
  const [validationProgressText, setValidationProgressText] = useState<string | null>(null);
  const [preview, setPreview] = useState<BackupPreviewResponse | null>(null);
  const [restoreResult, setRestoreResult] = useState<BackupRestoreResponse | null>(null);

  const [restoreMode, setRestoreMode] = useState<RestoreMode>('MERGE');
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [confirmReplaceText, setConfirmReplaceText] = useState('');

  const [downloading, setDownloading] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await api.getBackupHistory();
      setHistory(res.history);
      setLastBackupDate(res.lastBackupDate);
      setLastRestoreDate(res.lastRestoreDate);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to load backup history.');
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleDownloadBackup = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setDownloading(true);
    try {
      await api.downloadBackupJson();
      setStatusMessage('Current workspace JSON backup downloaded.');
      await loadHistory();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to export workspace backup.');
    } finally {
      setDownloading(false);
    }
  };

  const runServerPreview = async (fileObj: {
    filename: string;
    byteSize: number;
    parsedBackup: unknown;
  }) => {
    setPreviewing(true);
    setValidationStage('validating');
    setValidationProgressText('Uploading backup payload & validating schema, foreign keys, and IDs...');
    setErrorMessage(null);
    setRestoreResult(null);
    try {
      const previewRes = await api.previewBackup({
        filename: fileObj.filename,
        backup: fileObj.parsedBackup,
        byteSize: fileObj.byteSize,
      });
      setPreview(previewRes);
      setValidationStage('validated');
      setValidationProgressText(
        `Validation passed: ${previewRes.totalRecords} record(s) verified in read-only mode.`
      );
    } catch (err) {
      setPreview(null);
      setValidationStage('error');
      setValidationProgressText('Validation failed. Review the error below.');
      setErrorMessage(err instanceof Error ? err.message : 'Uploaded backup failed compatibility validation.');
    } finally {
      setPreviewing(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so picking a corrected file with the same filename still triggers onChange
    e.target.value = '';

    setErrorMessage(null);
    setStatusMessage(null);
    setPreview(null);
    setRestoreResult(null);
    setConfirmChecked(false);
    setConfirmReplaceText('');

    if (!file) {
      setSelectedFile(null);
      setValidationStage('idle');
      setValidationProgressText(null);
      return;
    }

    if (!file.name.toLowerCase().endsWith('.json') && file.type !== 'application/json') {
      setSelectedFile(null);
      setValidationStage('error');
      setValidationProgressText(null);
      setErrorMessage('Invalid file type. Please upload a .json WorkHub backup file.');
      return;
    }

    if (file.size > MAX_CLIENT_BACKUP_BYTES) {
      setSelectedFile(null);
      setValidationStage('error');
      setValidationProgressText(null);
      setErrorMessage('Backup file exceeds the 10 MB maximum upload limit.');
      return;
    }

    setValidationStage('reading');
    setValidationProgressText(`Reading "${file.name}" (${formatBytes(file.size)})...`);

    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        setSelectedFile(null);
        setValidationStage('error');
        setValidationProgressText(null);
        setErrorMessage('Corrupted or malformed JSON file. Could not parse backup contents.');
        return;
      }

      const fileObj = {
        filename: file.name,
        byteSize: file.size,
        parsedBackup: parsed,
      };
      setSelectedFile(fileObj);
      setValidationStage('ready');
      setValidationProgressText(
        'JSON file parsed cleanly. Click "Validate & Preview Backup" to inspect contents before restoring.'
      );
    } catch (err) {
      setSelectedFile(null);
      setValidationStage('error');
      setValidationProgressText(null);
      setErrorMessage(err instanceof Error ? err.message : 'Failed to read uploaded backup file.');
    }
  };

  const handleRestore = async () => {
    if (!selectedFile || !preview) return;
    if (!confirmChecked) {
      setErrorMessage('Please confirm the restore action before proceeding.');
      return;
    }
    if (restoreMode === 'REPLACE' && confirmReplaceText.trim().toUpperCase() !== 'REPLACE') {
      setErrorMessage('Type REPLACE in the confirmation field to authorize Replace Workspace Data.');
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setRestoring(true);
    try {
      const result = await api.restoreBackup({
        filename: selectedFile.filename,
        backup: selectedFile.parsedBackup,
        byteSize: selectedFile.byteSize,
        mode: restoreMode,
        confirm: true,
        confirmReplace: restoreMode === 'REPLACE',
      });
      setRestoreResult(result);
      setStatusMessage(
        `${result.mode === 'MERGE' ? 'Merge Restore' : 'Replace Workspace Data'} completed successfully: ${result.importedCount} record(s) imported, ${result.skippedCount} skipped.`
      );
      setConfirmChecked(false);
      setConfirmReplaceText('');
      await Promise.all([onWorkspaceRestored(), loadHistory()]);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Restore failed and all database changes were rolled back.'
      );
      await loadHistory();
    } finally {
      setRestoring(false);
    }
  };

  const canTriggerRestore =
    Boolean(selectedFile && preview && !previewing && !restoring && confirmChecked) &&
    (restoreMode === 'MERGE' || confirmReplaceText.trim().toUpperCase() === 'REPLACE');

  return (
    <section
      id="workhub-backup-restore"
      aria-label="Backup & Restore"
      className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-6 space-y-6"
    >
      {/* Header & A. Download Current Backup */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#EAE7F7] dark:border-[#2E2B48] pb-5">
        <div>
          <div className="flex items-center gap-2">
            <DatabaseBackup className="w-5 h-5 text-[#6652ED]" />
            <h2 className="font-display text-base font-bold">Backup &amp; Restore</h2>
          </div>
          <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-1 max-w-2xl">
            Download complete WorkHub JSON backups (v1.0), upload and validate existing JSON backups in read-only preview mode, and restore cleanly with automatic pre-restore safety snapshots.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadBackup}
          disabled={downloading}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] disabled:opacity-60 text-white text-xs font-semibold shrink-0 transition-colors"
        >
          <Download className="w-4 h-4" />
          {downloading ? 'Preparing Backup...' : 'Download Current Backup'}
        </button>
      </div>

      {/* Last Backup Date & Last Restore Date */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] p-4 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#6652ED]/10 text-[#6652ED] flex items-center justify-center shrink-0">
            <Clock className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#85839A] dark:text-[#A3A0BC]">
              Last Backup Date
            </div>
            <div className="text-sm font-semibold truncate">{formatDateTime(lastBackupDate)}</div>
          </div>
        </div>

        <div className="rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] border border-[#EAE7F7] dark:border-[#2E2B48] p-4 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <RotateCcw className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#85839A] dark:text-[#A3A0BC]">
              Last Restore Date
            </div>
            <div className="text-sm font-semibold truncate">{formatDateTime(lastRestoreDate)}</div>
          </div>
        </div>
      </div>

      {statusMessage && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* B. Upload Existing JSON Backup */}
      <div className="rounded-xl border border-dashed border-[#D3CEF4] dark:border-[#39355B] bg-[#FAF9FF] dark:bg-[#11101C] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Upload className="w-4 h-4 text-[#6652ED]" />
              Upload Existing JSON Backup
            </h3>
            <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
              Select a WorkHub backup file (.json only, maximum 10 MB). Nothing is restored automatically until you validate, preview, and confirm.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              className="hidden"
              id="workhub-backup-upload-input"
              aria-label="Select WorkHub JSON backup file"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={previewing || restoring}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-[#6652ED] text-[#6652ED] hover:bg-[#6652ED]/10 disabled:opacity-50 text-xs font-semibold transition-colors"
            >
              <Upload className="w-4 h-4" />
              Upload JSON Backup
            </button>

            {selectedFile && (
              <button
                type="button"
                onClick={() => void runServerPreview(selectedFile)}
                disabled={previewing || restoring}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#6652ED] hover:bg-[#5142B9] text-white text-xs font-semibold disabled:opacity-60 transition-colors"
              >
                {previewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                {previewing ? 'Validating & Previewing...' : 'Validate & Preview Backup'}
              </button>
            )}
          </div>
        </div>

        {(selectedFile || validationProgressText) && (
          <div className="rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] p-3.5 space-y-2 text-xs">
            {selectedFile && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[#54526D] dark:text-[#B3B0CA]">
                <span>
                  <strong>Selected File:</strong> {selectedFile.filename}
                </span>
                <span>
                  <strong>File Size:</strong> {formatBytes(selectedFile.byteSize)}
                </span>
              </div>
            )}
            {validationProgressText && (
              <div className="flex items-center gap-2 text-[11px]">
                {validationStage === 'reading' || validationStage === 'validating' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#6652ED] shrink-0" />
                ) : validationStage === 'validated' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : validationStage === 'error' ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                ) : (
                  <Eye className="w-3.5 h-3.5 text-[#6652ED] shrink-0" />
                )}
                <span
                  className={
                    validationStage === 'error'
                      ? 'text-red-600 dark:text-red-400 font-medium'
                      : validationStage === 'validated'
                      ? 'text-emerald-700 dark:text-emerald-300 font-medium'
                      : 'text-[#54526D] dark:text-[#B3B0CA]'
                  }
                >
                  {validationProgressText}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* C. Backup Preview & D. Restore Options */}
      {preview && (
        <div className="rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48] bg-[#FAF9FF]/60 dark:bg-[#11101C]/70 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                Backup Preview (Read-Only)
              </h3>
              <p className="text-[11px] text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
                Schema, foreign keys, and IDs validated without modifying the workspace database.
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold">
              Validation Status: Valid &amp; Compatible
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
              <div className="text-[#85839A] dark:text-[#A3A0BC] text-[11px]">Backup Version</div>
              <div className="font-semibold mt-0.5">
                v{preview.backupVersion} (Schema v{preview.schemaVersion})
              </div>
            </div>
            <div className="p-3 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
              <div className="text-[#85839A] dark:text-[#A3A0BC] text-[11px]">Backup Creation Date</div>
              <div className="font-semibold mt-0.5">{formatDateTime(preview.backupCreatedAt)}</div>
            </div>
            <div className="p-3 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
              <div className="text-[#85839A] dark:text-[#A3A0BC] text-[11px]">Workspace Information</div>
              <div className="font-semibold mt-0.5 truncate" title={`${preview.sourceWorkspaceId} → ${preview.targetWorkspaceId}`}>
                {preview.sourceWorkspaceId} → {preview.targetWorkspaceId}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]">
              <div className="text-[#85839A] dark:text-[#A3A0BC] text-[11px]">Total Records</div>
              <div className="text-base font-bold text-[#6652ED] mt-0.5">{preview.totalRecords}</div>
            </div>
          </div>

          {/* Record Counts Grid */}
          <div>
            <div className="text-xs font-semibold mb-2">Included Record Counts</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs">
              {[
                ['Users', preview.counts.users],
                ['Departments', preview.counts.departments],
                ['Categories', preview.counts.categories],
                ['Tasks', preview.counts.tasks],
                ['Task Instances', preview.counts.taskInstances],
                ['Comments', preview.counts.taskComments],
                ['Notifications', preview.counts.notifications],
                ['Recurring Rules', preview.counts.recurringRules],
                ['Activity Logs', preview.counts.activityLogs],
              ].map(([label, val]) => (
                <div
                  key={String(label)}
                  className="p-2.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48]"
                >
                  <div className="text-[11px] text-[#85839A] dark:text-[#A3A0BC]">{label}</div>
                  <div className="text-base font-bold mt-0.5">{val}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Warnings & Merge Conflict Estimate */}
          {(preview.warnings.length > 0 || preview.conflicts.length > 0) && (
            <div className="space-y-2 text-xs">
              {preview.conflicts.map((c, idx) => (
                <div
                  key={`c-${idx}`}
                  className="px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200"
                >
                  <strong>Conflict / Duplicate Check:</strong> {c}
                </div>
              ))}
              {preview.warnings.map((w, idx) => (
                <div
                  key={`w-${idx}`}
                  className="px-3.5 py-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-200"
                >
                  {w}
                </div>
              ))}
            </div>
          )}

          {/* D. Restore Options */}
          <div className="space-y-3 pt-2 border-t border-[#EAE7F7] dark:border-[#2E2B48]">
            <div className="text-xs font-bold">Restore Options</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setRestoreMode('MERGE');
                  setConfirmChecked(false);
                  setConfirmReplaceText('');
                }}
                className={`text-left p-4 rounded-xl border transition-colors ${
                  restoreMode === 'MERGE'
                    ? 'border-[#6652ED] bg-[#6652ED]/10'
                    : 'border-[#EAE7F7] dark:border-[#2E2B48] bg-white dark:bg-[#1C1A2E]'
                }`}
              >
                <div className="text-xs font-bold flex items-center justify-between">
                  <span>1. Merge Restore (Recommended)</span>
                  <span className="text-[11px] font-semibold text-[#6652ED]">
                    +{preview.mergeEstimate.totalToImport} new / {preview.mergeEstimate.totalToSkip} skip
                  </span>
                </div>
                <p className="text-[11px] text-[#85839A] dark:text-[#A3A0BC] mt-1">
                  Adds only missing records, preserves all existing workspace data, detects ID &amp; username conflicts, prevents duplicates, and preserves existing relationships and IDs.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRestoreMode('REPLACE');
                  setConfirmChecked(false);
                  setConfirmReplaceText('');
                }}
                className={`text-left p-4 rounded-xl border transition-colors ${
                  restoreMode === 'REPLACE'
                    ? 'border-red-500 bg-red-500/10'
                    : 'border-[#EAE7F7] dark:border-[#2E2B48] bg-white dark:bg-[#1C1A2E]'
                }`}
              >
                <div className="text-xs font-bold flex items-center justify-between">
                  <span>2. Replace Workspace Data</span>
                  <span className="text-[11px] font-semibold text-red-600 dark:text-red-400">
                    Destructive Confirmation Required
                  </span>
                </div>
                <p className="text-[11px] text-[#85839A] dark:text-[#A3A0BC] mt-1">
                  Replaces only the current workspace&apos;s supported data after saving an automatic safety backup. Never drops tables or alters any other workspace.
                </p>
              </button>
            </div>

            {restoreMode === 'REPLACE' && (
              <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/70 space-y-2.5 text-xs text-red-800 dark:text-red-200">
                <div className="font-bold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  Warning: Replace Workspace Data overwrites current workspace data
                </div>
                <p className="text-[11px]">
                  Only workspace <strong>{preview.targetWorkspaceId}</strong> will be replaced inside a single database transaction after a safety backup is created and verified. Your active Manager access and password hashes remain protected. Type{' '}
                  <strong className="font-mono">REPLACE</strong> below to confirm:
                </p>
                <input
                  type="text"
                  value={confirmReplaceText}
                  onChange={(e) => setConfirmReplaceText(e.target.value)}
                  placeholder="Type REPLACE to confirm"
                  className="w-full sm:w-64 px-3 py-2 rounded-xl bg-white dark:bg-[#11101C] border border-red-300 dark:border-red-700 text-xs font-mono"
                />
              </div>
            )}

            <label className="flex items-start gap-2.5 text-xs cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                {restoreMode === 'MERGE'
                  ? 'I confirm Merge Restore. WorkHub will create and verify an automatic safety backup before merging missing records.'
                  : 'I confirm Replace Workspace Data and understand current workspace records not present in this backup will be replaced after safety backup verification.'}
              </span>
            </label>

            <div className="pt-1 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleRestore}
                disabled={!canTriggerRestore}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-white text-xs font-semibold transition-colors disabled:opacity-50 ${
                  restoreMode === 'REPLACE'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#6652ED] hover:bg-[#5142B9]'
                }`}
              >
                <RotateCcw className="w-4 h-4" />
                {restoring
                  ? 'Creating Safety Backup & Restoring...'
                  : restoreMode === 'MERGE'
                  ? 'Execute Merge Restore'
                  : 'Execute Replace Workspace Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restore Result Summary */}
      {restoreResult && (
        <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-emerald-800 dark:text-emerald-200">
              Post-Restore Integrity Verification Passed ({restoreResult.mode})
            </div>
            <button
              type="button"
              onClick={() => void api.downloadSafetyBackup(restoreResult.safetyBackup.safetyBackupId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#1C1A2E] border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 font-semibold hover:bg-emerald-50"
            >
              <Download className="w-3.5 h-3.5" />
              Download Pre-Restore Safety Backup
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div>
              <strong>Imported:</strong> {restoreResult.importedCount}
            </div>
            <div>
              <strong>Skipped:</strong> {restoreResult.skippedCount}
            </div>
            <div>
              <strong>Total Verified Records:</strong> {restoreResult.verification.totalRecordsAfterRestore}
            </div>
            <div>
              <strong>Safety Snapshot:</strong> {restoreResult.safetyBackup.safetyBackupId}
            </div>
          </div>
        </div>
      )}

      {/* E. Backup History */}
      <div className="space-y-3 pt-2 border-t border-[#EAE7F7] dark:border-[#2E2B48]">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <History className="w-4 h-4 text-[#6652ED]" />
            Backup History
          </h3>
          <span className="text-[11px] text-[#85839A] dark:text-[#A3A0BC]">
            {history.length} recent event{history.length === 1 ? '' : 's'}
          </span>
        </div>

        {loadingHistory ? (
          <div className="text-xs text-[#85839A] dark:text-[#A3A0BC] py-4">Loading backup history...</div>
        ) : history.length === 0 ? (
          <div className="text-xs text-[#85839A] dark:text-[#A3A0BC] py-4 rounded-xl bg-[#FAF9FF] dark:bg-[#11101C] px-4">
            No backup or restore activity recorded yet. Download a backup above to create the first history entry.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#EAE7F7] dark:border-[#2E2B48]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FAF9FF] dark:bg-[#11101C] text-[11px] uppercase tracking-wider text-[#85839A] dark:text-[#A3A0BC]">
                <tr>
                  <th className="py-2.5 px-3">Date &amp; Time</th>
                  <th className="py-2.5 px-3">Action</th>
                  <th className="py-2.5 px-3">Restore Mode</th>
                  <th className="py-2.5 px-3">Restore Status</th>
                  <th className="py-2.5 px-3">Filename</th>
                  <th className="py-2.5 px-3">Manager</th>
                  <th className="py-2.5 px-3">Details</th>
                  <th className="py-2.5 px-3 text-right">Safety Snapshot</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE7F7] dark:divide-[#2E2B48]">
                {history.map((item) => (
                  <tr key={item.historyId} className="hover:bg-[#FAF9FF]/60 dark:hover:bg-[#11101C]/40">
                    <td className="py-2.5 px-3 whitespace-nowrap">{formatDateTime(item.createdAt)}</td>
                    <td className="py-2.5 px-3 font-medium whitespace-nowrap">
                      {operationLabel(item.operationType)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">{restoreModeLabel(item)}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                          item.status === 'SUCCESS'
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : item.status === 'ABORTED'
                            ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            : 'bg-red-500/10 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 max-w-[160px] truncate" title={item.filename}>
                      {item.filename}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">{item.managerName}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {item.operationType === 'RESTORE_MERGE' || item.operationType === 'RESTORE_REPLACE'
                        ? `+${item.importedCount} / ${item.skippedCount} skipped`
                        : item.summary}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      {item.safetyBackupId && item.hasSafetySnapshot ? (
                        <button
                          type="button"
                          onClick={() => void api.downloadSafetyBackup(item.safetyBackupId!)}
                          className="text-[11px] font-semibold text-[#6652ED] hover:underline inline-flex items-center gap-1"
                        >
                          <Download className="w-3 h-3" />
                          Download
                        </button>
                      ) : (
                        <span className="text-[#85839A] dark:text-[#A3A0BC]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};
