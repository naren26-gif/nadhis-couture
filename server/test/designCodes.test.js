import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool } from '../src/db.js';
import { startTestApp } from './helpers.js';

let t;
let productId;
let fabricA;
let fabricB;

beforeAll(async () => {
  t = await startTestApp();
  const lookups = await request(t.app).get('/api/lookups');
  [fabricA, fabricB] = lookups.body.fabrics;
  const product = await request(t.app).post('/api/products').send({ name: 'Zz Design Code Test Product' });
  expect(product.status).toBe(201);
  productId = product.body.id;
  const make = (sku, fabric, size, colour) =>
    request(t.app).post('/api/variants').send({
      product_id: productId, fabric, size, colour, unit_cost: '100.00', list_price: '200.00', sku,
    });
  for (const [sku, fabric, size, colour] of [
    ['ZZDC-A-M-BLK', fabricA, 'M', 'Black'],
    ['ZZDC-A-L-BLK', fabricA, 'L', 'Black'],
    ['ZZDC-B-M-BLK', fabricB, 'M', 'Black'],
  ]) {
    const res = await make(sku, fabric, size, colour);
    expect(res.status).toBe(201);
  }
});
afterAll(async () => {
  await t.stop();
  await closePool();
});

const list = async () => (await request(t.app).get('/api/design-codes')).body;
const mine = (body, fabric) => body.designs.find((d) => d.product_id === productId && d.fabric === fabric);
const put = (body, role = 'owner') => request(t.app).put('/api/design-codes').set('x-test-role', role).send({ product_id: productId, ...body });

describe('listing', () => {
  it('shows one row per product + fabric with counts, no code yet, and never any cost or price', async () => {
    const body = await list();
    expect(body.suggested_code).toMatch(/^NC-\d+$/);
    const a = mine(body, fabricA);
    expect(a).toMatchObject({ product_name: 'Zz Design Code Test Product', variants: 2, hidden_variants: 0, in_stock: 0, design_code: null });
    expect(mine(body, fabricB).variants).toBe(1);
    expect(JSON.stringify(body)).not.toMatch(/unit_cost|list_price|margin/);
  });
});

describe('setting a code', () => {
  it('sets the suggested code, and the next suggestion moves on', async () => {
    const before = (await list()).suggested_code;
    const res = await put({ fabric: fabricA, code: before.toLowerCase() }); // lower case is accepted and tidied
    expect(res.status).toBe(200);
    expect(res.body.design.design_code).toBe(before);
    expect(res.body.suggested_code).not.toBe(before);
    expect(mine(await list(), fabricA).design_code).toBe(before);
  });

  it('refuses a badly shaped code in plain English', async () => {
    for (const code of ['104', 'NC104', 'NC-', 'N C-1', 'TOOLONGPREFIX-1']) {
      const res = await put({ fabric: fabricB, code });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/letters, a dash and numbers/);
    }
  });

  it('refuses a code another design already uses, naming it', async () => {
    const used = mine(await list(), fabricA).design_code;
    const res = await put({ fabric: fabricB, code: used });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Zz Design Code Test Product');
    expect(res.body.error).toContain('Please use another one');
  });

  it('says so for a product + fabric that does not exist', async () => {
    const res = await put({ fabric: 'No Such Fabric', code: 'NC-98765' });
    expect(res.status).toBe(404);
  });

  it('staff can set a first code', async () => {
    const code = (await list()).suggested_code;
    const res = await put({ fabric: fabricB, code }, 'staff');
    expect(res.status).toBe(200);
    expect(res.body.design.design_code).toBe(code);
  });
});

describe('changing a code', () => {
  it('staff cannot; an owner needs to confirm; the change is logged', async () => {
    const original = mine(await list(), fabricA).design_code;
    const next = (await list()).suggested_code;

    const staff = await put({ fabric: fabricA, code: next, confirm_change: true }, 'staff');
    expect(staff.status).toBe(403);

    const unconfirmed = await put({ fabric: fabricA, code: next });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error).toContain(original);
    expect(mine(await list(), fabricA).design_code).toBe(original);

    const confirmed = await put({ fabric: fabricA, code: next, confirm_change: true });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.design.design_code).toBe(next);

    const log = await t.client.query('SELECT old_code, new_code, changed_by FROM product_design_code_log ORDER BY log_id DESC LIMIT 1');
    expect(log.rows[0]).toEqual({ old_code: original, new_code: next, changed_by: 'test@example.com' });
  });

  it('saving the same code again changes nothing and needs no confirmation', async () => {
    const current = mine(await list(), fabricA).design_code;
    const res = await put({ fabric: fabricA, code: current }, 'staff');
    expect(res.status).toBe(200);
    expect(res.body.design.design_code).toBe(current);
  });
});

describe('hidden variants', () => {
  it('are counted separately and not counted as stock', async () => {
    const found = await request(t.app).get('/api/variants').query({ search: 'ZZDC-A-L-BLK' });
    const id = found.body.variants[0].variant_id;
    expect((await request(t.app).post(`/api/variants/${id}/deactivate`)).status).toBe(200);
    expect(mine(await list(), fabricA)).toMatchObject({ variants: 2, hidden_variants: 1 });
  });
});
