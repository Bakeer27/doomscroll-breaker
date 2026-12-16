import 'dotenv/config';

import { PrismaClient } from '@prisma/client';

import { createDeviceToken, hashDeviceToken } from '../src/auth/device-token';
import { assertLocalDatabaseUrl } from '../src/config/environment';

const DEMO_DEVICE_ID = '00000000-0000-4000-8000-000000000001';
const prisma = new PrismaClient();

function localDateKey(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

async function seed(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to seed local development data.');
  }
  assertLocalDatabaseUrl(databaseUrl, new Set(['doomscroll']));

  const token = createDeviceToken();
  const now = new Date();
  const entries = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(now);
    date.setDate(now.getDate() - (6 - index));
    const dateKey = localDateKey(date);

    return [
      {
        date: dateKey,
        domain: 'youtube.com',
        seconds: 900 + index * 75,
      },
      {
        date: dateKey,
        domain: 'reddit.com',
        seconds: 600 + index * 45,
      },
    ];
  }).flat();

  await prisma.$transaction(async (transaction) => {
    await transaction.device.upsert({
      where: { id: DEMO_DEVICE_ID },
      create: {
        id: DEMO_DEVICE_ID,
        tokenHash: hashDeviceToken(token),
      },
      update: {
        tokenHash: hashDeviceToken(token),
        lastSeenAt: now,
      },
    });
    await transaction.usageDaily.deleteMany({
      where: { deviceId: DEMO_DEVICE_ID },
    });
    await transaction.usageDaily.createMany({
      data: entries.map((entry) => ({
        ...entry,
        deviceId: DEMO_DEVICE_ID,
      })),
    });
  });

  console.log(`Demo deviceId: ${DEMO_DEVICE_ID}`);
  console.log(`Demo token (shown once; store it now): ${token}`);
}

seed()
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Local seeding failed.',
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
