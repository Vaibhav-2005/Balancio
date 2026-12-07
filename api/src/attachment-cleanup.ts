import { Pool } from 'pg';
import { AttachmentStorage } from './storage';

// Deletions are queued by a Postgres trigger, including cascades from a
// transaction or ledger. Failed object deletes remain in the queue for retry.
export async function drainAttachmentDeletions(pool: Pool, storage: AttachmentStorage, limit = 50) {
  const result = await pool.query('SELECT object_key FROM attachment_deletions ORDER BY created_at LIMIT $1', [limit]);
  for (const row of result.rows as { object_key: string }[]) {
    try {
      await storage.remove(row.object_key);
      await pool.query('DELETE FROM attachment_deletions WHERE object_key = $1', [row.object_key]);
    } catch (error) {
      await pool.query('UPDATE attachment_deletions SET attempts = attempts + 1 WHERE object_key = $1', [row.object_key]);
      console.error('Attachment object deletion will be retried', error);
    }
  }
}
