import { PostgresStore } from './store.js';

async function runMigrations() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL environment variable is required to run PostgreSQL migrations.');
    process.exit(1);
  }
  const store = new PostgresStore(url);
  await store.init();
  await store.close();
  console.log('Ashlok Chess PostgreSQL migrations applied successfully.');
}

void runMigrations();
