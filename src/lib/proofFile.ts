export const ALLOWED_PROOF_EXTENSIONS = ['pdf', 'xlsx', 'xls', 'csv', 'jpg', 'jpeg', 'png'] as const;
export const MAX_PROOF_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const PROOF_ACCEPT_ATTR = '.pdf,.xlsx,.xls,.csv,.jpg,.jpeg,.png';

export interface ProofFilePayload {
  filename: string;
  mimeType: string;
  contentBase64: string;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function readProofFileToPayload(file: File): Promise<ProofFilePayload> {
  const name = file.name || 'proof';
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (!ALLOWED_PROOF_EXTENSIONS.includes(ext as (typeof ALLOWED_PROOF_EXTENSIONS)[number])) {
    throw new Error(
      `File type ".${ext || 'unknown'}" is not allowed. Allowed formats: PDF, XLSX, XLS, CSV, JPG, JPEG, PNG.`
    );
  }
  if (file.size === 0) {
    throw new Error('Selected file is empty.');
  }
  if (file.size > MAX_PROOF_FILE_BYTES) {
    throw new Error(`File exceeds the 5 MB limit (${formatBytesCompact(file.size)}).`);
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });

  const commaIdx = dataUrl.indexOf(',');
  const contentBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return {
    filename: name,
    mimeType: file.type || 'application/octet-stream',
    contentBase64,
  };
}
