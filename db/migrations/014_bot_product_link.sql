-- =====================================================================
-- Migration 014: website link for the Instagram bot
--
-- Adds ONE function, bot_product_link(code): give it a design code (NC-104), get back the website slug of that design
-- (straight-kurti-cotton), or nothing if the design is not published on the storefront. The bot turns the slug into
-- https://nadhicouture.in/p/<slug>.
-- It returns no cost, supplier, customer, order or unpublished-listing data, and bot_reader still has no table access.
-- bot_product_lookup() is not touched, so the bot that is running now keeps working before, during and after this.
--
-- Needs the storefront's catalog tables (catalog_style, catalog_style_variant) in the same database. If they are missing,
-- this file stops with an error and changes nothing.
-- Apply to DEV first, as the admin (postgres) user. Safe to re-run:
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/014_bot_product_link.sql
-- =====================================================================

CREATE OR REPLACE FUNCTION bot_product_link(p_code text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.slug
    FROM product_design d
    JOIN product p                 ON p.product_id = d.product_id
    JOIN product_variant v         ON v.product_id = d.product_id AND v.fabric = d.fabric
    JOIN catalog_style_variant sv  ON sv.variant_id = v.variant_id
    JOIN catalog_style s           ON s.style_id = sv.style_id
   WHERE p.is_active AND v.is_active AND s.is_published
     AND length(p_code) BETWEEN 1 AND 30
     AND d.design_code = upper(btrim(p_code))
   GROUP BY s.slug
   ORDER BY count(*) DESC, s.slug
   LIMIT 1;
$$;

REVOKE ALL ON FUNCTION bot_product_link(text) FROM PUBLIC;
-- Supabase may grant new functions to its API roles by default: take that away.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION bot_product_link(text) FROM %I', r);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION bot_product_link(text) TO bot_reader;
