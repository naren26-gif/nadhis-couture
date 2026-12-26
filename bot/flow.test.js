'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { handleComment, handleDm, handlePostback } = require('./flow');

const ROWS = [
  { product_name: 'Straight Kurti', fabric: 'Cotton', design_code: 'NC-104', colour: 'Teal', size: 'M', list_price: '1299.00', on_hand: 3 },
];

// A fake world: records what the bot sent, and lets each test choose who is verified / following.
function world({ everyone, verified = false, follows = false, name = 'Priya', allowed = ['U1'], caption = 'Kurti NC-104', rows = ROWS, slug = null } = {}) {
  const sent = { dm: [], priv: [], public: [], marked: [] };
  const deps = {
    allowed: new Set(allowed),
    answerEveryone: everyone,
    db: {
      lookup: async (code) => (code === 'NC-104' ? rows : []),
      link: async () => slug,
      isVerified: async () => verified,
      markVerified: async (id) => { sent.marked.push(id); },
    },
    graph: {
      getCaption: async () => caption,
      getProfile: async () => ({ name, follows }),
      sendMessage: async (b, u, message) => { sent.dm.push(message); return true; },
      privateReply: async (b, c, message) => { sent.priv.push(message); return true; },
      replyToComment: async (c, text) => { sent.public.push(text); return true; },
    },
    askLimit: () => true,
    answerLimit: () => true,
    log: { log() {}, warn() {}, error() {} },
  };
  return { deps, sent };
}
const comment = { businessId: 'B', userId: 'U1', commentId: 'C1', mediaId: 'M1' };

test('comment, new user not following: buttons by private reply + plain public reply, nothing marked', async () => {
  const { deps, sent } = world();
  assert.equal(await handleComment(deps, comment), 'asked-to-follow');
  assert.equal(sent.priv.length, 1);
  assert.equal(sent.priv[0].attachment.payload.buttons.length, 2);
  assert.deepEqual(sent.public, ['Check your DM for more details 💛']);
  assert.deepEqual(sent.marked, []);
});

test('comment, user already follows: answered straight away and remembered', async () => {
  const { deps, sent } = world({ follows: true });
  assert.equal(await handleComment(deps, comment), 'answered');
  assert.match(sent.priv[0].text, /Cotton Straight Kurti \(NC-104\)\nPrice: Rs 1,299/);
  assert.deepEqual(sent.marked, ['U1']);
});

test('comment, returning verified user: answered, no buttons', async () => {
  const { deps, sent } = world({ verified: true });
  assert.equal(await handleComment(deps, comment), 'answered');
  assert.ok(sent.priv[0].text);
  assert.equal(sent.priv[0].attachment, undefined);
  assert.deepEqual(sent.marked, []);
});

test('comment: Instagram cannot tell if they follow -> ask, never answer', async () => {
  const { deps, sent } = world({ follows: null });
  assert.equal(await handleComment(deps, comment), 'asked-to-follow');
  assert.equal(sent.priv[0].text, undefined);
});

test('comment: stays silent for strangers, posts without a code, unknown products', async () => {
  let w = world({ allowed: [] });
  assert.equal(await handleComment(w.deps, comment), 'not-allowed');
  w = world({ caption: 'Lovely day' });
  assert.equal(await handleComment(w.deps, comment), 'no-code-in-caption');
  w = world({ caption: 'Kurti ZZ-999' });
  assert.equal(await handleComment(w.deps, comment), 'unknown-product');
  for (const x of [w]) assert.deepEqual([x.sent.priv, x.sent.public, x.sent.dm], [[], [], []]);
});

test('comment: a failing database means no reply at all', async () => {
  const { deps, sent } = world();
  deps.db.isVerified = async () => { throw new Error('db down'); };
  await assert.rejects(handleComment(deps, comment));
  assert.deepEqual([sent.priv, sent.public], [[], []]);
});

test('comment: rate limits stop repeated asks without a public reply', async () => {
  const { deps, sent } = world();
  deps.askLimit = () => false;
  assert.equal(await handleComment(deps, comment), 'ask-rate-limited');
  assert.deepEqual([sent.priv, sent.public], [[], []]);
});

test('DM with a code follows the same gate (DM, not private reply)', async () => {
  const { deps, sent } = world();
  const m = { businessId: 'B', senderId: 'U1', text: 'price of nc104?' };
  assert.equal(await handleDm(deps, m), 'asked-to-follow');
  assert.equal(sent.dm.length, 1);
  assert.deepEqual(sent.priv, []);
  assert.equal(await handleDm(deps, { ...m, text: 'hello' }), 'no-code-in-message');
});

test('tap "I am following" while following: remembered and answered with the right product', async () => {
  const { deps, sent } = world({ follows: true });
  const p = { businessId: 'B', senderId: 'U1', productCode: 'NC-104' };
  assert.equal(await handlePostback(deps, p), 'answered');
  assert.deepEqual(sent.marked, ['U1']);
  assert.match(sent.dm[0].text, /NC-104/);
});

test('tap while NOT following: not trusted, asked again, nothing remembered', async () => {
  const { deps, sent } = world({ follows: false });
  const p = { businessId: 'B', senderId: 'U1', productCode: 'NC-104' };
  assert.equal(await handlePostback(deps, p), 'still-not-following');
  assert.equal(sent.dm.length, 2);
  assert.match(sent.dm[0].text, /can't see the follow just yet/);
  assert.ok(sent.dm[1].attachment);
  assert.deepEqual(sent.marked, []);
});

test('answer-everyone switch: only the exact value true opens the bot to strangers', async () => {
  let w = world({ allowed: [], everyone: true, verified: true });
  assert.equal(await handleComment(w.deps, comment), 'answered');
  for (const off of [undefined, false, 'true', 1, 'yes']) {
    w = world({ allowed: [], everyone: off, verified: true });
    assert.equal(await handleComment(w.deps, comment), 'not-allowed');
  }
});

const URL_RE = /\n\n🛍️ See photos and order here:\nhttps:\/\/nadhicouture\.in\/p\/straight-kurti-cotton$/;

test('answers end with the website link: comment, DM and button tap', async () => {
  const slug = 'straight-kurti-cotton';
  let w = world({ verified: true, slug });
  assert.equal(await handleComment(w.deps, comment), 'answered');
  assert.match(w.sent.priv[0].text, URL_RE);
  w = world({ verified: true, slug });
  assert.equal(await handleDm(w.deps, { businessId: 'B', senderId: 'U1', text: 'nc104' }), 'answered');
  assert.match(w.sent.dm[0].text, URL_RE);
  w = world({ follows: true, slug });
  assert.equal(await handlePostback(w.deps, { businessId: 'B', senderId: 'U1', productCode: 'NC-104' }), 'answered');
  assert.match(w.sent.dm[0].text, URL_RE);
});

test('no website link (not published, odd slug, or lookup failing): the normal answer still goes out', async () => {
  for (const slug of [null, '../admin', 'a b', 'https://evil.example']) {
    const w = world({ verified: true, slug });
    assert.equal(await handleComment(w.deps, comment), 'answered');
    assert.match(w.sent.priv[0].text, /Price: Rs 1,299/);
    assert.doesNotMatch(w.sent.priv[0].text, /https?:/);
  }
  const w = world({ verified: true });
  w.deps.db.link = async () => { throw new Error('database-error:42883'); };
  assert.equal(await handleComment(w.deps, comment), 'answered');
  assert.match(w.sent.priv[0].text, /Price: Rs 1,299/);
});
