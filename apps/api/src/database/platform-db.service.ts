import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { Kysely } from 'kysely';
import { APP_CONFIG, AppConfig } from '../config/config';
import { createKysely } from './create-kysely';
import type { Database } from './schema';

/**
 * Database access for the platform operator (plans, tenant provisioning).
 * Connects as a BYPASSRLS role, so it is injected only into the platform module.
 */
@Injectable()
export class PlatformDb implements OnApplicationShutdown {
  readonly kysely: Kysely<Database>;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.kysely = createKysely(config.PLATFORM_DATABASE_URL, 3);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.kysely.destroy();
  }
}
