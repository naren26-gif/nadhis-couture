-- =====================================================================
-- Migration 013: Instagram design codes
--
-- A "design" is one product + one fabric (for example Straight Kurti in Cotton). One Instagram post covers a design with
-- all its sizes and colours, so the code written in the caption (NC-101, NC-102, ...) belongs to the design.
--   product_design           one row per design that has been given a code (product, fabric, code). Variants belong to a
--                            design by product + fabric, so a code can never differ between the sizes/colours of a design.
--   product_design_code_log  add-only history of code corrections (who, old code, new code).
-- The bot function bot_product_lookup() is replaced: it now finds variants by DESIGN code, and also returns the fabric.
-- It still returns no cost, supplier, customer or order data, and bot_reader still has no table access.
-- product.product_code is left in place and unused.
--
-- THIS FILE DROPS AND RECREATES ONE FUNCTION (bot_product_lookup). Nothing else is removed. No data is touched.
-- Apply to DEV first, as the admin (postgres) user, then re-run db/supabase_hardening.sql:
--   psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/013_design_codes.sql
-- Production is applied by the owner, after dev is verified, and the bot is deployed in the same sitting
-- (the previous bot code would find nothing once the old function is gone).
-- =====================================================================

CREATE TABLE product_design (
  design_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id  uuid NOT NULL REFERENCES product (product_id),
  fabric      text NOT NULL REFERENCES fabric_ref (name) ON UPDATE CASCADE,
  design_code text NOT NULL UNIQUE CHECK (design_code ~ '^[A-Z]{1,6}-[0-9]{1,6}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, fabric)
);

CREATE TABLE product_design_code_log (
  log_id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  design_id   uuid NOT NULL REFERENCES product_design (design_id),
  old_code    text NOT NULL,
  new_code    text NOT NULL,
  changed_by  text NOT NULL,                     -- the user's email, as in inventory_movement.created_by
  changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_design_code_log_design_ix ON product_design_code_log (design_id);

-- the app may read, add and update designs (no delete); the log is add-only (hardening also removes UPDATE from it)
GRANT SELECT, INSERT, UPDATE ON product_design TO app_backend;
GRANT SELECT, INSERT ON product_design_code_log TO app_backend;

-- the bot's lookup, now by design code. Output columns change, so the old function must be dropped first.
DROP FUNCTION IF EXISTS bot_product_lookup(text);

CREATE FUNCTION bot_product_lookup(p_code text)
RETURNS TABLE (
  design_code  text,
  product_name text,
  fabric       text,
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
  SELECT d.design_code, p.name, v.fabric, v.colour, v.size, v.list_price,
         COALESCE((SELECT SUM(m.quantity) FROM inventory_movement m WHERE m.variant_id = v.variant_id), 0)::int
    FROM product_design d
    JOIN product p         ON p.product_id = d.product_id
    JOIN product_variant v ON v.product_id = d.product_id AND v.fabric = d.fabric
   WHERE p.is_active AND v.is_active
     AND length(p_code) BETWEEN 1 AND 30
     AND d.design_code = upper(btrim(p_code))
   ORDER BY v.colour, v.size
   LIMIT 50;
$$;

REVOKE ALL ON FUNCTION bot_product_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bot_product_lookup(text) TO bot_reader;
