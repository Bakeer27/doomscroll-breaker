import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  AuthenticatedDevice,
  DeviceRequest,
} from '../auth/device-token.guard';

export const CurrentDevice = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedDevice => {
    const request = context.switchToHttp().getRequest<DeviceRequest>();
    if (!request.device) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'A valid device token is required.',
      });
    }

    return request.device;
  },
);
