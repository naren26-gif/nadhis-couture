-- =====================================================================
-- Migration 017: keep the storefront price in step with the admin app's list price
--
-- Why: the admin app saves prices on product_variant.list_price, but the website shows (and its checkout charges)
-- catalog_style.price_inr. That was copied once, when the listings were first created, and never again.
--
-- What this does:
--   1. Copies today's list prices to the website listings (once).
--   2. Adds a trigger, so a later list price change (or hiding/showing a variant) updates the listing by itself.
--
-- Rule: a listing has ONE price for all its sizes and colours. It is the HIGHEST list price among its active variants,
-- the same rule 002_backfill_catalog.sql used. The website price is in whole rupees, so paise are rounded.
-- A listing is never set to 0. Past orders are not touched.
--
-- Needs the storefront's catalog tables in the same database. Apply to DEV first, as the admin (postgres) user.
-- Safe to re-run:
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/017_sync_storefront_price.sql
-- =====================================================================

CREATE OR REPLACE FUNCTION sync_catalog_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE catalog_style s
     SET price_inr = x.price
    FROM (SELECT sv.style_id, round(max(v.list_price))::int AS price
            FROM catalog_style_variant sv
            JOIN product_variant v ON v.variant_id = sv.variant_id AND v.is_active
           WHERE sv.style_id = (SELECT style_id FROM catalog_style_variant WHERE variant_id = NEW.variant_id)
           GROUP BY sv.style_id) x
   WHERE s.style_id = x.style_id AND x.price > 0 AND s.price_inr <> x.price;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION sync_catalog_price() FROM PUBLIC;

DROP TRIGGER IF EXISTS product_variant_sync_catalog_price ON product_variant;
CREATE TRIGGER product_variant_sync_catalog_price
  AFTER UPDATE OF list_price, is_active ON product_variant
  FOR EACH ROW
  WHEN (OLD.list_price IS DISTINCT FROM NEW.list_price OR OLD.is_active IS DISTINCT FROM NEW.is_active)
  EXECUTE FUNCTION sync_catalog_price();

-- One-time catch-up for the prices already changed in the admin app.
UPDATE catalog_style s
   SET price_inr = x.price
  FROM (SELECT sv.style_id, round(max(v.list_price))::int AS price
          FROM catalog_style_variant sv
          JOIN product_variant v ON v.variant_id = sv.variant_id AND v.is_active
         GROUP BY sv.style_id) x
 WHERE s.style_id = x.style_id AND x.price > 0 AND s.price_inr <> x.price;
