import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProofStorageProvider } from '../src/types/workhub.ts';

export const MAX_PROOF_FILE_BYTES = 5 * 1024 * 1024; // 5 MB strict limit

const ALLOWED_EXTENSIONS = new Map<string, string[]>([
  ['.pdf', ['application/pdf']],
  ['.xlsx', ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream']],
  ['.xls', ['application/vnd.ms-excel', 'application/octet-stream']],
  ['.csv', ['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel']],
  ['.jpg', ['image/jpeg']],
  ['.jpeg', ['image/jpeg']],
  ['.png', ['image/png']],
]);

const CANONICAL_MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.csv': 'text/csv; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

export interface ValidatedProofUpload {
  originalFilename: string;
  extension: string;
  mimeType: string;
  byteSize: number;
  sha256Hash: string;
  buffer: Buffer;
}

export interface StoredProofObject {
  storageProvider: ProofStorageProvider;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  sha256Hash: string;
}

function sanitizeDisplayFilename(raw: string): string {
  const base = path.basename(String(raw || 'proof'));
  const cleaned = base.replace(/[^\w.\-() ]+/g, '_').replace(/\s+/g, ' ').trim();
  return (cleaned || 'proof').slice(0, 180);
}

function matchesMagicBytes(ext: string, buf: Buffer): boolean {
  if (buf.length === 0) return false;
  switch (ext) {
    case '.pdf':
      return buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF';
    case '.png':
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case '.jpg':
    case '.jpeg':
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case '.xlsx':
      // ZIP container signature (PK\x03\x04)
      return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
    case '.xls':
      // OLE2 Compound Document signature
      return (
        buf.length >= 8 &&
        buf[0] === 0xd0 &&
        buf[1] === 0xcf &&
        buf[2] === 0x11 &&
        buf[3] === 0xe0 &&
        buf[4] === 0xa1 &&
        buf[5] === 0xb1 &&
        buf[6] === 0x1a &&
        buf[7] === 0xe1
      );
    case '.csv': {
      // Reject binary NUL bytes inside CSV uploads
      const sample = buf.subarray(0, Math.min(buf.length, 4096));
      for (let i = 0; i < sample.length; i += 1) {
        if (sample[i] === 0x00) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

export function validateProofFilePayload(input: {
  filename: string;
  mimeType?: string;
  contentBase64: string;
}): ValidatedProofUpload {
  const originalFilename = sanitizeDisplayFilename(input.filename);
  const ext = path.extname(originalFilename).toLowerCase();
  const allowedMimes = ALLOWED_EXTENSIONS.get(ext);
  if (!allowedMimes) {
    throw new Error(
      `Unsupported proof file type "${ext || 'unknown'}". Allowed types: PDF, XLSX, XLS, CSV, JPG, JPEG, PNG.`
    );
  }

  const rawBase64 = String(input.contentBase64 || '').trim();
  const commaIdx = rawBase64.indexOf(',');
  const stripped = rawBase64.startsWith('data:') && commaIdx !== -1 ? rawBase64.slice(commaIdx + 1) : rawBase64;
  if (!stripped) {
    throw new Error('Uploaded proof file is empty.');
  }

  // Approximate byte size before decoding to guard memory
  const estimatedBytes = Math.floor((stripped.length * 3) / 4);
  if (estimatedBytes > MAX_PROOF_FILE_BYTES + 1024) {
    throw new Error('Proof file exceeds the maximum allowed size of 5 MB.');
  }

  const buffer = Buffer.from(stripped, 'base64');
  if (buffer.length === 0) {
    throw new Error('Uploaded proof file could not be decoded.');
  }
  if (buffer.length > MAX_PROOF_FILE_BYTES) {
    throw new Error('Proof file exceeds the maximum allowed size of 5 MB.');
  }

  const normalizedMime = String(input.mimeType || '').split(';')[0].trim().toLowerCase();
  if (normalizedMime && !allowedMimes.includes(normalizedMime)) {
    throw new Error(`File MIME type "${normalizedMime}" does not match allowed extension "${ext}".`);
  }

  if (!matchesMagicBytes(ext, buffer)) {
    throw new Error(`File content does not match the declared "${ext}" format.`);
  }

  const sha256Hash = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    originalFilename,
    extension: ext,
    mimeType: CANONICAL_MIME_BY_EXT[ext] ?? 'application/octet-stream',
    byteSize: buffer.length,
    sha256Hash,
    buffer,
  };
}

let uploadDirOverride: string | null = null;

export function setUploadDirForTests(dir: string | null): void {
  uploadDirOverride = dir;
}

export function resolveSafeUploadBaseDir(): string {
  const configured = uploadDirOverride || process.env.RESPONSIBILITY_UPLOAD_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  // In serverless environments (e.g., Netlify Functions), os.tmpdir() is the writable non-public scratch path.
  return path.resolve(os.tmpdir(), 'workhub_proof_uploads');
}

function resolveConfinedStoragePath(storageKey: string): string {
  const baseDir = resolveSafeUploadBaseDir();
  if (!/^[a-zA-Z0-9_\-/]+\.[a-z0-9]+$/.test(storageKey) || storageKey.includes('..')) {
    throw new Error('Invalid storage key.');
  }
  const fullPath = path.resolve(baseDir, storageKey);
  if (!fullPath.startsWith(baseDir + path.sep)) {
    throw new Error('Access outside confined storage directory is blocked.');
  }
  return fullPath;
}

export async function storeProofFile(
  workspaceId: string,
  validated: ValidatedProofUpload
): Promise<StoredProofObject> {
  const providerRaw = String(process.env.PROOF_STORAGE_PROVIDER || 'LOCAL_CONFINED').trim().toUpperCase();
  const safeWs = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'default';
  const fileToken = `${crypto.randomUUID()}${validated.extension}`;
  const storageKey = `${safeWs}/${fileToken}`;

  if (providerRaw === 'S3_COMPATIBLE') {
    const endpoint = process.env.PROOF_STORAGE_ENDPOINT?.trim();
    const bucket = process.env.PROOF_STORAGE_BUCKET?.trim();
    const accessKey = process.env.PROOF_STORAGE_ACCESS_KEY_ID?.trim();
    const secretKey = process.env.PROOF_STORAGE_SECRET_ACCESS_KEY?.trim();
    if (!endpoint || !bucket || !accessKey || !secretKey) {
      throw new Error(
        'S3_COMPATIBLE proof storage requires PROOF_STORAGE_ENDPOINT, PROOF_STORAGE_BUCKET, PROOF_STORAGE_ACCESS_KEY_ID, and PROOF_STORAGE_SECRET_ACCESS_KEY.'
      );
    }
    throw new Error(
      'External S3-compatible signing adapter is configured via environment variables; install your S3 SDK adapter or use LOCAL_CONFINED storage.'
    );
  }

  const targetPath = resolveConfinedStoragePath(storageKey);
  const parentDir = path.dirname(targetPath);
  await fs.promises.mkdir(parentDir, { recursive: true });
  await fs.promises.writeFile(targetPath, validated.buffer, { mode: 0o600 });

  return {
    storageProvider: 'LOCAL_CONFINED',
    storageKey,
    originalFilename: validated.originalFilename,
    mimeType: validated.mimeType,
    byteSize: validated.byteSize,
    sha256Hash: validated.sha256Hash,
  };
}

export async function readProofFile(storageProvider: ProofStorageProvider, storageKey: string): Promise<Buffer> {
  if (storageProvider === 'S3_COMPATIBLE') {
    throw new Error('External S3-compatible download adapter is not active in this runtime.');
  }
  const targetPath = resolveConfinedStoragePath(storageKey);
  return fs.promises.readFile(targetPath);
}

export function formatSafeContentDisposition(filename: string): string {
  const safe = sanitizeDisplayFilename(filename).replace(/["\\]/g, '_');
  return `attachment; filename="${safe}"`;
}
