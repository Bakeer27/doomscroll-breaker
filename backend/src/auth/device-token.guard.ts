import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

import { hashDeviceToken } from './device-token';
import { PrismaService } from '../prisma/prisma.service';

export interface AuthenticatedDevice {
  id: string;
  lastSeenAt: Date;
}

export interface DeviceRequest extends Request {
  device?: AuthenticatedDevice;
}

const LAST_SEEN_WRITE_INTERVAL_MS = 5 * 60_000;
const TOKEN_HASH_BYTES = 32;

@Injectable()
export class DeviceTokenGuard implements CanActivate {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<DeviceRequest>();
    const authorization = request.headers.authorization;
    const match =
      typeof authorization === 'string'
        ? /^Bearer ([a-f\d]{64})$/iu.exec(authorization)
        : null;

    if (!match?.[1]) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'A valid device token is required.',
      });
    }

    const tokenHash = hashDeviceToken(match[1]);
    const record = await this.prisma.device.findUnique({
      where: { tokenHash },
      select: { id: true, tokenHash: true, lastSeenAt: true },
    });

    // Compare fixed-length digests even when no record exists to avoid a fast miss path.
    const suppliedHash = Buffer.from(tokenHash, 'hex');
    const expectedHash = record
      ? Buffer.from(record.tokenHash, 'hex')
      : Buffer.alloc(TOKEN_HASH_BYTES);
    const hashMatches =
      expectedHash.length === TOKEN_HASH_BYTES &&
      timingSafeEqual(suppliedHash, expectedHash);

    if (!record || !hashMatches) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'A valid device token is required.',
      });
    }

    request.device = { id: record.id, lastSeenAt: record.lastSeenAt };
    if (
      Date.now() - record.lastSeenAt.getTime() >=
      LAST_SEEN_WRITE_INTERVAL_MS
    ) {
      const cutoff = new Date(Date.now() - LAST_SEEN_WRITE_INTERVAL_MS);
      // Conditional update avoids repeated writes from concurrent requests.
      await this.prisma.device.updateMany({
        where: { id: record.id, lastSeenAt: { lt: cutoff } },
        data: { lastSeenAt: new Date() },
      });
    }

    return true;
  }
}
