import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createAppModule } from './app.module';
import type { AppConfig } from './config/config';
import { hidePlatformApi, staticSite } from './static-site';

/** Builds the HTTP app; shared by `main.ts` and the e2e tests. */
export async function createApp(config: AppConfig, opts: { logger?: boolean } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(createAppModule(config), {
    logger: opts.logger === false ? false : ['log', 'warn', 'error'],
  });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  // credentials: the back office's refresh token is an httpOnly cookie (M4).
  app.enableCors({ origin: config.CORS_ORIGIN.split(','), credentials: true });
  const trust = config.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(trust) ? Number(trust) : trust === 'true' ? true : trust);
  if (!config.PLATFORM_API_ENABLED) app.use(hidePlatformApi);
  if (config.STATIC_DIR) app.use(staticSite(config.STATIC_DIR));
  app.disable('x-powered-by');
  app.enableShutdownHooks();
  return app;
}
