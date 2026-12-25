# Nadhi Couture – Instagram & WhatsApp Auto-Reply Plan

Status as of 2026-12-20. This file is the working plan for the `bot/` service. Update it in the repo as work is done.

## Status

- Done: domain nadhicouture.in (GoDaddy registrar, DNS in a Route 53 hosted zone in the brand AWS account).
- Done: admin app on EC2 `nadhi-admin-prod` in Mumbai (Docker + Caddy auto-HTTPS) at https://app.nadhicouture.in.
- Done: Meta app "Nadhi Couture Bot" (use case: Manage messaging & content on Instagram), managed by the "Nadhi Couture"
  business portfolio. Business verification completed (legal name NADHI ENTERPRISE). Instagram Testers: nadhi.couture
  and the owner's personal test account.
- Done: Meta uses **API setup with Unified login** for newer apps. Token: Business Integration System User Access Token
  (SUAT), never expires, API host graph.facebook.com. Webhooks are signed with the Meta App secret.
- Done: **echo test works**. DNS `hooks` -> admin EC2 Elastic IP; Caddy passes only /instagram on hooks.nadhicouture.in to
  the `bot` container. The `messages` webhook field and the account's Webhook Subscription are on. The app is still
  Unpublished (development mode).
- Done (code, tested with fakes; database side verified on dev): build order step 3, comment-to-DM product replies with
  a follow-first gate for new users. Not yet tried live on Instagram.
- Next: first live test with the allow-listed account (see "Live test checklist"). Before real customers: privacy
  policy page (it must mention that the bot keeps Instagram user ids) and switching the app to Live; confirm whether
  comments and non-tester DMs arrive (App Review only if they do not).

The storefront is not a prerequisite. The bot reads products, stock and sale data from the existing database. Until the
storefront launches, replies send product details; afterwards they add a "View product" link button.

## Bot service (as built)

| Item | Value |
| --- | --- |
| Code | `bot/server.js` (webhook), `flow.js` (what to do for a comment / DM / button tap), `gate.js` (follow-first gate), `products.js` (code finder, reply text), `messages.js` (all customer wording), `db.js` (database), `graph.js` (Instagram). Tests: `cd bot && node --test`. One npm package: `pg`. |
| Container | `bot` in docker-compose.yml: read-only, all capabilities dropped, 128 MB. Caddy does not depend on it, so a bot failure cannot stop the admin app. The Supabase CA certificate is mounted read-only for a verified database connection. |
| Public URL | https://hooks.nadhicouture.in/instagram (everything else on that host returns 404) |
| Secrets (server only) | /etc/nadhi/bot.env (root, mode 600): META_VERIFY_TOKEN, META_APP_SECRET, IG_ACCESS_TOKEN (SUAT), ECHO_ALLOWED_SENDERS (the allow-list), BOT_DB_URL (limited `bot_reader` login), IG_PROFILE_URL, GRAPH_HOST, GRAPH_VERSION. Template: deploy/bot.env.example |
| Database access | Role `bot_reader` (migrations 011 and 012): no table or view access at all; it can call only `bot_product_lookup(code)` (finds a design by its Instagram code: name, fabric, colour, size, price, stock; never cost), `bot_gate_is_verified(id)` and `bot_gate_mark_verified(id)`. Table `bot_seen_user` holds Instagram ids only. Checks: `db/tests/bot_reader_checks.sql` (run after every schema change or hardening re-run; all lines must say PASS). |
| Main env | /etc/nadhi/env has HOOKS_DOMAIN and NADHI_BOT_ENV_FILE=/etc/nadhi/bot.env |
| Safety | Rejects requests without a valid X-Hub-Signature-256; answers Meta with 200 before doing work; skips our own sent messages (is_echo); replies only to ids in ECHO_ALLOWED_SENDERS; sends from the business account id in each webhook (`POST /{ig-id}/messages`). |
| Reload after editing bot.env | `sudo docker compose --env-file /etc/nadhi/env up -d --force-recreate bot` |
| Logs | `sudo docker compose --env-file /etc/nadhi/env logs --tail 20 bot` |
| Deploy code changes | push from PC, then on the server `./deploy/deploy.sh` |

## Rules for the bot (in addition to CLAUDE.md)

- Never log message text in full, tokens, or secrets. Log sender ids and event types only.
- Keep ECHO_ALLOWED_SENDERS as the default. The bot answers everyone only when bot.env has BOT_ANSWER_EVERYONE=true (exact
  word; the allow-list is then ignored). Remove the line and restart to go back to the allow-list.
