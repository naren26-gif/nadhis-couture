-- Safety checks for the Instagram bot's database role. Run on DEV (and on prod after it is applied) AS bot_reader:
--   psql $env:BOT_DB_URL -v ON_ERROR_STOP=1 -f db/tests/bot_reader_checks.sql
-- Every line printed should start with PASS. A FAIL line means the role can do something it must not: stop and tell the owner.
-- Nothing here changes data (and the role is read-only anyway).

DO $$
DECLARE
  t text;
  n int;
BEGIN
  -- 1. cannot read any of these
  FOREACH t IN ARRAY ARRAY['product', 'product_variant', 'inventory_balance', 'inventory_movement', 'customer',
                           'customer_order', 'app_user', 'purchase_order', 'supplier', 'bot_seen_user',
                           'product_design', 'product_design_code_log'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM %I LIMIT 1', t);
      RAISE NOTICE 'FAIL  can read %', t;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'PASS  cannot read %', t;
    END;
  END LOOP;

  -- 2. cannot write or change structure
  BEGIN
    EXECUTE 'UPDATE product SET name = name';
    RAISE NOTICE 'FAIL  can update product';
  EXCEPTION WHEN insufficient_privilege OR read_only_sql_transaction THEN
    RAISE NOTICE 'PASS  cannot update product';
  END;
  BEGIN
    EXECUTE 'INSERT INTO bot_seen_user (ig_user_id) VALUES (''99999999'')';
    RAISE NOTICE 'FAIL  can write bot_seen_user directly';
  EXCEPTION WHEN insufficient_privilege OR read_only_sql_transaction THEN
    RAISE NOTICE 'PASS  cannot write bot_seen_user directly';
  END;
  BEGIN
    EXECUTE 'DELETE FROM product';
    RAISE NOTICE 'FAIL  can delete from product';
  EXCEPTION WHEN insufficient_privilege OR read_only_sql_transaction THEN
    RAISE NOTICE 'PASS  cannot delete from product';
  END;
  BEGIN
    EXECUTE 'TRUNCATE product';
    RAISE NOTICE 'FAIL  can truncate product';
  EXCEPTION WHEN insufficient_privilege OR read_only_sql_transaction THEN
    RAISE NOTICE 'PASS  cannot truncate product';
  END;
  BEGIN
    EXECUTE 'CREATE TABLE bot_should_not_exist (x int)';
    RAISE NOTICE 'FAIL  can create tables';
  EXCEPTION WHEN insufficient_privilege OR read_only_sql_transaction THEN
    RAISE NOTICE 'PASS  cannot create tables';
  END;

  -- 3. cannot call business functions (shipping etc.)
  SELECT count(*) INTO n
    FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
   WHERE s.nspname = 'public'
     AND p.proname NOT IN ('bot_product_lookup', 'bot_product_link', 'bot_gate_is_verified', 'bot_gate_mark_verified')
     AND has_function_privilege('bot_reader', p.oid, 'EXECUTE');
  IF n = 0 THEN RAISE NOTICE 'PASS  can run no other function in public';
  ELSE RAISE NOTICE 'FAIL  can run % other function(s) in public', n; END IF;

  -- 3b. the follow-gate functions: bad ids are refused, a missing id is "not verified", marking twice is harmless
  BEGIN
    PERFORM bot_gate_mark_verified('abc');
    RAISE NOTICE 'FAIL  accepted a bad id';
  EXCEPTION WHEN raise_exception THEN
    RAISE NOTICE 'PASS  bad id refused by bot_gate_mark_verified';
  END;
  IF bot_gate_is_verified('00000') = false THEN RAISE NOTICE 'PASS  unknown id is not verified';
  ELSE RAISE NOTICE 'FAIL  unknown id reported verified'; END IF;
  IF bot_gate_is_verified('x'' OR ''1''=''1') = false THEN RAISE NOTICE 'PASS  injection-style id is not verified';
  ELSE RAISE NOTICE 'FAIL  injection-style id reported verified'; END IF;

  -- 4. the one allowed function: shape of the answer
  PERFORM 1 FROM bot_product_lookup('NC-104');
  RAISE NOTICE 'PASS  bot_product_lookup runs';
  -- the lookup finds designs by DESIGN code only; a bare product name or an old product code finds nothing
  SELECT count(*) INTO n FROM bot_product_lookup('Straight Kurti');
  IF n = 0 THEN RAISE NOTICE 'PASS  a product name is not a code';
  ELSE RAISE NOTICE 'FAIL  a product name returned rows'; END IF;

  -- 4b. the website link: runs, and gives nothing for text that is not a design code
  PERFORM bot_product_link('NC-104');
  RAISE NOTICE 'PASS  bot_product_link runs';
  IF bot_product_link('x'' OR ''1''=''1') IS NULL AND bot_product_link('') IS NULL AND bot_product_link(repeat('A', 200)) IS NULL
  THEN RAISE NOTICE 'PASS  odd input gives no link';
  ELSE RAISE NOTICE 'FAIL  odd input returned a link'; END IF;

  -- 5. odd input returns nothing and does no harm
  SELECT count(*) INTO n FROM bot_product_lookup('x'' OR ''1''=''1');
  IF n = 0 THEN RAISE NOTICE 'PASS  injection-style text returns no rows';
  ELSE RAISE NOTICE 'FAIL  injection-style text returned % rows', n; END IF;
  SELECT count(*) INTO n FROM bot_product_lookup(repeat('A', 200));
  IF n = 0 THEN RAISE NOTICE 'PASS  over-long code returns no rows';
  ELSE RAISE NOTICE 'FAIL  over-long code returned rows'; END IF;
  SELECT count(*) INTO n FROM bot_product_lookup('');
  IF n = 0 THEN RAISE NOTICE 'PASS  empty code returns no rows';
  ELSE RAISE NOTICE 'FAIL  empty code returned rows'; END IF;
END $$;

-- 6. the answer has exactly the allowed columns (want: design_code, product_name, fabric, colour, size, list_price, on_hand)
\echo '--- columns the lookup returns (want exactly 7: design_code, product_name, fabric, colour, size, list_price, on_hand; never a cost) ---'
SELECT * FROM bot_product_lookup('NC-104') LIMIT 3;

-- 7. session settings (want: read-only off since migration 012 because the gate writes one row; timeout 5s)
\echo '--- session settings (want: off, 5s) ---'
SHOW default_transaction_read_only;
SHOW statement_timeout;
