// Fixed-window throttle for login and registration attempts.
export async function hitThrottle(db, key, max, windowSeconds, now = Date.now()) {
  const current = Math.floor(now / 1000);
  const expired = current - windowSeconds;
  const row = await db.prepare(
    "INSERT INTO auth_throttle (key, window_start, attempts) VALUES (?1, ?2, 1) " +
    "ON CONFLICT (key) DO UPDATE SET " +
    "attempts = CASE WHEN window_start <= ?3 THEN 1 ELSE attempts + 1 END, " +
    "window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END " +
    "RETURNING attempts"
  ).bind(key, current, expired).first();
  return row.attempts > max;
}
