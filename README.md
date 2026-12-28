# Nadhi's Couture - inventory, orders & accounts app

Replaces the Excel workbook "Nadhis Couture - Accounts.xlsx" with a web app (React + Express) backed by PostgreSQL.
Start on Supabase (Pro plan), move to AWS RDS later. **Use Supabase only as plain PostgreSQL**: no Supabase-specific
features in app logic, so the database can be moved with a dump/restore and a changed connection string.
Keep login behind one small backend module so it can switch to Amazon Cognito later.

## Status
- [x] Phase 0 decisions (below)
- [x] Phase 1 (v0.3): `db/schema.sql` + `migration/migrate.py` (dry run, load and business rules tested on PostgreSQL 16)
- [x] Phase 2: production Supabase loaded, migrations 001-005 applied, hardened and verified against the workbook (db/verify_production.sql; no app login created yet - that is cutover)
- [x] Phase 3: app screens. All 9 brief steps are built and tested on dev (login, products, inventory, suppliers and customers,
      purchases, orders with customer refunds of overpayments, shipping, courier month-end, reports).
- [x] Phase 4: reports/dashboard (`/reports`: read-only; sales counted by ORDER date; profit excludes shipping; money in/out by
      payment date; stock, amounts owed and amounts to collect are "as of now")
- [ ] Phase 5: tests, backups, cutover (production schema and data are ready; backups done and restore proven 2026-10-20; phone test passed 2026-10-20; deployed on AWS EC2 (Sydney) in Docker behind Caddy HTTPS, production login created 2026-10-23; remaining: smoke test on phone, Supabase PITR decision, cutover)

## Layout
    db/schema.sql                 tables, constraints, triggers, ship_order(), derived views (incl. shipments & courier settlements)
    db/migrations/                numbered schema changes; apply to dev first, then re-run supabase_hardening.sql
                                  001 app users + login sessions, 002 supplier/customer code counters (no longer used),
                                  003 PO/payment code counters (no longer used) + received <= ordered rule,
                                  004 customer refunds (overpayments only), 005 gapless shipment codes,
                                  006 customer delivery address (one per customer) + phone/address required for new customers,
                                  007 customer country (India default) + full-number phone uniqueness,
                                  008 customer phone must have the right number of digits,
                                  009 size N/A, 010 two-step login, 011-014 Instagram bot and design codes,
                                  015 phone number and name on walk-in orders,
                                  016 Cash payment type
    migration/migrate.py          Excel -> PostgreSQL (dry run by default)
    migration/reports/            latest reconciliation report + cleaned CSVs for review
    server/                       Node + Express API (src/auth = the ONLY login module, src/routes, test/)
    client/                       React (Vite) screens; brand colours are CSS variables in src/styles.css

## Running the app (Phase 3)
    npm install
    # copy .env.example to .env, fill APP_DB_URL (dev, app_backend role), a long random SESSION_SECRET and TOTP_ENC_KEY
    # (TOTP_ENC_KEY: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" - different per environment, keep a backup)
    psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/001_app_user_and_sessions.sql
    psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/migrations/010_two_factor.sql   # two-step login (then re-run hardening, next line)
    psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -v app_password="$env:APP_DB_PASSWORD" -f db/supabase_hardening.sql
    npm run create-user      # first owner login (password typed at a hidden prompt); sets up two-step login at its first login. Later users: Users page.
    npm run dev              # http://localhost:5173
    npm test                 # tests use the DEV database only

## Running (Windows PowerShell; on Mac/Linux use `export NAME=value` instead of `$env:NAME = "value"`)
    pip install -r migration/requirements.txt
    $env:ADMIN_DB_URL = "<Session pooler string from Supabase > Connect, with the admin password filled in>"
    # 1. dry run - reads the workbook, validates, writes report + CSVs, touches no database
    python migration/migrate.py --xlsx "Nadhis_Couture_Database_Migration_Review.xlsx"
    # 2. create schema on an EMPTY database (all-or-nothing), then load (single transaction, rolls back on any failed check)
    psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -1 -f db/schema.sql
    python migration/migrate.py --xlsx "Nadhis_Couture_Database_Migration_Review.xlsx" --load --dsn $env:ADMIN_DB_URL
    # 3. lock it down (limited app role, API roles blocked, Row Level Security). Safe to re-run.
    $env:APP_DB_PASSWORD = "<new strong password for the app role>"
    psql $env:ADMIN_DB_URL -v ON_ERROR_STOP=1 -v app_password="$env:APP_DB_PASSWORD" -f db/supabase_hardening.sql
