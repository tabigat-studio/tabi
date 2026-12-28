import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const worker = await readFile(new URL("../worker/src/index.js", import.meta.url), "utf8");

test("owner registration requires a configured bootstrap secret and matching token", () => {
  assert.match(worker, /isOwnerAddress\s*=\s*env\.OWNER_EMAIL/);
  assert.match(worker, /env\.OWNER_SETUP_TOKEN/);
  assert.match(worker, /timingSafeEqual\(bootstrapToken, env\.OWNER_SETUP_TOKEN\)/);
  assert.match(worker, /if \(isOwnerAddress && !ownerBootstrapAllowed\)/);
  assert.match(worker, /const role = ownerBootstrapAllowed \? "owner" : "user"/);
});

test("owner role is no longer granted by email match alone", () => {
  assert.doesNotMatch(
    worker,
    /const role = env\.OWNER_EMAIL && email === String\(env\.OWNER_EMAIL\)\.toLowerCase\(\) \? "owner" : "user"/
  );
});
