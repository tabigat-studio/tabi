import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

test("service worker never intercepts or caches API requests", async () => {
  const handlers = {};
  const context = { URL, self: { addEventListener: (name, fn) => { handlers[name] = fn; } },
    fetch: () => Promise.resolve({ clone: () => ({}) }), caches: { open: async () => ({ put() {} }), match: async () => null } };
  vm.runInNewContext(await readFile(new URL("../public/sw.js", import.meta.url), "utf8"), context);
  const intercepted = (url) => {
    let used = false;
    handlers.fetch({ request: { method: "GET", url }, respondWith: () => { used = true; } });
    return used;
  };
  assert.equal(intercepted("https://tabi.example.test/api/memories"), false);
  assert.equal(intercepted("https://tabi.example.test/app.js"), true);
});
