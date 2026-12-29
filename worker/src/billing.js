// Stripe subscriptions. Card data is entered only on Stripe's pages and money is
// paid out to the bank account set in the owner's Stripe dashboard: nothing in
// Tabi can change the recipient. Disabled until the secrets are configured.
import { PLAN_CATALOG } from "./plans.js";

// Business is not sold until employee seats exist.
export const SELLABLE_PLANS = ["basic", "plus", "pro", "max"];
const PAID_STATUSES = ["active", "trialing"];
const OPEN_STATUSES = ["active", "trialing", "past_due", "unpaid", "paused"];

export function billingEnabled(env) {
  const key = String(env.STRIPE_SECRET_KEY || "");
  if (!key || !env.STRIPE_WEBHOOK_SECRET || !env.APP_URL) return false;
  // A live key works only where real payments were switched on on purpose.
  return /^(sk|rk)_test_/.test(key) || env.STRIPE_LIVE_ALLOWED === "true";
}

async function stripe(env, method, path, params, idempotencyKey) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "content-type": "application/x-www-form-urlencoded",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}) },
    body: params && new URLSearchParams(params).toString(),
  });
  if (!res.ok) throw Object.assign(new Error(`Stripe ${method} ${path}: ${res.status}`), { status: res.status });
  return res.json();
}

async function userSubscriptions(db, userId) {
  return (await db.prepare("SELECT provider_subscription_id AS subscription_id, plan_id, status, customer_id FROM billing_subscriptions WHERE user_id = ?").bind(userId).all()).results;
}

export async function getPaidPlanId(db, userId) {
  const paid = (await userSubscriptions(db, userId))
    .filter((s) => PAID_STATUSES.includes(s.status) && SELLABLE_PLANS.includes(s.plan_id))
    .sort((a, b) => PLAN_CATALOG[b.plan_id].priceEUR - PLAN_CATALOG[a.plan_id].priceEUR);
  return paid[0]?.plan_id || null;
}

export async function createCheckout(env, db, user, planId) {
  if (!SELLABLE_PLANS.includes(planId)) return { error: "Этот тариф нельзя купить." };
  const known = await userSubscriptions(db, user.id);
  if (known.some((s) => OPEN_STATUSES.includes(s.status))) {
    return { error: "Подписка уже есть. Измени или отмени её в «Управлении подпиской»." };
  }
  // Only one payment page may be open, so a user cannot end up paying twice.
  const previous = await db.prepare("SELECT session_id FROM billing_checkouts WHERE user_id = ?").bind(user.id).first();
  if (previous) {
    const path = `checkout/sessions/${encodeURIComponent(previous.session_id)}`;
    // 404: the session belongs to another Stripe mode (test keys replaced by live ones).
    const old = await stripe(env, "GET", path).catch((error) => { if (error.status !== 404) throw error; return null; });
    // Paid, but the webhook has not arrived yet: a new page would charge twice.
    if (old?.status === "complete" && !known.some((s) => s.subscription_id === old.subscription)) {
      return { error: "Оплата уже прошла и обрабатывается. Обнови страницу через несколько минут." };
    }
    if (old?.status === "open") await stripe(env, "POST", `${path}/expire`);
  }
  const plan = PLAN_CATALOG[planId];
  const session = await stripe(env, "POST", "checkout/sessions", {
    mode: "subscription",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "eur",
    "line_items[0][price_data][unit_amount]": String(plan.priceEUR * 100),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][product_data][name]": `Tabi ${plan.name}`,
    "subscription_data[metadata][user_id]": user.id,
    client_reference_id: user.id,
    customer_email: user.email,
    success_url: `${env.APP_URL}?billing=success`,
    cancel_url: `${env.APP_URL}?billing=cancel`,
    // Two clicks at once get one payment page, not two.
  }, `checkout-${user.id}-${previous?.session_id || "first"}`);
  await db.prepare("INSERT INTO billing_checkouts (user_id, session_id) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET session_id = excluded.session_id")
    .bind(user.id, session.id).run();
  return { url: session.url };
}

export async function createPortal(env, db, user) {
  const rows = await userSubscriptions(db, user.id);
  const row = rows.find((s) => OPEN_STATUSES.includes(s.status)) || rows[0];
  if (!row) return { error: "Оплаченной подписки нет." };
  const session = await stripe(env, "POST", "billing_portal/sessions", { customer: row.customer_id, return_url: env.APP_URL });
  return { url: session.url };
}

export async function verifySignature(payload, header, secret, now = Date.now()) {
  const parts = String(header || "").split(",").map((p) => p.split("="));
  const timestamp = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!timestamp || Math.abs(now / 1000 - timestamp) > 300) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const [k, v] of parts) {
    if (k !== "v1" || !/^[0-9a-f]{64}$/.test(v || "")) continue;
    const bytes = Uint8Array.from(v.match(/../g), (h) => parseInt(h, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, enc.encode(`${timestamp}.${payload}`))) return true;
  }
  return false;
}

export async function handleWebhook(env, db, payload, signature) {
  if (!(await verifySignature(payload, signature, env.STRIPE_WEBHOOK_SECRET))) return { status: 400 };
  let event;
  try { event = JSON.parse(payload); } catch { return { status: 400 }; }
  if (!String(event.type).startsWith("customer.subscription.")) return { status: 200 };
  // Events can arrive late or twice, so read the current state from Stripe.
  const sub = await stripe(env, "GET", `subscriptions/${encodeURIComponent(event.data?.object?.id)}`);
  const user = await db.prepare("SELECT id FROM users WHERE id = ?").bind(String(sub.metadata?.user_id || "")).first();
  if (!user) return { status: 200 };
  const price = sub.items?.data?.[0]?.price;
  const planId = SELLABLE_PLANS.find((id) => price?.currency === "eur" && price?.recurring?.interval === "month"
    && price.unit_amount === PLAN_CATALOG[id].priceEUR * 100);
  await db.prepare(
    "INSERT INTO billing_subscriptions (provider_subscription_id, user_id, customer_id, plan_id, status) VALUES (?, ?, ?, ?, ?) " +
    "ON CONFLICT (provider_subscription_id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, " +
    "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')"
  ).bind(sub.id, user.id, String(sub.customer), planId || "unknown", sub.status).run();
  return { status: 200 };
}
