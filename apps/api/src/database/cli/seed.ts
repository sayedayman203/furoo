import { createKysely } from '../create-kysely';
import { seedDemo } from '../seed/seed';

async function main(): Promise<void> {
  const url = process.env.PLATFORM_DATABASE_URL;
  if (!url) throw new Error('PLATFORM_DATABASE_URL is required to seed');
  const db = createKysely(url, 2);
  try {
    await seedDemo(db, { reset: process.argv.includes('--reset'), log: (m) => console.log(`[seed] ${m}`) });
  } finally {
    await db.destroy();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
