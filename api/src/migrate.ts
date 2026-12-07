import { loadEnvironment } from './env';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { makePool } from './db';

async function main() {
  loadEnvironment();
  const pool = makePool(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL);
  try {
    const directory = join(__dirname, '../db');
    for (const file of (await readdir(directory)).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
      await pool.query(await readFile(join(directory, file), 'utf8'));
    }
    console.log('Database schema ready');
  } finally { await pool.end(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
