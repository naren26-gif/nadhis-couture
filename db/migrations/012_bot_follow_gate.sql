-- =====================================================================
-- Migration 012: the bot remembers who has already followed us (so only NEW users see the "follow first" buttons)
--
-- New table bot_seen_user holds ONLY the Instagram-scoped user id and when we verified the follow. No names, no usernames,
-- no message text. (Instagram ids are personal data: the privacy policy should say the bot keeps them.)
-- The bot role bot_reader still has NO access to any table. It gets two more functions, next to bot_product_lookup():
--   bot_gate_is_verified(id) -> true/false
--   bot_gate_mark_verified(id)  (adds the id; adding it twice is harmless; ids must be 5-30 digits)
--
-- Because the bot now writes one small row, its sessions can no longer be read-only: default_transaction_read_only is
-- switched off for bot_reader. Protection rests on: no table grants, only these three functions, short timeouts, 3 connections.
--
-- Apply to DEV first, as the admin (postgres) user, then re-run db/supabase_hardening.sql (row-level security for the new table):
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/012_bot_follow_gate.sql
-- Production is applied by the owner, after dev is verified.
-- =====================================================================

CREATE TABLE bot_seen_user (
  ig_user_id  text PRIMARY KEY CHECK (ig_user_id ~ '^[0-9]{5,30}$'),
  verified_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION bot_gate_is_verified(p_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM bot_seen_user WHERE ig_user_id = p_id);
$$;

CREATE OR REPLACE FUNCTION bot_gate_mark_verified(p_id text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_id IS NULL OR p_id !~ '^[0-9]{5,30}$' THEN
    RAISE EXCEPTION 'invalid Instagram user id';
  END IF;
  INSERT INTO bot_seen_user (ig_user_id) VALUES (p_id) ON CONFLICT (ig_user_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION bot_gate_is_verified(text), bot_gate_mark_verified(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bot_gate_is_verified(text), bot_gate_mark_verified(text) TO bot_reader;

-- the bot role may write through the function above, so its sessions are no longer read-only
ALTER ROLE bot_reader RESET default_transaction_read_only;
