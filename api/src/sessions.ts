import { createHash, randomBytes } from 'node:crypto';
import { Pool } from 'pg';

export const SESSION_DAYS = 30;
export const COOKIE_NAME = 'balancio_session';
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export async function createSession(pool: Pool, userId: string) {
  const token = newToken();
  await pool.query(`INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES ($1, $2, now() + $3::int * interval '1 day')`, [userId, hashToken(token), SESSION_DAYS]);
  return token;
}

export async function findSession(pool: Pool, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const result = await pool.query(`SELECT s.id AS "sessionId", u.id AS "userId", u.email
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [hashToken(token)]);
  return result.rows[0] as { sessionId: string; userId: string; email: string } | undefined;
}
