import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { ZodError, z } from 'zod';
import { MAX_ATTACHMENT_BYTES, authSchema, emailSchema, passwordSchema, ledgerSchema, renameLedgerSchema, shareSchema, transactionPatchSchema, transactionSchema } from '@balancio/shared';
import { AttachmentStorage, validateAttachment } from './storage';
import { drainAttachmentDeletions } from './attachment-cleanup';
import { COOKIE_NAME, SESSION_DAYS, createSession, findSession, hashToken, newToken } from './sessions';
import { ResetMailer } from './mailer';

type AuthedRequest = Request & { userId?: string; sessionId?: string; userEmail?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type AsyncRoute = (req: AuthedRequest, res: Response) => Promise<void>;
const wrap = (fn: AsyncRoute) => (req: AuthedRequest, res: Response, next: NextFunction) => { Promise.resolve(fn(req, res)).catch(next); };
const badId = (res: Response, ...ids: string[]) => ids.some(id => !uuid.test(id)) ? (res.status(400).json({ error: 'Invalid ID' }), true) : false;
function encodeCursor(row: { occurredOn: string; id: string }) { return Buffer.from(JSON.stringify([row.occurredOn, row.id])).toString('base64url'); }
function decodeCursor(raw: string): [string, string] | null {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString());
    return Array.isArray(value) && value.length === 2 && /^\d{4}-\d{2}-\d{2}$/.test(value[0]) && uuid.test(value[1]) ? value as [string, string] : null;
  } catch { return null; }
}

