CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  object_key text NOT NULL UNIQUE,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  content_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attachments_transaction_idx ON attachments (transaction_id, created_at, id);

CREATE TABLE IF NOT EXISTS attachment_deletions (
  object_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION queue_attachment_deletion() RETURNS trigger AS $$
BEGIN
  INSERT INTO attachment_deletions (object_key) VALUES (OLD.object_key)
  ON CONFLICT (object_key) DO NOTHING;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS attachments_queue_deletion ON attachments;
CREATE TRIGGER attachments_queue_deletion AFTER DELETE ON attachments
FOR EACH ROW EXECUTE FUNCTION queue_attachment_deletion();
