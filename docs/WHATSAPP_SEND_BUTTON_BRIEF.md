# Feature brief: "Send on WhatsApp" buttons and the "Cash" payment type

For Claude Code in VS Code. Follow `CLAUDE.md` and `README.md` as usual: use Plan mode first, build one step at a time,
commit after each step, and never `git push` without asking.

## What to build

1. In the admin app, a button sends the order details or the tracking number to the customer on WhatsApp.
2. The order details can be sent right after an order is created, or later by coming back to that order.
3. After an order ships, the tracking number can be sent from the shipment screen to the same customer, together with the
   details of the order(s) in that parcel.
4. "Cash" is available as a payment type.

## How sending works

The button is a plain link: `https://wa.me/<number>?text=<message>`. It opens WhatsApp with the message already typed to the
customer. A person checks it and taps Send. It goes out from whichever WhatsApp account is logged in on that device.

**Do not build:** the WhatsApp API, MSG91, automatic sending, tokens or new environment variables, or changes to `bot/`.
The app cannot know whether a message was sent, so never show "Sent".

## Existing code to use

| File | What matters |
| --- | --- |
| `client/src/pages/OrderFormPage.jsx` | After saving, it already opens the order page, so the button there covers "right after creating" |
| `client/src/pages/OrderDetail.jsx` | The order page. `GET /orders/:id` already returns `customer_id`, `customer_name`, `customer_phone`, `lines`, `order_total`, `status` and `parcels` |
| `client/src/pages/ShipmentDetail.jsx` | The shipment screen. The tracking number can be added or corrected here with Edit |
| `server/src/routes/shipments.js` | `fetchShipment()` returns the courier, tracking number and lines, but **not** the customer's phone |
| `client/src/components/ShipDialog.jsx` | The tracking number is optional when shipping |
| `client/src/money.js` | `formatInrText()` for every amount |
| `db/migrations/008_customer_phone_digits.sql` | `phone_key()`: the phone number rules to match |

## Step 1: message and link helpers

New file `client/src/whatsapp.js`, with no React in it, so that it can be tested.

**Phone number:** digits only, with the country code.
- 10 digits, or 0 followed by 10 digits: Indian number, so put `91` in front.
- 12 digits starting with 91: use as it is.
- Starts with `+` or `00`: keep its country code (8 to 15 digits). A `+91` number must have exactly 12 digits.
- Anything else is not usable: return null.

**Order message**

```
Hi Priya,

Thank you for your order with Nadhi's Couture!

Order: SO_0000012
- 2 x Straight Kurti (Pink, M): ₹1,898.00
Total: ₹1,898.00

We will send you the tracking number as soon as your parcel ships.
```

Show the last line only while the order status is `Pending`. An order can be reopened after it has shipped, and the line would
then be wrong.

**Tracking message**

```
Hi Priya,

Your Nadhi's Couture parcel is on its way!

Order: SO_0000012
Courier: ST Courier
Tracking number: 12345678901
Track it at https://stcourier.com

In this parcel:
- 1 x Straight Kurti (Pink, M)

The rest of your order will follow in another parcel.
```

- Show the "Track it at" line only when the courier is ST Courier.
- List only the items in this parcel. If it holds several orders, list each order code once.
- Show the last line only if an order in the parcel is still `Partially Shipped`.

**Rules for both messages**
- Use the first name only. If there is no name, start with "Hi,".
- Encode the text with `encodeURIComponent`.
- **Never include** unit cost, profit, courier cost, internal notes, the address or supplier details.

## Step 2: order page

- Add a "WhatsApp messages" card near the top of the order page, with **Send order details on WhatsApp**.
- Always show it, whatever the order status, so the details can be sent or re-sent later. Build the message from the current
  order, so edits are included.
- Below it, list each parcel. With a tracking number: **Send tracking on WhatsApp**. Without one: a link to the shipment
  screen that says "Add the tracking number first".
- If loading a parcel's details fails, the rest of the order page must still work.

## Step 3: shipment screen

- In `fetchShipment()`, also return `has_customer`, `customer_phone` and `more_to_come` (true if an order in the parcel is still
  `Partially Shipped`). A parcel is always for one customer. Use parameterised SQL. No schema change is needed.
- Show **Send tracking on WhatsApp** when there is a tracking number. When there is none, show: "Add the tracking number with
  Edit to send it on WhatsApp."
- After Edit is saved, the button must use the new number.
- In the Ship dialog, add a hint under the tracking number: "Needed to send the tracking message on WhatsApp. You can add it
  later."

**On both screens**
- Walk-in order: show no WhatsApp buttons.
- No phone number, or one that is not usable: show a short plain-English message in place of the button.
- Use a real `<a>` link with `target="_blank"` and `rel="noopener noreferrer"`, not `window.open`, so phones open the app and
  pop-up blockers do not stop it.
- It must be easy to tap on a phone.

## Step 4: "Cash" payment type

The payment types come from the `payment_method_ref` table, and the screens read their list from there. So this needs one new
row and no screen change.

New file `db/migrations/015_cash_payment_method.sql` (use the next free number if 015 is taken), with a header comment in the
style of migration 009:

```sql
INSERT INTO payment_method_ref (name)
SELECT 'Cash' WHERE NOT EXISTS (SELECT 1 FROM payment_method_ref WHERE lower(btrim(name)) = 'cash');
```

- It is safe to run twice, and it does nothing if Cash already exists.
- Applying it needs the admin database login, which must not be used here. Create the file, then give me the exact command to
  run myself: dev first, production only after I have tested it.
- The list is shared, so Cash will appear for order payments, refunds, supplier payments and courier month-end payments. Tell
  me this in the plan, in case I want it for order payments only.

## Tests

- New `server/test/whatsapp.test.js` for `client/src/whatsapp.js` (no database needed): the phone number rules; both messages;
  a split order; a parcel with two orders; the "we will send you the tracking number" line missing once shipped; and no cost,
  profit or notes in any message.
- Extend `server/test/shipments.test.js` to check `customer_phone`, `has_customer` and `more_to_come`.
- `npm test` and `npm run build` must pass. If a test was already failing before this work, say so instead of changing it.

## Check by hand (dev database, a test customer with my own phone number)

1. Create an order. The button is on the page that opens, and WhatsApp shows the right details.
2. Leave, reopen the order from the Orders list, and send again.
3. Ship part of the order without a tracking number. The screen asks for the number first.
4. Add the tracking number on the shipment screen and send it. Correct the number, and check that the message changes.
5. Ship the rest. The second parcel's message lists only its own items and does not say more will follow.
6. Open a walk-in order. There are no WhatsApp buttons.
7. After applying the migration, record a payment with Cash. It shows as "Cash" in the order's payment list.
8. Repeat steps 1 and 4 on a phone.

## Going live

1. Take a database backup, then apply the Cash migration to production.
2. After I approve, push, then run `./deploy/deploy.sh` on the server.
3. Each device used for sending must have the brand WhatsApp (9042898965) logged in or linked. Otherwise the message goes from a
   personal number.
