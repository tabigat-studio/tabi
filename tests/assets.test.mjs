import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const manifest = JSON.parse(await readFile(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));

test("Tabi HTML references the new app identity assets", () => {
  assert.match(html, /tabi-app-icon\.svg/);
  assert.match(html, /tabi-wordmark\.svg/);
  assert.doesNotMatch(html, /tabi-logo\.webp/);
});

test("PWA manifest uses an existing app icon", () => {
  assert.equal(manifest.short_name, "Tabi");
  assert.ok(manifest.icons.some((icon) => icon.src === "tabi-app-icon.svg"));
  assert.ok(existsSync(new URL("../public/tabi-app-icon.svg", import.meta.url)));
});

test("Tabi wordmark exists for social previews", () => {
  assert.ok(existsSync(new URL("../public/tabi-wordmark.svg", import.meta.url)));
});
