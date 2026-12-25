'use strict';
// Nadhi Couture Instagram bot: comments and DMs about a product code get the price and stock; new users are first asked
// to follow the page (see gate.js and flow.js).
// The app uses Meta's "Instagram API with Unified Login": a system-user token (graph.facebook.com host) and
// webhooks signed with the Meta App secret (App settings > Basic).
// Meta sends comments, DMs and button taps to POST /instagram. We check that the request really came from Meta (signature),
// answer 200 straight away, then do the work - but only for senders listed in ECHO_ALLOWED_SENDERS (the allow-list),
// so real customers never get a message by accident while we are testing.
// The only npm package is `pg` (database); the bot reads the database through three narrow functions (db.js).

const http = require('node:http');
const crypto = require('node:crypto');
const flow = require('./flow');
const { createDb } = require('./db');
const { createGraph } = require('./graph');
const { parsePostback, createLimiter } = require('./gate');

const PORT = Number(process.env.PORT || 3100);
const VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || '';
// META_APP_SECRET is the name to use; INSTAGRAM_APP_SECRET is still read so an older bot.env keeps working.
const APP_SECRET = process.env.META_APP_SECRET || process.env.INSTAGRAM_APP_SECRET || '';
const IG_TOKEN = process.env.IG_ACCESS_TOKEN || '';
const GRAPH_HOST = process.env.GRAPH_HOST || 'graph.facebook.com';
const GRAPH_VERSION = process.env.GRAPH_VERSION || 'v24.0';
const ALLOWED = new Set(
  (process.env.ECHO_ALLOWED_SENDERS || '').split(',').map((s) => s.trim()).filter(Boolean)
);
// Only the exact word "true" opens the bot to everyone; anything else (or nothing) keeps the allow-list.
const ANSWER_EVERYONE = String(process.env.BOT_ANSWER_EVERYONE || '').trim().toLowerCase() === 'true';
const WEBHOOK_PATH = '/instagram';
const MAX_BODY_BYTES = 1024 * 1024;

