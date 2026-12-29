import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/src/index.js";
import { createDb } from "./helpers/d1.mjs";

test("a frontend on another domain stays signed in with a bearer token", async () => {
  const origin = "https://pages.example.test";
  const env = { DB: createDb(), ALLOWED_ORIGINS: origin };
  const call = (method, path, headers, body) => worker.fetch(new Request("https://api.example.test" + path,
    { method, headers: { "content-type": "application/json", ...headers }, body: body && JSON.stringify(body) }), env);
  const account = { email: "a@example.test", display_name: "A", password: "long-password-1" };

  const { session_token } = await (await call("POST", "/api/auth/register", { origin }, account)).json();
  const auth = { origin, authorization: `Bearer ${session_token}` };
  assert.equal((await call("GET", "/api/me", auth)).status, 200);
  const sameSite = await (await call("POST", "/api/auth/login", { origin: "https://api.example.test" }, account)).json();
  assert.equal(sameSite.session_token, undefined);
  await call("POST", "/api/auth/logout", auth, {});
  assert.equal((await call("GET", "/api/me", auth)).status, 401);
});
