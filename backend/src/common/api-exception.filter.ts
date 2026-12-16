import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface ApiErrorBody {
  statusCode: number;
  error: {
    code: string;
    message: string;
    details?: unknown;
    current?: unknown;
  };
  timestamp: string;
  path: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createApiErrorBody(
  statusCode: number,
  error: ApiErrorBody['error'],
  path: string,
): ApiErrorBody {
  return {
    statusCode,
    error,
    timestamp: new Date().toISOString(),
    path,
  };
}

function getDefaultCode(status: number): string {
  if (status === HttpStatus.BAD_REQUEST) return 'VALIDATION_ERROR';
  if (status === HttpStatus.UNAUTHORIZED) return 'UNAUTHORIZED';
  if (status === HttpStatus.FORBIDDEN) return 'FORBIDDEN';
  if (status === HttpStatus.NOT_FOUND) return 'NOT_FOUND';
  if (status === HttpStatus.CONFLICT) return 'CONFLICT';
  if (status === HttpStatus.TOO_MANY_REQUESTS) return 'RATE_LIMITED';
  if (status === HttpStatus.PAYLOAD_TOO_LARGE) return 'PAYLOAD_TOO_LARGE';
  return 'HTTP_ERROR';
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const rawResponse =
      exception instanceof HttpException ? exception.getResponse() : null;
    const responseBody = isRecord(rawResponse) ? rawResponse : null;
    const isInternalError = status >= HttpStatus.INTERNAL_SERVER_ERROR;
    const rawMessage = responseBody?.message;
    const message = isInternalError
      ? 'Internal server error.'
      : typeof rawMessage === 'string'
        ? rawMessage
        : Array.isArray(rawMessage)
          ? 'Request validation failed.'
          : typeof rawResponse === 'string'
            ? rawResponse
            : 'The request could not be completed.';

    const error: ApiErrorBody['error'] = {
      code:
        typeof responseBody?.code === 'string'
          ? responseBody.code
          : getDefaultCode(status),
      message,
    };
    if (Array.isArray(rawMessage)) {
      error.details = rawMessage;
    }
    if (responseBody && 'current' in responseBody) {
      error.current = responseBody.current;
    }

    const body = createApiErrorBody(status, error, request.originalUrl);
    response.status(status).json(body);
  }
}
