export const FEEDBACK_CATEGORIES = ["positive", "negative", "bug", "suggestion", "question", "other"];
const FEEDBACK_PROFANITY = [
  /\b(?:fuck|shit|bitch|asshole|motherfucker|cunt)\w*\b/giu,
  /(?:хуй\w*|ху[её]\w*|пизд\w*|еба?\w*|бля\w*|сука\w*|муда[кч]\w*|долбо[её]б\w*)/giu,
];
export function moderateFeedback(raw) {
  let message = String(raw || "").replace(/<[^>]*>/g, " ").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ").replace(/\s+/g, " ").trim();
  if (message.length < 8) return { error: "Отзыв слишком короткий: напиши хотя бы 8 символов." };
  if (message.length > 1200) return { error: "Максимальная длина отзыва — 1200 символов." };
  message = message.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "[контакт скрыт]");
  message = message.replace(/(?:\+?\d[\d ()-]{7,}\d)/g, "[номер скрыт]");
  message = message.replace(/https?:\/\/\S+/giu, "[ссылка скрыта]");
  let censored = false;
  for (const pattern of FEEDBACK_PROFANITY) {
    message = message.replace(pattern, () => { censored = true; return "[цензура]"; });
  }
  const t = message.toLowerCase().replace(/ё/g, "е");
  let category = "other";
  if (/(баг|ошибк|вылет|crash|не работает|зависает|сломал)/i.test(t)) category = "bug";
  else if (/(предлагаю|добавьте|добавить|хотелось бы|улучшить|сделайте)/i.test(t)) category = "suggestion";
  else if (/(спасибо|нравится|отлично|классно|удобно|супер)/i.test(t)) category = "positive";
  else if (/(плохо|разочарован|не нравится|ужасно|недоволен)/i.test(t)) category = "negative";
  else if (/(почему|как |можно ли|вопрос|подскажите)/i.test(t)) category = "question";
  return { message, category, moderation_reason: censored ? "profanity_masked" : "awaiting_owner_review" };
}
export const safeAnnouncementCategory = (value) => ["news", "event", "maintenance", "update"].includes(value) ? value : "news";

