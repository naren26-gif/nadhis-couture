'use strict';
// Pure helpers for product replies: no network, no database. Easy to test.
//   findProductCodes(caption)  -> candidate product codes found in a post caption
//   buildProductReply(rows, name) -> the text we DM to the customer
// Money is handled as text -> whole paise (BigInt) -> text. Never floating point.

// Words that look like a code ("Rs 1299", "MRP 999") but are not.
const NOT_CODES = new Set(['RS', 'INR', 'MRP', 'SIZE', 'SIZES', 'PRICE', 'COD', 'DM', 'UPI', 'NO', 'DAY', 'DAYS']);
const { LINK_INTRO } = require('./messages');

const MAX_CANDIDATES = 3;
const MAX_MESSAGE_BYTES = 1000; // Instagram's limit for one text message
// The database function accepts up to 30 characters; real codes are far shorter.
const CODE_RE = /(?<![A-Za-z0-9])([A-Za-z]{1,6})[- ]?(\d{1,6})(?![A-Za-z0-9])/g;

// "Cotton kurti nc104 now in stock" -> ['NC-104', 'NC104'] (the database match ignores upper/lower case).
function findProductCodes(caption) {
  if (typeof caption !== 'string') return [];
  const out = [];
  for (const m of caption.slice(0, 2200).matchAll(CODE_RE)) {
    const letters = m[1].toUpperCase();
    if (NOT_CODES.has(letters)) continue;
    for (const c of [`${letters}-${m[2]}`, `${letters}${m[2]}`]) if (!out.includes(c)) out.push(c);
    if (out.length >= MAX_CANDIDATES * 2) break;
  }
  return out;
}

// "1299.00" -> 129900n. Returns null for anything that is not a plain amount.
function toPaise(value) {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!m) return null;
  return BigInt(m[1]) * 100n + BigInt((m[2] || '').padEnd(2, '0') || '0');
}

// 129900n -> "1,299"; 12345600n -> "1,23,456"; 129950n -> "1,299.50" (Indian digit grouping).
function formatRupees(paise) {
  const rupees = (paise / 100n).toString();
  const frac = Number(paise % 100n);
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return frac ? `${grouped}.${String(frac).padStart(2, '0')}` : grouped;
}

const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', '3XL', '4XL', '5XL'];
function sizeRank(s) {
  const i = SIZE_ORDER.indexOf(String(s).toUpperCase());
  return i === -1 ? 100 : i;
}

const isRealSize = (s) => String(s).trim().toUpperCase() !== 'N/A';

// rows: what bot_product_lookup returns (one design = one product in one fabric):
//   { design_code, product_name, fabric, colour, size, list_price, on_hand }
// link: the product's website address, or null to leave it out.
// Returns null when there is nothing to say (no rows).
function buildProductReply(rows, customerName, link = null) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const { product_name: productName, fabric, design_code: code } = rows[0];
  // "Cotton Straight Kurti"; no doubling if the product name already says the fabric
  const name = fabric && !String(productName).toLowerCase().includes(String(fabric).toLowerCase())
    ? `${fabric} ${productName}` : productName;

  const prices = rows.map((r) => toPaise(r.list_price)).filter((p) => p !== null);
  if (prices.length === 0) return null;
  const low = prices.reduce((a, b) => (b < a ? b : a));
  const high = prices.reduce((a, b) => (b > a ? b : a));
  const priceText = low === high ? `Rs ${formatRupees(low)}` : `Rs ${formatRupees(low)} to Rs ${formatRupees(high)}`;

  const inStock = new Map(); // colour -> sizes
  const soldOut = new Set();
  for (const r of rows) {
    if (Number(r.on_hand) > 0) {
      if (!inStock.has(r.colour)) inStock.set(r.colour, []);
      inStock.get(r.colour).push(r.size);
    }
  }
  for (const r of rows) if (!inStock.has(r.colour)) soldOut.add(r.colour);

  // One line per colour, sizes in order. The size "N/A" (fabric and the like) is never shown: a customer could read
  // it as "not available". Instagram caps a message at 1000 bytes, so very long lists are cut short.
  const MAX_COLOURS = 12;
  const stockLines = [...inStock].slice(0, MAX_COLOURS).map(([colour, sizes]) => {
    const sorted = [...new Set(sizes)].filter(isRealSize).sort((a, b) => sizeRank(a) - sizeRank(b));
    return sorted.length ? `• ${colour}: ${sorted.join(', ')}` : `• ${colour}`;
  });
  const hasSizes = [...inStock.values()].some((sizes) => sizes.some(isRealSize));
  if (inStock.size > MAX_COLOURS) stockLines.push(`• +${inStock.size - MAX_COLOURS} more colours, message us for details`);

  const who = customerName && String(customerName).trim() ? ` ${String(customerName).trim().slice(0, 40)}` : '';
  const lines = [
    `Hi${who}! 💛`,
    '',
    `${name} (${code})`,
    `Price: ${priceText}`,
    '',
  ];
  if (stockLines.length) {
    lines.push(hasSizes ? 'Available sizes:' : 'Available colours:', ...stockLines);
    if (soldOut.size) lines.push('', `Sold out: ${[...soldOut].join(', ')}`);
  } else {
    lines.push('Sorry, this one is sold out right now.');
  }
  if (soldOut.size || !stockLines.length) lines.push("Message us and we'll tell you when it's back.");
  const text = lines.join('\n');
  if (!link) return text;
  const withLink = `${text}\n\n${LINK_INTRO}\n${link}`;
  // Never let the link push the answer over the limit: a reply without a link beats no reply.
  return Buffer.byteLength(withLink, 'utf8') <= MAX_MESSAGE_BYTES ? withLink : text;
}

module.exports = { findProductCodes, buildProductReply, formatRupees, toPaise };
