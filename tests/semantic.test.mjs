import test from "node:test";
import assert from "node:assert/strict";
import { findBestKnowledgeCard, rankKnowledgeCards } from "../worker/src/semantic.js";

const cards = [
  { id: "ai", title: "Искусственный интеллект", keywords: "нейросеть, AI, KI", content: "Нейронные сети анализируют примеры и находят закономерности." },
  { id: "image", title: "Генерация изображений", keywords: "фото, картинка, picture", content: "Создание изображений по текстовому описанию." },
  { id: "security", title: "Безопасность аккаунта", keywords: "защита, privacy, Sicherheit", content: "Используй уникальный пароль и двухфакторную защиту." },
  { id: "music", title: "Музыкальный генератор", keywords: "песня, melody, Musik", content: "Создание мелодий и композиций." }
];

test("finds cross-language concept synonyms", () => {
  assert.equal(findBestKnowledgeCard("What is KI?", cards)?.card.id, "ai");
  assert.equal(findBestKnowledgeCard("Wie funktioniert ein neuronales Netzwerk?", cards)?.card.id, "ai");
  assert.equal(findBestKnowledgeCard("как сделать картинку по описанию", cards)?.card.id, "image");
});

test("handles Russian inflection and English variants", () => {
  assert.equal(findBestKnowledgeCard("Расскажи о нейросетях", cards)?.card.id, "ai");
  assert.equal(findBestKnowledgeCard("How do I create pictures?", cards)?.card.id, "image");
});

test("ranks title and keyword matches above incidental content overlap", () => {
  const ranked = rankKnowledgeCards("генерация изображений", cards);
  assert.equal(ranked[0].card.id, "image");
});

test("does not return an unrelated card for an unknown query", () => {
  assert.equal(findBestKnowledgeCard("погода на Марсе завтра", cards), null);
});

test("returns ranking evidence for explainable retrieval", () => {
  const result = findBestKnowledgeCard("защита приватности аккаунта", cards);
  assert.equal(result.card.id, "security");
  assert.ok(result.coverage >= 0.5);
  assert.ok(result.matchedTerms.length > 0);
});

test("tolerates a small typo in a long keyword", () => {
  assert.equal(findBestKnowledgeCard("sicherhet", cards)?.card.id, "security");
});

test("does not guess when two cards are equally relevant", () => {
  const ambiguous = [
    { id: "a", title: "Музыка", keywords: "music", content: "Мелодия и композиция." },
    { id: "b", title: "Музыка", keywords: "music", content: "Мелодия и композиция." }
  ];
  assert.equal(findBestKnowledgeCard("music", ambiguous), null);
});
