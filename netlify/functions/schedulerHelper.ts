import crypto from 'node:crypto';

export function createId(): string {
  return `notif_${crypto.randomUUID().slice(0, 12)}`;
}
