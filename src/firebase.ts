let connectionChecked = false;

export async function testConnection(): Promise<boolean> {
  if (typeof window === 'undefined' || connectionChecked) return true;
  connectionChecked = true;
  try {
    const res = await fetch('/api/health', { credentials: 'include' });
    return res.ok;
  } catch {
    return false;
  }
}
