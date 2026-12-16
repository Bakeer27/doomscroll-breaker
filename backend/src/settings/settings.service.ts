import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { AuthenticatedDevice } from '../auth/device-token.guard';
import { PrismaService } from '../prisma/prisma.service';
import { hasSettingsConflict } from './settings.logic';
import { SettingsDto } from './dto/settings.dto';

export interface SettingsResponse {
  schemaVersion: number | null;
  payload: Prisma.JsonValue | null;
  updatedAt: string | null;
}

function toSettingsResponse(
  record: {
    schemaVersion: number;
    payload: Prisma.JsonValue;
    updatedAt: Date;
  } | null,
): SettingsResponse {
  if (!record) {
    return { schemaVersion: null, payload: null, updatedAt: null };
  }

  return {
    schemaVersion: record.schemaVersion,
    payload: record.payload,
    updatedAt: record.updatedAt.toISOString(),
  };
}

@Injectable()
export class SettingsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async get(device: AuthenticatedDevice): Promise<SettingsResponse> {
    const current = await this.prisma.setting.findUnique({
      where: { deviceId: device.id },
    });
    return toSettingsResponse(current);
  }

  async put(
    device: AuthenticatedDevice,
    input: SettingsDto,
  ): Promise<SettingsResponse> {
    const current = await this.prisma.setting.findUnique({
      where: { deviceId: device.id },
    });

    // Return the current copy so clients can resolve stale writes explicitly.
    if (hasSettingsConflict(input.baseUpdatedAt, current?.updatedAt ?? null)) {
      throw new ConflictException({
        code: 'SETTINGS_CONFLICT',
        message: 'Settings changed on the server since the supplied version.',
        current: toSettingsResponse(current),
      });
    }

    const updated = await this.prisma.setting.upsert({
      where: { deviceId: device.id },
      create: {
        deviceId: device.id,
        schemaVersion: input.schemaVersion,
        payload: input.payload,
      },
      update: {
        schemaVersion: input.schemaVersion,
        payload: input.payload,
      },
    });

    return toSettingsResponse(updated);
  }
}
