const { chromium } = require('playwright-core');
const { Pool } = require('pg');
const { randomUUID } = require('node:crypto');
require('../api/dist/env').loadEnvironment();
const { createAttachmentStorage } = require('../api/dist/storage');
const { drainAttachmentDeletions } = require('../api/dist/attachment-cleanup');

const base = process.env.WEB_TEST_URL || 'http://localhost:5173';
if (process.env.NEON_BRANCH !== 'development') throw new Error('Web smoke test requires the Neon development branch');
const tag = randomUUID().slice(0, 8);
const ownerEmail = `web-owner-${tag}@example.com`;
const viewerEmail = `web-viewer-${tag}@example.com`;
const password = 'test-password-123';
const pool = new Pool({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL });
let browser;
async function expectBalanceColor(page, expected) {
  const actual = await page.locator('.balance-card strong').evaluate(element => getComputedStyle(element).color);
  if (actual !== expected) throw new Error(`Balance color ${actual} did not match ${expected}`);
}

async function register(page, email) {
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.getByRole('button', { name: 'New here? Create an account' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByText(email, { exact: true }).waitFor();
}

async function ledgerIdFor(email) {
  const result = await pool.query('SELECT l.id FROM ledgers l JOIN users u ON u.id = l.owner_id WHERE u.email = $1 ORDER BY l.created_at DESC LIMIT 1', [email]);
  if (!result.rows[0]) throw new Error('Browser-created ledger missing from database');
  return result.rows[0].id;
}

async function resetLinkFor(email) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const inbox = await fetch('http://127.0.0.1:8025/api/v1/messages').then(r => r.json());
    const message = inbox.messages.find(item => JSON.stringify(item).includes(email));
    if (message) {
      const detail = await fetch(`http://127.0.0.1:8025/api/v1/message/${message.ID}`).then(r => r.json());
      const url = detail.Text?.match(/http:\/\/localhost:5173\/#reset=[A-Za-z0-9_-]+/)?.[0];
      if (url) return url;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Password reset email did not arrive in Mailpit');
}

async function main() {
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const ownerContext = await browser.newContext();
  const viewerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  const viewer = await viewerContext.newPage();
  owner.on('dialog', dialog => dialog.accept());
  try {
    await register(owner, ownerEmail);
    await owner.getByRole('button', { name: 'Create your first ledger' }).click();
    await owner.getByRole('dialog').getByLabel('Ledger name').fill('Initial ledger');
    await owner.getByRole('dialog').getByRole('button', { name: 'Create ledger' }).click();
    await owner.getByRole('heading', { name: 'Initial ledger' }).waitFor();
    await owner.getByRole('button', { name: 'Rename' }).click();
    await owner.getByRole('dialog').getByLabel('Ledger name').fill('Web smoke ledger');
    await owner.getByRole('dialog').getByRole('button', { name: 'Save name' }).click();
    await owner.getByRole('heading', { name: 'Web smoke ledger' }).waitFor();
    console.log('web registration, ledger creation, and rename: passed');
    let failLedgerRead = true;
    await owner.route('http://localhost:4000/ledgers', route => {
      if (failLedgerRead) { failLedgerRead = false; return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"sleeping"}' }); }
      return route.continue();
    });
    await owner.reload();
    await owner.getByRole('heading', { name: 'Web smoke ledger' }).waitFor();
    if (failLedgerRead) throw new Error('Sleeping-server retry was not exercised');
    await owner.unroute('http://localhost:4000/ledgers');
    if (await owner.evaluate(() => localStorage.getItem('balancio_token'))) throw new Error('Web session token remained in localStorage');
    console.log('HTTP-only session restored after reload: passed');

    await owner.getByLabel('Amount').fill('125.00');
    await owner.getByLabel('Date').fill('2026-11-25');
    await owner.getByLabel('Remark').fill('Web smoke credit');
    await owner.getByRole('button', { name: 'Add transaction' }).click();
    await owner.locator('.balance-card strong.positive').getByText('₹125.00').waitFor();
    await expectBalanceColor(owner, 'rgb(102, 220, 165)');
    const creditRemark = owner.locator('.tx-note').filter({ hasText: 'Web smoke credit' });
    await creditRemark.waitFor({ state: 'visible' });
    if (await creditRemark.evaluate(element => element.getBoundingClientRect().width) < 100) throw new Error('Transaction remark has no usable width');
    await owner.getByLabel('Amount').fill('200.00');
    await owner.getByLabel('Direction').selectOption('negative');
    await owner.getByLabel('Date').fill('2026-12-01');
    await owner.getByLabel('Remark').fill('Web smoke debt');
    await owner.getByRole('button', { name: 'Add transaction' }).click();
    await owner.locator('.balance-card strong.nonpositive').getByText('-₹75.00').waitFor();
    await expectBalanceColor(owner, 'rgb(255, 126, 138)');
    console.log('web signed transactions and red debt balance: passed');

    const debt = owner.locator('.tx-row').filter({ hasText: 'Web smoke debt' });
    await debt.getByRole('button', { name: 'Edit' }).click();
    await owner.getByLabel('Amount').fill('125.00');
    await owner.getByLabel('Date').fill('2026-12-03');
    await owner.getByLabel('Remark').fill('Web debt edited');
    await owner.getByRole('button', { name: 'Save changes' }).click();
    const editedDebt = owner.locator('.tx-row').filter({ hasText: 'Web debt edited' });
    await editedDebt.waitFor();
    await editedDebt.locator('.tx-date').getByText('03 Dec').waitFor();
    await owner.locator('.balance-card strong.nonpositive').getByText('₹0.00').waitFor();
    await expectBalanceColor(owner, 'rgb(255, 126, 138)');
    await owner.locator('.tx-row').filter({ hasText: 'Web debt edited' }).getByRole('button', { name: 'Delete' }).click();
    await owner.locator('.balance-card strong.positive').getByText('₹125.00').waitFor();
    console.log('transaction edit/delete, date, remark, and red zero balance: passed');

    const ledgerId = await ledgerIdFor(ownerEmail);
    await pool.query(`INSERT INTO transactions (ledger_id, amount_minor, occurred_on, remark)
      SELECT $1, 100, '2026-10-01'::date, 'Page test ' || n FROM generate_series(1, 32) AS n`, [ledgerId]);
    await owner.reload();
    await owner.locator('.tx-row').first().waitFor();
    if (await owner.locator('.tx-row').count() !== 30) throw new Error('First transaction page was not limited to 30');
    await owner.getByRole('button', { name: 'Load more' }).click();
    await owner.locator('.tx-row').nth(32).waitFor();
    if (await owner.locator('.tx-row').count() !== 33) throw new Error('Pagination did not load remaining transactions');
    console.log('30-row transaction pagination: passed');

    const credit = owner.locator('.tx-row').filter({ hasText: 'Web smoke credit' });
    await credit.getByRole('button', { name: 'Attachments' }).click();
    await credit.locator('input[type="file"]').setInputFiles({ name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nweb smoke') });
    await credit.getByRole('button', { name: 'receipt.pdf' }).waitFor();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlKpXcAAAAASUVORK5CYII=', 'base64');
    await credit.locator('input[type="file"]').setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: png });
    await credit.getByRole('button', { name: 'image.png' }).waitFor();
    const [imageTab] = await Promise.all([owner.waitForEvent('popup'), credit.getByRole('button', { name: 'image.png' }).click()]);
    await imageTab.waitForURL(/balancio-attachments/);
    if ((await imageTab.request.get(imageTab.url())).status() !== 200) throw new Error('Signed image URL did not serve bytes');
    await imageTab.close();
    console.log('web PDF/image upload and signed image viewing: passed');

    await register(viewer, viewerEmail);
    await owner.getByPlaceholder('Registered email address').fill(viewerEmail);
    await owner.getByRole('button', { name: 'Share', exact: true }).click();
    await owner.getByText(viewerEmail, { exact: true }).waitFor();
    await viewer.reload();
    await viewer.getByRole('heading', { name: 'Web smoke ledger' }).waitFor();
    if (await viewer.locator('.transaction-form').count()) throw new Error('Viewer received write form');
    const viewerCredit = viewer.locator('.tx-row').filter({ hasText: 'Web smoke credit' });
    await viewerCredit.getByRole('button', { name: 'Attachments' }).click();
    await viewerCredit.getByRole('button', { name: 'receipt.pdf' }).waitFor();
    if (await viewerCredit.getByText('Upload image or file').count()) throw new Error('Viewer received attachment upload');
    const denied = await viewer.evaluate(async id => {
      const response = await fetch(`http://localhost:4000/ledgers/${id}/transactions`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amountMinor: 100, occurredOn: '2026-12-07', remark: 'denied' })
      });
      return response.status;
    }, ledgerId);
    if (denied !== 403) throw new Error(`Viewer write returned HTTP ${denied}`);
    console.log('web read-only sharing and attachment viewing: passed');

    await credit.locator('.attachment-item').filter({ hasText: 'receipt.pdf' }).getByRole('button', { name: 'Delete' }).click();
    await credit.getByRole('button', { name: 'image.png' }).waitFor();
    await owner.locator('.content-heading').getByRole('button', { name: 'Delete' }).click();
    await owner.getByRole('heading', { name: 'Start with a ledger' }).waitFor();
    console.log('web attachment and ledger deletion: passed');

    await owner.getByRole('button', { name: 'Sign out' }).click();
    await owner.getByRole('heading', { name: 'Welcome back' }).waitFor();
    if (await owner.evaluate(async () => (await fetch('http://localhost:4000/auth/me', { credentials: 'include' })).status) !== 401) throw new Error('Logout did not revoke session');
    await owner.getByRole('button', { name: 'Forgot password?' }).click();
    await owner.getByRole('button', { name: 'Send reset link' }).click();
    await owner.getByRole('status').getByText('If that account exists, a reset link has been sent.').waitFor();
    const resetUrl = await resetLinkFor(ownerEmail);
    await owner.goto(resetUrl, { waitUntil: 'domcontentloaded' });
    await owner.getByLabel('New password').fill('new-test-password-123');
    await owner.getByLabel('Confirm password').fill('new-test-password-123');
    await owner.getByRole('button', { name: 'Reset password' }).click();
    await owner.getByRole('status').getByText('Password updated. Please sign in.').waitFor();
    await owner.getByLabel('Password').fill('new-test-password-123');
    await owner.getByRole('button', { name: 'Sign in' }).click();
    await owner.getByText(ownerEmail, { exact: true }).waitFor();
    await owner.evaluate(token => { location.hash = `reset=${token}`; }, 'A'.repeat(43));
    await owner.getByRole('heading', { name: 'Choose a new password' }).waitFor();
    await owner.evaluate(() => { location.hash = ''; });
    await owner.getByRole('heading', { name: 'Start with a ledger' }).waitFor();
    await pool.query('UPDATE sessions SET revoked_at = now() WHERE user_id = (SELECT id FROM users WHERE email = $1)', [ownerEmail]);
    await owner.getByRole('button', { name: 'Create your first ledger' }).click();
    await owner.getByRole('dialog').getByLabel('Ledger name').fill('Should not be created');
    await owner.getByRole('dialog').getByRole('button', { name: 'Create ledger' }).click();
    await owner.getByRole('heading', { name: 'Welcome back' }).waitFor();
    if (await owner.getByRole('dialog').count()) throw new Error('Ledger dialog remained open after session expiry');
    console.log('logout, Mailpit recovery, new login, and revoked-session handling: passed');
  } finally {
    await browser.close();
    await pool.query('DELETE FROM users WHERE email IN ($1, $2)', [ownerEmail, viewerEmail]);
    await drainAttachmentDeletions(pool, createAttachmentStorage());
    await pool.end();
    console.log('temporary users removed');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
