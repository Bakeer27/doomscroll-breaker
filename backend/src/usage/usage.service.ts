import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { AuthenticatedDevice } from '../auth/device-token.guard';
import { PrismaService } from '../prisma/prisma.service';
import type { SyncUsageDto } from './dto/sync-usage.dto';
import type { SummaryQueryDto } from './dto/summary-query.dto';
import {
  buildUsageSummary,
  getCurrentDateKey,
  mergeUsageEntries,
  type UsageSummary,
} from './usage.logic';

import type { UsageEntryDto } from './dto/usage-entry.dto';

@Injectable()
export class UsageService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async sync(
    device: AuthenticatedDevice,
    input: SyncUsageDto,
  ): Promise<{ synced: number }> {
    const entries = mergeUsageEntries(input.entries);
    if (entries.length === 0) {
      return { synced: 0 };
    }

    const values = entries.map(
      (entry: UsageEntryDto) => Prisma.sql`
      (${device.id}::uuid, ${entry.date}, ${entry.domain}, ${entry.seconds}, CURRENT_TIMESTAMP)
    `,
    );

    // One conflict-safe statement makes retries idempotent and keeps duplicates at their maximum.
    await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw(Prisma.sql`
        INSERT INTO "UsageDaily" ("deviceId", "date", "domain", "seconds", "updatedAt")
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("deviceId", "date", "domain")
        DO UPDATE SET
          "seconds" = GREATEST("UsageDaily"."seconds", EXCLUDED."seconds"),
          "updatedAt" = CURRENT_TIMESTAMP
      `);
    });

    return { synced: entries.length };
  }

  async summary(
    device: AuthenticatedDevice,
    query: SummaryQueryDto,
  ): Promise<UsageSummary> {
    const endDate = getCurrentDateKey();
    const startDate = new Date(`${endDate}T00:00:00.000Z`);
    startDate.setUTCDate(startDate.getUTCDate() - query.days + 1);
    const startDateKey = startDate.toISOString().slice(0, 10);

    const rows = await this.prisma.usageDaily.findMany({
      where: {
        deviceId: device.id,
        date: { gte: startDateKey, lte: endDate },
      },
      select: { date: true, domain: true, seconds: true },
      orderBy: [{ date: 'asc' }, { domain: 'asc' }],
    });

    return buildUsageSummary(rows, query.days, endDate);
  }
}
