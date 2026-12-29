import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../worker/src/index.js";
import { consumeMessage, setUserLimit } from "../worker/src/quota.js";
import { createDb } from "./helpers/d1.mjs";

const BASE = "https://api.example.test";
const SECRET = "whsec_test_secret";
const billingVars = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: SECRET, APP_URL: "https://app.example.test/" };
const makeEnv = (extra = {}) => ({ DB: createDb(), OWNER_EMAIL: "owner@example.test", OWNER_SETUP_TOKEN: "test-setup-token", ...extra });

async function call(env, method, path, { body, cookie, headers = {}, raw } = {}) {
  const res = await worker.fetch(new Request(BASE + path, {
    method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: raw ?? (body && JSON.stringify(body)),
  }), env);
  return { status: res.status, headers: res.headers, data: await res.json() };
}
async function register(env, email, extra = {}) {
  const res = await call(env, "POST", "/api/auth/register", { headers: { "cf-connecting-ip": email }, body: { email, display_name: "T", password: "long-password-1", ...extra } });
  assert.equal(res.status, 201);
  return { id: res.data.user.id, cookie: res.headers.get("set-cookie").split(";")[0] };
}
const owner = (env) => register(env, "owner@example.test", { owner_setup_token: "test-setup-token" });
const noon = new Date("2027-01-12T12:00:00Z");

test("owner grants a custom or unlimited quota, only the owner, with an audit trail", async () => {
  const env = makeEnv();
  const boss = await owner(env);
  const user = await register(env, "u@example.test");
  const path = `/api/admin/users/${user.id}/limits`;
  for (const method of ["GET", "PUT", "DELETE"]) {
    assert.equal((await call(env, method, path, { cookie: user.cookie, body: method === "PUT" ? { unlimited: true } : undefined })).status, 403);
  }
  assert.equal((await call(env, "PUT", path, { cookie: boss.cookie, body: { daily_limit: 500 } })).data.usage.limit, 500);
  const unlimited = await call(env, "PUT", path, { cookie: boss.cookie, body: { unlimited: true } });
  assert.deepEqual([unlimited.data.usage.unlimited, unlimited.data.usage.limit], [true, null]);
  env.DB.sqlite.prepare("INSERT INTO usage_counters VALUES (?, '2027-01-12', 5000000000)").run(user.id);
  assert.equal((await consumeMessage(env.DB, user.id, noon)).allowed, true);
  assert.equal((await call(env, "DELETE", path, { cookie: boss.cookie })).data.usage.limit, 27);
  const actions = env.DB.sqlite.prepare("SELECT action FROM audit_events WHERE actor_user_id = ? AND action LIKE '%user_limit'").all(boss.id);
  assert.equal(actions.length, 3);
});

test("a temporary setting expires back to the plan limit", async () => {
  const env = makeEnv();
  const user = await register(env, "temp@example.test");
  await setUserLimit(env.DB, { userId: user.id, actorId: null, now: noon, body: { unlimited: true, expires_at: "2027-01-19T12:00:00Z" } });
  assert.equal((await consumeMessage(env.DB, user.id, noon)).unlimited, true);
  assert.equal((await consumeMessage(env.DB, user.id, new Date("2027-01-20T12:00:00Z"))).limit, 27);
});

test("plan limits are editable without a release", async () => {
  const env = makeEnv();
  const boss = await owner(env);
  assert.equal((await call(env, "PATCH", "/api/admin/plans/free", { cookie: boss.cookie, body: { daily: 30, super_saturday: 163 } })).status, 200);
  const plans = (await call(env, "GET", "/api/plans")).data.plans;
  assert.equal(plans.find((p) => p.id === "free").limits.daily, 30);
});

test("payments are off without secrets, and a live key needs an explicit switch", async () => {
  for (const extra of [{}, { ...billingVars, STRIPE_SECRET_KEY: "sk_live_x" }]) {
    const env = makeEnv(extra);
    const user = await register(env, "off@example.test");
    assert.equal((await call(env, "POST", "/api/billing/checkout", { cookie: user.cookie, body: { plan_id: "pro" } })).status, 503);
  }
});

test("checkout takes the price from the server; only a signed event grants a plan", async (t) => {
  const env = makeEnv(billingVars);
  const user = await register(env, "buyer@example.test");
  let subscription;
  let sent;
  const session = { status: "complete", subscription: "sub_1" };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).endsWith("/checkout/sessions")) {
      sent = new URLSearchParams(options.body);
      return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/1" });
    }
    if (String(url).includes("/checkout/sessions/")) return Response.json(session);
    return Response.json(subscription);
  });
  const checkout = await call(env, "POST", "/api/billing/checkout", { cookie: user.cookie, body: { plan_id: "pro", amount: 1 } });
  assert.equal(checkout.status, 200);
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "5000");
  assert.equal(sent.get("subscription_data[metadata][user_id]"), user.id);
  // Returning from the payment page grants nothing.
  assert.equal((await consumeMessage(env.DB, user.id, noon)).limit, 27);

  // Paid but not confirmed yet: no second payment page.
  assert.equal((await call(env, "POST", "/api/billing/checkout", { cookie: user.cookie, body: { plan_id: "pro" } })).status, 400);

  const payload = JSON.stringify({ type: "customer.subscription.created", data: { object: { id: "sub_1" } } });
  const sign = (secret, t0 = Math.floor(Date.now() / 1000)) => `t=${t0},v1=${createHmac("sha256", secret).update(`${t0}.${payload}`).digest("hex")}`;
  const hook = (signature) => call(env, "POST", "/api/billing/webhook", { raw: payload, headers: { "stripe-signature": signature } });
  subscription = { id: "sub_1", customer: "cus_1", status: "active", metadata: { user_id: user.id },
    items: { data: [{ price: { currency: "eur", unit_amount: 5000, recurring: { interval: "month" } } }] } };
  assert.equal((await hook(sign("whsec_wrong"))).status, 400);
  assert.equal((await hook(sign(SECRET, 1000))).status, 400);
  assert.equal((await consumeMessage(env.DB, user.id, noon)).limit, 27);
  assert.equal((await hook(sign(SECRET))).status, 200);
  assert.equal((await hook(sign(SECRET))).status, 200);
  assert.equal((await consumeMessage(env.DB, user.id, noon)).limit, 567);
  // A second purchase is refused while a subscription is open.
  assert.equal((await call(env, "POST", "/api/billing/checkout", { cookie: user.cookie, body: { plan_id: "max" } })).status, 400);
  subscription.status = "canceled";
  await hook(sign(SECRET));
  assert.equal((await consumeMessage(env.DB, user.id, noon)).limit, 27);
  // A wrong amount never grants access.
  subscription.status = "active";
  subscription.items.data[0].price.unit_amount = 1;
  await hook(sign(SECRET));
  assert.equal((await consumeMessage(env.DB, user.id, noon)).limit, 27);
});
