import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { hashDeviceToken } from '../src/auth/device-token';
import { configureApplication } from '../src/configure-application';
import { HealthController } from '../src/health/health.controller';
import { PrismaService } from '../src/prisma/prisma.service';
import { shiftDateKey } from '../src/usage/usage.logic';

describe('versioned API (local e2e database)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let server: Parameters<typeof request>[0];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApplication(app);
    await app.init();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.usageDaily.deleteMany();
      await prisma.setting.deleteMany();
      await prisma.device.deleteMany();
    }
    await app?.close();
  });

  it('registers, authenticates, syncs idempotently, summarizes, and validates settings', async () => {
    expect(new URL(process.env.DATABASE_URL ?? '').pathname).toBe(
      '/doomscroll_test',
    );
    await expect(prisma.$queryRaw`SELECT 1`).resolves.toHaveLength(1);
    await expect(app.get(HealthController).getHealth()).resolves.toEqual({
      status: 'ok',
    });
    await request(server).get('/health').expect(200, { status: 'ok' });

    const registration = await request(server)
      .post('/api/v1/devices/register')
      .expect(201);
    const { deviceId, token } = registration.body as {
      deviceId: string;
      token: string;
    };
    expect(deviceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    );
    expect(token).toMatch(/^[a-f\d]{64}$/u);
    const storedDevice = await prisma.device.findUnique({
      where: { id: deviceId },
      select: { tokenHash: true },
    });
    expect(storedDevice?.tokenHash).toBe(hashDeviceToken(token));
    expect(storedDevice?.tokenHash).not.toBe(token);

    await request(server).post('/api/v1/devices/register').expect(201);
    await request(server).post('/api/v1/devices/register').expect(201);
    await request(server).post('/api/v1/devices/register').expect(429);

    const syncUrl = '/api/v1/usage/sync';
    await request(server).post(syncUrl).send({ entries: [] }).expect(401);
    await request(server)
      .post(syncUrl)
      .set('Authorization', 'Bearer malformed')
      .send({ entries: [] })
      .expect(401);
    await request(server)
      .post(syncUrl)
      .set('Authorization', `Bearer ${'0'.repeat(64)}`)
      .send({ entries: [] })
      .expect(401);
    const oversizedResponse = await request(server)
      .post(syncUrl)
      .type('json')
      .send(JSON.stringify({ entries: [], padding: 'x'.repeat(270 * 1024) }))
      .expect(413);
    expect(oversizedResponse.body.error.code).toBe('PAYLOAD_TOO_LARGE');

    const today = new Date().toISOString().slice(0, 10);
    const yesterday = shiftDateKey(today, -1);
    const authorization = `Bearer ${token}`;
    const initialSync = await request(server)
      .post(syncUrl)
      .set('Authorization', authorization)
      .send({
        entries: [
          { date: today, domain: 'youtube.com', seconds: 100 },
          { date: today, domain: 'youtube.com', seconds: 80 },
          { date: yesterday, domain: 'reddit.com', seconds: 20 },
        ],
      })
      .expect(201);
    expect(initialSync.body).toEqual({ synced: 2 });

    await request(server)
      .post(syncUrl)
      .set('Authorization', authorization)
      .send({
        entries: [
          { date: today, domain: 'youtube.com', seconds: 50 },
          { date: yesterday, domain: 'reddit.com', seconds: 20 },
        ],
      })
      .expect(201, { synced: 2 });
    await request(server)
      .post(syncUrl)
      .set('Authorization', authorization)
      .send({
        entries: [
          { date: today, domain: 'youtube.com', seconds: 150 },
          { date: today, domain: 'youtube.com', seconds: 150 },
        ],
      })
      .expect(201, { synced: 1 });

    const summaryResponse = await request(server)
      .get('/api/v1/usage/summary')
      .set('Authorization', authorization)
      .expect(200);
    expect(summaryResponse.body.days).toHaveLength(7);
    expect(summaryResponse.body.days[0]).toMatchObject({
      totalSeconds: 0,
      domains: {},
    });
    expect(summaryResponse.body.days[5]).toMatchObject({
      date: yesterday,
      totalSeconds: 20,
      domains: { 'reddit.com': 20 },
    });
    expect(summaryResponse.body.days[6]).toMatchObject({
      date: today,
      totalSeconds: 150,
      domains: { 'youtube.com': 150 },
    });
    expect(summaryResponse.body.totalsByDomain).toEqual({
      'youtube.com': 150,
      'reddit.com': 20,
    });

    await request(server)
      .get('/api/v1/usage/summary?days=91')
      .set('Authorization', authorization)
      .expect(400);

    await request(server)
      .post(syncUrl)
      .set('Authorization', authorization)
      .send({
        entries: [{ date: '2026-02-30', domain: 'youtube.com', seconds: 20 }],
      })
      .expect(400);
    await request(server)
      .post(syncUrl)
      .set('Authorization', authorization)
      .send({
        entries: [
          { date: today, domain: 'https://youtube.com/path', seconds: 20 },
        ],
      })
      .expect(400);
    await request(server)
      .post(syncUrl)
      .set('Authorization', authorization)
      .send({
        entries: [{ date: today, domain: 'youtube.com', seconds: 86_401 }],
      })
      .expect(400);
    await request(server)
      .post(syncUrl)
      .set('Authorization', authorization)
      .send({
        entries: Array.from({ length: 501 }, () => ({
          date: today,
          domain: 'youtube.com',
          seconds: 0,
        })),
      })
      .expect(400);

    const settingsUrl = '/api/v1/settings';
    await request(server).get(settingsUrl).expect(401);
    const firstSettings = await request(server)
      .get(settingsUrl)
      .set('Authorization', authorization)
      .expect(200);
    expect(firstSettings.body).toEqual({
      schemaVersion: null,
      payload: null,
      updatedAt: null,
    });

    const savedSettings = await request(server)
      .put(settingsUrl)
      .set('Authorization', authorization)
      .send({
        schemaVersion: 1,
        payload: {
          sites: [{ domain: 'youtube.com', dailyLimitMinutes: 60 }],
          blockDurationMinutes: 10,
        },
      })
      .expect(200);
    expect(savedSettings.body.schemaVersion).toBe(1);
    expect(savedSettings.body.payload.sites).toHaveLength(1);

    const staleBase = new Date(
      new Date(savedSettings.body.updatedAt).getTime() - 1,
    ).toISOString();
    const conflict = await request(server)
      .put(settingsUrl)
      .set('Authorization', authorization)
      .send({
        schemaVersion: 1,
        payload: { sites: [] },
        baseUpdatedAt: staleBase,
      })
      .expect(409);
    expect(conflict.body.error.code).toBe('SETTINGS_CONFLICT');
    expect(conflict.body.error.current.payload.sites).toHaveLength(1);

    await request(server)
      .put(settingsUrl)
      .set('Authorization', authorization)
      .send({
        schemaVersion: 1,
        payload: { sites: [] },
        baseUpdatedAt: savedSettings.body.updatedAt,
      })
      .expect(200);
  });
});
