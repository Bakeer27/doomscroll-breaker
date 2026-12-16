import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hashDeviceToken } from './device-token';
import { DeviceTokenGuard, type DeviceRequest } from './device-token.guard';
import { PrismaService } from '../prisma/prisma.service';

describe('DeviceTokenGuard', () => {
  const token = 'b'.repeat(64);
  const device = {
    id: 'device-uuid',
    tokenHash: hashDeviceToken(token),
    createdAt: new Date(),
    lastSeenAt: new Date(),
  };
  let prisma: PrismaService;
  let guard: DeviceTokenGuard;

  function createContext(authorization?: string): ExecutionContext {
    const request = {
      headers: { authorization },
    } as Request as DeviceRequest;

    return {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as ExecutionContext;
  }

  beforeEach(() => {
    prisma = new PrismaService();
    vi.spyOn(prisma.device, 'findUnique').mockResolvedValue(device);
    vi.spyOn(prisma.device, 'updateMany').mockResolvedValue({ count: 0 });
    guard = new DeviceTokenGuard(prisma);
  });

  it('attaches the authenticated device and skips a recent last-seen write', async () => {
    const context = createContext(`Bearer ${token}`);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(context.switchToHttp().getRequest<DeviceRequest>().device).toEqual({
      id: device.id,
      lastSeenAt: device.lastSeenAt,
    });
    expect(prisma.device.updateMany).not.toHaveBeenCalled();
  });

  it('rejects missing, malformed, and unknown bearer tokens', async () => {
    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(createContext('Bearer not-a-token')),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    vi.mocked(prisma.device.findUnique).mockResolvedValue(null);
    await expect(
      guard.canActivate(createContext(`Bearer ${'c'.repeat(64)}`)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('updates lastSeenAt only after the throttle window', async () => {
    vi.mocked(prisma.device.findUnique).mockResolvedValue({
      ...device,
      lastSeenAt: new Date(Date.now() - 6 * 60_000),
    });

    await guard.canActivate(createContext(`Bearer ${token}`));

    expect(prisma.device.updateMany).toHaveBeenCalledOnce();
  });
});
