export type DomainErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RECUSAL_CONFLICT'
  | 'EMERGENCY_STOPPED'
  | 'QUOTA_EXCEEDED'
  | 'RETRYABLE_INFRA_ERROR'
  | 'PERMANENT_FAILURE';

const DEFAULT_STATUS: Record<DomainErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RECUSAL_CONFLICT: 409,
  EMERGENCY_STOPPED: 423,
  QUOTA_EXCEEDED: 429,
  RETRYABLE_INFRA_ERROR: 503,
  PERMANENT_FAILURE: 500,
};

export interface DomainErrorOptions {
  operation: string;
  field?: string;
  details?: Record<string, unknown>;
  cause?: unknown;
}

/**
 * Shared boundary error carrying stable machine code, HTTP mapping,
 * and the exact operation/field that failed so callers never swallow faults.
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly httpStatus: number;
  readonly operation: string;
  readonly field?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: DomainErrorCode, message: string, options: DomainErrorOptions) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'DomainError';
    this.code = code;
    this.httpStatus = DEFAULT_STATUS[code];
    this.operation = options.operation;
    this.field = options.field;
    this.details = options.details;
  }

  toResponseBody() {
    return {
      error: {
        code: this.code,
        message: this.message,
        operation: this.operation,
        ...(this.field ? { field: this.field } : {}),
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export function isDomainError(value: unknown): value is DomainError {
  return value instanceof DomainError;
}
