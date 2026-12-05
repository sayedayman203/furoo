import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config/config';
import { createKysely } from '../src/database/create-kysely';
import { DEMO_PASSWORD } from '../src/database/seed/demo-data';
import { seedDemo } from '../src/database/seed/seed';

export const PLATFORM_TOKEN = 'test-platform-token-0123456789abcdef0123';

export function testConfig() {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    JWT_ACCESS_SECRET: 'test-jwt-secret-0123456789abcdef0123456789',
    PLATFORM_ADMIN_TOKEN: PLATFORM_TOKEN,
    DATABASE_POOL_MAX: '4',
  });
}

/** Platform (BYPASSRLS) connection for fixtures and assertions. */
export function platformDb() {
  return createKysely(process.env.PLATFORM_DATABASE_URL!, 2);
}

export async function resetAndSeed(): Promise<void> {
  const db = platformDb();
  try {
    await seedDemo(db, { reset: true });
  } finally {
    await db.destroy();
  }
}

export async function bootApp(): Promise<INestApplication> {
  const app = await createApp(testConfig(), { logger: false });
  await app.init();
  return app;
}

export async function login(app: INestApplication, tenant: string, email: string, password = DEMO_PASSWORD) {
  const res = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ tenant, email, password }).expect(200);
  return res.body as { accessToken: string; refreshToken: string };
}

/** Supertest agent bound to a bearer token. */
export function as(app: INestApplication, token: string) {
  const server = app.getHttpServer();
  const auth = { authorization: `Bearer ${token}` };
  return {
    get: (url: string) => request(server).get(`/api/v1${url}`).set(auth),
    post: (url: string, body?: object) => request(server).post(`/api/v1${url}`).set(auth).send(body),
    patch: (url: string, body?: object) => request(server).patch(`/api/v1${url}`).set(auth).send(body),
    put: (url: string, body?: object) => request(server).put(`/api/v1${url}`).set(auth).send(body),
    delete: (url: string) => request(server).delete(`/api/v1${url}`).set(auth),
  };
}
