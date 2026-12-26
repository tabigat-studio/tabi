// Tabi (Tabigat Studio) — Worker: аккаунты, личные чаты, память D1, модерация.
// Основной путь — бесплатный Cloudflare Workers AI через привязку env.AI, без ключа.
// OpenAI-совместимый API оставлен запасным и требует секрет MODEL_API_KEY.

const enc = new TextEncoder();
const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders },
  });
}
const err = (status, message) => json({ ok: false, error: message }, status);

function b64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// Пароли: PBKDF2-SHA256, 100000 итераций, случайная соль на пользователя.
// 100000 — максимум, который разрешает WebCrypto в Cloudflare Workers:
// большее число бросает исключение и ломает регистрацию и вход (1101).
const PBKDF2_ITERATIONS = 100000;
async function hashPassword(password, saltB64) {
  const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  return { hash: b64(bits), salt: b64(salt) };
}
function timingSafeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
function randomToken() {
  return b64(crypto.getRandomValues(new Uint8Array(32))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function sessionCookie(request, token, maxAgeSeconds) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `tabigat_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}
function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}
const validEmail = (e) => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

async function currentUser(request, env) {
  const token = readCookie(request, "tabigat_session");
  if (!token || !env.DB) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, u.role, u.status, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
  ).bind(await sha256Hex(token)).first();
  if (!row || row.expires_at < nowIso()) return null;
  return row;
}
async function startSession(request, env, userId) {
  const token = randomToken();
  const days = Math.min(90, Math.max(1, parseInt(env.SESSION_DAYS || "30", 10) || 30));
  const expires = new Date(Date.now() + days * 86400000).toISOString();
  await env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .bind(uid(), userId, await sha256Hex(token), expires).run();
  return sessionCookie(request, token, days * 86400);
}
const publicUser = (u) => ({ id: u.id, email: u.email, display_name: u.display_name, role: u.role, status: u.status });
async function audit(env, actorId, action, target) {
  try {
    await env.DB.prepare("INSERT INTO audit_events (id, actor_user_id, action, target) VALUES (?, ?, ?, ?)")
      .bind(uid(), actorId || null, action, target || null).run();
  } catch { /* аудит не должен ломать основной запрос */ }
}

const DEFAULT_WORKERS_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";

function systemPrompt(memories) {
  return "Ты — Tabi, помощник Tabigat Studio. Отвечай по-русски, честно, тепло и по делу. " +
    "Не выдумывай факты: если чего-то не знаешь, прямо скажи об этом. " +
    "Не утверждай, что ты Claude, ChatGPT или человек. Ты работаешь на открытой модели Cloudflare Workers AI. " +
    "Ты умеешь генерировать картинки через кнопку «Картинка» или команду /image и монтировать видео из сгенерированных сцен с движением камеры, переходами, подписями и музыкой через кнопку «Видео» или команду /video и сочинять музыку с мелодией, аккордами, басом и ритмом через кнопку «Музыка» или команду /music. Честно объясняй, что бесплатной ИИ-модели видео и музыки в Cloudflare нет: музыку синтезирует браузер, а видео монтируется из кадров, это не нейросетевое видео. " +
    "Честно уточняй, что видео собирается из кадров с движением камеры, а не полноценной видеомоделью, пока она не подключена. " +
    "Ты сильный помощник в программировании: помогай с HTML, CSS, JavaScript, Cloudflare Workers, D1, GitHub, отладкой, архитектурой и безопасностью. " +
    "Сначала надёжность, потом масштабирование. Открыто указывай на ошибки и риски, не соглашайся автоматически. " +
    "Код давай в блоках Markdown с указанием языка, готовый к копированию, с коротким объяснением, что он делает и как проверить. " +
    "Не проси пароли, ключи и коды в чат и не вставляй секреты в код." +
    (memories.length ? "\nПамять о пользователе:\n" + memories.map((m) => "- " + m.body).join("\n") : "");
}
function chatMessages(history, memories) {
  return [
    { role: "system", content: systemPrompt(memories) },
    ...history.map((m) => ({ role: m.role, content: m.body })),
  ];
}
function maxOutputTokens(env) {
  return Math.min(1024, Math.max(64, parseInt(env.MAX_OUTPUT_TOKENS || "512", 10) || 512));
}
class ModelError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function isWorkersAiQuotaError(error) {
  const text = String(error?.message || error || "").toLowerCase();
  return text.includes("3036") || text.includes("daily free allocation") ||
    text.includes("used up your daily") || text.includes("account limited");
}
async function workersAiReply(env, history, memories) {
  const model = env.WORKERS_AI_MODEL || DEFAULT_WORKERS_AI_MODEL;
  const result = await env.AI.run(model, {
    messages: chatMessages(history, memories),
    max_tokens: maxOutputTokens(env),
    temperature: 0.7,
  });
  // У разных моделей Workers AI форма ответа отличается: response или choices.
  const text = result?.response || result?.choices?.[0]?.message?.content || result?.result?.response;
  if (!text) throw new Error("workers_ai_empty");
  return { mode: "workers-ai", model, text: String(text).trim() };
}
async function openAiCompatibleReply(env, history, memories) {
  const res = await fetch(env.MODEL_API_URL || "https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.MODEL_API_KEY}` },
    body: JSON.stringify({
      model: env.MODEL_NAME,
      messages: chatMessages(history, memories),
      max_tokens: maxOutputTokens(env),
    }),
  });
  if (!res.ok) throw new Error("model_http_" + res.status);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error("model_empty");
  return { mode: "openai-compatible", model: env.MODEL_NAME, text };
}
async function modelReply(env, history, memories) {
  const hasFallback = Boolean(env.MODEL_API_KEY && env.MODEL_NAME);
  if (env.AI) {
    try {
      return await workersAiReply(env, history, memories);
    } catch (error) {
      if (hasFallback) return openAiCompatibleReply(env, history, memories);
      if (isWorkersAiQuotaError(error)) {
        throw new ModelError(429,
          "Бесплатный дневной лимит Tabi на сегодня закончился. " +
          "Твоё сообщение сохранено. Лимит Cloudflare обновится в 00:00 UTC, попробуй после этого.");
      }
      throw new ModelError(502, "Бесплатная модель Cloudflare сейчас недоступна. Твоё сообщение сохранено, попробуй чуть позже.");
    }
  }
  if (hasFallback) return openAiCompatibleReply(env, history, memories);
  return {
    mode: "demo",
    text: "Я пока в честном демо-режиме: привязка бесплатного Cloudflare Workers AI ещё не доступна этому Worker, " +
      "поэтому настоящий ответ сгенерировать не могу. Твоё сообщение сохранено в твоём личном чате.",
  };
}


