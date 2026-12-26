'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDb } = require('./db');
const { createGraph } = require('./graph');

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/bot_gate_is_verified/.test(sql)) return { rows: [{ v: params[0] === '12345' }] };
      if (/bot_product_lookup/.test(sql)) return { rows: [{ product_name: 'X', design_code: params[0] }] };
      return { rows: [] };
    },
  };
}

test('db: only the four bot functions, always with placeholders; bad input never reaches SQL', async () => {
  const pool = fakePool();
  const db = createDb({}, pool);
  await db.lookup('nc-104');
  await db.link('nc-104');
  await db.isVerified('12345');
  await db.markVerified('12345');
  for (const c of pool.calls) assert.match(c.sql, /^SELECT (\*|bot_gate_\w+\(\$1\)( AS v)?|bot_product_link\(\$1\) AS slug)\s*(FROM bot_product_lookup\(\$1\))?$/);
  assert.deepEqual(pool.calls[0].params, ['NC-104']);

  const before = pool.calls.length;
  assert.deepEqual(await db.lookup("x'; DROP TABLE product;--"), []);
  assert.equal(await db.link("x'; DROP TABLE product;--"), null);
  assert.equal(await db.isVerified('abc'), false);
  await db.markVerified("1 OR 1=1");
  assert.equal(pool.calls.length, before);
});

test('db: product lookups are cached briefly; the right answer for verified users', async () => {
  const pool = fakePool();
  const db = createDb({}, pool);
  await db.lookup('NC-104');
  await db.lookup('nc-104');
  assert.equal(pool.calls.length, 1);
  assert.equal(await db.isVerified('12345'), true);
  assert.equal(await db.isVerified('99999'), false);
});

test('db: the website link is a slug or null, and is cached briefly', async () => {
  let calls = 0;
  const pool = { async query(sql, params) { calls++; return { rows: [{ slug: params[0] === 'NC-104' ? 'straight-kurti-cotton' : null }] }; } };
  const db = createDb({}, pool);
  assert.equal(await db.link('nc-104'), 'straight-kurti-cotton');
  assert.equal(await db.link('NC-104'), 'straight-kurti-cotton');
  assert.equal(calls, 1);
  assert.equal(await db.link('NC-999'), null);
});

test('db: errors carry a short code only; no URL configured means failure, not a guess', async () => {
  const bad = { async query() { const e = new Error('password=hunter2 host=secret'); e.code = '28P01'; throw e; } };
  await assert.rejects(createDb({}, bad).isVerified('12345'), (e) => e.message === 'database-error:28P01');
  await assert.rejects(createDb({}).isVerified('12345'), /database-error:no-database-configured/);
});

test('graph: reads follow status and first name; unknown means null; token only in the header', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url: String(url), opts });
    return { ok: true, status: 200, json: async () => ({ name: 'Priya Sharma', is_user_follow_business: true }) };
  };
  const g = createGraph({ host: 'graph.facebook.com', version: 'v24.0', token: 'TOKEN123', fetchImpl });
  assert.deepEqual(await g.getProfile('555'), { name: 'Priya', follows: true });
  assert.ok(!seen[0].url.includes('TOKEN123'));
  assert.equal(seen[0].opts.headers.Authorization, 'Bearer TOKEN123');

  const g2 = createGraph({ host: 'h', version: 'v1', token: 't', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ name: 'A' }) }) });
  assert.deepEqual(await g2.getProfile('5'), { name: 'A', follows: null });
  const g3 = createGraph({ host: 'h', version: 'v1', token: 't', fetchImpl: async () => { throw Object.assign(new Error('boom'), { name: 'TimeoutError' }); } });
  assert.deepEqual(await g3.getProfile('5'), { name: '', follows: null });
  assert.equal(await g3.sendMessage('B', 'U', { text: 'x' }), false);
});

test('graph: private reply is addressed to the comment; public reply goes to /replies', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => { seen.push({ url: String(url), body: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({}) }; };
  const g = createGraph({ host: 'h', version: 'v1', token: 't', fetchImpl });
  await g.privateReply('B', 'C1', { text: 'hi' });
  await g.replyToComment('C1', 'Thanks');
  assert.deepEqual(seen[0].body.recipient, { comment_id: 'C1' });
  assert.match(seen[0].url, /\/B\/messages$/);
  assert.match(seen[1].url, /\/C1\/replies$/);
  assert.deepEqual(seen[1].body, { message: 'Thanks' });
});
