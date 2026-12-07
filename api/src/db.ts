import { Pool } from 'pg';

export function makePool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  return new Pool({ connectionString, max: 10, connectionTimeoutMillis: 15000 });
}
