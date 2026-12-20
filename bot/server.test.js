'use strict';
// Run with:  node --test   (from the bot folder). Uses fake secrets only.
process.env.META_VERIFY_TOKEN = 'test-verify-token';
process.env.META_APP_SECRET = 'test-app-secret';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { isValidSignature, extractTextMessages, extractComments, extractPostbacks, createServer } = require('./server');

const sign = (body, secret = 'test-app-secret') =>
  'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

test('signature: accepts a correct one, rejects wrong or missing', () => {
  const body = Buffer.from('{"a":1}');
  assert.ok(isValidSignature(body, sign(body), 'test-app-secret'));
  assert.ok(!isValidSignature(body, sign(body, 'other'), 'test-app-secret'));
  assert.ok(!isValidSignature(body, undefined, 'test-app-secret'));
  assert.ok(!isValidSignature(body, 'sha256=abc', 'test-app-secret'));
});

test('extract: keeps customer text, skips our own echoes and non-text', () => {
  const body = {
    object: 'instagram',
    entry: [{
      id: 'BIZ',
      messaging: [
        { sender: { id: 'CUST' }, recipient: { id: 'BIZ' }, message: { mid: 'm1', text: 'price?' } },
        { sender: { id: 'BIZ' }, recipient: { id: 'CUST' }, message: { mid: 'm2', text: 'hi', is_echo: true } },
        { sender: { id: 'CUST' }, recipient: { id: 'BIZ' }, message: { mid: 'm3', attachments: [] } },
        { sender: { id: 'CUST' }, recipient: { id: 'BIZ' }, read: { mid: 'm1' } },
      ],
    }],
  };
  assert.deepStrictEqual(extractTextMessages(body), [{ mid: 'm1', businessId: 'BIZ', senderId: 'CUST', text: 'price?' }]);
  assert.deepStrictEqual(extractTextMessages({ object: 'page' }), []);
});

test('extract comments: keeps customer comments, skips our own and incomplete ones', () => {
  const change = (v) => ({ field: 'comments', value: v });
  const body = {
    object: 'instagram',
    entry: [{
      id: 'BIZ',
      changes: [
        change({ id: 'C1', text: 'price?', from: { id: 'CUST', username: 'priya' }, media: { id: 'M1' } }),
        change({ id: 'C2', text: 'thanks', from: { id: 'BIZ' }, media: { id: 'M1' } }),
        change({ id: 'C3', from: { id: 'CUST' } }),
        { field: 'mentions', value: { id: 'X' } },
      ],
    }],
  };
  assert.deepStrictEqual(extractComments(body), [{ businessId: 'BIZ', userId: 'CUST', commentId: 'C1', mediaId: 'M1' }]);
  assert.deepStrictEqual(extractComments({ object: 'page' }), []);
});

test('extract postbacks: reads the follow button tap only', () => {
  const body = {
    object: 'instagram',
    entry: [{
      id: 'BIZ',
      messaging: [
        { sender: { id: 'CUST' }, postback: { mid: 'p1', payload: 'FOLLOW_OK:NC-104' } },
        { sender: { id: 'CUST' }, postback: { mid: 'p2', payload: 'SOMETHING_ELSE' } },
        { sender: { id: 'CUST' }, message: { mid: 'm1', text: 'hi' } },
      ],
    }],
  };
  assert.deepStrictEqual(extractPostbacks(body), [{ mid: 'p1', businessId: 'BIZ', senderId: 'CUST', productCode: 'NC-104' }]);
});

test('HTTP: verify handshake, signed and unsigned POSTs', async () => {
  const server = createServer().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await fetch(`${base}/instagram?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=12345`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(await r.text(), '12345');

    r = await fetch(`${base}/instagram?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`);
    assert.strictEqual(r.status, 403);

    const body = JSON.stringify({ object: 'instagram', entry: [] });
    r = await fetch(`${base}/instagram`, { method: 'POST', body, headers: { 'X-Hub-Signature-256': sign(body) } });
    assert.strictEqual(r.status, 200);

    r = await fetch(`${base}/instagram`, { method: 'POST', body });
    assert.strictEqual(r.status, 401);

    r = await fetch(`${base}/other`);
    assert.strictEqual(r.status, 404);
  } finally {
    server.close();
  }
});
