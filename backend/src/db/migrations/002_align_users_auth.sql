-- Align users table with Krikbuzz Live auth contract:
-- name (non-unique), role in ('fan', 'admin'), case-insensitive unique email.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'users'
      AND column_name = 'username'
  ) THEN
    ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_username_len;
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_key;
    ALTER TABLE users RENAME COLUMN username TO name;
  END IF;
END $$;

ALTER TABLE users ALTER COLUMN name TYPE VARCHAR(120);

UPDATE users
SET role = 'fan'
WHERE role NOT IN ('fan', 'admin');

ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_role;
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'fan';
ALTER TABLE users ADD CONSTRAINT chk_users_role CHECK (role IN ('fan', 'admin'));

ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_name_len;
ALTER TABLE users ADD CONSTRAINT chk_users_name_len CHECK (char_length(trim(name)) >= 2);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower
  ON users (lower(email));
