'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findProductCodes, buildProductReply, formatRupees, toPaise } = require('./products');

test('finds a code in a caption, any case, with or without the hyphen', () => {
  assert.deepEqual(findProductCodes('Cotton kurti NC-104 now in stock'), ['NC-104', 'NC104']);
  assert.deepEqual(findProductCodes('new: nc104!'), ['NC-104', 'NC104']);
  assert.equal(findProductCodes('Cotton kurti NC 104')[0], 'NC-104');
});

test('ignores prices and plain words, and non-text input', () => {
  assert.deepEqual(findProductCodes('Only Rs 1299 today, MRP 1999'), []);
  assert.deepEqual(findProductCodes('Beautiful kurti, DM to order'), []);
  assert.deepEqual(findProductCodes(undefined), []);
  assert.deepEqual(findProductCodes('abc1234567'), []);
});

test('keeps the first codes in order and caps the number of candidates', () => {
  const out = findProductCodes('NC-1 NC-2 NC-3 NC-4 NC-5');
  assert.equal(out[0], 'NC-1');
  assert.ok(out.length <= 6);
});

test('money: parsing and Indian grouping use no floating point', () => {
  assert.equal(toPaise('1299.00'), 129900n);
  assert.equal(toPaise('1299.5'), 129950n);
  assert.equal(toPaise('abc'), null);
  assert.equal(toPaise('-5'), null);
  assert.equal(formatRupees(129900n), '1,299');
  assert.equal(formatRupees(12345600n), '1,23,456');
  assert.equal(formatRupees(129950n), '1,299.50');
  assert.equal(formatRupees(99900n), '999');
  assert.equal(formatRupees(5n), '0.05');
});

const rows = [
  { product_name: 'Straight Kurti', fabric: 'Cotton', design_code: 'NC-104', colour: 'Maroon', size: 'L', list_price: '1299.00', on_hand: 2 },
  { product_name: 'Straight Kurti', fabric: 'Cotton', design_code: 'NC-104', colour: 'Maroon', size: 'M', list_price: '1299.00', on_hand: 1 },
  { product_name: 'Straight Kurti', fabric: 'Cotton', design_code: 'NC-104', colour: 'Teal', size: 'S', list_price: '1299.00', on_hand: 4 },
  { product_name: 'Straight Kurti', fabric: 'Cotton', design_code: 'NC-104', colour: 'Mustard', size: 'M', list_price: '1299.00', on_hand: 0 },
];

test('reply: price, in-stock colours with sizes in order, sold-out colour', () => {
  assert.equal(
    buildProductReply(rows, 'Priya'),
    [
      'Hi Priya! 💛',
      '',
      'Cotton Straight Kurti (NC-104)',
      'Price: Rs 1,299',
      '',
      'Available sizes:',
      '• Maroon: M, L',
      '• Teal: S',
      '',
      'Sold out: Mustard',
      "Message us and we'll tell you when it's back.",
    ].join('\n')
  );
});

test('reply: a product with no size lists only the colours, never "N/A"', () => {
  const noSize = rows.map((r) => ({ ...r, size: 'N/A' }));
  const text = buildProductReply(noSize, 'Priya');
  assert.match(text, /\nAvailable colours:\n• Maroon\n• Teal\n\nSold out: Mustard\n/);
  assert.doesNotMatch(text, /N\/A|Available sizes/);
});

test('reply: works without a name, and a fully sold-out product says so', () => {
  const none = rows.map((r) => ({ ...r, on_hand: 0 }));
  const text = buildProductReply(none, '');
  assert.match(text, /^Hi! 💛\n\nCotton Straight Kurti/);
  assert.match(text, /sold out right now/);
  assert.doesNotMatch(text, /Available sizes/);
});

test('reply: different prices show a range; no rows gives nothing', () => {
  const mixed = [{ ...rows[0] }, { ...rows[2], list_price: '1499.00' }];
  assert.match(buildProductReply(mixed, 'A'), /Rs 1,299 to Rs 1,499/);
  assert.equal(buildProductReply([], 'A'), null);
  assert.equal(buildProductReply(null, 'A'), null);
});

test('reply: the fabric is not repeated when the product name already has it', () => {
  const r = rows.map((x) => ({ ...x, product_name: 'Cotton Co-ord' }));
  assert.match(buildProductReply(r, 'A'), /\nCotton Co-ord \(NC-104\)\n/);
});

test("reply: stays under Instagram's 1000-byte limit even with many colours", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ...rows[0], colour: `Colour number ${i + 1}`, size: 'XL' }));
  const text = buildProductReply(many, 'A'.repeat(40));
  assert.ok(Buffer.byteLength(text, 'utf8') < 1000);
  assert.match(text, /\+18 more colours/);
});

test('reply: the link goes last, and is dropped if it would pass the 1000-byte limit', () => {
  const link = 'https://nadhicouture.in/p/straight-kurti-cotton';
  assert.ok(buildProductReply(rows, 'Priya', link).endsWith(`\n${link}`));
  const long = Array.from({ length: 12 }, (_, i) => ({ ...rows[0], colour: `${'Very long colour name '.repeat(3)}${i}`, size: 'XL' }));
  const without = buildProductReply(long, 'A');
  const text = buildProductReply(long, 'A', link);
  assert.ok(Buffer.byteLength(without) > 900 && Buffer.byteLength(without) <= 1000, String(Buffer.byteLength(without)));
  assert.equal(text, without);
});
