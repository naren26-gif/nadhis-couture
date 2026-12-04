// Mounted at /api/users behind requireRole('owner') (see routes/index.js).
import { Router } from 'express';
import { z } from 'zod';
import { createUser, listUsers, resetTwoStep, setUserActive } from './users.js';
import { UserError } from '../errors.js';

export const usersRouter = Router();

const createSchema = z.object({
  name: z.string({ required_error: 'Please enter a name.' }).trim().min(1, 'Please enter a name.').max(100, 'That name is too long.'),
  email: z.string({ required_error: 'Please enter an email address.' }).trim().email('Please enter a valid email address.').max(200),
  role: z.enum(['owner', 'staff'], { errorMap: () => ({ message: 'Please choose owner or staff.' }) }),
  password: z.string({ required_error: 'Please enter a password.' }).min(1, 'Please enter a password.'),
});
const activeSchema = z.object({ active: z.boolean({ required_error: 'Please say whether to activate or deactivate.', invalid_type_error: 'Please say whether to activate or deactivate.' }) });
const idSchema = z.string().uuid();

// a malformed id is "not found", not a database error
function userId(req) {
  const parsed = idSchema.safeParse(req.params.id);
  if (!parsed.success) throw new UserError('That user was not found.', 404);
  return parsed.data.toLowerCase(); // the database writes ids in lower case
}

usersRouter.get('/', async (req, res, next) => {
  try {
    res.json(await listUsers(req));
  } catch (err) {
    next(err);
  }
});

usersRouter.post('/', async (req, res, next) => {
  try {
    res.status(201).json(await createUser(req, createSchema.parse(req.body)));
  } catch (err) {
    next(err);
  }
});

usersRouter.post('/:id/active', async (req, res, next) => {
  try {
    const { active } = activeSchema.parse(req.body);
    res.json(await setUserActive(req, userId(req), active));
  } catch (err) {
    next(err);
  }
});

usersRouter.post('/:id/reset-two-step', async (req, res, next) => {
  try {
    res.json(await resetTwoStep(req, userId(req)));
  } catch (err) {
    next(err);
  }
});
