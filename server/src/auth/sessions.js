// Ends a person's logins. Both kinds go: fully logged-in sessions AND half-finished ones (password accepted, code not
// yet given), so nothing started with an old password or an old two-step setup can still finish afterwards.
// `exceptSid` keeps one session (the one the person is using right now when they change their own password).
import { query } from '../db.js';

export async function endSessions(db, userId, { exceptSid = null } = {}) {
  await query(
    `DELETE FROM app_session
      WHERE (sess->>'userId' = $1 OR sess->'pending'->>'userId' = $1)
        AND ($2::text IS NULL OR sid <> $2)`,
    [userId, exceptSid],
    db,
  );
}
