import test from "node:test";
import assert from "node:assert/strict";
import { FEEDBACK_CATEGORIES, moderateFeedback, safeAnnouncementCategory } from "../worker/src/community.js";

test("classifies common feedback categories", () => {
  assert.equal(moderateFeedback("В приложении ошибка, экран зависает").category, "bug");
  assert.equal(moderateFeedback("Предлагаю добавить поиск").category, "suggestion");
  assert.equal(moderateFeedback("Спасибо, очень удобно!").category, "positive");
  assert.equal(moderateFeedback("Мне не нравится новый экран").category, "negative");
});

test("rejects empty or oversized feedback", () => {
  assert.ok(moderateFeedback("коротко").error);
  assert.ok(moderateFeedback("x".repeat(1201)).error);
});

test("removes markup and masks contact details and links", () => {
  const result = moderateFeedback("Ошибка в приложении, напишите me@example.com или +49 151 12345678 https://example.com");
  assert.equal(result.category, "bug");
  assert.ok(!result.message.includes("me@example.com"));
  assert.ok(!result.message.includes("+49 151 12345678"));
  assert.ok(!result.message.includes("https://example.com"));
});

test("masks profanity and never publishes feedback automatically", () => {
  const result = moderateFeedback("Это хуйня, исправьте пожалуйста");
  assert.equal(result.moderation_reason, "profanity_masked");
  assert.ok(result.message.includes("[цензура]"));
  assert.equal(result.status, undefined);
});

test("allows only known feedback and announcement categories", () => {
  assert.deepEqual(FEEDBACK_CATEGORIES, ["positive", "negative", "bug", "suggestion", "question", "other"]);
  assert.equal(safeAnnouncementCategory("event"), "event");
  assert.equal(safeAnnouncementCategory("admin"), "news");
});
