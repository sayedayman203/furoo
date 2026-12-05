import { HttpStatus, PipeTransform } from '@nestjs/common';
import { ERROR_CODES } from '@mbr/shared';
import type { ZodType } from 'zod';
import { AppError } from './app-error';

/** Validates and coerces a body/query with a schema shared with the web app. */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_FAILED,
        'Validation failed',
        result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return result.data;
  }
}
