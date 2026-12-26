'use strict';
// What the bot does for a comment, a DM or a button tap. All outside things (database, Instagram) are passed in as
// `deps`, so the tests can use fakes. Rules: log ids and event types only (never message text, names or tokens);
// any failure means "say nothing", never a half answer.
const { findProductCodes, buildProductReply } = require('./products');
const { gateMessage, decideGate } = require('./gate');
const messages = require('./messages');

// deps = {
//   allowed: Set of user ids the bot may answer (empty set = nobody),
//   answerEveryone: true = answer any user (the allow-list is ignored); anything else = allow-list only,
//   db: { lookup(code) -> rows, link(code) -> website slug or null, isVerified(id) -> bool, markVerified(id) },
//   graph: { getCaption(mediaId), getProfile(id) -> {name, follows},
//            sendMessage(businessId, userId, message), privateReply(businessId, commentId, message),
//            replyToComment(commentId, text) },
//   askLimit: (id) -> bool   how often one user may be sent the follow buttons,
//   answerLimit: (id) -> bool  how often one user may be sent product answers,
//   log: console-like
// }

// May the bot answer this user? Only the allow-list, unless the owner switched on answerEveryone.
function isAllowed(deps, id) {
  return deps.answerEveryone === true || deps.allowed.has(id);
}

// Try each candidate code until the database knows one. Returns the rows or null.
async function findProduct(deps, codes) {
  for (const code of codes.slice(0, 6)) {
    const rows = await deps.db.lookup(code);
    if (rows && rows.length) return rows;
  }
  return null;
}

// The product's website address, or null. The link is an extra: if it cannot be found, the normal answer still goes out.
async function productLink(deps, rows) {
  try {
    return messages.productUrl(await deps.db.link(rows[0].design_code));
  } catch (err) {
    deps.log.error(`product link unavailable (${String(err.message).slice(0, 80)})`);
    return null;
  }
}

// Gate, then answer or ask. Returns a short word for the logs.
async function respond(deps, { businessId, userId, rows, productCode, commentId }) {
  const [verified, profile] = await Promise.all([
    deps.db.isVerified(userId),
    deps.graph.getProfile(userId).catch(() => ({ name: '', follows: null })),
  ]);
  const decision = decideGate({ verified, follows: profile.follows });
  const send = (message) => (commentId
    ? deps.graph.privateReply(businessId, commentId, message)
    : deps.graph.sendMessage(businessId, userId, message));

  if (decision.action === 'answer') {
    if (!deps.answerLimit(userId)) return 'answer-rate-limited';
    if (decision.markVerified) await deps.db.markVerified(userId);
    const text = buildProductReply(rows, profile.name, await productLink(deps, rows));
    if (!text) return 'nothing-to-say';
    return (await send({ text })) ? 'answered' : 'answer-failed';
  }
  if (!deps.askLimit(userId)) return 'ask-rate-limited';
  const code = productCode || rows[0].design_code;
  return (await send(gateMessage(code, profile.name))) ? 'asked-to-follow' : 'ask-failed';
}

async function handleComment(deps, c) {
  if (!isAllowed(deps, c.userId)) return 'not-allowed';
  const caption = await deps.graph.getCaption(c.mediaId);
  const codes = findProductCodes(caption);
  if (!codes.length) return 'no-code-in-caption';
  const rows = await findProduct(deps, codes);
  if (!rows) return 'unknown-product';
  const result = await respond(deps, { businessId: c.businessId, userId: c.userId, rows, productCode: rows[0].design_code, commentId: c.commentId });
  if (result === 'answered' || result === 'asked-to-follow') {
    await deps.graph.replyToComment(c.commentId, messages.PUBLIC_COMMENT_REPLY);
  }
  return result;
}

async function handleDm(deps, m) {
  if (!isAllowed(deps, m.senderId)) return 'not-allowed';
  const codes = findProductCodes(m.text);
  if (!codes.length) return 'no-code-in-message';
  const rows = await findProduct(deps, codes);
  if (!rows) return 'unknown-product';
  return respond(deps, { businessId: m.businessId, userId: m.senderId, rows, productCode: rows[0].design_code });
}

// The "I'm following" button. Instagram is asked again; we never just trust the tap.
async function handlePostback(deps, p) {
  if (!isAllowed(deps, p.senderId)) return 'not-allowed';
  const profile = await deps.graph.getProfile(p.senderId).catch(() => ({ name: '', follows: null }));
  if (profile.follows !== true) {
    if (!deps.askLimit(p.senderId)) return 'ask-rate-limited';
    const ok1 = await deps.graph.sendMessage(p.businessId, p.senderId, { text: messages.notFollowingYetText() });
    const ok2 = await deps.graph.sendMessage(p.businessId, p.senderId, gateMessage(p.productCode, profile.name));
    return ok1 && ok2 ? 'still-not-following' : 'ask-failed';
  }
  await deps.db.markVerified(p.senderId);
  if (!p.productCode) {
    await deps.graph.sendMessage(p.businessId, p.senderId, { text: 'Thank you for following us 💛 Send us the product code (like NC-104) and we will share the details.' });
    return 'verified-no-product';
  }
  const rows = await deps.db.lookup(p.productCode);
  const text = rows && rows.length ? buildProductReply(rows, profile.name, await productLink(deps, rows)) : null;
  if (!text) return 'verified-unknown-product';
  if (!deps.answerLimit(p.senderId)) return 'answer-rate-limited';
  return (await deps.graph.sendMessage(p.businessId, p.senderId, { text })) ? 'answered' : 'answer-failed';
}

module.exports = { handleComment, handleDm, handlePostback };
