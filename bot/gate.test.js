'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gateMessage, parsePostback, decideGate, createLimiter } = require('./gate');
const messages = require('./messages');

test('gate message: friendly text and two buttons within Instagram limits', () => {
  const m = gateMessage('NC-104', 'Priya');
  const p = m.attachment.payload;
  assert.equal(p.template_type, 'button');
  assert.match(p.text, /^Hi Priya! Thank you for your interest in Nadhi Couture/);
  assert.ok(p.text.length <= 640);
  assert.equal(p.buttons.length, 2);
  assert.equal(p.buttons[0].type, 'web_url');
  assert.match(p.buttons[0].url, /^https:\/\/www\.instagram\.com\//);
  assert.equal(p.buttons[1].type, 'postback');
  assert.equal(p.buttons[1].payload, 'FOLLOW_OK:NC-104');
  for (const b of p.buttons) assert.ok(b.title.length <= 20, b.title);
});

test('gate message: no name reads cleanly; a bad code is dropped from the payload', () => {
  assert.match(gateMessage('NC-104', '').attachment.payload.text, /^Hi! Thank you/);
  assert.equal(gateMessage('x; DROP TABLE', 'A').attachment.payload.buttons[1].payload, 'FOLLOW_OK:');
});

test('public comment reply uses the owner wording', () => {
  assert.equal(messages.PUBLIC_COMMENT_REPLY, 'Thank you! Follow us and check your DM for details 💛');
});

test('postback: valid ones are read, everything else ignored', () => {
  const ev = (payload, sender = '555') => ({ sender: { id: sender }, postback: { mid: 'm1', payload } });
  assert.deepEqual(parsePostback('999', ev('FOLLOW_OK:NC-104')),
    { mid: 'm1', businessId: '999', senderId: '555', productCode: 'NC-104' });
  assert.equal(parsePostback('999', ev('FOLLOW_OK:')).productCode, '');
  assert.equal(parsePostback('999', ev('OTHER:NC-104')), null);
  assert.equal(parsePostback('999', ev('FOLLOW_OK:nc 104; drop')), null);
  assert.equal(parsePostback('999', ev('FOLLOW_OK:' + 'A'.repeat(80))), null);
  assert.equal(parsePostback('999', ev('FOLLOW_OK:NC-104', '999')), null); // our own account
  assert.equal(parsePostback('999', { sender: { id: '5' }, message: { text: 'hi' } }), null);
  assert.equal(parsePostback('999', null), null);
});

test('decision: answers only when verified or Instagram says they follow', () => {
  assert.deepEqual(decideGate({ verified: true, follows: null }), { action: 'answer', markVerified: false });
  assert.deepEqual(decideGate({ verified: false, follows: true }), { action: 'answer', markVerified: true });
  assert.deepEqual(decideGate({ verified: false, follows: false }), { action: 'ask', markVerified: false });
  assert.deepEqual(decideGate({ verified: false, follows: null }), { action: 'ask', markVerified: false });
});

test('limiter: max uses per window, then allowed again', () => {
  let t = 0;
  const allow = createLimiter(3, 1000, () => t);
  assert.ok(allow('a') && allow('a') && allow('a'));
  assert.equal(allow('a'), false);
  assert.ok(allow('b'));
  t = 1500;
  assert.ok(allow('a'));
});
