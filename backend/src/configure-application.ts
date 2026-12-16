import { json, urlencoded } from 'express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import {
  INestApplication,
  RequestMethod,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  ApiExceptionFilter,
  createApiErrorBody,
} from './common/api-exception.filter';
import {
  parseAllowedOrigins,
  type ValidatedEnvironment,
} from './config/environment';

const MAX_REQUEST_BODY_BYTES = 256 * 1024;

export function configureApplication(app: INestApplication): void {
  const config = app.get(ConfigService<ValidatedEnvironment, true>);
  const allowedOrigins = parseAllowedOrigins(
    config.get('ALLOWED_ORIGINS', { infer: true }),
  );

  app.use(json({ limit: MAX_REQUEST_BODY_BYTES }));
  app.use(urlencoded({ extended: true, limit: MAX_REQUEST_BODY_BYTES }));
  app.use(
    (
      error: unknown,
      request: Request,
      response: Response,
      next: NextFunction,
    ) => {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('status' in error) ||
        typeof error.status !== 'number'
      ) {
        next(error);
        return;
      }

      const status = error.status;
      if (status !== 400 && status !== 413) {
        next(error);
        return;
      }

      response.status(status).json(
        createApiErrorBody(
          status,
          {
            code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON',
            message:
              status === 413
                ? 'Request body exceeds the 256 KB limit.'
                : 'Request body contains invalid JSON.',
          },
          request.originalUrl,
        ),
      );
    },
  );
  app.use(helmet());
  app.enableCors({
    origin: allowedOrigins,
    credentials: false,
  });
  app.setGlobalPrefix('api/v1', {
    exclude: [{ path: 'health', method: RequestMethod.GET }],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
}
