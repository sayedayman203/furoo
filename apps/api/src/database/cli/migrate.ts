import { migrate } from '../migrator';

async function main(): Promise<void> {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is required to run migrations');
  const ran = await migrate({
    adminUrl,
    appUrl: process.env.DATABASE_URL,
    platformUrl: process.env.PLATFORM_DATABASE_URL,
    log: (m) => console.log(`[migrate] ${m}`),
  });
  console.log(`[migrate] done, ${ran.length} new migration(s)`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
