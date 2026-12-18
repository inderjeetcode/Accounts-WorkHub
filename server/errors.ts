export const DEFAULT_WORKSPACE_ID = process.env.WORKHUB_WORKSPACE_ID?.trim() || 'workhub_default';

export class DatabaseConfigurationError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConfigurationError';
  }
}

export class DatabaseUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'DatabaseUnavailableError';
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}
