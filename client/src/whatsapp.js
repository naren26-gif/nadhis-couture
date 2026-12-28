// "Send on WhatsApp": builds the wa.me link and the message text. No React here, so it can be tested.
// The link only opens WhatsApp with the text typed: a person checks it and taps Send, so the app never knows if it was sent.
// Messages are built ONLY from the fields named below. Never add cost, profit, notes, address or supplier details.
import { formatInrText, toPaise } from './money.js';

const COUNTRY_CODE = '91';

// Digits with the country code, ready for wa.me, or null if the number is not usable.
// Same rules as server/src/phone.js and phone_key() in the database.
export function whatsappNumber(phone) {
  const text = String(phone ?? '').trim();
  let digits = text.replace(/\D/g, '');
  if (/^(\+|00)/.test(text)) {
    digits = digits.replace(/^00/, ''); // it carries its own country code
    if (digits.startsWith(COUNTRY_CODE)) return digits.length === 12 ? digits : null;
    return digits.length >= 8 && digits.length <= 15 ? digits : null;
  }
  if (digits.length === 10) return COUNTRY_CODE + digits;
  if (digits.length === 11 && digits.startsWith('0')) return COUNTRY_CODE + digits.slice(1);
  if (digits.length === 12 && digits.startsWith(COUNTRY_CODE)) return digits;
  return null;
}

export function whatsappLink(phone, message) {
  const number = whatsappNumber(phone);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null;
}

function greeting(name) {
  const first = String(name ?? '').trim().split(/\s+/)[0];
  return first ? `Hi ${first},` : 'Hi,';
}

// "2 x Straight Kurti (Pink, M)". Fabric has the size "N/A", which is left out.
function item(line) {
  const details = [line.colour, line.size].filter((d) => d && d !== 'N/A').join(', ');
  return `- ${line.quantity} x ${line.product_name}${details ? ` (${details})` : ''}`;
}

// `order` is what GET /orders/:id returns.
export function orderMessage(order) {
  const out = [
    greeting(order.customer_name),
    '',
    "Thank you for your order with Nadhi's Couture!",
    '',
    `Order: ${order.code}`,
    ...order.lines.map((l) => `${item(l)}: ${formatInrText(l.line_total)}`),
  ];
  if (toPaise(order.shipping_charged) > 0) out.push(`Shipping: ${formatInrText(order.shipping_charged)}`);
  out.push(`Total: ${formatInrText(order.order_total)}`);
  // only while nothing has shipped (an order can be opened again long afterwards), and never for a walk-in,
  // who takes the goods in person
  if (order.customer_id && order.status === 'Pending') out.push('', 'We will send you the tracking number as soon as your parcel ships.');
  return out.join('\n');
}

// `shipment` is what GET /shipments/:id returns. It lists only what is in this parcel.
export function trackingMessage(shipment) {
  const orders = [...new Set(shipment.lines.map((l) => l.order_code))];
  const courier = String(shipment.courier ?? '').trim();
  const out = [
    greeting(shipment.has_customer ? shipment.customers[0] : ''),
    '',
    "Your Nadhi's Couture parcel is on its way!",
    '',
    `${orders.length > 1 ? 'Orders' : 'Order'}: ${orders.join(', ')}`,
    `Courier: ${courier}`,
    `Tracking number: ${String(shipment.tracking_number ?? '').trim()}`,
  ];
  if (courier.toLowerCase() === 'st courier') out.push('Track it at https://stcourier.com');
  out.push('', 'In this parcel:', ...shipment.lines.map(item));
  if (shipment.more_to_come) out.push('', 'The rest of your order will follow in another parcel.');
  return out.join('\n');
}
