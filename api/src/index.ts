import { loadEnvironment } from './env';
import { createApp } from './app';
import { makePool } from './db';
import { createAttachmentStorage } from './storage';
import { drainAttachmentDeletions } from './attachment-cleanup';
import { createResetMailer } from './mailer';

loadEnvironment();
const pool = makePool();
const storage = process.env.AWS_ENDPOINT_URL_S3 ? createAttachmentStorage() : undefined;
const app = createApp(pool, process.env.WEB_ORIGIN, storage, createResetMailer());
const port = Number(process.env.PORT || 4000);
const host = process.env.API_HOST || '127.0.0.1';
app.listen(port, host, () => console.log(`Balancio API listening on ${host}:${port}`));
if (storage) {
  const sweep = () => drainAttachmentDeletions(pool, storage).catch(error => console.error('Attachment cleanup failed', error));
  void sweep();
  setInterval(sweep, 60_000).unref();
}
