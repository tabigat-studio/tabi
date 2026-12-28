// Server-side plan resolution and message quotas.
import { PLAN_CATALOG, getMessageLimit, getSuperSaturdaySchedule } from "./plans.js";

export async function getActivePlanId(db, userId, now = new Date()) {
  const iso = now.toISOString();
  const row = await db.prepare(
    "SELECT plan_id FROM subscriptions WHERE user_id = ? AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?) " +
    "ORDER BY starts_at DESC, created_at DESC LIMIT 1"
  ).bind(userId, iso, iso).first();
  return row && PLAN_CATALOG[row.plan_id] ? row.plan_id : "free";
}

// Calendar date (YYYY-MM-DD) in an IANA time zone. Throws on an unknown zone.
export function dateInTimeZone(now, timeZone) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function getActiveEvent(db, now = new Date()) {
  // Any time zone is within one day of UTC.
  const day = 86400000;
  const from = new Date(now.getTime() - day).toISOString().slice(0, 10);
  const to = new Date(now.getTime() + day).toISOString().slice(0, 10);
  const rows = await db.prepare(
    "SELECT event_date, country, timezone FROM super_saturday_events WHERE event_date BETWEEN ? AND ?"
  ).bind(from, to).all();
  return rows.results.find((e) => dateInTimeZone(now, e.timezone) === e.event_date) || null;
}

// Atomically takes one message from the user's quota. A regular day is a UTC day.
// A confirmed Super Saturday has its own counter, so its limit is the total for
// the event and is not added on top of the daily limit.
export async function consumeMessage(db, userId, now = new Date()) {
  const planId = await getActivePlanId(db, userId, now);
  const event = await getActiveEvent(db, now);
  const limit = getMessageLimit(planId, Boolean(event));
  // null = not approved. Such plans cannot be assigned (see assignPlan).
  if (limit === null) return { allowed: false, planId, limit: null, superSaturday: Boolean(event) };
  const period = event ? `ss:${event.event_date}` : now.toISOString().slice(0, 10);
  const row = await db.prepare(
    "INSERT INTO usage_counters (user_id, period, used) VALUES (?, ?, 1) " +
    "ON CONFLICT (user_id, period) DO UPDATE SET used = used + 1 WHERE used < ? RETURNING used"
  ).bind(userId, period, limit).first();
  return { allowed: Boolean(row), planId, limit, used: row ? row.used : limit, superSaturday: Boolean(event) };
}

// Owner-only manual assignment. No payment is involved.
export async function assignPlan(db, { userId, planId, endsAt, assignedBy, now = new Date() }) {
  const plan = Object.hasOwn(PLAN_CATALOG, planId) ? PLAN_CATALOG[planId] : null;
  if (!plan) return { error: "Неизвестный тариф." };
  if (plan.dailyMessages === null) return { error: `Тариф ${plan.name} пока нельзя назначить: его дневной лимит не утверждён.` };
  let end = null;
  if (endsAt) {
    const date = new Date(endsAt);
    if (Number.isNaN(date.getTime()) || date <= now) return { error: "Дата окончания должна быть в будущем." };
    end = date.toISOString();
  }
  const iso = now.toISOString();
  // Close the current period first so the history stays unambiguous.
  // batch() is one transaction: the old period is never closed without the new one.
  await db.batch([
    db.prepare("UPDATE subscriptions SET ends_at = ? WHERE user_id = ? AND (ends_at IS NULL OR ends_at > ?)")
      .bind(iso, userId, iso),
    db.prepare("INSERT INTO subscriptions (id, user_id, plan_id, starts_at, ends_at, assigned_by) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), userId, planId, iso, end, assignedBy),
  ]);
  return { planId, endsAt: end };
}

// The owner confirms each event date. The third Saturday needs no reason; the
// second or fourth is accepted only with the name of the holiday that moved it.
export function checkEvent({ date, country, timezone, holiday_note } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return { error: "Нужна дата в формате ГГГГ-ММ-ДД." };
  if (!/^[A-Z]{2}$/.test(String(country))) return { error: "Нужен двухбуквенный код страны, например DE." };
  try {
    if (!timezone) throw new RangeError("missing");
    dateInTimeZone(new Date(), String(timezone));
  } catch { return { error: "Неизвестный часовой пояс. Пример: Europe/Berlin." }; }
  const [year, month] = date.split("-").map(Number);
  let primary, alternatives;
  try {
    ({ primary } = getSuperSaturdaySchedule(year, month));
    ({ alternatives } = getSuperSaturdaySchedule(year, month, [primary]));
  } catch { return { error: "Некорректная дата." }; }
  const note = String(holiday_note || "").trim().slice(0, 200);
  if (date !== primary && !(alternatives.includes(date) && note)) {
    return { error: `Обычная дата: ${primary}. Вторую или четвёртую субботу можно выбрать только с названием праздника (holiday_note).` };
  }
  return { event: { date, month: date.slice(0, 7), country, timezone: String(timezone), note: date === primary ? null : note } };
}
