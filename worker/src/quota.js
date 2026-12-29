// Server-side plan resolution and message quotas.
import { PLAN_CATALOG, getSuperSaturdaySchedule } from "./plans.js";
import { getPaidPlanId } from "./billing.js";

export async function getActivePlanId(db, userId, now = new Date()) {
  const iso = now.toISOString();
  const row = await db.prepare(
    "SELECT plan_id FROM subscriptions WHERE user_id = ? AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?) " +
    "ORDER BY starts_at DESC, created_at DESC LIMIT 1"
  ).bind(userId, iso, iso).first();
  // An owner assignment wins over a paid subscription.
  if (row && row.plan_id !== "free" && PLAN_CATALOG[row.plan_id]) return row.plan_id;
  return (await getPaidPlanId(db, userId)) || "free";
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

export async function getPlanLimits(db, planId) {
  const row = await db.prepare("SELECT daily, super_saturday FROM plan_limits WHERE plan_id = ?").bind(planId).first();
  return { daily: row?.daily ?? null, superSaturday: row?.super_saturday ?? null };
}

// The owner's personal settings come before the plan. unlimited is a real flag,
// not a large number; expired settings are ignored.
export async function getEffectiveLimit(db, userId, now = new Date()) {
  const planId = await getActivePlanId(db, userId, now);
  const event = await getActiveEvent(db, now);
  const override = await db.prepare(
    "SELECT daily_limit, super_saturday_limit, unlimited, expires_at FROM user_limits " +
    "WHERE user_id = ? AND feature = 'chat' AND (expires_at IS NULL OR expires_at > ?)"
  ).bind(userId, now.toISOString()).first();
  const plan = await getPlanLimits(db, planId);
  const planLimit = event ? plan.superSaturday : plan.daily;
  const customLimit = (event ? override?.super_saturday_limit : override?.daily_limit) ?? null;
  const unlimited = Boolean(override?.unlimited);
  const period = event ? `ss:${event.event_date}` : now.toISOString().slice(0, 10);
  return {
    planId, planLimit, customLimit, unlimited, expiresAt: override?.expires_at ?? null,
    superSaturday: Boolean(event), period, limit: unlimited ? null : customLimit ?? planLimit,
  };
}

// Atomically takes one message. A regular day is a UTC day. A Super Saturday has
// its own counter, so its limit is the total for the event.
export async function consumeMessage(db, userId, now = new Date()) {
  const state = await getEffectiveLimit(db, userId, now);
  if (!state.unlimited && !(state.limit > 0)) return { ...state, allowed: false };
  // Unlimited usage is still counted so the owner can watch it.
  const row = await db.prepare(
    "INSERT INTO usage_counters (user_id, period, used) VALUES (?1, ?2, 1) " +
    "ON CONFLICT (user_id, period) DO UPDATE SET used = used + 1 WHERE ?3 = 1 OR used < ?4 RETURNING used"
  ).bind(userId, state.period, state.unlimited ? 1 : 0, state.limit ?? 0).first();
  return { ...state, allowed: Boolean(row), used: row ? row.used : state.limit };
}

export async function getUsage(db, userId, now = new Date()) {
  const state = await getEffectiveLimit(db, userId, now);
  const row = await db.prepare("SELECT used FROM usage_counters WHERE user_id = ? AND period = ?").bind(userId, state.period).first();
  return { ...state, used: row?.used || 0 };
}

const isCount = (v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 1_000_000_000);

function auditStatement(db, actorId, action, target) {
  return db.prepare("INSERT INTO audit_events (id, actor_user_id, action, target) VALUES (?, ?, ?, ?)")
    .bind(crypto.randomUUID(), actorId, action, target);
}

export async function setUserLimit(db, { userId, actorId, body, now = new Date() }) {
  const daily = body.daily_limit ?? null;
  const superSaturday = body.super_saturday_limit ?? null;
  const unlimited = body.unlimited === true;
  if (!isCount(daily) || !isCount(superSaturday)) return { error: "Лимит должен быть целым числом от 0." };
  if (!unlimited && daily === null && superSaturday === null) return { error: "Укажи лимит или безлимит." };
  let expires = null;
  if (body.expires_at) {
    const date = new Date(body.expires_at);
    if (Number.isNaN(date.getTime()) || date <= now) return { error: "Дата окончания должна быть в будущем." };
    expires = date.toISOString();
  }
  const value = { daily_limit: daily, super_saturday_limit: superSaturday, unlimited, expires_at: expires };
  // The change and its audit record are one transaction.
  await db.batch([
    db.prepare(
      "INSERT INTO user_limits (user_id, feature, daily_limit, super_saturday_limit, unlimited, expires_at) VALUES (?, 'chat', ?, ?, ?, ?) " +
      "ON CONFLICT (user_id, feature) DO UPDATE SET daily_limit = excluded.daily_limit, super_saturday_limit = excluded.super_saturday_limit, " +
      "unlimited = excluded.unlimited, expires_at = excluded.expires_at, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    ).bind(userId, daily, superSaturday, unlimited ? 1 : 0, expires),
    auditStatement(db, actorId, "set_user_limit", `${userId} ${JSON.stringify(value)}`),
  ]);
  return { override: value };
}

export async function resetUserLimit(db, { userId, actorId }) {
  await db.batch([
    db.prepare("DELETE FROM user_limits WHERE user_id = ? AND feature = 'chat'").bind(userId),
    auditStatement(db, actorId, "reset_user_limit", userId),
  ]);
}

export async function setPlanLimits(db, { planId, actorId, body }) {
  if (!Object.hasOwn(PLAN_CATALOG, planId)) return { error: "Неизвестный тариф." };
  const { daily, super_saturday: superSaturday } = body;
  if (!isCount(daily) || !isCount(superSaturday)) return { error: "Нужны daily и super_saturday: целые числа или null." };
  await db.batch([
    db.prepare("UPDATE plan_limits SET daily = ?, super_saturday = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE plan_id = ?")
      .bind(daily, superSaturday, planId),
    auditStatement(db, actorId, "set_plan_limits", `${planId} ${JSON.stringify({ daily, super_saturday: superSaturday })}`),
  ]);
  return { planId, daily, super_saturday: superSaturday };
}

// Owner-only manual assignment. No payment is involved.
export async function assignPlan(db, { userId, planId, endsAt, assignedBy, now = new Date() }) {
  const plan = Object.hasOwn(PLAN_CATALOG, planId) ? PLAN_CATALOG[planId] : null;
  if (!plan) return { error: "Неизвестный тариф." };
  if ((await getPlanLimits(db, planId)).daily === null) return { error: `Тариф ${plan.name} пока нельзя назначить: его дневной лимит не утверждён.` };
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

// The owner confirms each event date: the third Saturday, or the fourth with the
// holiday's name. manual: true allows any date of the month, with a reason.
export function checkEvent({ date, country, timezone, holiday_note, manual } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || new Date(`${date}T00:00:00Z`).toJSON()?.slice(0, 10) !== date) {
    return { error: "Нужна дата в формате ГГГГ-ММ-ДД." };
  }
  if (!/^[A-Z]{2}$/.test(String(country))) return { error: "Нужен двухбуквенный код страны, например DE." };
  try {
    if (!timezone) throw new RangeError("missing");
    dateInTimeZone(new Date(), String(timezone));
  } catch { return { error: "Неизвестный часовой пояс. Пример: Europe/Berlin." }; }
  const [year, month] = date.split("-").map(Number);
  let primary, fourth;
  try {
    ({ primary } = getSuperSaturdaySchedule(year, month));
    ({ date: fourth } = getSuperSaturdaySchedule(year, month, [primary]));
  } catch { return { error: "Некорректная дата." }; }
  const note = String(holiday_note || "").trim().slice(0, 200);
  if (date !== primary && !(note && (date === fourth || manual === true))) {
    return { error: `Обычная дата: ${primary}. Четвёртую субботу (${fourth}) можно выбрать с названием праздника; другую дату — вручную (manual) с причиной.` };
  }
  return { event: { date, month: date.slice(0, 7), country, timezone: String(timezone), note: date === primary ? null : note } };
}
