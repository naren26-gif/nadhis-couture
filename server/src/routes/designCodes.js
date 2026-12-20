// Instagram codes. A "design" is one product + one fabric (for example Straight Kurti in Cotton); one Instagram post
// covers a design with all its sizes and colours. The owner writes the design's code (NC-104) in the post caption and
// the bot finds the variants with it. No cost or price data is returned here, only names, counts and codes.
import { Router } from 'express';
import { z } from 'zod';
import { getDb, inTransaction } from '../db.js';
import { UserError } from '../errors.js';

export const designCodesRouter = Router();

const PREFIX = 'NC-';
const CODE_SHAPE = /^[A-Z]{1,6}-[0-9]{1,6}$/;

const putSchema = z.object({
  product_id: z.string({ required_error: 'Please choose the product.' }).uuid('Please choose the product.'),
  fabric: z.string({ required_error: 'Please choose the fabric.' }).trim().min(1, 'Please choose the fabric.').max(60),
  code: z
    .string({ required_error: 'Please enter a code.' })
    .trim()
    .min(1, 'Please enter a code.')
    .max(20, 'The code is too long.')
    .transform((text) => text.toUpperCase())
    .refine((text) => CODE_SHAPE.test(text), 'Use letters, a dash and numbers, like NC-104.'),
  confirm_change: z.boolean().optional(),
});

const GROUPS_SQL = `
  SELECT p.product_id, p.name AS product_name, v.fabric,
         count(*)::int AS variants,
         (count(*) FILTER (WHERE NOT v.is_active))::int AS hidden_variants,
         COALESCE(sum(b.on_hand) FILTER (WHERE v.is_active), 0)::int AS in_stock,
         d.design_code
    FROM product_variant v
    JOIN product p ON p.product_id = v.product_id
    LEFT JOIN inventory_balance b ON b.variant_id = v.variant_id
    LEFT JOIN product_design d ON d.product_id = v.product_id AND d.fabric = v.fabric
   WHERE p.is_active
     AND ($1::uuid IS NULL OR (v.product_id = $1 AND v.fabric = $2))
   GROUP BY p.product_id, p.name, v.fabric, d.design_code
   ORDER BY p.name, v.fabric`;

async function fetchGroups(db, productId = null, fabric = null) {
  const { rows } = await db.query(GROUPS_SQL, [productId, fabric]);
  return rows;
}

// Highest NC- number in use, plus one (NC-101 is the first).
async function suggestCode(db) {
  const { rows } = await db.query(
    `SELECT COALESCE(MAX(split_part(design_code, '-', 2)::int), 100) + 1 AS next
       FROM product_design WHERE design_code LIKE $1`,
    [`${PREFIX}%`],
  );
  return `${PREFIX}${rows[0].next}`;
}

designCodesRouter.get('/', async (req, res, next) => {
  try {
    const db = getDb(req);
    res.json({ designs: await fetchGroups(db), suggested_code: await suggestCode(db) });
  } catch (err) {
    next(err);
  }
});

// Set the code of one design. Anyone signed in may set a code that does not exist yet; changing an existing one is for
// owners only and needs confirm_change (the screen shows a warning first), because captions already use the old code.
designCodesRouter.put('/', async (req, res, next) => {
  try {
    const body = putSchema.parse(req.body);
    await inTransaction(req, async (db) => {
      const group = await db.query('SELECT 1 FROM product_variant WHERE product_id = $1 AND fabric = $2 LIMIT 1', [
        body.product_id,
        body.fabric,
      ]);
      if (group.rowCount === 0) throw new UserError('That product and fabric were not found.', 404);

      const existing = await db.query(
        'SELECT design_id, design_code FROM product_design WHERE product_id = $1 AND fabric = $2 FOR UPDATE',
        [body.product_id, body.fabric],
      );
      const current = existing.rows[0];
      if (current && current.design_code === body.code) return null; // nothing to change

      if (current) {
        if (req.user.role !== 'owner') throw new UserError('Only an owner can change a code that is already set.', 403);
        if (body.confirm_change !== true) {
          throw new UserError(
            `This design already has the code ${current.design_code}. Posts that use it will stop getting replies if you change it. Please confirm the change.`,
            409,
          );
        }
      }

      const taken = await db.query(
        `SELECT p.name, d.fabric FROM product_design d JOIN product p ON p.product_id = d.product_id WHERE d.design_code = $1`,
        [body.code],
      );
      if (taken.rowCount > 0) {
        throw new UserError(`The code ${body.code} is already used by ${taken.rows[0].name} (${taken.rows[0].fabric}). Please use another one.`, 409);
      }

      try {
        if (current) {
          await db.query('UPDATE product_design SET design_code = $2, updated_at = now() WHERE design_id = $1', [current.design_id, body.code]);
          await db.query(
            'INSERT INTO product_design_code_log (design_id, old_code, new_code, changed_by) VALUES ($1, $2, $3, $4)',
            [current.design_id, current.design_code, body.code, req.user.email],
          );
        } else {
          await db.query('INSERT INTO product_design (product_id, fabric, design_code) VALUES ($1, $2, $3)', [
            body.product_id,
            body.fabric,
            body.code,
          ]);
        }
      } catch (err) {
        if (err?.code === '23505') throw new UserError(`The code ${body.code} was just taken by another design. Please use another one.`, 409);
        throw err;
      }
      return true;
    });
    const [saved] = await fetchGroups(getDb(req), body.product_id, body.fabric);
    res.json({ design: saved, suggested_code: await suggestCode(getDb(req)) });
  } catch (err) {
    next(err);
  }
});
