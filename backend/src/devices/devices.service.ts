import { Inject, Injectable } from '@nestjs/common';

import { createDeviceToken, hashDeviceToken } from '../auth/device-token';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class DevicesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async register(): Promise<{ deviceId: string; token: string }> {
    const token = createDeviceToken();
    const device = await this.prisma.device.create({
      data: { tokenHash: hashDeviceToken(token) },
      select: { id: true },
    });

    return { deviceId: device.id, token };
  }
}
