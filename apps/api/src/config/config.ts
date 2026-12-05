import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  /** Interface to bind (e.g. 127.0.0.1 behind a reverse proxy); all interfaces when unset. */
  HOST: z.string().optional(),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  /**
   * Express `trust proxy`: `loopback` behind a local reverse proxy, a hop count
   * (e.g. `1`) behind a platform load balancer such as Render's. Client IPs feed
   * the rate limiter and the audit log.
   */
  TRUST_PROXY: z.string().default('loopback'),
  /**
   * Serve the built front-ends from this API (single-origin deployments): a
   * directory containing `web/` (back office, served at `/`) and `pos/` (till
   * PWA built with POS_BASE=/pos/, served at `/pos/`). Unset in development.
   */
  STATIC_DIR: z.string().optional(),
  /** `false` hides the operator API (/api/v1/platform/*) behind a 404. */
  PLATFORM_API_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  /** Tenant traffic. Must be a role WITHOUT BYPASSRLS: isolation depends on it. */
  DATABASE_URL: z.url(),
  /** Operator console + tenant provisioning only. Role WITH BYPASSRLS. */
  PLATFORM_DATABASE_URL: z.url(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  /** Uploaded receipts and generated exports (local disk driver). */
  STORAGE_DIR: z.string().default('var/storage'),
  /** When set, report exports go through BullMQ on this Redis; otherwise an in-process DB-backed queue. */
  REDIS_URL: z.string().optional(),
  /** Poll interval of the in-process export worker (0 = only run when kicked). */
  EXPORT_POLL_MS: z.coerce.number().int().min(0).default(3000),

  /** Bearer token for /platform/* until the operator console gets its own users. */
  PLATFORM_ADMIN_TOKEN: z.string().min(32, 'PLATFORM_ADMIN_TOKEN must be at least 32 characters'),
});

export type AppConfig = z.infer<typeof envSchema>;

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}