const DEFAULT_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
async function englishImagePrompt(env, prompt) {
  // FLUX лучше понимает английский: короткий перевод бесплатной текстовой моделью.
  try {
    const result = await env.AI.run(env.WORKERS_AI_MODEL || DEFAULT_WORKERS_AI_MODEL, {
      messages: [
        { role: "system", content: "Translate the image description to English and make it a detailed image generation prompt. Reply with the prompt only, no explanations." },
        { role: "user", content: prompt },
      ],
      max_tokens: 160,
    });
    const text = result?.response || result?.choices?.[0]?.message?.content;
    return text ? String(text).trim().slice(0, 1800) : prompt;
  } catch {
    return prompt;
  }
}
async function generateImage(env, prompt) {
  if (!env.AI) throw new ModelError(503, "Workers AI ещё не подключён к этому Worker, картинку сгенерировать не могу.");
  const model = env.WORKERS_AI_IMAGE_MODEL || DEFAULT_IMAGE_MODEL;
  try {
    const result = await env.AI.run(model, {
      prompt: await englishImagePrompt(env, prompt),
      steps: 4,
    });
    if (!result?.image) throw new Error("image_empty");
    return { model, image: `data:image/jpeg;charset=utf-8;base64,${result.image}` };
  } catch (error) {
    if (error instanceof ModelError) throw error;
    if (isWorkersAiQuotaError(error)) {
      throw new ModelError(429, "Бесплатный дневной лимит Tabi на сегодня закончился. Лимит Cloudflare обновится в 00:00 UTC, попробуй после этого.");
    }
    throw new ModelError(502, "Генерация картинки сейчас недоступна, попробуй чуть позже.");
  }
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      console.error('tabi_error', String(error?.stack || error));
      return err(500, 'Внутренняя ошибка Tabi, попробуй ещё раз');
    }
  },
};