// Constant-time comparison of two strings (avoids leaking secrets through timing).
function safeEqual(a, b) {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Meta signs each POST body with the app secret: header "X-Hub-Signature-256: sha256=<hex>".
function isValidSignature(rawBody, header, secret) {
  if (!secret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeEqual(header.slice('sha256='.length), expected);
}

// Pull out plain text messages sent BY customers TO us. Skips our own sent messages (is_echo), deleted messages,
// and anything without text (photos, stickers, reactions) for now.
function extractTextMessages(body) {
  const out = [];
  if (!body || body.object !== 'instagram' || !Array.isArray(body.entry)) return out;
  for (const entry of body.entry) {
    for (const ev of Array.isArray(entry.messaging) ? entry.messaging : []) {
      const msg = ev && ev.message;
      const senderId = ev && ev.sender && ev.sender.id;
      if (!msg || msg.is_echo || msg.is_deleted) continue;
      if (!senderId || senderId === entry.id) continue;
      if (typeof msg.text !== 'string' || !msg.text.trim()) continue;
      // entry.id is our own Instagram account id: replies are sent from it.
      out.push({ mid: msg.mid, businessId: String(entry.id), senderId: String(senderId), text: msg.text });
    }
  }
  return out;
}

// Comments: webhook entry[].changes[] with field "comments". Skips our own comments.
function extractComments(body) {
  const out = [];
  if (!body || body.object !== 'instagram' || !Array.isArray(body.entry)) return out;
  for (const entry of body.entry) {
    for (const ch of Array.isArray(entry.changes) ? entry.changes : []) {
      if (!ch || ch.field !== 'comments' || !ch.value) continue;
      const v = ch.value;
      const userId = v.from && v.from.id;
      if (!v.id || !userId || String(userId) === String(entry.id) || !v.media || !v.media.id) continue;
      out.push({ businessId: String(entry.id), userId: String(userId), commentId: String(v.id), mediaId: String(v.media.id) });
    }
  }
  return out;
}

// Button taps: entry[].messaging[] with a postback (see gate.js).
function extractPostbacks(body) {
  const out = [];
  if (!body || body.object !== 'instagram' || !Array.isArray(body.entry)) return out;
  for (const entry of body.entry) {
    for (const ev of Array.isArray(entry.messaging) ? entry.messaging : []) {
      const p = parsePostback(entry.id, ev);
      if (p) out.push(p);
    }
  }
  return out;
}

// Meta may deliver the same event twice; remember the last few ids.
const seen = [];
function alreadySeen(id) {
  if (!id) return false;
  if (seen.includes(id)) return true;
  seen.push(id);
  if (seen.length > 1000) seen.shift();
  return false;
}

let deps = null; // built on first use, so tests can import this file without a database or token
function getDeps() {
  if (!deps) {
    deps = {
      allowed: ALLOWED,
      answerEveryone: ANSWER_EVERYONE,
      db: createDb(process.env),
      graph: createGraph({ host: GRAPH_HOST, version: GRAPH_VERSION, token: IG_TOKEN }),
      askLimit: createLimiter(3, 60 * 60 * 1000),      // follow buttons: at most 3 per user per hour
      answerLimit: createLimiter(10, 60 * 60 * 1000),  // product answers: at most 10 per user per hour
      log: console,
    };
  }
  return deps;
}

// Runs one event and logs only the event type, the sender id and a short outcome word.
async function run(kind, userId, fn) {
  try {
    console.log(`${kind} from ${userId}: ${await fn()}`);
  } catch (err) {
    console.error(`${kind} from ${userId}: failed (${String(err.message).slice(0, 80)})`);
  }
}

async function handleEvents(body) {
  if (!IG_TOKEN) { console.warn('IG_ACCESS_TOKEN is empty, not replying'); return; }
  const d = getDeps();
  for (const c of extractComments(body)) {
    if (!alreadySeen(`c:${c.commentId}`)) await run('comment', c.userId, () => flow.handleComment(d, c));
  }
  for (const m of extractTextMessages(body)) {
    if (!alreadySeen(m.mid)) await run('dm', m.senderId, () => flow.handleDm(d, m));
  }
  for (const p of extractPostbacks(body)) {
    if (!alreadySeen(p.mid)) await run('button', p.senderId, () => flow.handlePostback(d, p));
  }
}

function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
      return;
    }

    if (url.pathname !== WEBHOOK_PATH) {
      res.writeHead(404).end();
      return;
    }

    // Meta's one-time check when you save the callback URL in the dashboard.
    if (req.method === 'GET') {
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token') || '';
      const challenge = url.searchParams.get('hub.challenge') || '';
      if (mode === 'subscribe' && VERIFY_TOKEN && safeEqual(token, VERIFY_TOKEN)) {
        console.log('webhook verified by Meta');
        res.writeHead(200, { 'Content-Type': 'text/plain' }).end(challenge);
      } else {
        console.warn('webhook verification failed (wrong verify token?)');
        res.writeHead(403).end();
      }
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }

    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooBig = true;
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return;
      const raw = Buffer.concat(chunks);
      if (!isValidSignature(raw, req.headers['x-hub-signature-256'], APP_SECRET)) {
        console.warn('rejected POST: bad or missing signature (check META_APP_SECRET)');
        res.writeHead(401).end();
        return;
      }
      // Answer Meta first (it retries if we are slow), then do the work.
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('EVENT_RECEIVED');
      let body;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        console.warn('signed POST was not valid JSON');
        return;
      }
      handleEvents(body).catch((err) => console.error(`error handling event: ${err.message}`));
    });
  });
}

if (require.main === module) {
  if (!VERIFY_TOKEN || !APP_SECRET) {
    console.error('META_VERIFY_TOKEN and META_APP_SECRET must be set (see deploy/bot.env.example)');
    process.exit(1);
  }
  if (!IG_TOKEN) console.warn('IG_ACCESS_TOKEN is empty: webhook works, replies are switched off');
  if (ANSWER_EVERYONE) console.warn('BOT_ANSWER_EVERYONE is on: the bot answers EVERY customer');
  else if (ALLOWED.size === 0) console.warn('ECHO_ALLOWED_SENDERS is empty: the bot answers no one yet');
  if (!process.env.BOT_DB_URL) console.warn('BOT_DB_URL is empty: no product lookups, the bot stays silent');
  createServer().listen(PORT, () => console.log(`bot listening on port ${PORT}`));
}

module.exports = { isValidSignature, extractTextMessages, extractComments, extractPostbacks, createServer, safeEqual };
