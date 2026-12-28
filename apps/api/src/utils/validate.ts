import { DomainError } from '@dofwd-company/contracts';
import type { ZodType, ZodTypeDef } from 'zod';

export function parseOrThrow<T>(schema: ZodType<T, ZodTypeDef, unknown>, input: unknown, operation: string): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new DomainError('VALIDATION_ERROR', first?.message ?? '请求参数校验失败', {
      operation,
      field: first?.path.join('.') || undefined,
      details: { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    });
  }
  return parsed.data;
}
