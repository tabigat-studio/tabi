import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/src/index.js";
import { assignPlan, checkEvent, consumeMessage } from "../worker/src/quota.js";
import { createDb } from "./helpers/d1.mjs";

const BASE = "https://api.example.test";
const STAGING = "https://tabi-staging.pages.dev";
const makeEnv = () => ({ DB: createDb(), ALLOWED_ORIGINS: STAGING, OWNER_EMAIL: "owner@example.test", OWNER_SETUP_TOKEN: "test-setup-token" });

async function call(env, method, path, { body, cookie, origin, ip = "203.0.113.1" } = {}) {
  const headers = { "content-type": "application/json", "cf-connecting-ip": ip };
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  const res = await worker.fetch(new Request(BASE + path, { method, headers, body: body && JSON.stringify(body) }), env);
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null };
}
async function register(env, email, extra = {}, ip) {
  const res = await call(env, "POST", "/api/auth/register", { ip, body: { email, display_name: "Test", password: "long-password-1", ...extra } });
  assert.equal(res.status, 201);
  return { id: res.data.user.id, cookie: res.headers.get("set-cookie").split(";")[0] };
}
const owner = (env) => register(env, "owner@example.test", { owner_setup_token: "test-setup-token" }, "203.0.113.9");

test("configured staging frontend passes CORS and gets a cross-site cookie", async () => {
  const env = makeEnv();
  const preflight = await call(env, "OPTIONS", "/api/auth/register", { origin: STAGING });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), STAGING);
  const res = await call(env, "POST", "/api/auth/register", { origin: STAGING, body: { email: "a@example.test", display_name: "A", password: "long-password-1" } });
  assert.equal(res.status, 201);
  assert.match(res.headers.get("set-cookie"), /SameSite=None; Secure/);
});

test("unknown origins are still rejected, and production does not trust staging", async () => {
  assert.equal((await call(makeEnv(), "GET", "/api/plans", { origin: "https://evil.example" })).status, 403);
  assert.equal((await call({ DB: createDb() }, "GET", "/api/plans", { origin: STAGING })).status, 403);
});

test("Free plan gets exactly 27 messages a day, including regenerate", async () => {
  const env = makeEnv();
  const user = await register(env, "free@example.test");
  env.RATE_LIMIT_PER_MINUTE = "100";
  const first = await call(env, "POST", "/api/chat", { cookie: user.cookie, body: { message: "2+2" } });
  assert.equal(first.status, 200);
  const conversation_id = first.data.conversation_id;
  for (let i = 1; i < 27; i++) {
    assert.equal((await call(env, "POST", "/api/chat", { cookie: user.cookie, body: { regenerate: true, conversation_id } })).status, 200);
  }
  assert.equal((await call(env, "POST", "/api/chat", { cookie: user.cookie, body: { message: "3+3" } })).status, 429);
  // A rejected message creates no empty conversation.
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM conversations").get().n, 1);
});

test("parallel requests cannot exceed the quota", async () => {
  const env = makeEnv();
  const user = await register(env, "race@example.test");
  const now = new Date("2027-01-12T12:00:00Z");
  const results = await Promise.all(Array.from({ length: 40 }, () => consumeMessage(env.DB, user.id, now)));
  assert.equal(results.filter((r) => r.allowed).length, 27);
});

test("Super Saturday limit is a separate total in the event time zone", async () => {
  const env = makeEnv();
  const user = await register(env, "ss@example.test");
  env.DB.sqlite.exec("INSERT INTO super_saturday_events (event_date, month, country, timezone) VALUES ('2027-01-16','2027-01','DE','Europe/Berlin')");
  // 23:30 UTC on Friday is already Saturday in Berlin.
  const event = await consumeMessage(env.DB, user.id, new Date("2027-01-15T23:30:00Z"));
  assert.deepEqual([event.superSaturday, event.limit], [true, 163]);
  const after = await consumeMessage(env.DB, user.id, new Date("2027-01-16T23:30:00Z"));
  assert.deepEqual([after.superSaturday, after.limit], [false, 27]);
});