export function createApp(pool: Pool, origin = 'http://localhost:5173', storage?: AttachmentStorage, mailer?: ResetMailer | null) {
  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 } });
  const cleanup = async () => { if (storage) try { await drainAttachmentDeletions(pool, storage); } catch (error) { console.error('Attachment cleanup will be retried', error); } };
  app.use(cors({ origin, credentials: true }));
  app.use(express.json({ limit: '32kb' }));
  const limit = (attempts: number) => rateLimit({ windowMs: 15 * 60_000, limit: attempts, standardHeaders: 'draft-7', legacyHeaders: false });
  const registerLimit = limit(10);
  const loginLimit = limit(20);
  const resetRequestLimit = limit(5);
  const resetApplyLimit = limit(10);
  const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/' };
  const finishAuth = async (req: AuthedRequest, res: Response, user: { id: string; email: string }, status = 200) => {
    const token = await createSession(pool, user.id);
    if (req.header('X-Balancio-Client') === 'web') {
      res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: SESSION_DAYS * 24 * 60 * 60_000 });
      res.status(status).json({ user });
    } else res.status(status).json({ user, token });
  };
  app.get('/health', wrap(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  }));
  app.post('/auth/register', registerLimit, wrap(async (req, res) => {
    const { email, password } = authSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id, email', [email, passwordHash]);
    if (!result.rows[0]) { res.status(409).json({ error: 'Email already registered' }); return; }
    const user = result.rows[0];
    await finishAuth(req, res, user, 201);
  }));
  app.post('/auth/login', loginLimit, wrap(async (req, res) => {
    const { email, password } = authSchema.parse(req.body);
    const result = await pool.query('SELECT id, email, password_hash FROM users WHERE email = $1', [email]);
    const user = result.rows[0];
    if (!user || !await bcrypt.compare(password, user.password_hash)) { res.status(401).json({ error: 'Invalid email or password' }); return; }
    await finishAuth(req, res, { id: user.id, email: user.email });
  }));
  app.post('/auth/request-reset', resetRequestLimit, wrap(async (req, res) => {
    const { email } = z.object({ email: emailSchema }).strict().parse(req.body);
    if (!mailer) { res.status(503).json({ error: 'Password recovery email is not configured' }); return; }
    const result = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (result.rows[0]) {
      const token = newToken();
      await pool.query(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
        VALUES ($1, $2, now() + interval '30 minutes')`, [result.rows[0].id, hashToken(token)]);
      const resetUrl = `${(process.env.WEB_URL || origin).replace(/\/$/, '')}/#reset=${token}`;
      try { await mailer.sendPasswordReset(email, resetUrl); }
      catch (error) { console.error('Password reset email failed', error); }
    }
    res.status(202).json({ message: 'If that account exists, a reset link has been sent.' });
  }));
  app.post('/auth/reset-password', resetApplyLimit, wrap(async (req, res) => {
    const { token, password } = z.object({ token: z.string().min(40).max(100), password: passwordSchema }).strict().parse(req.body);
    const passwordHash = await bcrypt.hash(password, 12);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(`UPDATE password_reset_tokens SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [hashToken(token)]);
      if (!result.rows[0]) { await client.query('ROLLBACK'); res.status(400).json({ error: 'Reset link is invalid or expired' }); return; }
      const userId = result.rows[0].user_id;
      await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
      await client.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await client.query('COMMIT');
      res.clearCookie(COOKIE_NAME, cookieOptions);
      res.json({ message: 'Password updated. Please sign in.' });
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }));
  app.use((req: AuthedRequest, res, next) => {
    (async () => {
      const bearer = /^Bearer (.+)$/.exec(req.header('authorization') || '')?.[1];
      const cookie = req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
      const token = bearer || cookie;
      if (!token) { res.status(401).json({ error: 'Authentication required' }); return; }
      if (!bearer && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.header('origin') !== origin) {
        res.status(403).json({ error: 'Invalid request origin' }); return;
      }
      const session = await findSession(pool, token);
      if (!session) { res.status(401).json({ error: 'Invalid or expired session' }); return; }
      req.userId = session.userId;
      req.userEmail = session.email;
      req.sessionId = session.sessionId;
      next();
    })().catch(next);
  });
  app.get('/auth/me', wrap(async (req, res) => { res.json({ id: req.userId, email: req.userEmail }); }));
  app.post('/auth/logout', wrap(async (req, res) => {
    await pool.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [req.sessionId]);
    res.clearCookie(COOKIE_NAME, cookieOptions);
    res.status(204).end();
  }));

  async function role(ledgerId: string, userId: string): Promise<'owner' | 'viewer' | null> {
    const result = await pool.query(`SELECT CASE WHEN l.owner_id = $2 THEN 'owner' ELSE 'viewer' END AS role
      FROM ledgers l LEFT JOIN ledger_members m ON m.ledger_id = l.id AND m.user_id = $2
      WHERE l.id = $1 AND (l.owner_id = $2 OR m.user_id IS NOT NULL)`, [ledgerId, userId]);
    return result.rows[0]?.role || null;
  }
  async function requireRole(req: AuthedRequest, res: Response, write = false) {
    const access = await role(req.params.ledgerId, req.userId!);
    if (!access) { res.status(404).json({ error: 'Ledger not found' }); return null; }
    if (write && access !== 'owner') { res.status(403).json({ error: 'Read-only ledger' }); return null; }
    return access;
  }
  const ledgerSelect = `SELECT l.id, l.name, l.currency, l.created_at AS "createdAt",
    CASE WHEN l.owner_id = $1 THEN 'owner' ELSE 'viewer' END AS role,
    COALESCE((SELECT SUM(t.amount_minor) FROM transactions t WHERE t.ledger_id = l.id), 0)::text AS "balanceMinor"
    FROM ledgers l LEFT JOIN ledger_members m ON m.ledger_id = l.id AND m.user_id = $1
    WHERE (l.owner_id = $1 OR m.user_id IS NOT NULL)`;
  app.get('/ledgers', wrap(async (req, res) => {
    const result = await pool.query(`${ledgerSelect} ORDER BY l.created_at DESC, l.id DESC`, [req.userId]);
    res.json(result.rows);
  }));
  app.post('/ledgers', wrap(async (req, res) => {
    const { name, currency } = ledgerSchema.parse(req.body);
    const result = await pool.query('INSERT INTO ledgers (owner_id, name, currency) VALUES ($1, $2, $3) RETURNING id', [req.userId, name, currency]);
    const ledger = await pool.query(`${ledgerSelect} AND l.id = $2`, [req.userId, result.rows[0].id]);
    res.status(201).json(ledger.rows[0]);
  }));
  app.get('/ledgers/:ledgerId', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId)) return;
    const result = await pool.query(`${ledgerSelect} AND l.id = $2`, [req.userId, req.params.ledgerId]);
    if (!result.rows[0]) { res.status(404).json({ error: 'Ledger not found' }); return; }
    res.json(result.rows[0]);
  }));
  app.patch('/ledgers/:ledgerId', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId) || !await requireRole(req, res, true)) return;
    const { name } = renameLedgerSchema.parse(req.body);
    await pool.query('UPDATE ledgers SET name = $1 WHERE id = $2', [name, req.params.ledgerId]);
    const result = await pool.query(`${ledgerSelect} AND l.id = $2`, [req.userId, req.params.ledgerId]);
    res.json(result.rows[0]);
  }));
  app.delete('/ledgers/:ledgerId', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId) || !await requireRole(req, res, true)) return;
    await pool.query('DELETE FROM ledgers WHERE id = $1', [req.params.ledgerId]);
    await cleanup();
    res.status(204).end();
  }));
  // Sharing is email-based at the API boundary; membership is independent of invitation delivery.
  app.post('/ledgers/:ledgerId/viewers', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId) || !await requireRole(req, res, true)) return;
    const { email } = shareSchema.parse(req.body);
    const result = await pool.query(`INSERT INTO ledger_members (ledger_id, user_id, role)
      SELECT $1, id, 'viewer' FROM users WHERE email = $2 AND id <> $3
      ON CONFLICT (ledger_id, user_id) DO NOTHING RETURNING user_id`, [req.params.ledgerId, email, req.userId]);
    if (!result.rows[0]) { res.status(404).json({ error: 'Registered user not found or already shared' }); return; }
    res.status(201).json({ userId: result.rows[0].user_id, email, role: 'viewer' });
  }));
  app.get('/ledgers/:ledgerId/viewers', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId) || !await requireRole(req, res, true)) return;
    const result = await pool.query(`SELECT u.id AS "userId", u.email, m.role FROM ledger_members m JOIN users u ON u.id = m.user_id WHERE m.ledger_id = $1 ORDER BY u.email`, [req.params.ledgerId]);
    res.json(result.rows);
  }));
  app.delete('/ledgers/:ledgerId/viewers/:userId', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId, req.params.userId) || !await requireRole(req, res, true)) return;
    await pool.query('DELETE FROM ledger_members WHERE ledger_id = $1 AND user_id = $2', [req.params.ledgerId, req.params.userId]);
    res.status(204).end();
  }));

  const txSelect = `id, ledger_id AS "ledgerId", amount_minor::text AS "amountMinor",
    occurred_on::text AS "occurredOn", remark, created_at AS "createdAt", updated_at AS "updatedAt"`;
  app.get('/ledgers/:ledgerId/transactions', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId) || !await requireRole(req, res)) return;
    const limit = req.query.limit === undefined ? 30 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) { res.status(400).json({ error: 'limit must be 1–100' }); return; }
    const cursor = typeof req.query.cursor === 'string' ? decodeCursor(req.query.cursor) : null;
    if (req.query.cursor !== undefined && !cursor) { res.status(400).json({ error: 'Invalid cursor' }); return; }
    const result = await pool.query(`SELECT ${txSelect} FROM transactions WHERE ledger_id = $1
      AND ($2::date IS NULL OR (occurred_on, id) < ($2::date, $3::uuid))
      ORDER BY occurred_on DESC, id DESC LIMIT $4`, [req.params.ledgerId, cursor?.[0] || null, cursor?.[1] || null, limit + 1]);
    const items = result.rows.slice(0, limit);
    res.json({ items, nextCursor: result.rows.length > limit ? encodeCursor(items[items.length - 1]) : null });
  }));
  app.post('/ledgers/:ledgerId/transactions', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId) || !await requireRole(req, res, true)) return;
    const value = transactionSchema.parse(req.body);
    const result = await pool.query(`INSERT INTO transactions (ledger_id, amount_minor, occurred_on, remark) VALUES ($1,$2,$3,$4) RETURNING ${txSelect}`,
      [req.params.ledgerId, value.amountMinor, value.occurredOn, value.remark]);
    res.status(201).json(result.rows[0]);
  }));
  app.patch('/ledgers/:ledgerId/transactions/:transactionId', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId, req.params.transactionId) || !await requireRole(req, res, true)) return;
    const value = transactionPatchSchema.parse(req.body);
    const result = await pool.query(`UPDATE transactions SET amount_minor = COALESCE($1, amount_minor),
      occurred_on = COALESCE($2, occurred_on), remark = COALESCE($3, remark), updated_at = now()
      WHERE id = $4 AND ledger_id = $5 RETURNING ${txSelect}`,
      [value.amountMinor ?? null, value.occurredOn ?? null, value.remark ?? null, req.params.transactionId, req.params.ledgerId]);
    if (!result.rows[0]) { res.status(404).json({ error: 'Transaction not found' }); return; }
    res.json(result.rows[0]);
  }));
  app.delete('/ledgers/:ledgerId/transactions/:transactionId', wrap(async (req, res) => {
    if (badId(res, req.params.ledgerId, req.params.transactionId) || !await requireRole(req, res, true)) return;
    const result = await pool.query('DELETE FROM transactions WHERE id = $1 AND ledger_id = $2', [req.params.transactionId, req.params.ledgerId]);
    if (!result.rowCount) { res.status(404).json({ error: 'Transaction not found' }); return; }
    await cleanup();
    res.status(204).end();
  }));
  const attachmentPath = '/ledgers/:ledgerId/transactions/:transactionId/attachments';
  const attachmentGate = (write: boolean) => (req: AuthedRequest, res: Response, next: NextFunction) => {
    (async () => {
      if (badId(res, req.params.ledgerId, req.params.transactionId)) return;
      if (!await requireRole(req, res, write)) return;
      next();
    })().catch(next);
  };
  const txExists = async (ledgerId: string, transactionId: string) => {
    const result = await pool.query('SELECT 1 FROM transactions WHERE ledger_id = $1 AND id = $2', [ledgerId, transactionId]);
    return !!result.rows[0];
  };
  const attachmentSelect = `a.id, a.transaction_id AS "transactionId", a.file_name AS "fileName",
    a.content_type AS "contentType", a.size_bytes AS "sizeBytes", a.created_at AS "createdAt"`;
  app.get(attachmentPath, attachmentGate(false), wrap(async (req, res) => {
    if (!await txExists(req.params.ledgerId, req.params.transactionId)) { res.status(404).json({ error: 'Transaction not found' }); return; }
    const result = await pool.query(`SELECT ${attachmentSelect} FROM attachments a WHERE a.transaction_id = $1 ORDER BY a.created_at, a.id`, [req.params.transactionId]);
    res.json(result.rows);
  }));
  app.post(attachmentPath, attachmentGate(true), upload.single('file'), wrap(async (req, res) => {
    if (!storage) { res.status(503).json({ error: 'Attachment storage is not configured' }); return; }
    if (!await txExists(req.params.ledgerId, req.params.transactionId)) { res.status(404).json({ error: 'Transaction not found' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Choose a file' }); return; }
    let meta: ReturnType<typeof validateAttachment>;
    try { meta = validateAttachment(req.file); } catch (error) { res.status(415).json({ error: (error as Error).message }); return; }
    const key = `ledgers/${req.params.ledgerId}/transactions/${req.params.transactionId}/${randomUUID()}`;
    await storage.put(key, req.file.buffer, meta.contentType);
    try {
      const result = await pool.query(`INSERT INTO attachments (transaction_id, object_key, file_name, content_type, size_bytes)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`, [req.params.transactionId, key, meta.fileName, meta.contentType, meta.sizeBytes]);
      const item = await pool.query(`SELECT ${attachmentSelect} FROM attachments a WHERE a.id = $1`, [result.rows[0].id]);
      res.status(201).json(item.rows[0]);
    } catch (error) {
      try { await storage.remove(key); } catch (cleanupError) {
        console.error('Failed to remove unrecorded upload', cleanupError);
        await pool.query('INSERT INTO attachment_deletions (object_key) VALUES ($1) ON CONFLICT DO NOTHING', [key]).catch(console.error);
      }
      throw error;
    }
  }));
  app.get(`${attachmentPath}/:attachmentId/url`, attachmentGate(false), wrap(async (req, res) => {
    if (badId(res, req.params.attachmentId)) return;
    if (!storage) { res.status(503).json({ error: 'Attachment storage is not configured' }); return; }
    const result = await pool.query(`SELECT a.object_key, a.file_name, a.content_type FROM attachments a
      JOIN transactions t ON t.id = a.transaction_id WHERE a.id = $1 AND a.transaction_id = $2 AND t.ledger_id = $3`,
      [req.params.attachmentId, req.params.transactionId, req.params.ledgerId]);
    if (!result.rows[0]) { res.status(404).json({ error: 'Attachment not found' }); return; }
    const row = result.rows[0];
    res.json({ url: await storage.signedReadUrl(row.object_key, row.file_name, row.content_type), expiresIn: 60 });
  }));
  app.delete(`${attachmentPath}/:attachmentId`, attachmentGate(true), wrap(async (req, res) => {
    if (badId(res, req.params.attachmentId)) return;
    const result = await pool.query(`DELETE FROM attachments a USING transactions t WHERE a.id = $1
      AND a.transaction_id = $2 AND t.id = a.transaction_id AND t.ledger_id = $3`,
      [req.params.attachmentId, req.params.transactionId, req.params.ledgerId]);
    if (!result.rowCount) { res.status(404).json({ error: 'Attachment not found' }); return; }
    await cleanup();
    res.status(204).end();
  }));
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof multer.MulterError) { res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'File exceeds 10 MB limit' : error.message }); return; }
    if (error instanceof ZodError) { res.status(400).json({ error: 'Invalid input', details: error.flatten() }); return; }
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
