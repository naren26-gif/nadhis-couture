-- =====================================================================
-- Migration 010: two-step login (authenticator app) and a record of user-management actions
--
-- app_user gets:
--   totp_secret_enc  the user's authenticator secret, ENCRYPTED by the app (AES-256-GCM, key TOTP_ENC_KEY). Never plain text.
--   totp_enabled     true once the user has confirmed a code from their authenticator app
--   totp_enabled_at  when that happened
--   totp_last_step   the last 30-second step accepted, so one code can never be used twice
-- New tables:
--   app_user_backup_code  8 one-time backup codes per user, stored only as bcrypt hashes
--   app_user_audit        who did what to whom and when (append-only: the app can add rows, never change or delete them)
--
-- Existing users keep working: they have totp_enabled = false and are sent to the set-up screen at their next login.
-- Safe on existing data (only adds columns/tables). No user data is created here.
--
-- Apply to DEV first, as the admin (postgres) user. One transaction: if anything fails, nothing is applied.
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/010_two_factor.sql
-- Then re-run db/supabase_hardening.sql (it turns on row-level security for the new tables and makes the audit log append-only).
-- =====================================================================

ALTER TABLE app_user
  ADD COLUMN totp_secret_enc text,
  ADD COLUMN totp_enabled    boolean NOT NULL DEFAULT false,
  ADD COLUMN totp_enabled_at timestamptz,
  ADD COLUMN totp_last_step  bigint,
  ADD CONSTRAINT app_user_totp_secret_chk CHECK (NOT totp_enabled OR totp_secret_enc IS NOT NULL);

CREATE TABLE app_user_backup_code (
  code_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES app_user (user_id),
  code_hash  text NOT NULL,
  used_at    timestamptz,                       -- set when the code is used
  revoked_at timestamptz,                       -- set when the user generates a new set, or two-step is reset
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_user_backup_code_user_ix ON app_user_backup_code (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;

CREATE TABLE app_user_audit (
  audit_id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id  uuid NOT NULL REFERENCES app_user (user_id),   -- who did it
  target_user_id uuid NOT NULL REFERENCES app_user (user_id),   -- who it was done to (same as actor for own actions)
  action         text NOT NULL CHECK (action IN (
                   'user_created', 'user_activated', 'user_deactivated', 'two_step_reset',
                   'two_step_enabled', 'backup_codes_regenerated', 'password_changed')),
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,            -- small facts only (for example the role); never secrets
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_user_audit_created_ix ON app_user_audit (created_at DESC);

-- The app may read, add and update (no delete). Hardening also removes UPDATE from the audit table.
GRANT SELECT, INSERT, UPDATE ON app_user_backup_code TO app_backend;
GRANT SELECT, INSERT ON app_user_audit TO app_backend;