- The bot uses its own database role (`bot_reader`), never `app_backend`, and has NO table access: everything goes
  through narrow functions (see "Database access" above). New bot features that need data get a new narrow function, not a
  table grant. Customer, order and payment data stay out of reach; future WhatsApp order messages get a separate role.
- Follow-first gate: a user is asked to follow only until verified once. Verification always comes from Instagram
  (`is_user_follow_business`), never from the button tap alone. If Instagram cannot say, the bot asks again.
- The bot stays silent on any failure (database down, Instagram error); it never sends a partial answer.
- Reply within Meta's limits: answers to a DM within 24 hours of the customer's message; private replies to comments
  only within Meta's limited window, so answer straight away.
- Money comes from the database as numeric; format it as text, never via floating point.

## Remaining Meta checklist

- [ ] Privacy policy URL (e.g. nadhicouture.in/privacy) — needed to publish the app (switch to Live).
- [ ] Switch the app to Live; then test a DM and a comment from an account with no role on the app.
- [ ] Optional: remove the unused ad account / ads_* permissions from the Unified login configuration. At any App
      Review, request only the Instagram messaging and comments permissions.
- [ ] Subscribe the `comments` and `messaging_postbacks` webhook fields (step 3 needs both; without the second, taps on
      "I'm following" never reach the bot).

## Live test checklist (step 3, allow-listed test account only)

0. Design codes: a post covers one DESIGN (a product in one fabric, all its sizes and colours). Give each design a code on
   the admin app's "Instagram codes" screen (NC-101, NC-102, ...) and write it in the caption. Migration 013 and the
   hardening script must be applied (dev, then production) BEFORE deploying this bot version.
1. A design with code NC-104 and some stock; an Instagram post with "NC-104" in the caption.
2. bot.env: BOT_DB_URL (dev `bot_reader`), ECHO_ALLOWED_SENDERS = the test account's id. Restart the bot.
3. New user comments -> public reply "Check your DM for more details 💛" and a DM with the two
   buttons. (Open question: does Instagram accept buttons in a private reply to a comment? If not, change the first DM
   to plain text.)
4. Tap "I'm following" WITHOUT following -> "We can't see the follow just yet" + buttons again.
5. Follow, tap again -> price and stock DM. Comment again -> price and stock straight away, no buttons.
6. Comment on a post without a code, or with an unknown code -> no reply. Logs show ids and outcomes only.

## Requirement 1: "Hi" greeting

Keep the greeting in Meta Business Suite for now; it is already live. When the bot goes live, either turn off Meta's
instant reply and let the bot send all greetings, or have the bot skip its greeting when Meta already sent one.
(Open decision.)

## Requirement 2: Product questions (price, sizes, colours)

The bot first identifies the product, then sends a greeting followed by only what was asked.

| Channel | How the bot knows the product |
| --- | --- |
| Instagram comment | We store which post shows which product, so no question is needed. |
| Instagram DM | Match a product code in the caption (e.g. NC-104), a shared post, a story reply, or the product name. Still unclear: send "Which one?" buttons. |
| WhatsApp | If WhatsApp catalog items use the same codes as the database, an enquiry from a catalog item names the exact product. |

Example reply: "Hi Priya! The NC-104 cotton kurti is Rs 1,299. In stock: Maroon (M, L), Teal (S, M, L, XL). Mustard is
sold out; reply NOTIFY and we'll tell you when it's back."

- Comments get the details privately by DM, plus a short public reply: "Sent you the details in DM".
- Understanding free-typed questions starts with keyword matching; AI can be added later.

## Requirement 3: Sale events

While a sale is active, anyone who comments on the sale post or messages "SALE" gets the full list of sale products.

| Table | Holds |
| --- | --- |
| sale_events | Name, start date, end date, active flag |
| sale_event_products | Products and variants in the sale, with sale prices (stored now, quoted later) |

An admin app screen creates a sale and picks its products.

- Instagram: a swipeable carousel of product cards (photo, name, button). About 10 cards fit; larger sales need "See more".
- WhatsApp: a catalog message showing several products, or a list message.
- The bot stops sending the list when the sale's end date passes.

## Build order

1. ~~Domain and HTTPS on EC2~~ (done)
2. ~~Meta app and webhook; echo reply on Instagram~~ (done 2026-12-20)
3. ~~Comment-to-DM product replies (requirement 2), with product codes in captions, plus the follow-first gate~~ (built; live test pending)
4. Product questions in DMs
5. Sale event tables, admin screen and carousel replies (requirement 3)
6. Connect WhatsApp (business number 9042898965) through Coexistence and reuse the same logic

Next item after this: personalised WhatsApp order-status messages (order confirmed, partly shipped with tracking,
delivered), sent automatically from the orders and shipments tables.
