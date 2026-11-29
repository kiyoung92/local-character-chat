import { createDbClient } from '../client.js';
import { seedLocalUser } from '../seed.js';
import { loadDatabaseUrl, sanitizeErrorMessage } from './database-url.js';

// make seed: local 사용자 1행을 멱등하게 넣는다
async function main(): Promise<number> {
  const env = loadDatabaseUrl();
  if (!env.ok) {
    process.stderr.write(`seed: ${env.message}\n`);
    return 1;
  }
  const client = createDbClient(env.url, { max: 1, applicationName: 'lcc-seed' });
  try {
    const created = await seedLocalUser(client.db);
    process.stdout.write(created ? 'seed: created local user\n' : 'seed: local user already exists\n');
    return 0;
  } catch (error: unknown) {
    process.stderr.write(`seed: failed: ${sanitizeErrorMessage(error)}\n`);
    return 1;
  } finally {
    await client.close();
  }
}

process.exitCode = await main();
