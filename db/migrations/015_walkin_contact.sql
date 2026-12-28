-- =====================================================================
-- Migration 015: phone number (and optional name) on a walk-in order
--
-- A walk-in order has no customer record, so there was nowhere to keep a number to send the order details to on
-- WhatsApp. Two new columns on customer_order, both empty for every existing order. No existing data is changed.
-- The app requires the phone number for a walk-in order and leaves both empty when a customer is chosen.
--
-- Apply to DEV first, as the admin (postgres) user. One transaction: if anything fails, nothing is applied.
-- Safe to re-run.
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/015_walkin_contact.sql
-- Then re-run db/supabase_hardening.sql (safe to re-run).
-- =====================================================================

ALTER TABLE customer_order
  ADD COLUMN IF NOT EXISTS walkin_name  text,
  ADD COLUMN IF NOT EXISTS walkin_phone text;
