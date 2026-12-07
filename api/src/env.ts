import { config } from 'dotenv';
import { resolve } from 'node:path';

// Neon writes the project connection strings at the monorepo root. Keep the
// API's local .env as a fallback for developers using Docker PostgreSQL.
export function loadEnvironment() {
  config({ path: resolve(__dirname, '../../.env.local') });
  config({ path: resolve(__dirname, '../../.env') });
  config({ path: resolve(__dirname, '../.env') });
}
