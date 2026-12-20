'use strict';
// Nadhi Couture Instagram bot - step 1: the echo test.
// The app uses Meta's "Instagram API with Unified Login": a system-user token (graph.facebook.com host) and
// webhooks signed with the Meta App secret (App settings > Basic).
// Meta sends every Instagram DM to POST /instagram. We check that the request really came from Meta (signature),
// answer 200 straight away, then reply "You said: ..." - but only to senders listed in ECHO_ALLOWED_SENDERS,
// so real customers never get an echo by accident.
// No npm packages: only Node's built-in http, crypto and fetch.

const http = require('node:http');
const crypto = require('node:crypto');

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

// Meta may deliver the same event twice; remember the last few message ids.
const seen = [];
function alreadySeen(mid) {
  if (!mid) return false;
  if (seen.includes(mid)) return true;
  seen.push(mid);
  if (seen.length > 500) seen.shift();
  return false;
}

async function sendText(businessId, recipientId, text) {
  const res = await fetch(`https://${GRAPH_HOST}/${GRAPH_VERSION}/${encodeURIComponent(businessId)}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${IG_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient: { id: recipientId }, message: { text } }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    console.error(`reply failed: HTTP ${res.status} ${detail}`);
    return false;
  }
  return true;
}

async function handleEvents(body) {
  for (const m of extractTextMessages(body)) {
    if (alreadySeen(m.mid)) continue;
    if (!ALLOWED.has(m.senderId)) {
      console.log(`message from sender ${m.senderId} (not in ECHO_ALLOWED_SENDERS, not replying)`);
      continue;
    }
    if (!IG_TOKEN) {
      console.warn(`message from allowed sender ${m.senderId}, but IG_ACCESS_TOKEN is empty, not replying`);
      continue;
    }
    const reply = `You said: ${m.text}`.slice(0, 500);
    if (await sendText(m.businessId, m.senderId, reply)) console.log(`echoed to sender ${m.senderId}`);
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
  if (ALLOWED.size === 0) console.warn('ECHO_ALLOWED_SENDERS is empty: no one gets an echo yet');
  createServer().listen(PORT, () => console.log(`bot listening on port ${PORT}`));
}

module.exports = { isValidSignature, extractTextMessages, createServer, safeEqual };
