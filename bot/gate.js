'use strict';
// The "follow us first" gate for new users. Pure logic (no network, no database), so it is easy to test.
const messages = require('./messages');

const POSTBACK_PREFIX = 'FOLLOW_OK:';
const CODE_OK = /^[A-Z0-9-]{1,30}$/; // a product code as findProductCodes() writes it

// The Graph API "message" for the first reply: text plus two buttons.
// "I'm following" is a postback that carries the product code, so after the tap we know what to answer.
function gateMessage(productCode, name) {
  const code = CODE_OK.test(String(productCode || '')) ? productCode : '';
  return {
    attachment: {
      type: 'template',
      payload: {
        template_type: 'button',
        text: messages.gateText(name),
        buttons: [
          { type: 'web_url', url: messages.PROFILE_URL, title: messages.BUTTON_FOLLOW },
          { type: 'postback', title: messages.BUTTON_FOLLOWING, payload: `${POSTBACK_PREFIX}${code}` },
        ],
      },
    },
  };
}

// webhook entry.messaging[] event -> { mid, businessId, senderId, productCode } or null. Ignores anything unexpected.
function parsePostback(entryId, ev) {
  const pb = ev && ev.postback;
  const senderId = ev && ev.sender && ev.sender.id;
  if (!pb || typeof pb.payload !== 'string' || !senderId || String(senderId) === String(entryId)) return null;
  if (pb.payload.length > 64 || !pb.payload.startsWith(POSTBACK_PREFIX)) return null;
  const code = pb.payload.slice(POSTBACK_PREFIX.length);
  if (code !== '' && !CODE_OK.test(code)) return null;
  return { mid: pb.mid, businessId: String(entryId), senderId: String(senderId), productCode: code };
}

// What to do for a user. verified: already in our list. follows: true / false / null (Instagram could not tell us).
// Never answers unless we are SURE they are verified or follow us.
function decideGate({ verified, follows }) {
  if (verified === true) return { action: 'answer', markVerified: false };
  if (follows === true) return { action: 'answer', markVerified: true };
  return { action: 'ask', markVerified: false };
}

// Allows at most `max` uses per id in `windowMs` (used to stop button re-sends being spammed).
function createLimiter(max, windowMs, now = () => Date.now()) {
  const hits = new Map();
  return function allow(id) {
    const t = now();
    const recent = (hits.get(id) || []).filter((x) => t - x < windowMs);
    if (recent.length >= max) { hits.set(id, recent); return false; }
    recent.push(t);
    hits.set(id, recent);
    if (hits.size > 5000) hits.delete(hits.keys().next().value); // keep memory bounded
    return true;
  };
}

module.exports = { gateMessage, parsePostback, decideGate, createLimiter, POSTBACK_PREFIX };
