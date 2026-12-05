import { HttpException, HttpStatus } from '@nestjs/common';
import { ERROR_CODES, type ApiErrorBody, type ErrorCode } from '@mbr/shared';

/** An HTTP error carrying a stable `code` the web client can translate. */
export class AppError extends HttpException {
  constructor(status: HttpStatus, code: ErrorCode, message: string, details?: unknown) {
    const body: ApiErrorBody = { statusCode: status, code, message, ...(details === undefined ? {} : { details }) };
    super(body, status);
  }

  static notFound(entity: string): AppError {
    return new AppError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `${entity} not found`);
  }

  static conflict(message: string, details?: unknown): AppError {
    return new AppError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, message, details);
  }

  /** The document is not in a state that allows this action (e.g. dispatching a draft). */
  static invalidState(message: string, details?: unknown): AppError {
    return new AppError(HttpStatus.CONFLICT, ERROR_CODES.INVALID_STATE, message, details);
  }

  static forbidden(code: ErrorCode, message: string, details?: unknown): AppError {
    return new AppError(HttpStatus.FORBIDDEN, code, message, details);
  }
}
