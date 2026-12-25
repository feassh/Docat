import { ErrorCodes, type ErrorCode } from '@docat/shared';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';
import type { AppEnv } from '../env.js';

export class AppError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function ok<T>(c: Context<AppEnv>, data: T, status: ContentfulStatusCode = 200) {
  return c.json(
    {
      ok: true as const,
      data,
      meta: { requestId: c.get('requestId') },
    },
    status,
  );
}

export function fail(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  code: ErrorCode,
  message: string,
  details?: unknown,
) {
  return c.json(
    {
      ok: false as const,
      error: { code, message, ...(details !== undefined ? { details } : {}) },
      meta: { requestId: c.get('requestId') },
    },
    status,
  );
}

export function handleAppError(err: unknown, c: Context<AppEnv>) {
  if (err instanceof AppError) {
    return fail(c, err.status, err.code, err.message, err.details);
  }
  if (err instanceof ZodError) {
    return fail(
      c,
      400,
      ErrorCodes.VALIDATION_ERROR,
      err.issues[0]?.message ?? '请求参数校验失败',
      err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  console.error('[Docat API Error]', c.get('requestId'), err);
  return fail(c, 500, ErrorCodes.INTERNAL_ERROR, '服务器内部错误，请稍后重试');
}

export async function parseJsonBody<T>(
  c: Context<AppEnv>,
  schema: { parse: (v: unknown) => T },
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, ErrorCodes.BAD_REQUEST, '请求体必须是合法的 JSON');
  }
  return schema.parse(raw);
}
