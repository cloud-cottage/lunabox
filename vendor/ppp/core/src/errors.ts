/** HPP control codes are re-thrown untouched; everything else is a normal failure. */
export const CONTROL_CODES = ['CANCELLED', 'TIMEOUT'] as const;

/** Codes defined by HPP 1.0 (huanguo-source.js also uses AUTH_*, UPSTREAM_ERROR, RATE_LIMITED). */
export const HPP_ERROR_CODES = [
  'INVALID_ARGUMENT',
  'UNSUPPORTED',
  'NOT_FOUND',
  'UPSTREAM_CHANGED',
  'CANCELLED',
  'TIMEOUT',
  // produced by real HPP plugins / the host shim
  'UPSTREAM_ERROR',
  'AUTH_REQUIRED',
  'AUTH_EXPIRED',
  'CONTENT_LOCKED',
  'RATE_LIMITED',
  'NETWORK',
] as const;

export type PppErrorCode =
  | (typeof HPP_ERROR_CODES)[number]
  | (typeof RESOLVE_ERROR_CODES)[number]
  | (string & {});

/**
 * §3.7 解析器错误码（13 个，稳定、可枚举）。PPP-A-09：解析失败只允许返回本表内的
 * 码，禁止 `INTERNAL` / `UNKNOWN` 冒充；与 §5.12 的关系见 §3.7 末注（父类分类不变，
 * 重试语义以本表为准）。
 */
export const RESOLVE_ERROR_CODES = [
  'INVALID_URI',
  'UNKNOWN_PEER',
  'PEER_DISABLED',
  'PEER_NOT_LOADED',
  'ITEM_NOT_FOUND',
  'EPISODE_NOT_FOUND',
  'BAD_PARAM',
  'NO_STREAMS',
  'UPSTREAM_ERROR',
  'UPSTREAM_CHANGED',
  'RATE_LIMITED',
  'AUTH_REQUIRED',
  'TIMEOUT',
] as const;

export type ResolveErrorCode = (typeof RESOLVE_ERROR_CODES)[number];

export function isResolveErrorCode(code: unknown): code is ResolveErrorCode {
  return typeof code === 'string' && (RESOLVE_ERROR_CODES as readonly string[]).includes(code);
}

export class PppError extends Error {
  readonly code: PppErrorCode;
  readonly status?: number;
  /** machine-readable reason; must never carry `token` / internal URLs / stack (§3.6.3) */
  readonly detail?: string;

  constructor(
    code: PppErrorCode,
    message: string,
    options?: { status?: number; cause?: unknown; detail?: string },
  ) {
    super(message);
    this.name = 'PppError';
    this.code = code;
    if (options?.status !== undefined) this.status = options.status;
    if (options?.detail !== undefined) this.detail = options.detail;
    if (options && 'cause' in options) (this as { cause?: unknown }).cause = options.cause;
  }
}

export function isPppError(error: unknown): error is PppError {
  return !!error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string';
}

export function isControlError(error: unknown): error is PppError {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'CANCELLED' || code === 'TIMEOUT';
}

/** Wrap unknown throws so callers always get a code (control codes are preserved). */
export function toPppError(error: unknown, fallback: PppErrorCode = 'UPSTREAM_ERROR'): PppError {
  if (isPppError(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code) return new PppError(code, message, { cause: error });
  return new PppError(fallback, message || fallback, { cause: error });
}