test("only plans with an approved daily limit can be assigned", async () => {
  const env = makeEnv();
  const user = await register(env, "plan@example.test");
  for (const planId of ["basic", "plus", "business", "__proto__"]) {
    assert.ok((await assignPlan(env.DB, { userId: user.id, planId, assignedBy: null })).error);
  }
  const now = new Date("2027-01-12T12:00:00Z");
  await assignPlan(env.DB, { userId: user.id, planId: "pro", endsAt: "2027-02-12T00:00:00Z", assignedBy: null, now });
  assert.equal((await consumeMessage(env.DB, user.id, new Date("2027-01-13T12:00:00Z"))).limit, 567);
  assert.equal((await consumeMessage(env.DB, user.id, new Date("2027-03-01T12:00:00Z"))).limit, 27);
});

test("plan and event management is owner only", async () => {
  const env = makeEnv();
  const boss = await owner(env);
  const user = await register(env, "u@example.test");
  const path = `/api/admin/users/${user.id}/subscription`;
  assert.equal((await call(env, "POST", path, { cookie: user.cookie, body: { plan_id: "max" } })).status, 403);
  assert.equal((await call(env, "POST", path, { cookie: boss.cookie, body: { plan_id: "max" } })).status, 201);
  const event = { date: "2027-01-16", country: "DE", timezone: "Europe/Berlin" };
  assert.equal((await call(env, "POST", "/api/admin/super-saturday", { cookie: user.cookie, body: event })).status, 403);
  assert.equal((await call(env, "POST", "/api/admin/super-saturday", { cookie: boss.cookie, body: event })).status, 201);
  assert.equal((await call(env, "POST", "/api/admin/super-saturday", { cookie: boss.cookie, body: event })).status, 409);
});

test("a second or fourth Saturday needs a named holiday", () => {
  const base = { date: "2027-01-23", country: "DE", timezone: "Europe/Berlin" };
  assert.ok(checkEvent(base).error);
  assert.ok(checkEvent({ ...base, holiday_note: "Holiday" }).event);
  assert.ok(checkEvent({ ...base, date: "2027-01-30", holiday_note: "Holiday" }).error);
  assert.ok(checkEvent({ ...base, date: "2027-01-16", timezone: "Mars/Base" }).error);
});

test("repeated wrong passwords are throttled", async () => {
  const env = makeEnv();
  await register(env, "brute@example.test");
  const body = { email: "brute@example.test", password: "wrong-password" };
  for (let i = 0; i < 10; i++) assert.equal((await call(env, "POST", "/api/auth/login", { body })).status, 401);
  assert.equal((await call(env, "POST", "/api/auth/login", { body })).status, 429);
});

test("users can delete only their own memories and cannot read others' chats", async () => {
  const env = makeEnv();
  const a = await register(env, "a@example.test");
  const b = await register(env, "b@example.test");
  const memory = await call(env, "POST", "/api/memories", { cookie: a.cookie, body: { body: "secret" } });
  const chat = await call(env, "POST", "/api/chat", { cookie: a.cookie, body: { message: "2+2" } });
  assert.equal((await call(env, "DELETE", `/api/memories/${memory.data.id}`, { cookie: b.cookie })).status, 404);
  assert.equal((await call(env, "GET", `/api/conversations/${chat.data.conversation_id}/messages`, { cookie: b.cookie })).status, 404);
  assert.equal((await call(env, "DELETE", `/api/memories/${memory.data.id}`, { cookie: a.cookie })).status, 200);
});

test("approved weekly limits never undercut the approved daily limits", async () => {
  const { PLAN_CATALOG } = await import("../worker/src/plans.js");
  for (const plan of Object.values(PLAN_CATALOG)) {
    if (plan.weeklyMessages) assert.ok(plan.dailyMessages * 7 <= plan.weeklyMessages, plan.id);
  }
});

test("the per-minute limit forgets messages older than a minute", async () => {
  const env = makeEnv();
  env.RATE_LIMIT_PER_MINUTE = "2";
  const user = await register(env, "minute@example.test");
  const send = () => call(env, "POST", "/api/chat", { cookie: user.cookie, body: { message: "2+2" } });
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 429);
  env.DB.sqlite.exec("UPDATE messages SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 minutes')");
  assert.equal((await send()).status, 200);
});