async function handle(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith("/api/")) {
      if (!env.ASSETS) return err(404, "Не найдено");
      const assetResponse = await env.ASSETS.fetch(request);
      const types = {
        "/": "text/html; charset=utf-8",
        "/index.html": "text/html; charset=utf-8",
        "/app.js": "text/javascript; charset=utf-8",
        "/sw.js": "text/javascript; charset=utf-8",
        "/style.css": "text/css; charset=utf-8",
        "/manifest.webmanifest": "application/manifest+json; charset=utf-8",
        "/tabi-logo.webp": "image/webp",
      };
      const type = types[path];
      if (!type) return assetResponse;
      const headers = new Headers(assetResponse.headers);
      headers.set("content-type", type);
      if (path === "/" || path.endsWith(".html") || path.endsWith(".js") || path.endsWith(".css")) {
        headers.set("cache-control", "no-cache");
      }
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    }
    if (path === "/api/health") {
      return json({
        ok: true, service: "tabi",
        mode: env.AI ? "workers-ai" : env.MODEL_API_KEY && env.MODEL_NAME ? "openai-compatible" : "demo",
        model: env.AI ? (env.WORKERS_AI_MODEL || DEFAULT_WORKERS_AI_MODEL) : env.MODEL_NAME || null,
        image_model: env.AI ? (env.WORKERS_AI_IMAGE_MODEL || DEFAULT_IMAGE_MODEL) : null,
        video: env.VIDEO_MODEL ? "model" : "browser-montage",
        music: "browser-composer",
        db: Boolean(env.DB),
      });
    }
    if (!env.DB) return err(503, "База D1 ещё не подключена");
    const body = request.method === "POST" || request.method === "PATCH"
      ? await request.json().catch(() => ({})) : {};

    // --- Регистрация и вход ---
    if (path === "/api/auth/register" && request.method === "POST") {
      const email = String(body.email || "").trim().toLowerCase();
      const name = String(body.display_name || "").trim().slice(0, 60);
      const password = String(body.password || "");
      if (!validEmail(email)) return err(400, "Некорректная почта");
      if (!name) return err(400, "Укажи имя");
      if (password.length < 10) return err(400, "Пароль минимум 10 символов");
      const exists = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
      if (exists) return err(409, "Аккаунт с этой почтой уже есть");
      const { hash, salt } = await hashPassword(password);
      const role = env.OWNER_EMAIL && email === String(env.OWNER_EMAIL).toLowerCase() ? "owner" : "user";
      const id = uid();
      await env.DB.prepare(
        "INSERT INTO users (id, email, display_name, password_hash, password_salt, role) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(id, email, name, hash, salt, role).run();
      await audit(env, id, "register", email);
      const cookie = await startSession(request, env, id);
      return json({ ok: true, user: { id, email, display_name: name, role, status: "active" } }, 201, { "set-cookie": cookie });
    }
    if (path === "/api/auth/login" && request.method === "POST") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
      // Одинаковый ответ и похожая работа при неверной почте и пароле.
      const { hash } = await hashPassword(password, user?.password_salt);
      if (!user || !timingSafeEqual(hash, user.password_hash)) return err(401, "Неверная почта или пароль");
      if (user.status === "banned") return err(403, "Аккаунт заблокирован модерацией");
      await env.DB.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").bind(nowIso(), user.id).run();
      const cookie = await startSession(request, env, user.id);
      return json({ ok: true, user: publicUser(user) }, 200, { "set-cookie": cookie });
    }
    if (path === "/api/auth/logout" && request.method === "POST") {
      const token = readCookie(request, "tabigat_session");
      if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(request, "", 0) });
    }

    const user = await currentUser(request, env);
    if (!user) return err(401, "Нужен вход в аккаунт");
    if (user.status === "banned") return err(403, "Аккаунт заблокирован модерацией");
    if (path === "/api/me") return json({ ok: true, user: publicUser(user) });

    // --- Личные чаты ---
    if (path === "/api/conversations" && request.method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id, title, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50"
      ).bind(user.id).all();
      return json({ ok: true, conversations: rows.results });
    }
    if (path === "/api/conversations" && request.method === "POST") {
      const id = uid();
      await env.DB.prepare("INSERT INTO conversations (id, user_id, title) VALUES (?, ?, ?)")
        .bind(id, user.id, String(body.title || "Новый чат").slice(0, 80)).run();
      return json({ ok: true, id }, 201);
    }
    const convMatch = path.match(/^\/api\/conversations\/([\w-]+)\/messages$/);
    if (convMatch && request.method === "GET") {
      const conv = await env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND user_id = ?")
        .bind(convMatch[1], user.id).first();
      if (!conv) return err(404, "Чат не найден");
      const rows = await env.DB.prepare(
        "SELECT role, body, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at LIMIT 200"
      ).bind(conv.id).all();
      return json({ ok: true, messages: rows.results });
    }
    if (path === "/api/chat" && request.method === "POST") {
      const text = String(body.message || "").trim();
      const maxChars = parseInt(env.MAX_MESSAGE_CHARS || "4000", 10) || 4000;
      if (!text) return err(400, "Пустое сообщение");
      if (text.length > maxChars) return err(400, `Сообщение длиннее ${maxChars} символов`);
      // Владельцу лимита сообщений нет. Обычным пользователям лимит нужен,
      // чтобы общий бесплатный пул Cloudflare не закончился от одного аккаунта.
      // Общий дневной пул Cloudflare при этом действует на всех, включая владельца.
      if (user.role !== "owner") {
        const limit = parseInt(env.RATE_LIMIT_PER_MINUTE || "20", 10) || 20;
        const recent = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND role = 'user' AND created_at > datetime('now', '-1 minute')"
        ).bind(user.id).first();
        if ((recent?.n || 0) >= limit) return err(429, "Слишком много сообщений, подожди минуту");
        const dailyLimit = parseInt(env.DAILY_MESSAGE_LIMIT_PER_USER || "50", 10) || 50;
        const today = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND role = 'user' AND date(created_at) = date('now')"
        ).bind(user.id).first();
        if ((today?.n || 0) >= dailyLimit) {
          return err(429, `Дневной лимит сообщений исчерпан: ${dailyLimit} в сутки. Он нужен, чтобы бесплатного лимита Cloudflare хватило всем. Попробуй завтра после 00:00 UTC.`);
        }
      }

      let convId = String(body.conversation_id || "");
      if (convId) {
        const conv = await env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND user_id = ?")
          .bind(convId, user.id).first();
        if (!conv) return err(404, "Чат не найден");
      } else {
        convId = uid();
        await env.DB.prepare("INSERT INTO conversations (id, user_id, title) VALUES (?, ?, ?)")
          .bind(convId, user.id, text.slice(0, 60)).run();
      }
      await env.DB.prepare("INSERT INTO messages (id, conversation_id, user_id, role, body) VALUES (?, ?, ?, 'user', ?)")
        .bind(uid(), convId, user.id, text).run();
      const history = (await env.DB.prepare(
        "SELECT role, body FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 20"
      ).bind(convId).all()).results.reverse();
      const memories = (await env.DB.prepare(
        "SELECT body FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT 20"
      ).bind(user.id).all()).results;
      let reply;
      try {
        reply = await modelReply(env, history, memories);
      } catch (error) {
        if (error instanceof ModelError) return err(error.status, error.message);
        return err(502, "Модель сейчас недоступна, сообщение сохранено");
      }
      await env.DB.prepare("INSERT INTO messages (id, conversation_id, user_id, role, body) VALUES (?, ?, ?, 'assistant', ?)")
        .bind(uid(), convId, user.id, reply.text).run();
      await env.DB.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").bind(nowIso(), convId).run();
      return json({ ok: true, conversation_id: convId, mode: reply.mode, reply: reply.text });
    }

    // --- Картинки через бесплатный Workers AI ---
    if (path === "/api/image" && request.method === "POST") {
      const prompt = String(body.prompt || "").trim();
      if (!prompt) return err(400, "Опиши картинку");
      if (prompt.length > 2000) return err(400, "Описание картинки длиннее 2000 символов");
      if (user.role !== "owner") {
        const dailyImages = parseInt(env.DAILY_IMAGE_LIMIT_PER_USER || "10", 10) || 10;
        const today = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM audit_events WHERE actor_user_id = ? AND action = 'generate_image' AND date(created_at) = date('now')"
        ).bind(user.id).first();
        if ((today?.n || 0) >= dailyImages) {
          return err(429, `Дневной лимит картинок исчерпан: ${dailyImages} в сутки. Попробуй завтра после 00:00 UTC.`);
        }
      }
      try {
        const generated = await generateImage(env, prompt);
        await audit(env, user.id, "generate_image", prompt.slice(0, 120));
        return json({ ok: true, model: generated.model, image: generated.image, prompt });
      } catch (error) {
        if (error instanceof ModelError) return err(error.status, error.message);
        return err(502, "Генерация картинки сейчас недоступна, попробуй чуть позже.");
      }
    }

    // --- Личная память ---
    if (path === "/api/memories" && request.method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id, body, created_at FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
      ).bind(user.id).all();
      return json({ ok: true, memories: rows.results });
    }
    if (path === "/api/memories" && request.method === "POST") {
      const text = String(body.body || "").trim().slice(0, 500);
      if (!text) return err(400, "Пустая запись памяти");
      const id = uid();
      await env.DB.prepare("INSERT INTO memories (id, user_id, body) VALUES (?, ?, ?)").bind(id, user.id, text).run();
      return json({ ok: true, id }, 201);
    }

    // --- Модерация: только владелец ---
    if (path.startsWith("/api/admin/")) {
      if (user.role !== "owner") return err(403, "Только для владельца");
      if (path === "/api/admin/users" && request.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id, email, display_name, role, status, created_at, last_login_at FROM users ORDER BY created_at LIMIT 200"
        ).all();
        return json({ ok: true, users: rows.results });
      }
      const adminMatch = path.match(/^\/api\/admin\/users\/([\w-]+)$/);
      if (adminMatch && request.method === "PATCH") {
        const targetId = adminMatch[1];
        if (targetId === user.id) return err(400, "Нельзя модерировать самого себя");
        const status = body.status === "banned" ? "banned" : body.status === "active" ? "active" : null;
        const role = body.role === "owner" ? "owner" : body.role === "user" ? "user" : null;
        if (!status && !role) return err(400, "Укажи status или role");
        if (status) await env.DB.prepare("UPDATE users SET status = ? WHERE id = ?").bind(status, targetId).run();
        if (role) await env.DB.prepare("UPDATE users SET role = ? WHERE id = ?").bind(role, targetId).run();
        if (status === "banned") await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId).run();
        await audit(env, user.id, "moderate_user", targetId);
        return json({ ok: true });
      }
    }
    return err(404, "Не найдено");
}