Secrets live in environment variables or a git-ignored `.env`, never in code. `migration/reports/` holds customer
names and is git-ignored. Turn the Supabase **Data API off** (the app never uses it). The running app connects as
`app_backend` (never `postgres`); re-run the hardening script after adding any table, view or function.

## Design decisions
| Topic | Decision |
|---|---|
| Meaning of fields | Unit cost = wholesale purchase cost. Est selling price = retail list price. **Profit = selling price - unit cost.** |
| Cost on orders | Always taken from the product master unit cost when the order line is created (stored as a snapshot), never typed in per order. |
| Shipping | Shipping is charged to the customer **per shipment** (`shipment.shipping_charged`), billed on one order of the parcel (`billed_order_id`) and paid with that order's payments. An order's amount due grows as its parcels ship; money received before dispatch shows as `Advance`. The courier's charge is `shipment.courier_cost`. The courier is paid one lump sum at month end (`courier_settlement`); a shipment is "paid to courier" once linked to one. Shipping is pass-through, NOT part of profit (`shipment_summary` / `shipping_monthly` show charged vs courier cost). |
| Parcels | A shipment is one PARCEL made of shipment LINES (`shipment_item`: order line + quantity). An order can ship in several parcels, and a parcel can carry lines from several orders of the SAME customer. |
| Order statuses | Pending, Partially Shipped, Shipped, Delivered. Pending/Partially Shipped/Shipped follow what has shipped; Delivered once fully shipped AND every parcel delivered. |
| Stock-affecting purchases | Only purchases of stock (garments) affect inventory; labels, stickers, courier covers and equipment do not. Stock enters as 'Purchase Receipt' movements linked to the PO line. |
| No cancel / returns | **Out of scope by decision**: orders cannot be cancelled or returned. Enforced in the schema: no Cancelled/Returned statuses, no Return stock movements. A wrong order is corrected by editing it BEFORE it ships (unshipped lines can be removed; a shipped line is locked). |
| Refunds (narrow exception, migration 004) | The ONLY refund is repaying a customer's **overpayment**. It is an `Out` payment on the order (`payment_transaction`, direction Out, reason required in `note`), capped at the surplus, so it can never cancel an order or refund goods. `order_summary.received` is net of refunds (`paid_in` and `refunded` are shown separately). Purchase payments still only go Out. Refunds cannot be edited or deleted. Reports count refunds as money out. |
| Split shipments | If only part of an order is in stock, ship the available lines now and the rest later. Stock leaves per SHIPPED LINE (not at order time). Each function takes the shipping charge for that parcel. `ship_available()` ships whatever is in stock; `ship_items()` ships chosen lines/quantities; `ship_order()`/`ship_orders()` ship everything remaining. All are atomic (any failure rolls back everything). Views `order_fulfilment` and `purchase_needed` show what is waiting and what to buy. |
| Data migration | The original Excel records were loaded by `migration/migrate.py`, with reconciliation checks that roll the load back if stock, purchase totals or payments stop tying. The source workbook and reports contain business data and are never committed. |
| Customers (migration 006) | A new customer needs a phone number and ONE delivery address (line 1, city, state, country, PIN/postal code; line 2 optional), stored on the customer row. Country defaults to India (state from a list, 6-digit PIN code); other countries use a typed region and a 3-10 character postal code (migration 007). The phone is unique as a whole number (`phone_key()`): "+91 98765 43210" and "098765 43210" are the same customer, "+44 98765 43210" is not; a 10-digit number typed without a country code is taken as Indian. Indian numbers must have exactly 10 digits (+91 or a leading 0 in front is fine); numbers abroad must start with + and the country code and have 8-15 digits in total (migration 008; `server/src/phone.js`). Prices, payments and shipping charges are still INR-only (no international charges or multi-currency yet). Enforced by the API and by a database trigger for the app role; customers from the original load are left as they are and are asked for the details the next time they are edited. Suppliers are unchanged. |
| Walk-in orders (migration 015) | A walk-in order has no customer record. It needs a phone number (name optional), stored on the order only, so the order details can be sent on WhatsApp. No tracking message: the walk-in takes the goods in person. |
| Login and two-step login (migration 010) | Everyone has their own login (roles `owner` / `staff`). After the password, an authenticator-app code (TOTP, 6 digits, 30 seconds, one step either side allowed, each code usable once) is **compulsory**: a user without it is sent to a set-up screen straight after the password and can use nothing else until it is done. Until the second step is passed the session holds only a "pending" note (expires after 5 minutes) and every API refuses it; only then is `session.userId` set and the session id renewed. Wrong codes are limited to 5 per 15 minutes per person. Each user also has 8 one-time backup codes (shown once, stored only as bcrypt hashes). The authenticator secret is stored encrypted (AES-256-GCM, key `TOTP_ENC_KEY`, bound to the user id); **if that key is lost every user must set up two-step login again**, so back it up. Users change their own password and backup codes on the Security page (changing the password logs out their other sessions). Owners manage users on the Users page: add a user (temporary password), activate/deactivate (not yourself; never the last active owner; the person is logged out at once) and reset someone's two-step login (they set it up again at next login). Every one of these actions is recorded, add-only, in `app_user_audit` (who, whom, what, when; never secrets). All of this lives in `server/src/auth/` so it can move to Amazon Cognito later. |
| Database | PostgreSQL. Hosting: Supabase Pro now, AWS RDS later. 2-3 users. |

