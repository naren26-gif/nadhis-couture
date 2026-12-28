-- =====================================================================
-- Migration 016: "Cash" as a payment type
--
-- The screens read their payment types from payment_method_ref, so this one row is all that is needed. The list is
-- shared: Cash appears for order payments, refunds, supplier payments and courier month-end payments.
-- Data only: no table is changed and no existing payment is touched. Safe to re-run (it does nothing if "Cash"
-- already exists).
--
-- Apply to DEV first, as the admin (postgres) user. One transaction: if anything fails, nothing is applied.
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/016_cash_payment_method.sql
-- Re-running db/supabase_hardening.sql is not needed (no schema change).
-- =====================================================================

INSERT INTO payment_method_ref (name)
SELECT 'Cash' WHERE NOT EXISTS (SELECT 1 FROM payment_method_ref WHERE lower(btrim(name)) = 'cash');
