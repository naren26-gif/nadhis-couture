-- =====================================================================
-- Migration 011: a read-only door for the Instagram bot (product price and stock, nothing else)
--
-- The bot (bot/ folder) must answer "what does NC-104 cost and what sizes are left?". It gets a separate database role,
-- `bot_reader`, that can read NO table and NO view. Its only permission is to call ONE function, bot_product_lookup().
-- The function returns just: product name, product code, colour, size, selling price, units in stock - for active items.
-- It never returns wholesale cost, suppliers, customers, orders, payments or stock history.
--
-- This file creates the role WITHOUT a login or password (so nothing secret is in the repository) and the function.
-- The login and password are set by db/supabase_hardening.sql (psql variable bot_password); re-run it after this file.
--
-- Safe on existing data (adds a role and a function only). Apply to DEV first, as the admin (postgres) user:
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/011_bot_reader.sql
-- Production is applied by the owner, after dev is verified.
-- =====================================================================

-- 1. the role (no login yet, no password, no powers)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bot_reader') THEN
    CREATE ROLE bot_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;

-- 2. the one function. SECURITY DEFINER = it runs with its owner's rights, so the bot needs no table access at all.
--    Fixed search_path so nobody can trick it into reading a look-alike object.
CREATE OR REPLACE FUNCTION bot_product_lookup(p_code text)
RETURNS TABLE (
  product_name text,
  product_code text,
  colour       text,
  size         text,
  list_price   numeric(12,2),
  on_hand      int
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.name, p.product_code, v.colour, v.size, v.list_price,
         COALESCE((SELECT SUM(m.quantity) FROM inventory_movement m WHERE m.variant_id = v.variant_id), 0)::int
    FROM product p
    JOIN product_variant v ON v.product_id = p.product_id
   WHERE p.is_active AND v.is_active
     AND length(p_code) BETWEEN 1 AND 30
     AND p.product_code IS NOT NULL
     AND upper(p.product_code) = upper(btrim(p_code))
   ORDER BY v.colour, v.size
   LIMIT 50;
$$;

-- 3. only the bot role may call it (functions are open to everyone by default)
REVOKE ALL ON FUNCTION bot_product_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bot_product_lookup(text) TO bot_reader;

-- 4. the role itself: no table access, no creating things, read-only sessions, short queries, few connections
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM bot_reader;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM bot_reader;
REVOKE CREATE ON SCHEMA public FROM bot_reader;
GRANT USAGE ON SCHEMA public TO bot_reader;
ALTER ROLE bot_reader SET search_path = public;
ALTER ROLE bot_reader SET statement_timeout = '5s';
ALTER ROLE bot_reader SET default_transaction_read_only = on;
ALTER ROLE bot_reader CONNECTION LIMIT 3;