## Design rules to keep
- Stock on hand and paid/balance are derived (views), never stored or hand-edited.
- `inventory_movement` is append-only; fix mistakes with a reversing movement.
- Payments belong to exactly one of: purchase order or sales order. Courier month-end payments are `courier_settlement` rows (cash out) - include them in cash reports. Order and purchase payments have a fixed direction (customers pay In, we pay Out).
- Never set order status Pending/Partially Shipped/Shipped/Delivered by hand: use the ship_* functions and shipment status updates. After editing order lines, call `refresh_order_shipping_status(order_id)`.
- Never ship more than ordered (enforced by trigger); one parcel = one customer; stock can never go negative.
- Keep business codes (SKU, PO_, SO_, TRAN_, SPLR, CUST) as unique text; never renumber.
- New codes = highest existing code + 1, in the shop's existing width (SPLR0001, CUST000001, PO_0000001, TRAN_00000001),
  worked out inside the saving transaction under a lock (`server/src/codes.js`). No database counters, so a failed save
  or a test run never skips a number. (Migrations 002/003 created `supplier_code_seq`, `customer_code_seq`,
  `po_code_seq`, `transaction_code_seq`; the app no longer uses them. `shipment_code_seq` is part of the original
  schema and can still skip numbers after a rolled-back shipment.)
- Amounts are INR numeric(12,2); phone numbers are text; timestamps shown in Asia/Kolkata.
- The backend must run each business action (create order, ship, record payment) in one DB transaction.
- Login code lives only in `server/src/auth/`. `app_user_audit` is add-only (the app role has no UPDATE/DELETE on it). Never log or store passwords, authenticator secrets or backup codes in readable form, and never put them in `detail`.
- Tests that need users use fake `@example.test` addresses and made-up secrets, inside a transaction that is rolled back.

## Open items (none block the load)
1. Proposed shipment statuses: Shipped, In Transit, Delivered.
2. Phase 3: backend must generate the next SO_/PO_/TRAN_/CS_ codes. Shipment codes (SH_) come from a sequence and may skip numbers after a rolled-back shipment attempt.
3. Phase 3: when a parcel ships, the app should ask for that parcel's shipping charge and courier cost (defaults 0), and, for a combined parcel, which order carries the charge.
4. Phase 3: since orders cannot be cancelled, decide how to handle an order entered by mistake before anything has shipped or been paid (e.g. allow deleting such an order).

(Resolved: stock-vs-purchase reconciliation, payment methods, courier handling, combined parcels, split shipments, per-shipment shipping charge, no cancel/returns, refunds only for overpayments.)
