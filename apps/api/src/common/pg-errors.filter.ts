import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus, Logger } from '@nestjs/common';
import { ERROR_CODES, type ApiErrorBody } from '@mbr/shared';
import type { Response } from 'express';
import { DatabaseError } from 'pg';

/**
 * Maps database constraint violations to clean API errors, so services can rely
 * on unique/foreign-key constraints instead of racy "check then insert" code.
 */
@Catch(DatabaseError)
export class PgErrorsFilter implements ExceptionFilter {
  private readonly logger = new Logger(PgErrorsFilter.name);

  catch(err: DatabaseError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let body: ApiErrorBody;
    switch (err.code) {
      case '23505': // unique_violation
        body = { statusCode: 409, code: ERROR_CODES.CONFLICT, message: 'Already exists', details: { constraint: err.constraint } };
        break;
      case '23503': // foreign_key_violation
        body = {
          statusCode: 409,
          code: ERROR_CODES.CONFLICT,
          message: 'Referenced record is missing or still in use',
          details: { constraint: err.constraint },
        };
        break;
      case '23514': // check_violation
      case '22P02': // invalid_text_representation (e.g. bad uuid)
        body = { statusCode: 400, code: ERROR_CODES.VALIDATION_FAILED, message: 'Invalid value', details: { constraint: err.constraint } };
        break;
      case '42501': // insufficient_privilege, incl. RLS WITH CHECK violations
        this.logger.warn(`Row-level security rejected a write: ${err.message}`);
        body = { statusCode: 403, code: ERROR_CODES.PERMISSION_DENIED, message: 'Forbidden' };
        break;
      default:
        this.logger.error(err.message, err.stack);
        res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: 'Internal server error' });
        return;
    }
    res.status(body.statusCode).json(body);
  }
}
