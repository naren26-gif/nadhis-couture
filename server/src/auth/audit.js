// The who-did-what record for security and user-management actions. Add-only: the database refuses changes and deletes.
// `detail` is for small facts (for example the role of a new user). NEVER put passwords, codes or secrets in it.
import { query } from '../db.js';

export async function recordAudit(db, actorUserId, targetUserId, action, detail = {}) {
  await query(
    'INSERT INTO app_user_audit (actor_user_id, target_user_id, action, detail) VALUES ($1, $2, $3, $4)',
    [actorUserId, targetUserId, action, JSON.stringify(detail)],
    db,
  );
}
