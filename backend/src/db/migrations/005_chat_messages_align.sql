-- Phase 6: Align chat_messages for authenticated persistent fan chat and moderation metadata.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'chat_messages'
      AND column_name = 'message'
  ) THEN
    ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chk_chat_message_len;
    ALTER TABLE chat_messages RENAME COLUMN message TO text;
  END IF;
END $$;

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS moderation_category VARCHAR(32) NOT NULL DEFAULT 'safe';

-- Remove any legacy anonymous rows before enforcing authenticated sender FK.
DELETE FROM chat_messages WHERE user_id IS NULL;

ALTER TABLE chat_messages
  ALTER COLUMN user_id SET NOT NULL;

ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_user_id_fkey;
ALTER TABLE chat_messages
  ADD CONSTRAINT chat_messages_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chk_chat_text_len;
ALTER TABLE chat_messages
  ADD CONSTRAINT chk_chat_text_len CHECK (char_length(trim(text)) BETWEEN 1 AND 500);

ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chk_chat_sender_nonempty;
ALTER TABLE chat_messages DROP COLUMN IF EXISTS sender_name;

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created_asc_id
  ON chat_messages (match_id, created_at ASC, id ASC);
