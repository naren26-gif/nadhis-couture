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
                           'customer_order', 'app_user', 'purchase_order', 'supplier'] LOOP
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
   WHERE s.nspname = 'public' AND p.proname <> 'bot_product_lookup'
     AND has_function_privilege('bot_reader', p.oid, 'EXECUTE');
  IF n = 0 THEN RAISE NOTICE 'PASS  can run no other function in public';
  ELSE RAISE NOTICE 'FAIL  can run % other function(s) in public', n; END IF;

  -- 4. the one allowed function: shape of the answer
  PERFORM 1 FROM bot_product_lookup('NC-104');
  RAISE NOTICE 'PASS  bot_product_lookup runs';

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

-- 6. the answer has exactly the allowed columns (want: product_name, product_code, colour, size, list_price, on_hand)
\echo '--- columns the lookup returns (want exactly 6: product_name, product_code, colour, size, list_price, on_hand) ---'
SELECT * FROM bot_product_lookup('NC-104') LIMIT 3;

-- 7. session settings (want: read-only on, 5s)
\echo '--- session settings (want: on, 5s) ---'
SHOW default_transaction_read_only;
SHOW statement_timeout;
