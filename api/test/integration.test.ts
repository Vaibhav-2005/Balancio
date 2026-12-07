import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Pool } from 'pg';
import { createApp } from '../src/app';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AttachmentStorage } from '../src/storage';
import { drainAttachmentDeletions } from '../src/attachment-cleanup';
import type { ResetMailer } from '../src/mailer';
import { hashToken } from '../src/sessions';

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('API against PostgreSQL', () => {
  const pool = new Pool({ connectionString: url });
  const objects = new Map<string, Buffer>();
  let failRemoval = false;
  const storage: AttachmentStorage = {
    async put(key, bytes) { objects.set(key, bytes); },
    async signedReadUrl(key) { return `https://example.invalid/${key}`; },
    async remove(key) { if (failRemoval) throw new Error('Storage unavailable'); objects.delete(key); }
  };
  const resetLinks: { email: string; url: string }[] = [];
  const mailer: ResetMailer = { async sendPasswordReset(email, url) { resetLinks.push({ email, url }); } };
  const app = createApp(pool, undefined, storage, mailer);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let ownerToken: string; let viewerToken: string; let ledgerId: string;
  beforeAll(async () => {
    await pool.query(readFileSync(join(__dirname, '../db/001_initial.sql'), 'utf8'));
    await pool.query(readFileSync(join(__dirname, '../db/002_attachments.sql'), 'utf8'));
    await pool.query(readFileSync(join(__dirname, '../db/003_auth_sessions.sql'), 'utf8'));
    const owner = await request(app).post('/auth/register').send({ email: `owner-${suffix}@example.com`, password: 'test-password' });
    const viewer = await request(app).post('/auth/register').send({ email: `viewer-${suffix}@example.com`, password: 'test-password' });
    ownerToken = owner.body.token; viewerToken = viewer.body.token;
  });
  afterAll(async () => { await pool.query('DELETE FROM users WHERE email IN ($1, $2)', [`owner-${suffix}@example.com`, `viewer-${suffix}@example.com`]); await pool.end(); });
  it('responds to health and rejects unauthenticated access', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/ledgers')).status).toBe(401);
  });
  it('uses revocable sessions and an HTTP-only web cookie', async () => {
    const loggedIn = await request(app).post('/auth/login').set('X-Balancio-Client', 'web').send({ email: `owner-${suffix}@example.com`, password: 'test-password' });
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.body.token).toBeUndefined();
    expect(loggedIn.headers['set-cookie'][0]).toContain('HttpOnly');
    const maxAgeSeconds = Number(loggedIn.headers['set-cookie'][0].match(/Max-Age=(\d+)/)?.[1]);
    expect(maxAgeSeconds).toBeGreaterThanOrEqual(7 * 24 * 60 * 60);
    const cookie = loggedIn.headers['set-cookie'][0].split(';')[0];
    const token = cookie.split('=')[1];
    const lifetime = await pool.query('SELECT EXTRACT(EPOCH FROM (expires_at - created_at)) AS seconds FROM sessions WHERE token_hash = $1', [hashToken(token)]);
    expect(Number(lifetime.rows[0].seconds)).toBeGreaterThanOrEqual(7 * 24 * 60 * 60);
    expect((await request(app).get('/auth/me').set('Cookie', cookie)).status).toBe(200);
    expect((await request(app).post('/ledgers').set('Cookie', cookie).set('Origin', 'https://wrong.example').send({ name: 'Denied', currency: 'INR' })).status).toBe(403);
    expect((await request(app).post('/auth/logout').set('Cookie', cookie).set('Origin', 'http://localhost:5173')).status).toBe(204);
    expect((await request(app).get('/auth/me').set('Cookie', cookie)).status).toBe(401);
  });
  it('resets a password once and revokes active sessions', async () => {
    const existingToken = ownerToken;
    const email = `owner-${suffix}@example.com`;
    expect((await request(app).post('/auth/request-reset').send({ email })).status).toBe(202);
    expect((await request(app).post('/auth/request-reset').send({ email: `missing-${suffix}@example.com` })).status).toBe(202);
    expect(resetLinks).toHaveLength(1);
    const token = new URL(resetLinks[0].url).hash.slice('#reset='.length);
    expect((await request(app).post('/auth/reset-password').send({ token, password: 'new-test-password' })).status).toBe(200);
    expect((await request(app).post('/auth/reset-password').send({ token, password: 'another-password' })).status).toBe(400);
    expect((await request(app).get('/ledgers').set('Authorization', `Bearer ${existingToken}`)).status).toBe(401);
    expect((await request(app).post('/auth/login').send({ email, password: 'test-password' })).status).toBe(401);
    const login = await request(app).post('/auth/login').send({ email, password: 'new-test-password' });
    expect(login.status).toBe(200);
    ownerToken = login.body.token;
  });
  it('creates, renames, and calculates a ledger balance', async () => {
    const created = await request(app).post('/ledgers').set('Authorization', `Bearer ${ownerToken}`).send({ name: 'People', currency: 'INR' });
    expect(created.status).toBe(201); ledgerId = created.body.id;
    const renamed = await request(app).patch(`/ledgers/${ledgerId}`).set('Authorization', `Bearer ${ownerToken}`).send({ name: 'Friends' });
    expect(renamed.body.name).toBe('Friends');
    for (const [amountMinor, occurredOn] of [[10000, '2026-12-01'], [-12000, '2026-12-02'], [2000, '2026-12-03']] as const) {
      expect((await request(app).post(`/ledgers/${ledgerId}/transactions`).set('Authorization', `Bearer ${ownerToken}`).send({ amountMinor, occurredOn, remark: '' })).status).toBe(201);
    }
    const ledger = await request(app).get(`/ledgers/${ledgerId}`).set('Authorization', `Bearer ${ownerToken}`);
    expect(ledger.body.balanceMinor).toBe('0');
  });
  it('paginates without duplication and updates and deletes transactions', async () => {
    const path = `/ledgers/${ledgerId}/transactions`;
    const first = await request(app).get(`${path}?limit=2`).set('Authorization', `Bearer ${ownerToken}`);
    const second = await request(app).get(`${path}?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`).set('Authorization', `Bearer ${ownerToken}`);
    expect(first.body.items).toHaveLength(2); expect(second.body.items).toHaveLength(1);
    expect(new Set([...first.body.items, ...second.body.items].map(v => v.id)).size).toBe(3);
    const txId = first.body.items[0].id;
    expect((await request(app).patch(`${path}/${txId}`).set('Authorization', `Bearer ${ownerToken}`).send({ amountMinor: -500 })).status).toBe(200);
    expect((await request(app).delete(`${path}/${txId}`).set('Authorization', `Bearer ${ownerToken}`)).status).toBe(204);
  });
  it('lets registered viewers read but not write', async () => {
    const path = `/ledgers/${ledgerId}`;
    expect((await request(app).get(path).set('Authorization', `Bearer ${viewerToken}`)).status).toBe(404);
    expect((await request(app).post(`${path}/viewers`).set('Authorization', `Bearer ${ownerToken}`).send({ email: `viewer-${suffix}@example.com` })).status).toBe(201);
    expect((await request(app).get(path).set('Authorization', `Bearer ${viewerToken}`)).body.role).toBe('viewer');
    expect((await request(app).get(`${path}/transactions`).set('Authorization', `Bearer ${viewerToken}`)).status).toBe(200);
    expect((await request(app).post(`${path}/transactions`).set('Authorization', `Bearer ${viewerToken}`).send({ amountMinor: 100, occurredOn: '2026-12-04', remark: '' })).status).toBe(403);
    expect((await request(app).patch(path).set('Authorization', `Bearer ${viewerToken}`).send({ name: 'Hacked' })).status).toBe(403);
  });
  it('enforces attachment permissions and cleans up deleted objects', async () => {
    const tx = (await request(app).get(`/ledgers/${ledgerId}/transactions`).set('Authorization', `Bearer ${ownerToken}`)).body.items[0];
    const path = `/ledgers/${ledgerId}/transactions/${tx.id}/attachments`;
    const pdf = Buffer.from('%PDF-1.4\nattachment test');
    expect((await request(app).post(path).set('Authorization', `Bearer ${viewerToken}`).attach('file', pdf, { filename: 'receipt.pdf', contentType: 'application/pdf' })).status).toBe(403);
    expect((await request(app).post(path).set('Authorization', `Bearer ${ownerToken}`).attach('file', Buffer.from('not a PDF'), { filename: 'fake.pdf', contentType: 'application/pdf' })).status).toBe(415);
    expect((await request(app).post(path).set('Authorization', `Bearer ${ownerToken}`).attach('file', Buffer.alloc(10 * 1024 * 1024 + 1, 65), { filename: 'large.txt', contentType: 'text/plain' })).status).toBe(413);
    const uploaded = await request(app).post(path).set('Authorization', `Bearer ${ownerToken}`).attach('file', pdf, { filename: 'receipt.pdf', contentType: 'application/pdf' });
    expect(uploaded.status).toBe(201);
    expect(uploaded.body).toMatchObject({ fileName: 'receipt.pdf', sizeBytes: pdf.length, contentType: 'application/pdf' });
    expect(objects.size).toBe(1);
    expect((await request(app).get(path).set('Authorization', `Bearer ${viewerToken}`)).body).toHaveLength(1);
    expect((await request(app).get(`${path}/${uploaded.body.id}/url`).set('Authorization', `Bearer ${viewerToken}`)).status).toBe(200);
    expect((await request(app).delete(`${path}/${uploaded.body.id}`).set('Authorization', `Bearer ${viewerToken}`)).status).toBe(403);
    expect((await request(app).delete(`${path}/${uploaded.body.id}`).set('Authorization', `Bearer ${ownerToken}`)).status).toBe(204);
    expect(objects.size).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM attachment_deletions')).rows[0].n).toBe(0);
  });
  it('queues and removes files when a transaction or ledger is deleted', async () => {
    const transaction = async () => (await request(app).post(`/ledgers/${ledgerId}/transactions`).set('Authorization', `Bearer ${ownerToken}`).send({ amountMinor: 100, occurredOn: '2026-12-05', remark: '' })).body.id;
    const pdf = Buffer.from('%PDF-1.4\nattachment test');
    const first = await transaction();
    const firstPath = `/ledgers/${ledgerId}/transactions/${first}`;
    expect((await request(app).post(`${firstPath}/attachments`).set('Authorization', `Bearer ${ownerToken}`).attach('file', pdf, { filename: 'one.pdf', contentType: 'application/pdf' })).status).toBe(201);
    expect((await request(app).delete(firstPath).set('Authorization', `Bearer ${ownerToken}`)).status).toBe(204);
    expect(objects.size).toBe(0);
    const second = await transaction();
    expect((await request(app).post(`/ledgers/${ledgerId}/transactions/${second}/attachments`).set('Authorization', `Bearer ${ownerToken}`).attach('file', pdf, { filename: 'two.pdf', contentType: 'application/pdf' })).status).toBe(201);
    expect((await request(app).delete(`/ledgers/${ledgerId}`).set('Authorization', `Bearer ${ownerToken}`)).status).toBe(204);
    expect(objects.size).toBe(0);
  });
  it('keeps failed object deletion queued for retry', async () => {
    const ledger = (await request(app).post('/ledgers').set('Authorization', `Bearer ${ownerToken}`).send({ name: 'Retry', currency: 'INR' })).body;
    const tx = (await request(app).post(`/ledgers/${ledger.id}/transactions`).set('Authorization', `Bearer ${ownerToken}`).send({ amountMinor: 100, occurredOn: '2026-12-06', remark: '' })).body;
    const path = `/ledgers/${ledger.id}/transactions/${tx.id}/attachments`;
    const uploaded = await request(app).post(path).set('Authorization', `Bearer ${ownerToken}`).attach('file', Buffer.from('%PDF-1.4\ntest'), { filename: 'retry.pdf', contentType: 'application/pdf' });
    expect(uploaded.status).toBe(201);
    failRemoval = true;
    expect((await request(app).delete(`${path}/${uploaded.body.id}`).set('Authorization', `Bearer ${ownerToken}`)).status).toBe(204);
    expect(objects.size).toBe(1);
    expect((await pool.query('SELECT count(*)::int AS n FROM attachment_deletions')).rows[0].n).toBe(1);
    failRemoval = false;
    await drainAttachmentDeletions(pool, storage);
    expect(objects.size).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM attachment_deletions')).rows[0].n).toBe(0);
  });
});
