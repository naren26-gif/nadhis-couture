// The "Send on WhatsApp" message and link helpers used by the screens. No database needed.
import { describe, expect, it } from 'vitest';
import { orderMessage, trackingMessage, whatsappLink, whatsappNumber } from '../../client/src/whatsapp.js';

// Things that must never reach a customer, deliberately put into the input of both messages.
const PRIVATE = {
  notes: 'SECRET-NOTE', note: 'SECRET-NOTE', profit: '777.77', product_cost: '666.66', unit_cost_snapshot: '555.55',
  courier_cost: '444.44', shipping_margin: '333.33', address_line1: 'SECRET-STREET', supplier_name: 'SECRET-SUPPLIER',
};
const kurti = { order_code: 'SO_0000012', product_name: 'Straight Kurti', colour: 'Pink', size: 'M', quantity: 2, line_total: '1898.00', ...PRIVATE };

const order = (extra = {}) => ({
  ...PRIVATE, code: 'SO_0000012', customer_id: 'c1', customer_name: 'Priya Raman', status: 'Pending', lines: [kurti],
  shipping_charged: '0.00', order_total: '1898.00', ...extra,
});
const parcel = (extra = {}) => ({
  ...PRIVATE, has_customer: true, customers: ['Priya Raman'], courier: 'ST Courier', tracking_number: '12345678901',
  lines: [{ ...kurti, quantity: 1 }], more_to_come: false, ...extra,
});

function expectNothingPrivate(message) {
  for (const value of Object.values(PRIVATE)) expect(message).not.toContain(value);
}

describe('phone numbers', () => {
  it('puts 91 in front of Indian numbers', () => {
    for (const phone of ['9876543210', '98765 43210', '09876543210', '919876543210', '+91 98765-43210', '0091 98765 43210']) {
      expect(whatsappNumber(phone), phone).toBe('919876543210');
    }
  });

  it('keeps the country code of numbers that start with + or 00', () => {
    expect(whatsappNumber('+44 7700 900123')).toBe('447700900123');
    expect(whatsappNumber('0044 7700 900123')).toBe('447700900123');
    expect(whatsappNumber('+65 8123 4567')).toBe('6581234567'); // 10 digits, but not Indian
  });

  it('gives null for anything else', () => {
    const bad = [
      '', null, undefined, '12345678', '98765432101', '449876543210', '9876543210 / 9123456780',
      '+91 98765 4321', '+91 98765 432100', '+1234567', '+1234567890123456',
    ];
    for (const phone of bad) expect(whatsappNumber(phone), String(phone)).toBeNull();
  });

  it('builds an encoded wa.me link, or null', () => {
    expect(whatsappLink('98765 43210', 'Hi & bye\n₹1')).toBe(`https://wa.me/919876543210?text=${encodeURIComponent('Hi & bye\n₹1')}`);
    expect(whatsappLink('123', 'Hi')).toBeNull();
  });
});

describe('order message', () => {
  it('has the order, its lines and total, and promises the tracking number while pending', () => {
    const message = orderMessage(order());
    expect(message).toBe([
      'Hi Priya,',
      '',
      "Thank you for your order with Nadhi's Couture!",
      '',
      'Order: SO_0000012',
      '- 2 x Straight Kurti (Pink, M): ₹1,898.00',
      'Total: ₹1,898.00',
      '',
      'We will send you the tracking number as soon as your parcel ships.',
    ].join('\n'));
    expectNothingPrivate(message);
  });

  it('drops the tracking promise once anything has shipped', () => {
    for (const status of ['Partially Shipped', 'Shipped', 'Delivered']) {
      expect(orderMessage(order({ status }))).not.toContain('We will send you the tracking number');
    }
  });

  it('promises no tracking number to a walk-in', () => {
    const message = orderMessage(order({ customer_id: null, customer_name: null }));
    expect(message.startsWith('Hi,\n')).toBe(true);
    expect(message).not.toContain('tracking number');
  });

  it('shows shipping only when it has been charged', () => {
    const message = orderMessage(order({ status: 'Shipped', shipping_charged: '60.00', order_total: '1958.00' }));
    expect(message).toContain('Shipping: ₹60.00\nTotal: ₹1,958.00');
    expect(orderMessage(order())).not.toContain('Shipping:');
  });

  it('copes with no name and with fabric that has no size', () => {
    const message = orderMessage(order({ customer_name: null, lines: [{ ...kurti, size: 'N/A' }] }));
    expect(message.startsWith('Hi,\n')).toBe(true);
    expect(message).toContain('- 2 x Straight Kurti (Pink): ₹1,898.00');
  });
});

describe('tracking message', () => {
  it('has the courier, tracking number and only what is in the parcel', () => {
    const message = trackingMessage(parcel());
    expect(message).toBe([
      'Hi Priya,',
      '',
      "Your Nadhi's Couture parcel is on its way!",
      '',
      'Order: SO_0000012',
      'Courier: ST Courier',
      'Tracking number: 12345678901',
      'Track it at https://stcourier.com',
      '',
      'In this parcel:',
      '- 1 x Straight Kurti (Pink, M)',
    ].join('\n'));
    expectNothingPrivate(message);
  });

  it('says the rest will follow for a split order', () => {
    expect(trackingMessage(parcel({ more_to_come: true }))).toContain('\n\nThe rest of your order will follow in another parcel.');
  });

  it('lists each order of a two-order parcel once', () => {
    const lines = [kurti, { ...kurti, product_name: 'Anarkali' }, { ...kurti, order_code: 'SO_0000013' }];
    const message = trackingMessage(parcel({ lines }));
    expect(message).toContain('Orders: SO_0000012, SO_0000013\n');
  });

  it('gives the tracking website only for ST Courier', () => {
    expect(trackingMessage(parcel({ courier: 'Another Courier' }))).not.toContain('Track it at');
  });
});
