// Tabi (Tabigat Studio) — Worker: аккаунты, личные чаты, память D1, модерация.
// Собственный мозг Tabi 1.5 в этом коде: без внешних ИИ-моделей для текста.
// По решению Даниэля временно подключён внешний генератор фото FLUX
// (Cloudflare Workers AI) как плагин; потом будет наш собственный.
// Наш процедурный генератор картинок в браузере сохранён как запасной.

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
const PAGES_ORIGIN = "https://tabigat-studio.github.io";
function corsHeaders(request) {
  if (request.headers.get("origin") !== PAGES_ORIGIN) return {};
  return {
    "access-control-allow-origin": PAGES_ORIGIN,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-expose-headers": "x-conversation-id",
    "access-control-max-age": "86400",
    "vary": "Origin",
  };
}
function withCors(request, response) {
  const extra = corsHeaders(request);
  if (!Object.keys(extra).length) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
function sessionCookie(request, token, maxAgeSeconds) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  // С привычного адреса GitHub Pages сессия межсайтовая: только для этого
  // разрешённого origin нужен SameSite=None; Secure. В остальных случаях Lax.
  const crossSite = request.headers.get("origin") === PAGES_ORIGIN;
  const sameSite = crossSite ? "SameSite=None; Secure" : "SameSite=Lax";
  return `tabigat_session=${token}; Path=/; HttpOnly; ${sameSite}; Max-Age=${maxAgeSeconds}${secure && !crossSite ? secure : ""}`;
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

// ===== Собственный мозг Tabi 1.5 =====
// Никаких внешних ИИ-моделей для текста: понимание намерений, база знаний,
// математика, логика и шаблоны программирования живут прямо в этом коде.
// Честная граница: Tabi не выдумывает факты вне своей базы и памяти.
const MODEL_LABEL = "Собственный мозг Tabi 1.5 · внешний только генератор фото";
class ModelError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const norm = (t) => String(t || "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
const has = (t, ...words) => words.some((w) => t.includes(w));

const KNOWLEDGE = [
  { keys: ["tabigat studio", "табигат студио", "студи"], title: "Tabigat Studio",
    text: "**Tabigat Studio** — студия Даниэля. Главный проект — игра **Mystery World / MAPRAVIA**, рядом развиваются **PULSO** и я, **Tabi**.\n\nПринцип студии: сначала надёжность и безопасность, потом масштабирование. Сайт студии: https://tabigat-studio.github.io/" },
  { keys: ["mystery world", "mapravia", "мистери ворлд", "игра про стран", "географическ"], title: "Mystery World",
    text: "**Mystery World / MAPRAVIA** — географическая игра Tabigat Studio: страны, флаги, столицы, карты, факты и музыка. Игра создана 27.11.2026, живая версия: https://tabigat-studio.github.io/mystery-world/\n\nСейчас курс студии — стабилизация: исправлять ошибки и полировать существующее, новые функции добавлять аккуратно по одной." },
  { keys: ["pulso", "пульсо", "социальная сеть", "соцсеть"], title: "PULSO",
    text: "**PULSO** — закрытая социальная сеть Tabigat Studio с регистрацией, ролями и модерацией. Для неё особенно важны безопасность, защита данных и модерация. Подробности закрытого проекта я не раскрываю." },
  { keys: ["кто ты", "что ты", "ты кто", "расскажи о себе", "tabi", "таби"], title: "Tabi",
    text: "Я **Tabi** — собственный ИИ Tabigat Studio. У меня свой мозг версии 1.5 прямо в коде: без чужих моделей для текста. Я конкурент ChatGPT в развитии, пока слабее по общим знаниям, но полностью свой.\n\nЯ умею:\n- отвечать по своей базе знаний и твоей памяти;\n- считать и решать логические задачи;\n- помогать с программированием по собственным шаблонам;\n- делать фото внешним генератором FLUX как временным плагином и рисовать наши процедурные картинки, сочинять музыку и монтировать видео в браузере;\n- говорить совершенно новым собственным голосом-синтезатором в браузере или, по выбору, голосом устройства.\n\nЧего пока не умею, скажу честно, а не выдумаю." },
  { keys: ["малик", "malik"], title: "Малик",
    text: "**Малик** — персональный агент Даниэля и участник команды Tabigat Studio. Я, Tabi, отдельный помощник студии, а не копия Малика." },
  { keys: ["даниэль", "даниел", "владелец", "создатель"], title: "Даниэль",
    text: "**Даниэль** — создатель и главный руководитель Tabigat Studio, живёт в Баварии. Он ведёт Mystery World, PULSO и меня, Tabi." },
  { keys: ["cloudflare", "воркер", "worker", "d1"], title: "Cloudflare",
    text: "**Cloudflare Workers** — серверный код без своего сервера: Worker отвечает на запросы, **D1** — база данных SQLite в Cloudflare, секреты хранятся в Cloudflare Secrets, а не в коде.\n\nЯ сам живу так: Worker `tabi`, база `tabigat-ai-db`, статика из папки `public/`." },
  { keys: ["github", "гитхаб", "репозитор"], title: "GitHub",
    text: "**GitHub** — хранение кода и совместная работа: репозитории, коммиты, ветки и Pull Request. Код Tabi лежит в репозитории `tabigat-studio/tabi`, игра — в `tabigat-studio/mystery-world`." },
  { keys: ["безопасност", "парол", "хэш", "хеш"], title: "Безопасность",
    text: "Главное про пароли: **никогда не хранить открытым текстом**. Хранят только необратимый хэш с солью, например PBKDF2 или bcrypt.\n\n```javascript\n// Проверка пароля: сравниваем хэши, а не сами пароли\nconst ok = timingSafeEqual(await hashPassword(password, user.salt), user.password_hash);\n```\n\nСекреты и ключи — только в защищённом хранилище, не в коде и не в чате." },
];

// Первый большой кормёж Tabi: аккуратные общие знания без выдумок.
KNOWLEDGE.push(
  { keys:["планета земля","земля планета","наша планета"], title:"Земля", text:"**Земля** — третья планета от Солнца и единственная известная планета с жизнью. Около 71% её поверхности покрыто водой, а атмосфера содержит кислород, которым дышат люди и животные." },
  { keys:["солнце","звезда солнце"], title:"Солнце", text:"**Солнце** — звезда в центре Солнечной системы. Его свет идёт до Земли около 8 минут 20 секунд. Внутри Солнца идёт термоядерный синтез: водород превращается в гелий и выделяет энергию." },
  { keys:["луна","спутник земли"], title:"Луна", text:"**Луна** — естественный спутник Земли. Она вызывает морские приливы вместе с Солнцем, а её фазы мы видим потому, что Солнце освещает разные части её поверхности с нашей точки зрения." },
  { keys:["гравитац","притяжение земли"], title:"Гравитация", text:"**Гравитация** — притяжение между массами. На Земле она тянет предметы к центру планеты, поэтому вещи падают вниз. Чем больше масса и чем ближе объекты, тем сильнее притяжение." },
  { keys:["фотосинтез"], title:"Фотосинтез", text:"**Фотосинтез** — процесс, при котором зелёные растения из воды, углекислого газа и света делают сахара для питания и выделяют кислород." },
  { keys:["клетка","клетки организма"], title:"Клетка", text:"**Клетка** — самая маленькая основная единица живого организма. У клеток есть мембрана, цитоплазма и наследственный материал ДНК; у животных и растений строение клеток различается." },
  { keys:["атом","строение атома"], title:"Атом", text:"**Атом** состоит из ядра с протонами и нейтронами и электронов вокруг ядра. Число протонов определяет, какой это химический элемент." },
  { keys:["электричество","электрический ток"], title:"Электричество", text:"**Электрический ток** — направленное движение заряженных частиц, в проводах обычно электронов. Напряжение измеряют в вольтах, ток — в амперах, сопротивление — в омах." },
  { keys:["интернет","как работает интернет"], title:"Интернет", text:"**Интернет** — всемирная сеть сетей. Устройства обмениваются данными пакетами по протоколам, например TCP/IP. Сайты открываются через браузер, который запрашивает страницы у серверов." },
  { keys:["компьютер","как работает компьютер"], title:"Компьютер", text:"**Компьютер** обрабатывает данные по программам: процессор выполняет инструкции, память хранит текущие данные, накопитель хранит файлы, а операционная система управляет всем этим." },
  { keys:["искусственный интеллект","нейросет","машинное обучение"], title:"Искусственный интеллект", text:"**Искусственный интеллект** — программы, которые выполняют задачи, обычно требующие человеческого мышления: понимают текст, распознают изображения, планируют и генерируют ответы. Я, Tabi, устроен иначе: мой мозг 1.5 — собственный код, база знаний, шаблоны и память, без внешней нейросети." },
  { keys:["chatgpt","чатгпт","конкурент chatgpt","конкурента chatgpt"], title:"Tabi и ChatGPT", text:"**ChatGPT** — большой ИИ-ассистент OpenAI. Я, **Tabi**, конкурент в нашем масштабе и в развитии: собственный мозг Tabigat Studio без чужих моделей, свои аккаунты, память, голос, картинки, музыка и видео. Честно: по общим знаниям и сложным рассуждениям ChatGPT пока намного сильнее, а Tabi растёт от кормёжа базой знаний, шаблонами и памятью." },
  { keys:["материк","континент","океаны земли"], title:"Материки и океаны", text:"На Земле обычно выделяют шесть материков: Евразию, Африку, Северную Америку, Южную Америку, Австралию и Антарктиду. Главных океанов пять: Тихий, Атлантический, Индийский, Северный Ледовитый и Южный." },
  { keys:["германи","бавари"], title:"Германия и Бавария", text:"**Германия** — страна в Центральной Европе, столица — Берлин. **Бавария** — самая большая по площади земля Германии, её столица — Мюнхен. Даниэль живёт в Баварии." },
  { keys:["европ"], title:"Европа", text:"**Европа** — часть света в северном полушарии, вместе с Азией образует материк Евразия. В Европе много стран и языков, а Европейский союз объединяет часть европейских государств." },
  { keys:["древний рим","римская империя"], title:"Древний Рим", text:"**Древний Рим** вырос из города Рима в Италии и стал большой империей вокруг Средиземного моря. Римляне оставили право, дороги, акведуки, архитектуру и латинский язык, от которого произошли многие европейские языки." },
  { keys:["космос","вселенная","галактик"], title:"Космос", text:"**Вселенная** — всё существующее пространство, время, материя и энергия. Наша галактика называется Млечный Путь, а Солнечная система находится в одном из её рукавов." },
  { keys:["мозг человека","человеческий мозг"], title:"Мозг человека", text:"**Мозг человека** управляет мышлением, памятью, чувствами и движениями. Он состоит из миллиардов нервных клеток — нейронов, которые обмениваются электрическими и химическими сигналами." },
  { keys:["климат","погода и климат"], title:"Климат", text:"**Погода** — состояние атмосферы сейчас и в ближайшие дни. **Климат** — обычный характер погоды в месте за долгие годы. Поэтому один холодный день не описывает климат." },
  { keys:["русский язык","грамматика русского"], title:"Русский язык", text:"**Русский язык** — восточнославянский язык с кириллицей. В нём шесть падежей, три рода у существительных и богатая система приставок и суффиксов, поэтому порядок слов свободнее, чем во многих языках." },
  { keys:["геометри","треугольник","круг и окружность"], title:"Геометрия", text:"**Геометрия** изучает формы, размеры и расстояния. Сумма углов треугольника на плоскости равна 180 градусам, а площадь круга считается по формуле πr²." },
  { keys:["скорость","формула скорости"], title:"Скорость", text:"**Скорость** показывает, какое расстояние проходит объект за время: скорость = расстояние ÷ время. Например, 100 км за 2 часа — это 50 км/ч." },
  { keys:["таблица менделеева","химические элементы","периодическая таблица"], title:"Таблица Менделеева", text:"**Периодическая таблица** упорядочивает химические элементы по числу протонов и свойствам. Её создал Дмитрий Менделеев, а элементы в одном столбце часто ведут себя похоже." },
  { keys:["смартфон","мобильный телефон"], title:"Смартфон", text:"**Смартфон** — карманный компьютер с телефоном, камерой, экраном и интернетом. Приложения работают через операционную систему, например iOS или Android." },
  { keys:["бюджет","личные финансы","как копить"], title:"Бюджет", text:"Простой бюджет: сначала запиши доходы, потом обязательные расходы, затем цель накоплений и только после этого свободные траты. Это общее объяснение, а не личный финансовый совет." },
  { keys:["футбол","правила футбола"], title:"Футбол", text:"В **футболе** две команды стараются забить мяч в ворота соперника, не играя руками, кроме вратаря в своей штрафной площади. Обычный матч длится два тайма по 45 минут." },
  { keys:["ноты","музыкальная гамма","аккорд"], title:"Музыка", text:"В музыке **гамма** — ряд нот по порядку, а **аккорд** — несколько нот вместе. Мелодия, гармония и ритм вместе создают характер трека; мой генератор музыки собирает их сам." },
  { keys:["кино","как снимают фильм"], title:"Кино", text:"Фильм делают из сценария, съёмки сцен, монтажа, звука и музыки. Монтаж соединяет кадры так, чтобы зритель понимал историю и чувствовал ритм." },
  { keys:["книга","как написать книгу"], title:"Книга", text:"Книгу удобно строить так: идея, герои, план глав, черновик без остановки на мелочах, затем правка структуры, языка и ошибок. Сначала история, потом полировка." },
);

const CODE_TEMPLATES = [
  { keys: ["fetch", "запрос к api", "получить данные", "http запрос"], title: "Запрос к API на JavaScript",
    text: "Вот надёжный шаблон запроса с обработкой ошибок:\n\n```javascript\nasync function getJson(url) {\n  const res = await fetch(url);\n  if (!res.ok) throw new Error(`Ошибка ${res.status}`);\n  return res.json();\n}\n\nconst data = await getJson('/api/health');\nconsole.log(data);\n```\n\nПроверь: адрес правильный, сервер отвечает, а ошибку видно в консоли, а не молча." },
  { keys: ["worker", "воркер", "cloudflare worker"], title: "Cloudflare Worker",
    text: "Минимальный Worker с JSON-ответом и обработкой ошибок:\n\n```javascript\nexport default {\n  async fetch(request, env) {\n    try {\n      const url = new URL(request.url);\n      if (url.pathname === '/api/health') {\n        return Response.json({ ok: true });\n      }\n      return new Response('Не найдено', { status: 404 });\n    } catch (error) {\n      return Response.json({ ok: false, error: 'Внутренняя ошибка' }, { status: 500 });\n    }\n  },\n};\n```\n\nСекреты бери из `env`, никогда не пиши ключи прямо в код." },
  { keys: ["d1", "база данных", "sql", "запрос в базу"], title: "Запрос в D1",
    text: "Запрос в D1 всегда с параметрами `?`, без склейки строк — так нет SQL-инъекций:\n\n```javascript\nconst user = await env.DB.prepare(\n  'SELECT id, email, role FROM users WHERE email = ?'\n).bind(email).first();\n```\n\nДля списков используй `.all()`, для записи — `.run()`." },
  { keys: ["по центру", "центрир", "flex", "grid"], title: "Центрирование в CSS",
    text: "Самый простой способ выровнять блок по центру:\n\n```css\n.center {\n  display: grid;\n  place-items: center;\n  min-height: 100vh;\n}\n```\n\nДля ряда элементов удобен `display: flex; gap: 12px; align-items: center;`." },
  { keys: ["html", "страниц", "сайт"], title: "Страница HTML",
    text: "Каркас страницы с русской кодировкой и мобильной вёрсткой:\n\n```html\n<!doctype html>\n<html lang=\"ru\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>Моя страница</title>\n<link rel=\"stylesheet\" href=\"/style.css\">\n</head>\n<body>\n  <main><h1>Привет!</h1></main>\n  <script src=\"/app.js\"></script>\n</body>\n</html>\n```\n\nВажно: `charset=utf-8` и правильный тип файла на сервере, иначе будет битая кодировка." },
  { keys: ["кнопк", "клик", "событи"], title: "Кнопка в JavaScript",
    text: "Обработчик клика:\n\n```javascript\ndocument.querySelector('#my-button').addEventListener('click', () => {\n  console.log('Нажали!');\n});\n```\n\nПроверь, что у кнопки есть `id=\"my-button\"`, а скрипт подключён после неё или с `defer`." },
  { keys: ["localstorage", "сохранить в браузере", "локальное хранилище"], title: "localStorage",
    text: "Сохранение настроек в браузере:\n\n```javascript\nlocalStorage.setItem('tabi-voice', voiceKey);\nconst saved = localStorage.getItem('tabi-voice');\n```\n\nПароли и секреты в `localStorage` хранить нельзя, только настройки интерфейса." },
  { keys: ["debounce", "задержка ввода", "поиск при вводе"], title: "Debounce",
    text: "Задержка, чтобы не дёргать сервер на каждую букву:\n\n```javascript\nfunction debounce(fn, ms = 300) {\n  let timer;\n  return (...args) => {\n    clearTimeout(timer);\n    timer = setTimeout(() => fn(...args), ms);\n  };\n}\n```" },
];

CODE_TEMPLATES.push(
  { keys:["post запрос","post-запрос","отправить данные","fetch post","post"], title:"POST-запрос", text:"Отправка JSON на сервер:\n\n```javascript\nconst res = await fetch('/api/chat', {\n  method: 'POST',\n  headers: { 'content-type': 'application/json' },\n  body: JSON.stringify({ message: text }),\n});\nif (!res.ok) throw new Error('Ошибка ' + res.status);\nconst data = await res.json();\n```" },
  { keys:["map filter","массив","отфильтровать","преобразовать список"], title:"Массивы: map и filter", text:"```javascript\nconst names = users.filter(u => u.active).map(u => u.name);\n```\n\n`filter` оставляет нужные элементы, `map` превращает каждый элемент в новое значение. Исходный массив не меняется." },
  { keys:["форма","валидация","проверить ввод"], title:"Проверка формы", text:"```javascript\nform.addEventListener('submit', (event) => {\n  event.preventDefault();\n  const email = emailInput.value.trim();\n  if (!email.includes('@')) {\n    error.textContent = 'Проверь почту';\n    return;\n  }\n  // отправляем данные\n});\n```\n\nПроверяй данные и на клиенте для удобства, и на сервере для безопасности." },
  { keys:["адаптив","мобильная верстка","мобильная вёрстка","media query"], title:"Адаптивная вёрстка", text:"```css\n.layout{display:grid;grid-template-columns:300px 1fr;gap:16px}\n@media (max-width:800px){\n  .layout{grid-template-columns:1fr}\n}\n```\n\nНа телефоне одна колонка, крупные кнопки и отступы под безопасные зоны экрана." },
  { keys:["темная тема","тёмная тема","dark mode"], title:"Тёмная тема", text:"```css\n:root{color-scheme:dark;--bg:#050b1c;--text:#f2f6ff}\nbody{background:var(--bg);color:var(--text)}\n```\n\nЦвета держи переменными, тогда тему легко менять в одном месте." },
  { keys:["модал","всплывающее окно","диалог"], title:"Модальное окно", text:"```html\n<dialog id=\"settings\">\n  <h2>Настройки</h2>\n  <button id=\"close-settings\">Закрыть</button>\n</dialog>\n```\n```javascript\nsettings.showModal();\ndocument.querySelector('#close-settings').onclick = () => settings.close();\n```" },
  { keys:["вкладки","табы","tabs"], title:"Вкладки", text:"```javascript\nfor (const tab of document.querySelectorAll('[data-tab]')) {\n  tab.onclick = () => {\n    document.querySelectorAll('[data-tab]').forEach(t => t.classList.toggle('active', t === tab));\n    document.querySelectorAll('[data-panel]').forEach(p => p.hidden = p.dataset.panel !== tab.dataset.tab);\n  };\n}\n```" },
  { keys:["поиск по списку","фильтр поиска","живой поиск"], title:"Живой поиск", text:"```javascript\ninput.addEventListener('input', () => {\n  const q = input.value.toLowerCase();\n  for (const item of list.children) {\n    item.hidden = !item.textContent.toLowerCase().includes(q);\n  }\n});\n```" },
  { keys:["insert","добавить в базу","записать в d1"], title:"Запись в D1", text:"```javascript\nawait env.DB.prepare(\n  'INSERT INTO memories (id, user_id, body) VALUES (?, ?, ?)'\n).bind(crypto.randomUUID(), user.id, text).run();\n```\n\nВсегда параметры `?`, никогда не склеивай SQL с пользовательским вводом." },
  { keys:["update sql","обновить запись","delete sql","удалить запись"], title:"Обновление и удаление в D1", text:"```javascript\nawait env.DB.prepare('UPDATE users SET status = ? WHERE id = ?').bind(status, id).run();\nawait env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();\n```\n\nПеред удалением проверяй права и точный `id`, иначе можно снести лишнее." },
  { keys:["join","связать таблицы"], title:"JOIN в SQL", text:"```sql\nSELECT m.body, u.display_name\nFROM messages m\nJOIN users u ON u.id = m.user_id\nWHERE m.conversation_id = ?;\n```\n\n`JOIN` соединяет строки двух таблиц по связанным полям." },
  { keys:["миграц","migration d1"], title:"Миграция D1", text:"Миграция — файл SQL с изменениями базы по порядку:\n\n```sql\nCREATE TABLE IF NOT EXISTS memories (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL,\n  body TEXT NOT NULL,\n  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n```\n\nПрименяй миграции по номерам и не правь уже применённую без новой миграции." },
  { keys:["git commit","коммит","ветка git","pull request","пул реквест"], title:"Git и GitHub", text:"Обычный путь: ветка → изменения → коммит с понятным сообщением → Pull Request → проверка → merge.\n\n```bash\ngit checkout -b fix-chat\ngit add .\ngit commit -m \"Fix chat layout\"\ngit push -u origin fix-chat\n```" },
  { keys:["wrangler deploy","развернуть worker","деплой"], title:"Деплой Worker", text:"```bash\nnpx wrangler deploy\n```\n\nПеред деплоем проверь синтаксис, привязки в `wrangler.toml` и что секретов нет в коде. После деплоя открой живой адрес и `/api/health`." },
  { keys:["сессия","авторизация","вход пользователя","cookie"], title:"Сессии и вход", text:"Надёжная схема: пароль хранится PBKDF2-хэшем с солью, браузер получает случайный токен в `HttpOnly` cookie, а в базе лежит только SHA-256 хэш токена. Так украденная база не даёт готовых сессий." },
  { keys:["rate limit","лимит запросов","ограничить запросы"], title:"Лимит запросов", text:"Считай запросы пользователя за минуту в базе или кэше и отвечай `429`, когда лимит превышен. Владельцу можно дать отдельный режим без лимита, обычным пользователям лимит защищает общий ресурс." },
  { keys:["json parse","разобрать json","json.stringify"], title:"JSON", text:"```javascript\nconst data = JSON.parse(text);       // текст -> объект\nconst body = JSON.stringify(data);   // объект -> текст\n```\n\nЧужой JSON оборачивай в `try/catch`, он может быть битым." },
  { keys:["дата","формат даты","время в javascript"], title:"Даты в JavaScript", text:"```javascript\nconst now = new Date();\nconsole.log(now.toISOString());\nconsole.log(now.toLocaleString('ru-RU'));\n```\n\nДля хранения удобен ISO-формат в UTC, для показа человеку — локальный формат." },
  { keys:["регулярное выражение","regex","проверить email"], title:"Регулярные выражения", text:"```javascript\nconst validEmail = (e) => /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(e);\n```\n\nЭто простая проверка формы, настоящая проверка почты — письмо с подтверждением." },
  { keys:["canvas","рисовать в браузере","анимация canvas"], title:"Canvas", text:"```javascript\nconst ctx = canvas.getContext('2d');\nctx.fillStyle = '#2f7bff';\nctx.beginPath();\nctx.arc(100, 100, 40, 0, Math.PI * 2);\nctx.fill();\n```\n\nТак Tabi рисует процедурные картинки и сцены видео прямо в браузере." },
);

// Безопасный калькулятор: свой разбор выражения, без eval.
function evalMath(expr) {
  const tokens = expr.replace(/,/g, ".").match(/\d+(?:\.\d+)?|[+\-*/()^%]/g);
  if (!tokens || tokens.join("").replace(/\s/g, "") !== expr.replace(/[\s,]/g, "").replace(/\./g, ".")) {
    // мягкая проверка: все символы должны быть числами и знаками
    if (/[^0-9+\-*/().,%\s^]/.test(expr)) return null;
  }
  let pos = 0;
  const peek = () => tokens[pos];
  function parseExpr() {
    let v = parseTerm();
    while (peek() === "+" || peek() === "-") { const op = tokens[pos++]; const r = parseTerm(); v = op === "+" ? v + r : v - r; }
    return v;
  }
  function parseTerm() {
    let v = parseFactor();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = tokens[pos++]; const r = parseFactor();
      if ((op === "/" || op === "%") && r === 0) throw new Error("div0");
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  function parseFactor() {
    let v = parseAtom();
    while (peek() === "^") { pos++; v = Math.pow(v, parseAtom()); }
    return v;
  }
  function parseAtom() {
    const t = tokens[pos++];
    if (t === "(") { const v = parseExpr(); if (tokens[pos++] !== ")") throw new Error("paren"); return v; }
    if (t === "-") return -parseAtom();
    if (t === "+") return parseAtom();
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error("num");
    return n;
  }
  const value = parseExpr();
  if (pos !== tokens.length || !Number.isFinite(value)) return null;
  return Math.round(value * 1e10) / 1e10;
}
function mathAnswer(text, t) {

  const conv = t.match(/(\d+(?:[.,]\d+)?)\s*(км|километров|м|метров|кг|килограммов|г|граммов|час|часа|часов|минут|минуты|°c|градусов цельсия)\s*(?:в|to)\s*(км|километры|м|метры|кг|килограммы|г|граммы|час|часа|часов|минут|минуты|°f|фаренгейт)/);
  if (conv) {
    const v = Number(conv[1].replace(",", "."));
    const from = conv[2], to = conv[3];
    const table = { "км>м":1000, "м>км":0.001, "кг>г":1000, "г>кг":0.001 };
    const unit = (u) => u.startsWith("км")||u.startsWith("километ") ? "км" : u.startsWith("кг")||u.startsWith("килограм") ? "кг" : u.startsWith("г") ? "г" : "м"; const key = `${unit(from)}>${unit(to)}`;
    if (table[key]) return `**${v} ${from} = ${Math.round(v * table[key] * 1000) / 1000} ${to}**`;
    if ((from.startsWith("час")) && to.startsWith("минут")) return `**${v} ч = ${v * 60} мин**`;
    if (from.startsWith("минут") && to.startsWith("час")) return `**${v} мин = ${Math.round(v / 60 * 1000) / 1000} ч**`;
    if ((from.includes("°c") || from.includes("цельс")) && (to.includes("°f") || to.includes("фарен"))) return `**${v} °C = ${Math.round((v * 9 / 5 + 32) * 10) / 10} °F**`;
  }
  const sqrt = t.match(/(?:корень из|sqrt)\s*\(?\s*(\d+(?:[.,]\d+)?)/);
  if (sqrt) { const v = Number(sqrt[1].replace(",", ".")); return `**√${v} = ${Math.round(Math.sqrt(v) * 10000) / 10000}**`; }
  const avg = t.match(/среднее(?: арифметическое)?(?: из| чисел)?[:\s]*([-\d.,\s]+)/);
  if (avg) {
    const nums = avg[1].split(/[,\s]+/).filter(Boolean).map((x) => Number(x.replace(",", ".")));
    if (nums.length && nums.every(Number.isFinite)) return `Среднее чисел ${nums.join(", ")} = **${Math.round(nums.reduce((a,b)=>a+b,0)/nums.length*10000)/10000}**`;
  }
  const eq = t.replace(/\s/g,"").match(/^(-?\d+(?:[.,]\d+)?)x([+-]\d+(?:[.,]\d+)?)?=(-?\d+(?:[.,]\d+)?)$/);
  if (eq) {
    const a = Number(eq[1].replace(",", ".")), b = eq[2] ? Number(eq[2].replace(",", ".")) : 0, c = Number(eq[3].replace(",", "."));
    if (a !== 0) return `Решаю **${a}x ${b >= 0 ? "+" : "−"} ${Math.abs(b)} = ${c}**: x = (${c} − ${b}) ÷ ${a} = **${Math.round((c-b)/a*10000)/10000}**`;
  }
  const percent = t.match(/(\d+(?:[.,]\d+)?)\s*%\s*(?:от|из)\s*(\d+(?:[.,]\d+)?)/);
  if (percent) {
    const p = Number(percent[1].replace(",", ".")), base = Number(percent[2].replace(",", "."));
    return `**${p}% от ${base} = ${Math.round(base * p) / 100}**\n\nСчитаю так: ${base} × ${p} ÷ 100.`;
  }
  const m = text.match(/[-+(\d][\d\s.,+\-*/()^%]*\d[)\s]*/);
  if (m && /[+\-*/^%]/.test(m[0]) && has(t, "сколько", "посчитай", "вычисли", "равно", "=", "реши") || /^[\d\s.,+\-*/()^%]+$/.test(text.trim())) {
    try {
      const expr = (m ? m[0] : text).trim();
      const value = evalMath(expr);
      if (value !== null) return `**${expr.replace(/\s+/g, " ")} = ${value}**`;
    } catch (e) {
      if (String(e.message) === "div0") return "На ноль делить нельзя, тут честный ответ: **не определено**.";
    }
  }
  return null;
}
function debugAnswer(text, t) {
  if (!has(t, "ошибк", "не работает", "баг", "исправь", "почему не")) return null;
  const tips = [];
  if (/await/.test(text) && !/async/.test(text)) tips.push("Есть `await`, но не видно `async` у функции — это частая причина ошибки.");
  const open = (text.match(/\{/g) || []).length, close = (text.match(/\}/g) || []).length;
  if (open !== close) tips.push(`Скобки не сходятся: открывающих \`{\` — ${open}, закрывающих \`}\` — ${close}.`);
  const po = (text.match(/\(/g) || []).length, pc = (text.match(/\)/g) || []).length;
  if (po !== pc) tips.push(`Круглые скобки не сходятся: \`(\` — ${po}, \`)\` — ${pc}.`);
  if (/undefined/.test(t)) tips.push("`undefined` значит: переменная или свойство не существует. Проверь имя, откуда приходит значение, и не читаешь ли ты его до загрузки данных.");
  if (/null/.test(t)) tips.push("`null` значит: элемент или значение не найдены. Для DOM проверь `id` и что скрипт выполняется после разметки.");
  if (/404/.test(t)) tips.push("`404` — адрес не найден. Проверь путь, имя файла и регистр букв.");
  if (/typeerror/i.test(t)) tips.push("`TypeError` — операция не подходит типу значения, например вызываешь не функцию или читаешь свойство у `undefined`.");
  if (/referenceerror/i.test(t)) tips.push("`ReferenceError` — имя переменной не объявлено или написано с ошибкой.");
  if (/syntaxerror/i.test(t)) tips.push("`SyntaxError` — синтаксис сломан: скобка, запятая, кавычка или лишняя точка с запятой.");
  if (/cannot read properties/i.test(t)) tips.push("`Cannot read properties` — объект пустой (`null` или `undefined`), а код читает его поле. Проверь данные перед обращением.");
  if (/401|403/.test(t)) tips.push("`401/403` — нет входа или нет прав. Проверь сессию, роль пользователя и заголовки запроса.");
  if (/500/.test(t)) tips.push("`500` — ошибка на сервере. Смотри логи Worker и возвращай пользователю понятный JSON, а не падение.");
  if (/cors/i.test(t)) tips.push("CORS — браузер блокирует запрос к другому домену. Сервер должен разрешить твой домен в заголовках, обходить это на клиенте нельзя.");
  if (!tips.length) tips.push("Пришли сам код и точный текст ошибки из консоли — по ним я проверю скобки, `await`, имена переменных и адреса запросов.");
  return "## Что я нашёл\n\n" + tips.map((x) => "- " + x).join("\n") +
    "\n\n> Сначала воспроизведи ошибку, потом исправляй одну причину за раз и проверяй снова.";
}
function summarizeAnswer(text, t) {
  if (!has(t, "сократи", "кратко перескажи", "сделай кратко", "главная мысль")) return null;
  const body = text.replace(/^(сократи|кратко перескажи|сделай кратко|главная мысль)[:\s]*/i, "").trim();
  if (body.length < 120) return "Пришли текст подлиннее после слова «сократи:», и я выделю главное своими предложениями.";
  const sentences = body.split(/(?<=[.!?])\s+/).filter((s) => s.length > 25);
  const picked = sentences.slice(0, 3);
  return "## Кратко\n\n" + picked.map((s) => "- " + s.trim()).join("\n") +
    "\n\nЭто выделение главных предложений из твоего текста, а не пересказ внешней моделью.";
}
function planAnswer(t) {
  if (!has(t, "план", "как сделать", "с чего начать", "архитектур", "проверь решение", "риск")) return null;
  return "## План по надёжности\n\n" +
    "1. **Сначала маленькая рабочая версия** — один главный сценарий от начала до конца.\n" +
    "2. **Данные и безопасность** — где хранятся, кто имеет доступ, секреты только в защищённом хранилище.\n" +
    "3. **Проверка на настоящем устройстве** — не только эмуляция, особенно телефон.\n" +
    "4. **Ошибки честно** — понятные сообщения пользователю, а не молчание и не сырой код.\n" +
    "5. **Потом масштабирование** — новые функции по одной, с проверкой после каждой.\n\n" +
    "Расскажи, что именно строишь, и я разложу этот план под твою задачу.";
}
const CAPITALS = {
  "германии":"Берлин","франции":"Париж","италии":"Рим","испании":"Мадрид","португалии":"Лиссабон",
  "великобритании":"Лондон","ирландии":"Дублин","нидерландов":"Амстердам","бельгии":"Брюссель",
  "швейцарии":"Берн (фактическая столица)","австрии":"Вена","польши":"Варшава","чехии":"Прага",
  "словакии":"Братислава","венгрии":"Будапешт","греции":"Афины","турции":"Анкара","украины":"Киев",
  "россии":"Москва","беларуси":"Минск","казахстана":"Астана","грузии":"Тбилиси","армении":"Ереван",
  "азербайджана":"Баку","японии":"Токио","китая":"Пекин","индии":"Нью-Дели","кореи":"Сеул",
  "сша":"Вашингтон","канады":"Оттава","мексики":"Мехико","бразилии":"Бразилиа","аргентины":"Буэнос-Айрес",
  "египта":"Каир","австралии":"Канберра","новой зеландии":"Веллингтон","швеции":"Стокгольм",
  "норвегии":"Осло","дании":"Копенгаген","финляндии":"Хельсинки","исландии":"Рейкьявик"
};
function capitalAnswer(t) {
  if (!t.includes("столиц")) return null;
  for (const [country, capital] of Object.entries(CAPITALS)) {
    if (t.includes(country)) return `Столица ${country.charAt(0).toUpperCase()+country.slice(1)} — **${capital}**.`;
  }
  return "Этой столицы в моей базе Tabi 1.5 пока нет, выдумывать не буду. Напиши «Запомни, что столица … — …», и я сохраню это в твою память.";
}
function definitionAnswer(t) {
  const defs = {
    "алгоритм":"**Алгоритм** — точная последовательность шагов для решения задачи.",
    "программа":"**Программа** — набор инструкций, которые выполняет компьютер.",
    "сервер":"**Сервер** — компьютер или программа, которая отвечает на запросы других устройств.",
    "браузер":"**Браузер** — программа для открытия сайтов и веб-приложений.",
    "база данных":"**База данных** — организованное хранилище данных с поиском, записью и связями между записями.",
    "память":"**Память** в Tabi — личные записи твоего аккаунта, которые я сохраняю по команде «Запомни» и использую в ответах.",
    "конкурент":"**Конкурент** — тот, кто делает похожий продукт и борется за пользователей качеством, ценой или удобством. Tabi — конкурент ChatGPT в развитии, но свой и независимый."
  };
  if (!has(t,"что такое","что значит","определение")) return null;
  for (const [word, text] of Object.entries(defs)) if (t.includes(word)) return text;
  return null;
}
function compareAnswer(t) {
  if (!has(t,"чем отличается","разница между","сравни")) return null;
  if (t.includes("html") && t.includes("css")) return "**HTML** задаёт структуру страницы, **CSS** — её вид: цвета, размеры, отступы и адаптацию под телефон.";
  if (t.includes("css") && (t.includes("javascript") || t.includes("js"))) return "**CSS** отвечает за оформление, **JavaScript** — за поведение: клики, запросы, анимации и логику в браузере.";
  if (t.includes("интернет") && (t.includes("веб") || t.includes("сайт"))) return "**Интернет** — сама сеть, а **веб** — сайты и страницы, которые работают поверх интернета через браузер.";
  if ((t.includes("tabi") || t.includes("таби")) && (t.includes("chatgpt") || t.includes("чатгпт"))) return KNOWLEDGE.find((k) => k.title === "Tabi и ChatGPT").text;
  if (t.includes("worker") && t.includes("сервер")) return "**Обычный сервер** ты сам держишь включённым и обслуживаешь. **Cloudflare Worker** запускает твой код по запросу в сети Cloudflare без своего сервера.";
  return null;
}
function cleanTopic(text) {
  return text.replace(/^[^:]{0,80}[:\-]\s*/,"").trim().replace(/[?.!]+$/,"");
}
function textToolAnswer(text, t) {
  const afterColon = text.includes(":") ? text.slice(text.indexOf(":") + 1).trim() : "";
  if (has(t,"исправь текст","исправить текст","проверь текст","исправь ошибки в тексте")) {
    const body = afterColon || cleanTopic(text.replace(/исправь текст|исправить текст|проверь текст/gi,""));
    if (body.length < 3) return "Пришли текст так: «Исправь текст: …», и я поправлю пробелы, заглавные буквы и знаки препинания.";
    const typos = {"приветт":"привет","спасиба":"спасибо","пожалуста":"пожалуйста","здраствуйте":"здравствуйте","конешно":"конечно","севодня":"сегодня","завтро":"завтра","потомучто":"потому что","также":"также"};
    let fixed = body.replace(/\s+/g," ").replace(/\s+([,.!?;:])/g,"$1").replace(/([,.!?;:])([А-Яа-яA-Za-z])/g,"$1 $2");
    for (const [bad, good] of Object.entries(typos)) fixed = fixed.replace(new RegExp(bad,"gi"), good);
    fixed = fixed.charAt(0).toUpperCase() + fixed.slice(1);
    if (!/[.!?]$/.test(fixed)) fixed += ".";
    return "## Исправленный текст\n\n" + fixed + "\n\nЯ поправил пробелы, заглавную букву, знаки и известные опечатки. Смысл не менял.";
  }
  if (has(t,"заголовок","название для","придумай название")) {
    const topic = cleanTopic(afterColon || text.replace(/.*(заголовок|название)( для| про| о)?/i,"")) || "твоей темы";
    return `## Заголовки про ${topic}\n\n1. ${topic}: начало большой истории\n2. Как ${topic} меняет игру\n3. ${topic} без лишних слов\n4. Секреты темы: ${topic}\n5. ${topic} — просто, честно, по делу\n\nВыбери стиль: серьёзный, дерзкий или для видео — сделаю точнее.`;
  }
  if (has(t,"расширь текст","расширить текст","сделай длиннее","допиши текст")) {
    const body = afterColon;
    if (body.length < 20) return "Пришли текст так: «Расширь текст: …», и я разверну его введением, главными мыслями и выводом, не выдумывая новых фактов.";
    return `## Расширенный вариант\n\n${body}\n\nЕсли раскрыть эту мысль шире, важно показать три вещи: **почему это важно**, **как это работает на практике** и **что человек получит в итоге**. Так текст становится понятнее, а главная идея не теряется.\n\n**Вывод:** начни с главного, подкрепи примером и закончи ясным следующим шагом.`;
  }
  if (has(t,"план текста","план статьи","план видео","план поста","составь план")) {
    const topic = cleanTopic(afterColon || text.replace(/.*план[^:]*?(про|о|для)?/i,"")) || "твоей темы";
    return `## План: ${topic}\n\n1. **Крючок** — одна сильная фраза, зачем смотреть или читать.\n2. **Проблема** — что болит у зрителя или читателя.\n3. **Главная часть** — три пункта по порядку, каждый с примером.\n4. **Доказательство** — результат, цифра, кадр или демо.\n5. **Финал** — вывод и один следующий шаг.\n\nМогу развернуть любой пункт в готовый текст.`;
  }
  if (has(t,"напиши письмо","напиши сообщение","напиши пост","напиши описание","придумай описание")) {
    const topic = cleanTopic(afterColon || text) || "тему";
    return `## Черновик\n\nПривет! Хочу рассказать про ${topic}. Это важно, потому что тема напрямую касается результата и удобства. Я сделал первый шаг и готов показать, как это работает на практике.\n\nЕсли интересно, напиши мне — обсудим детали и следующий шаг.\n\n> Это честный шаблон Tabi 1.5. Скажи, кому пишем и каким тоном, и я сделаю точнее.`;
  }
  if (has(t,"переведи","перевод на английский")) {
    const dict = {"привет":"hello","спасибо":"thank you","пока":"bye","игра":"game","студия":"studio","друг":"friend","помощь":"help","код":"code","музыка":"music","видео":"video","картинка":"image","голос":"voice","память":"memory"};
    const body = norm(afterColon || text.replace(/переведи|перевод на английский/gi,""));
    const words = body.split(" ").filter(Boolean);
    if (words.length && words.every((w) => dict[w])) return "Перевод: **" + words.map((w) => dict[w]).join(" ") + "**";
    return "Мой словарь Tabi 1.5 пока маленький: привет, спасибо, пока, игра, студия, друг, помощь, код, музыка, видео, картинка, голос, память. Длинные переводы пока честно не выдумываю.";
  }
  return null;
}
function ideaAnswer(text, t) {
  if (!has(t,"идею","идеи","придумай проект","что добавить","улучшить проект","развитие проекта")) return null;
  if (t.includes("mystery") || t.includes("игра")) {
    return "## Идеи для Mystery World по надёжности\n\n1. **Ежедневный маршрут дня** — одна задача для всех, лёгкая проверка и повод вернуться.\n2. **Коллекция открыток стран** — награда за уже существующие режимы, без новой большой механики.\n3. **Режим тренировки ошибок** — игра сама собирает страны, где игрок ошибался.\n4. **Подсказка друга** — Малик или Tabi подсказывает направление, но не ответ.\n\nСначала стабилизация и полировка, потом одна функция за раз.";
  }
  if (t.includes("tabi") || t.includes("таби") || t.includes("конкурент")) {
    return "## Как Tabi расти конкурентом ChatGPT\n\n1. **Кормить базу знаний** — наука, география, история, технологии, русский язык.\n2. **Учить инструменты текста** — исправить, сократить, расширить, заголовки, планы.\n3. **Сильный код** — больше шаблонов и разбор ошибок по точному тексту.\n4. **Память и обучение** — «Запомни» и поправки делают Tabi личным.\n5. **Честность** — вне базы не выдумывать, а предлагать научить.\n\nТак Tabi слабее гигантов по объёму, но свой, быстрый и личный.";
  }
  if (t.includes("pulso") || t.includes("соц")) {
    return "## Идеи для PULSO\n\n1. Закрытые семейные круги с понятными ролями.\n2. Модерация в один экран: жалобы, бан, аудит.\n3. Безопасность сначала: сессии, лимиты, защита от спама.\n4. Лёгкий мессенджер без лишнего шума.\n\nПодробности закрытого проекта наружу не выносим.";
  }
  return "## Идеи для Tabigat Studio\n\n1. Усилить Tabi базой знаний и инструментами текста.\n2. Полировать Mystery World до ощущения большой студии.\n3. Сделать страницу студии ещё кинематографичнее без налезаний на телефоне.\n4. Короткие видео о проектах на настоящих кадрах.\n\nСкажи проект, и я разложу идеи по шагам и рискам.";
}
function logicAnswer(text, t) {
  const seq = t.match(/(?:продолжи ряд|следующее число|последовательность)[:\s]*([-\d,\s]+)/);
  if (seq) {
    const nums = seq[1].split(/[,\s]+/).filter(Boolean).map(Number);
    if (nums.length >= 3 && nums.every(Number.isFinite)) {
      const diffs = nums.slice(1).map((n,i) => n - nums[i]);
      if (diffs.every((d) => d === diffs[0])) return `Следующее число: **${nums[nums.length-1] + diffs[0]}**. Каждый шаг прибавляет ${diffs[0]}.`;
      const ratios = nums.slice(1).map((n,i) => nums[i] ? n / nums[i] : NaN);
      if (ratios.every((r) => r === ratios[0])) return `Следующее число: **${nums[nums.length-1] * ratios[0]}**. Каждый шаг умножает на ${ratios[0]}.`;
      return "В этом ряду я не вижу простого правила прибавления или умножения, выдумывать не буду.";
    }
  }
  if (has(t,"все люди смертны","сократ")) return "Классический силлогизм: все люди смертны, Сократ — человек, значит **Сократ смертен**. Вывод следует из посылок, если посылки верны.";
  if (has(t,"истина или ложь","правда или ложь")) return "Проверяй утверждение в три шага: что именно сказано, какой источник, есть ли контрпример. Один контрпример ломает слово «всегда».";
  return null;
}

function brainReplyBase(history, memories, user) {
  const last = [...history].reverse().find((m) => m.role === "user");
  const text = String(last?.body || "").trim();
  const t = norm(text);
  const name = user?.display_name ? `, ${user.display_name}` : "";
  const memoryText = memories.map((m) => m.body);

  if (/^(привет|здравствуй|добрый|хай|салют)/.test(t)) {
    return `Привет${name}! Я Tabi, собственный ИИ Tabigat Studio. Спроси про проекты студии, попроси посчитать, помочь с кодом, картинкой, музыкой или видео.`;
  }
  if (has(t, "спасибо", "благодар")) return `Пожалуйста${name}! Обращайся, я на связи.`;
  if (has(t, "пока", "до свидания", "спокойной ночи")) return `Пока${name}! Буду здесь, когда вернёшься.`;
  if (has(t, "как дела", "как ты")) return "У меня всё работает: свой мозг на месте, память и чаты в порядке. А у тебя как дела?";
  if (has(t, "что ты умеешь", "твои возможности", "помощь", "команды")) {
    return "## Что я умею\n\n| Возможность | Как попросить |\n|---|---|\n| Общие знания | «Что такое фотосинтез?», «Столица Японии?» |\n| Тексты | «Исправь текст: …», «Заголовок про космос» |\n| Математика и логика | «Сколько будет (12 + 8) * 3?», «Продолжи ряд 2, 4, 8» |\n| Код | «Напиши POST-запрос», «Найди ошибку: …» |\n| Идеи и планы | «Идеи для Mystery World», «План видео про Tabi» |\n| Память | «Запомни, что …» |\n| Картинка, музыка, видео | кнопки внизу чата |\n| Голос | настройки голоса |\n\nЯ конкурент ChatGPT в развитии и пока слабее по общим знаниям. Чего не знаю, честно скажу и предложу научить через «Запомни».";
  }
  if (/^(запомни|поправка)/.test(t)) {
    return "Запомнил и сохранил только в твою личную память. Спроси «Что ты помнишь?», чтобы проверить.";
  }
  if (has(t, "что ты помнишь", "моя память", "что запомнил")) {
    return memoryText.length
      ? "## Твоя память у меня\n\n" + memoryText.map((m) => "- " + m).join("\n")
      : "Пока в твоей памяти пусто. Напиши «Запомни, что …», и я сохраню это только в твоём аккаунте.";
  }
  if (has(t, "который час", "какое время", "какой сегодня день", "какая дата")) {
    const now = new Date();
    return `Сейчас по серверному времени UTC: **${now.toISOString().slice(0, 16).replace("T", " ")}**. Твоё местное время смотри на телефоне, я не знаю твой часовой пояс из чата.`;
  }
  const textTool = textToolAnswer(text, t);
  if (textTool) return textTool;
  const capital = capitalAnswer(t);
  if (capital) return capital;
  const definition = definitionAnswer(t);
  if (definition) return definition;
  const compare = compareAnswer(t);
  if (compare) return compare;
  const logic = logicAnswer(text, t);
  if (logic) return logic;
  const math = mathAnswer(text, t);
  if (math) return math;
  const idea = ideaAnswer(text, t);
  if (idea) return idea;
  const debug = debugAnswer(text, t);
  if (debug && (text.includes("```") || has(t, "undefined", "null", "404", "cors") || text.length > 80)) return debug;
  const summary = summarizeAnswer(text, t);
  if (summary) return summary;
  // Программирование по собственным шаблонам.
  if (has(t, "код", "напиши", "как сделать", "пример", "функци", "скрипт", "программ", "шаблон", "fetch", "sql", "css", "html", "javascript", "worker", "d1")) {
    const tpl = CODE_TEMPLATES.find((c) => c.keys.some((k) => t.includes(k)));
    if (tpl) return `## ${tpl.title}\n\n${tpl.text}`;
  }
  const plan = planAnswer(t);
  if (plan && has(t, "план", "архитектур", "проверь решение", "риск", "с чего начать")) return plan;
  if (has(t, "кто выиграл", "кто победит", "когда будет", "в будущем году") || /20[3-9]\d|2[1-9]\d\d/.test(t)) {
    return "Честно: этого мой собственный мозг Tabi 1.5 пока не знает, а будущее и свежие события я не выдумываю.\n\n> Научи меня через «Запомни, что …», если это известный факт, или спроси из моей базы: наука, география, история, технологии, тексты, код и проекты студии.";
  }
  // База знаний: выбираем запись с наибольшим числом совпадений.
  let best = null, bestScore = 0;
  for (const entry of KNOWLEDGE) {
    const score = entry.keys.reduce((sum, k) => sum + (t.includes(k) ? k.length : 0), 0);
    if (score > bestScore) { best = entry; bestScore = score; }
  }
  if (best && bestScore >= 4) return best.text;
  // Память пользователя может отвечать на личные вопросы.
  const memHit = memoryText.find((m) => {
    const words = norm(m).split(" ").filter((w) => w.length > 3);
    return words.some((w) => t.includes(w));
  });
  if (memHit && has(t, "помнишь", "я говорил", "мой", "моя", "моё", "мое")) {
    return `По твоей памяти: **${memHit}**`;
  }
  if (has(t, "анекдот", "шутк", "рассмеши")) {
    return "Почему программист не любит природу? Там слишком много багов. 🐛";
  }
  return "Честно: этого мой собственный мозг Tabi 1.5 пока не знает, а выдумывать я не буду.\n\n" +
    "Я уже умею: общие знания из своей базы, столицы, тексты, математику и логику, код по шаблонам, разбор ошибок, идеи и планы, память, картинки, музыку, видео и голос.\n\n" +
    "> Научи меня: напиши «Запомни, что …» — я сохраню факт в твою личную память и буду отвечать им. Или переформулируй вопрос короче.";
}

// ===== Кормёж Tabi 1.5: понимание, контекст, рассуждение и учёба =====
// Всё ниже — собственный код и аккуратная база знаний. Внешних моделей нет.
KNOWLEDGE.push(
  { keys:["почему небо голубое","небо голубое","цвет неба"], title:"Почему небо голубое", text:"Небо кажется голубым из-за **рассеяния света** в атмосфере: молекулы воздуха сильнее рассеивают короткие синие волны солнечного света, чем длинные красные. Поэтому днём мы видим синий свет со всех сторон." },
  { keys:["откуда дождь","как образуется дождь","круговорот воды","почему идет дождь","почему идёт дождь"], title:"Круговорот воды", text:"Вода испаряется с морей, рек и земли, поднимается и охлаждается. Пар превращается в мелкие капли облаков; когда капли становятся тяжёлыми, выпадает **дождь**. Потом вода снова собирается в водоёмы и почву." },
  { keys:["времена года","почему лето и зима","смена сезонов","наклон оси земли"], title:"Времена года", text:"Времена года меняются главным образом из-за **наклона оси Земли**. Когда полушарие наклонено к Солнцу, там длиннее день и лучи падают прямее — теплее. В другом полушарии в это время холоднее." },
  { keys:["как летает самолет","как летает самолёт","подъемная сила","подъёмная сила","крыло самолета","крыло самолёта"], title:"Как летает самолёт", text:"Крыло самолёта создаёт **подъёмную силу**: воздух обтекает крыло так, что давление сверху становится ниже, чем снизу. Двигатели дают тягу вперёд, а рули управляют направлением и наклоном." },
  { keys:["почему луна светит","луна светится","свет луны"], title:"Свет Луны", text:"Луна сама почти не светит: она **отражает солнечный свет**. Фазы Луны зависят от того, какую освещённую часть мы видим с Земли." },
  { keys:["днк","ген","наследственность","хромосом"], title:"ДНК", text:"**ДНК** — молекула с наследственной инструкцией организма. Её участки, гены, влияют на белки и признаки. ДНК находится в клетках и передаётся потомству." },
  { keys:["эволюц","естественный отбор","дарвин"], title:"Эволюция", text:"**Эволюция** — изменение наследственных признаков популяций со временем. При естественном отборе признаки, помогающие выживать и оставлять потомство в данной среде, встречаются чаще." },
  { keys:["иммун","вакцин","антитела"], title:"Иммунитет", text:"**Иммунная система** распознаёт многие микробы и повреждённые клетки. После встречи с микробом или вакцинации может сохраниться иммунная память, поэтому повторный ответ часто быстрее. Это общее объяснение, а не медицинский совет." },
  { keys:["вулкан","извержение"], title:"Вулканы", text:"**Вулкан** образуется там, где магма из глубин Земли поднимается к поверхности. При извержении выходят лава, пепел и газы; многие вулканы связаны с границами литосферных плит." },
  { keys:["землетряс"], title:"Землетрясения", text:"**Землетрясение** — внезапное движение пород земной коры, чаще у границ плит. Оно создаёт сейсмические волны; силу и последствия оценивают по магнитуде, глубине и местным условиям." },
  { keys:["вероятност","шанс выпадения","монетка орел","монетка орёл"], title:"Вероятность", text:"**Вероятность** показывает долю благоприятных исходов среди всех равновозможных. У честной монетки шанс орла равен 1/2, то есть 50%. Прошлые броски не меняют шанс следующего независимого броска." },
  { keys:["дробь","дроби","числитель","знаменатель"], title:"Дроби", text:"**Дробь** показывает часть целого: числитель сверху — сколько частей взяли, знаменатель снизу — на сколько равных частей разделили целое. Например, 3/4 — три части из четырёх." },
  { keys:["площадь прямоугольника","площадь круга","периметр"], title:"Площадь и периметр", text:"Площадь прямоугольника: **длина × ширина**. Периметр: **2 × (длина + ширина)**. Площадь круга: **πr²**, длина окружности: **2πr**." },
  { keys:["инфляц","рост цен"], title:"Инфляция", text:"**Инфляция** — общий рост цен со временем, из-за которого на ту же сумму можно купить меньше. Её измеряют изменением стоимости набора товаров и услуг." },
  { keys:["спрос и предложение","рыночная цена"], title:"Спрос и предложение", text:"**Спрос** — сколько покупатели готовы купить по цене, **предложение** — сколько продавцы готовы продать. Цена часто движется туда, где спрос и предложение ближе друг к другу, но влияют и конкуренция, издержки и правила." },
  { keys:["как учиться","запоминать лучше","память и учеба","память и учёба","повторение материала"], title:"Как учиться", text:"Лучше всего работают **активное вспоминание** и повторение с интервалами: закрой текст и перескажи сам, решай задачи, проверяй ошибки и возвращайся к теме через день и неделю. Просто перечитывать слабее." },
  { keys:["сон человека","зачем спать","здоровый сон"], title:"Сон", text:"**Сон** нужен мозгу и телу для восстановления, памяти и внимания. Регулярный режим, темнота и отказ от ярких экранов перед сном обычно помогают; при постоянных проблемах со сном нужен врач." },
  { keys:["фишинг","мошенническое письмо","поддельный сайт"], title:"Фишинг", text:"**Фишинг** — обман, где мошенники притворяются банком, сервисом или знакомым и выманивают пароль, код или деньги. Проверяй адрес отправителя и сайта, не вводи коды по ссылкам из неожиданных сообщений." },
  { keys:["двухфактор","2fa","код подтверждения безопасность"], title:"Двухфакторная защита", text:"**Двухфакторная аутентификация** добавляет второй шаг после пароля: код, ключ или подтверждение на устройстве. Даже украденный пароль тогда сам по себе обычно не открывает аккаунт. Коды никому не сообщай." },
  { keys:["резервная копия","бэкап","backup"], title:"Резервные копии", text:"**Резервная копия** — отдельная копия важных данных на случай удаления, поломки или взлома. Хорошая практика: несколько копий, одна вне основного устройства, и проверка, что восстановление реально работает." },
  { keys:["алгоритм сортировки","сортировка массива","бинарный поиск"], title:"Алгоритмы поиска и сортировки", text:"**Бинарный поиск** работает в отсортированном списке: каждый шаг отбрасывает половину вариантов. Сортировка упорядочивает данные, чтобы потом искать и показывать их быстрее и понятнее." },
  { keys:["рекурси","функция вызывает себя"], title:"Рекурсия", text:"**Рекурсия** — когда функция вызывает сама себя для меньшей части задачи. Обязательно нужно условие остановки, иначе вызовы не закончатся." },
  { keys:["структуры данных","стек и очередь","хэш таблица","хеш таблица"], title:"Структуры данных", text:"**Массив** хранит элементы по порядку, **стек** работает по принципу «последний пришёл — первый ушёл», **очередь** — «первый пришёл — первый ушёл», а **хэш-таблица** быстро ищет значение по ключу." },
  { keys:["древний египет","фараон","пирамиды египта"], title:"Древний Египет", text:"**Древний Египет** развивался вдоль Нила. Фараоны правили государством, египтяне строили храмы и пирамиды, писали иероглифами и зависели от разливов реки для земледелия." },
  { keys:["возрождение","ренессанс","леонардо да винчи"], title:"Возрождение", text:"**Возрождение** — эпоха в Европе примерно XIV–XVI веков с ростом интереса к науке, искусству и античности. Леонардо да Винчи соединял живопись, анатомию и инженерные идеи." },
  { keys:["книгопечатание","печатный станок","гутенберг"], title:"Книгопечатание", text:"Печатный станок Гутенберга в XV веке сделал книги намного дешевле и доступнее. Знания стали распространяться быстрее, что изменило образование, науку и религию в Европе." },
  { keys:["первый полет в космос","первый полёт в космос","гагарин","космонавт"], title:"Первый человек в космосе", text:"Первым человеком в космосе стал **Юрий Гагарин** 12 апреля 1961 года на корабле «Восток-1». Полёт вокруг Земли занял около 108 минут." },
  { keys:["игровой дизайн","дизайн игры","геймдизайн"], title:"Дизайн игры", text:"Хороший **дизайн игры** даёт понятную цель, честную обратную связь, рост сложности и награду за умение. Сначала проверяй главный цикл игры на настоящих игроках, потом добавляй украшения." },
  { keys:["немецкий язык","deutsch","как учить немецкий"], title:"Немецкий язык", text:"В **немецком языке** у существительных три рода и артикли der, die, das; глагол в главном предложении обычно стоит вторым. Учить лучше короткими фразами и повторением вслух каждый день." },
  { keys:["английский язык","как учить английский","english"], title:"Английский язык", text:"В **английском языке** порядок слов важен: подлежащее, глагол, дополнение. Для роста полезны короткие ежедневные фразы, слушание и говорение без страха ошибок." },
);

CODE_TEMPLATES.push(
  { keys:["тест","unit test","юнит тест","проверка кода тестами"], title:"Тесты кода", text:"Начни с проверки главного сценария и одной ошибки:\n\n```javascript\nimport assert from 'node:assert/strict';\n\nassert.equal(add(2, 3), 5);\nassert.throws(() => add('2', 3));\nconsole.log('ok');\n```\n\nХороший тест маленький, повторяется одинаково и падает с понятной причиной. Отдельно проверяй права доступа и пустые данные." },
  { keys:["xss","экранирование html","вставка html","innerhtml безопасность"], title:"Защита от XSS", text:"Пользовательский текст вставляй через `textContent`, а не `innerHTML`:\n\n```javascript\nconst el = document.createElement('div');\nel.textContent = userText; // браузер не выполнит это как HTML\n```\n\nЕсли HTML правда нужен, пропускай его через проверенный санитайзер и белый список тегов." },
  { keys:["csrf","подделка запроса"], title:"Защита от CSRF", text:"Для cookie-сессий используй `SameSite=Lax` или `Strict`, проверяй метод и происхождение запроса, а для опасных действий добавляй CSRF-токен. Изменение данных не делай через GET." },
  { keys:["sql инъекц","инъекция sql","sql injection"], title:"Защита от SQL-инъекций", text:"Никогда не склеивай SQL с вводом пользователя. Только параметры:\n\n```javascript\nawait env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();\n```\n\nИмена таблиц и колонок из ввода тоже не подставляй напрямую." },
  { keys:["права доступа","авторизация проверка","кто может","доступ к чужому"], title:"Проверка прав доступа", text:"На сервере всегда проверяй владельца записи, а не верь клиенту:\n\n```javascript\nconst row = await env.DB.prepare(\n  'SELECT id FROM conversations WHERE id = ? AND user_id = ?'\n).bind(id, user.id).first();\nif (!row) return err(404, 'Не найдено');\n```\n\nТак чужой чат нельзя прочитать подменой id." },
  { keys:["кэш","кеш","cache","кэширование"], title:"Кэширование", text:"Кэш ускоряет повторные ответы, но может показать старое. Для HTML и кода приложения используй `no-cache`, для картинок с версией в имени — долгий кэш. После публикации проверяй живой адрес, а не только локальный файл." },
  { keys:["очередь задач","фоновая задача","queue"], title:"Очередь задач", text:"Долгую работу выноси в очередь: запрос быстро принимает задачу, работник выполняет её отдельно, статус хранится в базе. Повторная попытка должна быть безопасной, без дублей и двойных списаний." },
  { keys:["пагинация","pagination","страницы списка","limit offset"], title:"Пагинация", text:"```sql\nSELECT id, title FROM conversations\nWHERE user_id = ?\nORDER BY updated_at DESC\nLIMIT ? OFFSET ?;\n```\n\nОграничивай размер страницы на сервере, например максимум 50 записей." },
  { keys:["идемпотент","повторный запрос","дубли при отправке"], title:"Идемпотентность", text:"**Идемпотентность** значит: повтор того же запроса не создаёт дубль. Клиент присылает ключ операции, сервер сохраняет его и при повторе возвращает прежний результат." },
  { keys:["логирование","observability","мониторинг ошибок","логи worker"], title:"Логи и наблюдаемость", text:"Логируй тип ошибки, путь и время, но не пароли, токены и личные данные. Пользователю отдавай понятный JSON, а подробности оставляй в защищённых логах." },
  { keys:["архитектура приложения","слои приложения","структура проекта"], title:"Архитектура приложения", text:"Простая надёжная схема: интерфейс → API → проверка прав → бизнес-логика → база. Каждый слой делает одну работу, секреты только на сервере, ошибки возвращаются единым форматом." },
  { keys:["бинарный поиск код","binary search"], title:"Бинарный поиск", text:"```javascript\nfunction binarySearch(arr, target) {\n  let left = 0, right = arr.length - 1;\n  while (left <= right) {\n    const mid = Math.floor((left + right) / 2);\n    if (arr[mid] === target) return mid;\n    if (arr[mid] < target) left = mid + 1; else right = mid - 1;\n  }\n  return -1;\n}\n```\n\nСписок должен быть отсортирован." },
  { keys:["отладка","debug","как искать баг","метод отладки"], title:"Метод отладки", text:"1. Воспроизведи ошибку одинаково каждый раз.\n2. Запиши точный текст ошибки и шаг, где она появляется.\n3. Проверь входные данные до места падения.\n4. Меняй одну вещь за раз.\n5. После исправления повтори тот же сценарий и соседние.\n\nНе чини наугад десять мест сразу." },
);

const COUNTRY_ALIASES = {
  "германия":"германии","франция":"франции","италия":"италии","испания":"испании","португалия":"португалии",
  "великобритания":"великобритании","ирландия":"ирландии","нидерланды":"нидерландов","бельгия":"бельгии",
  "швейцария":"швейцарии","австрия":"австрии","польша":"польши","чехия":"чехии","словакия":"словакии",
  "венгрия":"венгрии","греция":"греции","турция":"турции","украина":"украины","россия":"россии",
  "беларусь":"беларуси","казахстан":"казахстана","грузия":"грузии","армения":"армении","азербайджан":"азербайджана",
  "япония":"японии","китай":"китая","индия":"индии","корея":"кореи","канада":"канады","мексика":"мексики",
  "бразилия":"бразилии","аргентина":"аргентины","египет":"египта","австралия":"австралии","швеция":"швеции",
  "норвегия":"норвегии","дания":"дании","финляндия":"финляндии","исландия":"исландии"
};
const QUIZZES = [
  { keys:["фотосинтез"], question:"Что растения выделяют при фотосинтезе и что им нужно для него?", expected:["кислород","свет"], hint:"Подсказка: нужны свет, вода и углекислый газ." },
  { keys:["гравитац"], question:"Почему предметы падают на Землю?", expected:["притяж","земл"], hint:"Подсказка: дело в притяжении масс." },
  { keys:["столиц японии","япония"], question:"Какая столица Японии?", expected:["токио"], hint:"Подсказка: большой город на острове Хонсю." },
  { keys:["mystery world","игра"], question:"Какой главный проект Tabigat Studio и о чём он?", expected:["mystery","стран"], hint:"Подсказка: география, страны и флаги." },
  { keys:["безопасност","парол"], question:"Как правильно хранить пароли пользователей?", expected:["хэш","хеш","соль"], hint:"Подсказка: не открытым текстом." },
];
const SIMPLE_ANALOGIES = {
  "Фотосинтез":"Представь лист как маленькую кухню: свет — огонь, вода и воздух — продукты, сахар — готовая еда растения, а кислород выходит наружу.",
  "Гравитация":"Представь невидимую резинку между Землёй и предметом: Земля большая, поэтому тянет сильнее.",
  "Интернет":"Представь почту для компьютеров: данные режутся на пакеты-конверты и идут по сети к нужному адресу.",
  "Искусственный интеллект":"Представь помощника, который учится на примерах или работает по правилам. Tabi работает по собственному коду, базе и памяти.",
  "ДНК":"Представь книгу инструкций внутри клетки: гены — отдельные рецепты из этой книги.",
  "Вероятность":"Представь мешок с шариками: чем больше нужных шариков из всех, тем выше шанс вытащить нужный."
};

function stemLite(word) {
  return word.replace(/(ого|его|ому|ему|ым|ом|ей|ой|аю|яю|ов|ев|ам|ям|ах|ях|ть|ти|ешь|ете|ем|ет|ут|ют|л|ла|ло|ли|а|я|у|ю|е|и|о|ы)$/u, "");
}
function tokensLite(text) {
  return new Set(norm(text).replace(/[^a-zа-я0-9 ]/gi, " ").split(" ").filter((w) => w.length > 2).map(stemLite));
}
function findKnowledgeSmart(text) {
  const t = norm(text);
  const words = tokensLite(text);
  let best = null, bestScore = 0;
  for (const entry of KNOWLEDGE) {
    let score = 0;
    for (const key of entry.keys) {
      if (t.includes(key)) score += 10 + key.length;
      const keyWords = [...tokensLite(key)];
      const hits = keyWords.filter((w) => words.has(w)).length;
      if (keyWords.length && hits === keyWords.length) score += 6;
      else score += hits * 1.5;
    }
    if (score > bestScore) { best = entry; bestScore = score; }
  }
  return bestScore >= 7 ? best : null;
}
function previousMessages(history) {
  const all = [...history];
  const lastUserIndex = all.map((m) => m.role).lastIndexOf("user");
  return lastUserIndex >= 0 ? all.slice(0, lastUserIndex) : all;
}
function contextTopic(history) {
  const prev = previousMessages(history).slice(-6).reverse();
  for (const msg of prev) {
    const entry = findKnowledgeSmart(msg.body);
    if (entry) return { type:"knowledge", entry, text:msg.body };
    const tpl = CODE_TEMPLATES.find((c) => c.keys.some((k) => norm(msg.body).includes(k)));
    if (tpl) return { type:"code", entry:tpl, text:msg.body };
    for (const [name, genitive] of Object.entries(COUNTRY_ALIASES)) {
      if (norm(msg.body).includes(name) || norm(msg.body).includes(genitive)) return { type:"country", entry:{ title:name, genitive }, text:msg.body };
    }
  }
  return null;
}
function clarifyAnswer(text, t) {
  const clean = t.replace(/[?.!]+$/g, "").trim();
  if (["помоги","помоги с проектом","сделай проект","напиши текст","напиши код","что выбрать","как лучше","исправь","объясни"].includes(clean)) {
    return "Уточни, пожалуйста, одним предложением: **что именно делаем, для кого и какой результат нужен?**\n\nНапример: «Напиши пост про Tabi для друзей» или «Исправь код: …». Тогда я не буду угадывать.";
  }
  if (/^(напиши|сделай|придумай)\s+(это|такое|что-нибудь|что нибудь)$/.test(clean)) {
    return "Что именно сделать и на какую тему? Напиши тему и формат: письмо, пост, код, план или сценарий.";
  }
  return null;
}
function choiceAnswer(text, t) {
  const m = text.match(/(?:что лучше|выбери|сравни|плюсы и минусы)\s*:?\s*(.+?)\s+(?:или|и)\s+(.+?)[?.!]*$/i);
  if (!m && !has(t,"плюсы и минусы","что выбрать")) return null;
  if (!m) return "Напиши варианты так: «Что лучше: вариант А или вариант Б?» — и, если важно, критерий: цена, скорость, надёжность или удобство.";
  const a = m[1].trim(), b = m[2].trim();
  const known = (x) => {
    const n = norm(x);
    if (n.includes("github pages")) return ["бесплатно и просто для статики","нет своего серверного кода и базы"];
    if (n.includes("cloudflare") || n.includes("worker")) return ["серверный код, база D1 и секреты","сложнее настройка и лимиты платформы"];
    if (n.includes("телефон") || n.includes("iphone")) return ["всегда под рукой, камера и уведомления","маленький экран для долгого кода"];
    if (n.includes("компьютер") || n.includes("ноутбук")) return ["удобно писать код и видеть много окон","менее мобильно"];
    if (n.includes("свой мозг") || n.includes("tabi")) return ["независимость, память и контроль студии","пока уже знания, чем у гигантов"];
    if (n.includes("chatgpt")) return ["очень широкие знания и рассуждения","чужая модель и зависимость от сервиса"];
    return ["может быть проще в твоём сценарии","нужно проверить ограничения на практике"];
  };
  const [aPlus, aMinus] = known(a), [bPlus, bMinus] = known(b);
  return `## Сравнение по шагам\n\n| Вариант | Плюс | Минус |\n|---|---|---|\n| **${a}** | ${aPlus} | ${aMinus} |\n| **${b}** | ${bPlus} | ${bMinus} |\n\n**Как выбрать:** сначала надёжность и главный сценарий, потом цена и удобство. Если напишешь, для какой задачи выбираешь, дам конкретную рекомендацию, а не общий список.`;
}
function reasoningAnswer(text, t) {
  const discount = t.match(/(?:скидк\w*\s*)?(\d+(?:[.,]\d+)?)\s*%\s*(?:от|на|с)?\s*(?:цены\s*)?(\d+(?:[.,]\d+)?)/);
  if (has(t,"скидк","подорожал","подешевел") && discount) {
    const p = Number(discount[1].replace(",", ".")), price = Number(discount[2].replace(",", "."));
    const delta = Math.round(price * p) / 100;
    const result = t.includes("подорож") ? price + delta : price - delta;
    return `Рассуждаю по шагам:\n\n1. Цена: **${price}**.\n2. ${p}% от цены: ${price} × ${p} ÷ 100 = **${delta}**.\n3. Итог: **${Math.round(result * 100) / 100}**.`;
  }
  const speed = t.match(/(\d+(?:[.,]\d+)?)\s*км\s*(?:за|в)\s*(\d+(?:[.,]\d+)?)\s*(?:час|часа|часов|ч)/);
  if (speed && has(t,"скорост","км/ч","сколько едет","за сколько")) {
    const dist = Number(speed[1].replace(",", ".")), hours = Number(speed[2].replace(",", "."));
    if (hours) return `По шагам: скорость = расстояние ÷ время = ${dist} ÷ ${hours} = **${Math.round(dist / hours * 100) / 100} км/ч**.`;
  }
  if (has(t,"рассуждай по шагам","объясни ход решения","покажи рассуждение")) {
    const topic = cleanTopic(text.replace(/рассуждай по шагам|объясни ход решения|покажи рассуждение/gi, "")) || "задачи";
    return `## Рассуждение по шагам: ${topic}\n\n1. **Что дано:** выписываем факты без догадок.\n2. **Что нужно:** формулируем результат одним предложением.\n3. **Связь:** какое правило соединяет данное и результат.\n4. **Решение:** делаем шаги по одному и проверяем каждый.\n5. **Проверка:** подставляем ответ обратно и смотрим, нет ли противоречия.\n\nПришли саму задачу с числами или текстом — пройду эти шаги на ней.`;
  }
  return null;
}
function decompositionAnswer(text, t) {
  if (!has(t,"разбери задачу","разложи задачу","составь план","план запуска","план развития","как реализовать","дорожная карта")) return null;
  const topic = cleanTopic(text.replace(/разбери задачу|разложи задачу|составь план|план запуска|план развития|как реализовать|дорожная карта/gi, "")) || "твоей задачи";
  const isGame = has(t,"mystery","игра","игр");
  const isTabi = has(t,"tabi","таби","конкурент","чат");
  return `## План: ${topic}\n\n` +
    `1. **Цель одним предложением** — ${isGame ? "игрок быстрее понимает игру и возвращается завтра" : isTabi ? "Tabi отвечает точнее и полезнее без чужих моделей" : "понятный результат для конкретного человека"}.\n` +
    `2. **Минимальная версия** — один главный сценарий от начала до конца, без лишних функций.\n` +
    `3. **Данные и безопасность** — что храним, кто имеет доступ, секреты вне кода.\n` +
    `4. **Проверка** — настоящий телефон и живой адрес, а не только эмуляция.\n` +
    `5. **Ошибки и откат** — понятные сообщения, резервная копия, путь назад.\n` +
    `6. **Рост по одной функции** — измерили результат, потом следующее улучшение.\n\n` +
    `**Главный риск:** сделать много сразу и сломать рабочее. Поэтому сначала надёжность, потом масштаб.`;
}
function smartTextAnswer(text, t) {
  const afterColon = text.includes(":") ? text.slice(text.indexOf(":") + 1).trim() : "";
  if (has(t,"сценарий видео","сценарий ролика","сценарий для видео")) {
    const topic = cleanTopic(afterColon || text.replace(/.*сценарий\s+(?:видео|ролика)?\s*(?:про|о|для)?/i,"")) || "твоей темы";
    return `## Сценарий видео: ${topic}\n\n**0–3 сек, крючок:** «Смотри, что умеет ${topic}» — сразу результат крупным планом.\n**3–10 сек, проблема:** покажи, что было неудобно до этого.\n**10–25 сек, решение:** три шага на настоящих кадрах, без лишних слов.\n**25–35 сек, доказательство:** результат, цифра или реакция.\n**Финал:** один призыв: открыть, попробовать или подписаться.\n\nМузыку бери с понятными правами, кадры — настоящие, а не выдуманные экраны.`;
  }
  if (has(t,"резюме идеи","питч","презентация идеи","опиши идею коротко")) {
    const topic = cleanTopic(afterColon || text) || "идея";
    return `## Резюме идеи\n\n**${topic}** решает понятную проблему простым способом: пользователь получает результат без лишних шагов. Сильная сторона — собственная разработка Tabigat Studio и контроль качества. Первый шаг — маленькая рабочая версия и проверка на настоящих людях, затем рост по одной функции.`;
  }
  if (has(t,"официальное письмо","деловое письмо")) {
    const topic = cleanTopic(afterColon || text) || "вашему вопросу";
    return `## Деловое письмо\n\nЗдравствуйте!\n\nПишу по поводу: ${topic}. Прошу рассмотреть вопрос и сообщить следующий шаг. Готов предоставить дополнительные детали.\n\nС уважением,\nДаниэль\nTabigat Studio\n\n> Скажи адресата и цель точнее — подгоню тон и детали.`;
  }
  if (has(t,"пост для","напиши пост","пост в соц")) {
    const topic = cleanTopic(afterColon || text.replace(/.*пост[^:]*?(про|о|для)?/i,"")) || "нашей новости";
    return `## Пост\n\nУ нас новость: **${topic}** уже в работе Tabigat Studio.\n\nМы делаем своё, честно и по шагам: сначала надёжность, потом рост. Скоро покажем результат на настоящих кадрах.\n\n#TabigatStudio #MysteryWorld #Tabi`;
  }
  if (has(t,"перепиши дружелюбно","сделай дружелюбнее","перепиши вежливо")) {
    if (afterColon.length < 3) return "Пришли текст так: «Перепиши дружелюбно: …».";
    return `## Дружелюбный вариант\n\nПривет! ${afterColon.replace(/^привет[!,. ]*/i,"")} Спасибо, что ты с нами — напиши, если нужна помощь.`;
  }
  if (has(t,"перепиши коротко","сделай короче")) {
    if (afterColon.length < 20) return "Пришли текст так: «Перепиши коротко: …».";
    const first = afterColon.split(/(?<=[.!?])\s+/)[0];
    return `## Коротко\n\n${first}`;
  }
  return null;
}
function studyAnswer(text, t, history) {
  const prevAssistant = [...previousMessages(history)].reverse().find((m) => m.role === "assistant");
  if (prevAssistant && prevAssistant.body.includes("Проверка Tabi:")) {
    const quiz = QUIZZES.find((q) => prevAssistant.body.includes(q.question));
    if (quiz && !has(t,"проверь меня","задай вопрос","викторин")) {
      const ok = quiz.expected.some((word) => t.includes(word));
      return ok
        ? `Верно. ${quiz.hint.replace("Подсказка: ","").replace(/^./, (c) => c.toUpperCase())} Хочешь ещё вопрос — напиши «Проверь меня» и тему.`
        : `Пока не точно. ${quiz.hint} Попробуй ещё раз своими словами.`;
    }
  }
  if (has(t,"проверь меня","задай вопрос","викторина","проверка знаний")) {
    const quiz = QUIZZES.find((q) => q.keys.some((k) => t.includes(k))) || QUIZZES[0];
    return `Проверка Tabi: ${quiz.question}\n\nОтветь своими словами, я проверю и подскажу, если нужно.`;
  }
  if (has(t,"объясни просто","простыми словами","как ребенку","как ребёнку","пример из жизни")) {
    const entry = findKnowledgeSmart(text);
    if (entry) {
      const analogy = SIMPLE_ANALOGIES[entry.title];
      return `## ${entry.title} простыми словами\n\n${entry.text}${analogy ? `\n\n**Пример:** ${analogy}` : ""}\n\nХочешь, проверю тебя одним вопросом по этой теме?`;
    }
    return "Напиши тему так: «Объясни просто, что такое гравитация» — объясню с примером из жизни и без сложных слов.";
  }
  if (has(t,"дай пример","приведи пример","пример пожалуйста")) {
    const entry = findKnowledgeSmart(text);
    if (entry && SIMPLE_ANALOGIES[entry.title]) return `Пример: ${SIMPLE_ANALOGIES[entry.title]}`;
    if (entry) return `Пример по теме «${entry.title}»: ${entry.text.split(".")[0]}.`;
  }
  return null;
}
function contextAnswer(text, t, history) {
  const ctx = contextTopic(history);
  if (!ctx) return null;
  if (has(t,"столица там","а столица","столица этой страны","столица у них")) {
    if (ctx.type === "country") {
      const capital = CAPITALS[ctx.entry.genitive];
      if (capital) return `Столица ${ctx.entry.title.charAt(0).toUpperCase() + ctx.entry.title.slice(1)} — **${capital}**.`;
    }
    if (ctx.type === "knowledge" && ctx.entry.title === "Германия и Бавария") return "Столица Германии — **Берлин**, а столица Баварии — **Мюнхен**.";
  }
  const followUp = /^(а\s+)?(подробнее|почему|как так|пример|а пример|расскажи еще|расскажи ещё|и что дальше|что дальше|а минусы|а плюсы|короче|проще)[?.!]*$/.test(t);
  if (!followUp) return null;
  if (ctx.type === "knowledge") {
    if (t.includes("пример")) {
      const analogy = SIMPLE_ANALOGIES[ctx.entry.title];
      return analogy ? `Пример: ${analogy}` : `Пример по теме «${ctx.entry.title}»: ${ctx.entry.text.split(".")[0]}.`;
    }
    if (t.includes("короче") || t.includes("проще")) return `Коротко про ${ctx.entry.title}: ${ctx.entry.text.replace(/\*\*/g,"").split(".")[0]}.`;
    if (t.includes("минус") || t.includes("плюс")) return `По теме «${ctx.entry.title}» честно: плюс — это уже есть в моей базе и я отвечаю без выдумок; минус — глубже базы я пока не уйду и скажу об этом прямо.`;
    return `Подробнее про **${ctx.entry.title}**:\n\n${ctx.entry.text}\n\nМогу объяснить простыми словами, дать пример или проверить тебя вопросом.`;
  }
  if (ctx.type === "code") {
    return `Продолжаю про **${ctx.entry.title}**:\n\n${ctx.entry.text}\n\nСледующий шаг: проверь на маленьком примере и пришли точную ошибку, если упадёт.`;
  }
  if (ctx.type === "country") {
    const capital = CAPITALS[ctx.entry.genitive];
    return capital ? `Про ${ctx.entry.title}: столица — **${capital}**. Спроси подробнее про страну, язык или города — отвечу из базы или честно скажу, если пока не знаю.` : null;
  }
  return null;
}
function codeSmartAnswer(text, t) {
  if (!has(t,"как","напиши","пример","защитить","защити","исправь","ошибк","код","шаблон","сделай","провер")) return null;
  const tpl = CODE_TEMPLATES.find((c) => c.keys.some((k) => t.includes(k)));
  return tpl ? `## ${tpl.title}\n\n${tpl.text}` : null;
}
function paraphraseAnswer(text, t) {
  if (!has(t,"что такое","что значит","расскажи","объясни","почему","как работает","откуда","зачем","кто такой","кто такая")) return null;
  const entry = findKnowledgeSmart(text);
  return entry ? entry.text : null;
}
// ===== Кормёж Tabi 1.5: супер умный в нашем масштабе =====
// Глубже русский и контекст, многошаговые рассуждения, самопроверка,
// длинные тексты, экзамен, старший разработчик, бизнес и идеи студии.
// Всё собственный код и аккуратная база знаний. Внешних моделей нет.
KNOWLEDGE.push(
  { keys:["черная дыра","чёрная дыра","горизонт событий"], title:"Чёрные дыры", text:"**Чёрная дыра** — область, где гравитация настолько сильна, что изнутри горизонта событий не может выйти даже свет. Мы видим не саму дыру напрямую, а свет и вещество вокруг неё и её влияние на орбиты." },
  { keys:["тектонические плиты","движение материков","литосферные плиты"], title:"Тектонические плиты", text:"Земная кора разделена на **литосферные плиты**, которые медленно движутся. На их границах чаще возникают землетрясения, вулканы и горные цепи." },
  { keys:["парниковый эффект","изменение климата","глобальное потепление"], title:"Парниковый эффект", text:"**Парниковый эффект** — удержание части тепла атмосферой. Без него Земля была бы намного холоднее, но рост концентрации углекислого газа и метана усиливает потепление климата." },
  { keys:["антибиотик","бактерии и вирусы","вирус и бактерия"], title:"Бактерии и вирусы", text:"**Бактерии** — живые одноклеточные организмы, **вирусы** размножаются только внутри клеток. Антибиотики действуют на многие бактерии, но не лечат вирусы; назначать их должен врач." },
  { keys:["днс","dns","доменное имя","как браузер находит сайт"], title:"DNS", text:"**DNS** превращает имя сайта, например example.com, в IP-адрес сервера. Браузер сначала спрашивает DNS, потом подключается к серверу и запрашивает страницу." },
  { keys:["https","шифрование сайта","сертификат сайта","tls"], title:"HTTPS", text:"**HTTPS** шифрует соединение браузера с сайтом через TLS и помогает проверить, что сайт настоящий. Замок в браузере не означает, что сам сайт честный, он говорит о защищённом соединении." },
  { keys:["процессор и видеокарта","cpu и gpu","оперативная память","ram и ssd"], title:"Процессор, память и накопитель", text:"**CPU** выполняет общие инструкции, **GPU** быстро делает много параллельных вычислений для графики и ИИ, **RAM** хранит текущие данные, а **SSD** хранит файлы после выключения." },
  { keys:["вторая мировая война","великая отечественная война"], title:"Вторая мировая война", text:"**Вторая мировая война** шла в 1939–1945 годах и затронула Европу, Африку, Азию и океаны. Она началась с нападения Германии на Польшу и закончилась поражением нацистской Германии и затем Японии." },
  { keys:["высадка на луну","аполлон 11","человек на луне"], title:"Высадка на Луну", text:"20 июля 1969 года модуль **«Аполлона-11»** сел на Луну. Нил Армстронг и Базз Олдрин выходили на поверхность, а Майкл Коллинз оставался на орбите." },
  { keys:["фотосинтез и дыхание","клеточное дыхание"], title:"Фотосинтез и дыхание", text:"При **фотосинтезе** растения запасают энергию света в сахарах и выделяют кислород. При **клеточном дыхании** организмы освобождают энергию из сахаров, обычно используя кислород и выделяя углекислый газ." },
  { keys:["закон сохранения энергии","энергия не исчезает"], title:"Сохранение энергии", text:"**Энергия не создаётся из ничего и не исчезает**: она превращается из одной формы в другую, например электрическая — в свет, движение и тепло." },
  { keys:["сила трения","почему предметы тормозят"], title:"Трение", text:"**Трение** возникает при соприкосновении поверхностей и сопротивляется движению. Оно помогает ходить и тормозить, но также нагревает детали и изнашивает их." },
  { keys:["волна и звук","как распространяется звук","частота звука"], title:"Звук", text:"**Звук** — колебания, которые распространяются в воздухе, воде или твёрдых телах. Частота колебаний влияет на высоту тона, амплитуда — на громкость." },
  { keys:["свет и цвет","почему предметы цветные","спектр света"], title:"Свет и цвет", text:"Предмет кажется цветным, потому что отражает одни длины волн света сильнее других. Белый свет состоит из многих цветов, что видно в радуге и призме." },
  { keys:["кредит и процент","процент по кредиту","долг и переплата"], title:"Кредиты и проценты", text:"При кредите возвращают не только сумму долга, но и проценты за время пользования деньгами. Чем дольше срок и выше ставка, тем больше переплата. Это общее объяснение, а не финансовый совет." },
  { keys:["маркетинг","как продвигать продукт","реклама продукта"], title:"Маркетинг", text:"**Маркетинг** начинается не с рекламы, а с понятной пользы для конкретной аудитории. Сначала проверь, кому продукт нужен и какую проблему решает, потом делай сообщение, канал и измерение результата." },
  { keys:["бизнес модель","как зарабатывает приложение","монетизация"], title:"Бизнес-модель", text:"**Бизнес-модель** отвечает на вопросы: кто платит, за какую пользу, сколько стоит привлечь и обслужить пользователя и почему он останется. Без этих ответов рост может только увеличивать убытки." },
  { keys:["конкурентный анализ","анализ конкурентов","чем мы лучше конкурентов"], title:"Анализ конкурентов", text:"Сравни конкурентов по аудитории, главной пользе, цене, качеству, скорости, доверию и слабому месту. Выигрывает не копия, а ясное отличие, которое пользователь замечает сразу." },
);

CODE_TEMPLATES.push(
  { keys:["ревью кода","code review","проверь архитектуру","архитектурное ревью","старший разработчик"], title:"Ревью как старший разработчик", text:"Проверяю в таком порядке:\n\n1. **Правильность** — главный сценарий, пустые данные, ошибки сети, повторные нажатия.\n2. **Безопасность** — права на сервере, секреты вне кода, XSS, SQL-инъекции, лимиты.\n3. **Данные** — владелец записи, транзакции, индексы, резервные копии и откат.\n4. **Производительность** — лишние запросы, размер файлов, кэш и пагинация.\n5. **Удобство** — телефон, доступность, понятные ошибки, состояние загрузки.\n6. **Тесты** — главный путь, отказ, чужой доступ и граничные значения.\n\nПришли код или описание архитектуры — разберу по этим пунктам и назову главный риск первым." },
  { keys:["модель угроз","threat model","безопасность приложения","защитить приложение"], title:"Модель угроз приложения", text:"## Модель угроз\n\n- **Активы:** аккаунты, личные чаты, память, файлы, деньги и репутация.\n- **Входы:** формы, API, загрузки файлов, ссылки, админка.\n- **Атаки:** перебор паролей, XSS, SQL-инъекции, подмена id, спам, утечка секретов.\n- **Защита:** хэши паролей, HttpOnly-сессии, проверка владельца на сервере, лимиты, аудит, резервные копии.\n- **Проверка:** попробуй чужой id, пустой ввод, огромный ввод и повторный запрос." },
  { keys:["индекс базы","database index","медленный запрос sql","оптимизировать sql"], title:"Индексы базы данных", text:"Индекс ускоряет поиск по часто фильтруемым полям, но замедляет запись и занимает место.\n\n```sql\nCREATE INDEX idx_messages_conv_created\nON messages(conversation_id, created_at);\n```\n\nСначала измерь медленный запрос, потом добавляй индекс под его `WHERE` и `ORDER BY`." },
  { keys:["транзакция","transaction sql","атомарная запись"], title:"Транзакции", text:"**Транзакция** объединяет несколько записей: либо все успешны, либо ни одной. Она нужна, когда нельзя оставить половину операции, например деньги списаны, а заказ не создан." },
  { keys:["доступность сайта","accessibility","a11y","для слабовидящих"], title:"Доступность интерфейса", text:"Проверь: текст читается, кнопки нажимаются пальцем, у картинок есть `alt`, у полей есть подписи, фокус виден с клавиатуры, цвет не единственный способ передать смысл, анимации уважают `prefers-reduced-motion`." },
  { keys:["производительность сайта","ускорить сайт","web performance","медленно грузится сайт"], title:"Производительность сайта", text:"Сначала измерь, потом чини: размер HTML/JS/CSS, тяжёлые картинки, лишние запросы, блокирующие скрипты и кэш. На телефоне проверяй живой адрес и медленную сеть, а не только быстрый компьютер." },
  { keys:["проектирование api","дизайн api","rest api","api дизайн"], title:"Проектирование API", text:"Хороший API: понятные пути, единый формат ошибок, проверка прав на сервере, пагинация списков, лимиты, идемпотентность опасных повторов и версия при ломающих изменениях.\n\n```http\nGET /api/conversations\nPOST /api/chat\n```" },
  { keys:["инцидент","сайт упал","production упал","авария на сервере"], title:"Разбор инцидента", text:"1. Останови вред: откат или выключение сломанной функции.\n2. Сообщи честно, что случилось и что уже сделано.\n3. Найди первое изменение перед аварией и точную ошибку в логах.\n4. Исправь одну причину, проверь живой адрес и соседние сценарии.\n5. Запиши урок и тест, чтобы авария не повторилась." },
  { keys:["создать сайт","сделать сайт","сайт по описанию","веб приложение","веб-приложение","создать приложение"], title:"Создание сайтов и приложений в Tabi", text:"Нажми кнопку **«Сайт»** внизу чата или напиши `/site описание`. Я соберу готовый HTML/CSS/JS в предпросмотре внутри чата, дам скачать файл и открыть предпросмотр.\n\nШаблоны: лендинг, игра, калькулятор, список задач и сайт студии. Это собственный конструктор Tabi в браузере, без внешних моделей." },
  { keys:["наши голоса","голос малика","голос даниэля","фирменный голос","голоса tabigat","голоса студии"], title:"Наши голоса Tabigat Studio", text:"У меня теперь **совершенно новый собственный голос**: синтезатор речи прямо в браузере на Web Audio — русские фонемы, форманты, ритм и интонация, а не голос устройства. В **«Настройки» → «Какой голос»** можно выбрать наш голос или голос устройства. Пресеты нашего синтезатора: **«Малик молодой»**, **«Таби дружелюбный»** и **«Даниэль руководитель»**, с кнопкой «Послушать» и автоозвучкой ответов.\n\nЧестно: собственный голос звучит как робот, это не клонирование настоящего голоса и не нейросеть, качество ниже голоса устройства." },
  { keys:["плагины tabi","плагины таби","инструменты tabi","панель плагинов"], title:"Плагины Tabi", text:"Открой **«Настройки» → «Плагины Tabi»**. Там включаются и выключаются свои инструменты: код, картинки, видео, музыка, голос, память, сайты/приложения, математика и тексты.\n\nВыключенный плагин честно не работает, и я скажу об этом. Это не чужие подключения, а собственные инструменты Tabi." },
  { keys:["4k видео","видео 4k","качество видео","720p","1080p","ultra hd"], title:"Видео Tabi до 4K", text:"Открой **«Настройки» → «Студия Tabi» → «Качество видео»**. Есть **720p**, **1080p** и **4K Ultra HD**.\n\nДля широкого 16:9 это 1280×720, 1920×1080 и **3840×2160**; для вертикального 9:16 — 720×1280, 1080×1920 и **2160×3840**; для квадрата 1:1 — 720×720, 1080×1080 и **2160×2160**. Сцены и монтаж создаются прямо в браузере, без внешних моделей, результат можно посмотреть и скачать.\n\nЧестно: 4K даёт большой файл и сильную нагрузку. Телефон может нагреться, запись может тормозить, а браузер может отказаться записывать 4K или снизить плавность. Тогда выбери 1080p." },
);

QUIZZES.push(
  { keys:["германия","бавария"], question:"Какая столица Германии и какая столица Баварии?", expected:["берлин","мюнхен"], hint:"Подсказка: Берлин и Мюнхен." },
  { keys:["интернет","dns","https"], question:"Что делает DNS и зачем нужен HTTPS?", expected:["адрес","шифр"], hint:"Подсказка: DNS находит адрес, HTTPS шифрует соединение." },
  { keys:["безопасность приложения","xss"], question:"Почему пользовательский текст нельзя вставлять через innerHTML?", expected:["xss","скрипт","html"], hint:"Подсказка: чужой HTML может выполнить скрипт." },
  { keys:["космос","луна"], question:"Почему Луна светит и от чего зависят её фазы?", expected:["отража","солн"], hint:"Подсказка: Луна отражает солнечный свет." },
  { keys:["бизнес","монетизация"], question:"Какие три вопроса задаёт бизнес-модель?", expected:["платит","польза","стоит"], hint:"Подсказка: кто платит, за какую пользу и сколько стоит обслуживание." },
);

const FALSE_PREMISES = [
  { keys:["столица австралии сидней","сидней столица австралии"], text:"Тут поправлю: столица Австралии — **Канберра**, а Сидней — крупнейший город страны." },
  { keys:["солнце вращается вокруг земли","солнце крутится вокруг земли"], text:"Тут поправлю: **Земля вращается вокруг Солнца**, а смена дня и ночи происходит из-за вращения Земли вокруг своей оси." },
  { keys:["луна светит сама","луна сама светится"], text:"Тут поправлю: Луна в основном **отражает солнечный свет**, а не светит сама как звезда." },
  { keys:["антибиотики лечат вирусы","антибиотик от вируса"], text:"Тут поправлю: антибиотики действуют на многие бактерии, но **не лечат вирусы**. Лечение назначает врач." },
  { keys:["chatgpt внутри tabi","в tabi chatgpt","таби это chatgpt"], text:"Тут поправлю честно: внутри Tabi нет ChatGPT и нет чужих моделей. Мой мозг — собственный код Tabigat Studio, база знаний, шаблоны и память." },
];

function falsePremiseAnswer(t) {
  const hit = FALSE_PREMISES.find((x) => x.keys.some((k) => t.includes(k)));
  return hit ? hit.text : null;
}
function splitSentences(body) {
  return String(body || "").replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 18);
}
function longTextBody(text, history) {
  const afterColon = text.includes(":") ? text.slice(text.indexOf(":") + 1).trim() : "";
  if (afterColon.length >= 240) return afterColon;
  const quoted = text.match(/[«"]([\s\S]{240,})[»"]/);
  if (quoted) return quoted[1].trim();
  const prevLong = [...previousMessages(history)].reverse().find((m) => m.role === "user" && String(m.body).length >= 240);
  return prevLong ? String(prevLong.body).replace(/^[^:]{0,80}:\s*/, "").trim() : "";
}
function analyzeLongText(text, t, history) {
  const wants = has(t,"проанализируй текст","анализ текста","главное из текста","вопросы по тексту","о чем этот текст","о чём этот текст","выдели главное","разбери текст");
  const body = longTextBody(text, history);
  if (!wants && body.length < 700) return null;
  if (body.length < 240) return "Пришли длинный текст так: «Проанализируй текст: …». Я выделю главное, ключевые слова, числа и вопросы по тексту, не добавляя фактов от себя.";
  const sentences = splitSentences(body);
  const freq = new Map();
  for (const word of norm(body).replace(/[^a-zа-я0-9 ]/gi, " ").split(" ")) {
    const stem = stemLite(word);
    if (stem.length >= 4) freq.set(stem, (freq.get(stem) || 0) + 1);
  }
  const keywords = [...freq.entries()].sort((a,b) => b[1]-a[1]).slice(0, 8).map(([w]) => w);
  const scored = sentences.map((s, i) => {
    const words = tokensLite(s);
    let score = keywords.reduce((sum, k) => sum + (words.has(k) ? 2 : 0), 0);
    if (/\d/.test(s)) score += 2;
    if (i === 0 || i === sentences.length - 1) score += 1;
    return { s, score, i };
  }).sort((a,b) => b.score-a.score).slice(0, 4).sort((a,b) => a.i-b.i);
  const numbers = [...new Set(body.match(/\b\d+(?:[.,]\d+)?(?:\s?(?:%|км|м|кг|г|лет|года|год|человек|пользователей))?/gi) || [])].slice(0, 10);
  const names = [...new Set(body.match(/\b[А-ЯЁ][а-яё]{2,}(?:\s[А-ЯЁ][а-яё]{2,})?/g) || [])].slice(0, 10);
  return "## Анализ текста Tabi 1.5\n\n" +
    `Объём: примерно **${body.split(/\s+/).length} слов**, предложений: **${sentences.length}**.\n\n` +
    "### Главное\n" + scored.map((x) => "- " + x.s).join("\n") + "\n\n" +
    (keywords.length ? `### Ключевые слова\n${keywords.join(", ")}\n\n` : "") +
    (numbers.length ? `### Числа и даты из текста\n${numbers.join(", ")}\n\n` : "") +
    (names.length ? `### Имена и названия\n${names.join(", ")}\n\n` : "") +
    "### Вопросы по тексту\n" +
    "1. Какая главная мысль автора и каким предложением она доказана?\n" +
    "2. Какие факты можно проверить отдельно, а какие являются мнением?\n" +
    "3. Что изменится, если убрать самое важное число или пример?\n\n" +
    "> Я выделил это из твоего текста и не добавлял внешних фактов. Спроси по тексту точнее — отвечу фрагментом из него.";
}
function answerFromLongText(text, t, history) {
  if (!has(t,"по тексту","в тексте","из текста","согласно тексту","что сказано")) return null;
  const body = longTextBody("", history);
  if (body.length < 240) return "Сначала пришли длинный текст, потом спроси по нему. Я отвечу только тем, что есть в тексте.";
  const qWords = [...tokensLite(text)].filter((w) => !["текст","сказан","согласн","вопрос"].includes(w));
  const ranked = splitSentences(body).map((s) => {
    const words = tokensLite(s);
    return { s, score: qWords.reduce((sum,w) => sum + (words.has(w) ? 1 : 0), 0) };
  }).sort((a,b) => b.score-a.score);
  if (!ranked.length || ranked[0].score === 0) return "В присланном тексте прямого ответа на это я не нашёл, выдумывать не буду. Переформулируй вопрос словами из текста.";
  return `По тексту:\n\n> ${ranked[0].s}` + (ranked[1] && ranked[1].score > 0 ? `\n\nЕщё связанное место:\n\n> ${ranked[1].s}` : "");
}
function selfCheckAnswer(text, t, history) {
  if (!has(t,"проверь свой ответ","проверь себя","ты уверен","найди слабые места","проверь предыдущий ответ","самопроверка")) return null;
  const prev = [...previousMessages(history)].reverse().find((m) => m.role === "assistant");
  if (!prev) return "Пока нечего проверять: сначала задай вопрос, потом напиши «Проверь свой ответ».";
  const body = String(prev.body || "");
  const claims = splitSentences(body.replace(/[#>*`]/g, "")).slice(0, 4);
  const risks = [];
  if (/\d/.test(body)) risks.push("Есть числа: их надо пересчитать или сверить с исходными данными.");
  if (has(norm(body),"всегда","никогда","точно","гарантир")) risks.push("Есть сильные слова вроде «всегда» или «точно»: нужен контрпример или оговорка.");
  if (has(norm(body),"честно","пока не знаю","вне базы")) risks.push("Я честно обозначил границу базы, это сильная сторона, но ответ может быть неполным.");
  if (body.length > 900) risks.push("Ответ длинный: главная мысль может теряться, полезно попросить короткую версию.");
  if (!risks.length) risks.push("Явных противоречий внутри ответа не вижу, но внешние факты всё равно лучше сверять с надёжным источником.");
  return "## Самопроверка Tabi\n\n" +
    (claims.length ? "Главные утверждения прошлого ответа:\n" + claims.map((s) => "- " + s).join("\n") + "\n\n" : "") +
    "Слабые места и проверки:\n" + risks.map((s) => "- " + s).join("\n") +
    "\n\n**Вывод:** я не буду защищать ответ из гордости. Если найдёшь ошибку, напиши «Поправка: …», и я сохраню исправление в твою память.";
}
function complexReasoningAnswer(text, t) {
  const sequential = t.match(/(?:цена|число|сумма)?\s*(\d+(?:[.,]\d+)?).*?(?:сначала|потом).*?([+-]?\d+(?:[.,]\d+)?)\s*%.*?(?:затем|потом|после).*?([+-]?\d+(?:[.,]\d+)?)\s*%/);
  if (sequential && has(t,"процент","скидк","подорож","подешев","измен")) {
    let value = Number(sequential[1].replace(",", "."));
    const steps = [`Начало: **${value}**.`];
    for (const raw of [sequential[2], sequential[3]]) {
      const p = Number(raw.replace(",", "."));
      const signed = t.includes("скид") || t.includes("подешев") ? -Math.abs(p) : p;
      const before = value;
      value = Math.round(value * (1 + signed / 100) * 100) / 100;
      steps.push(`${before} ${signed >= 0 ? "+" : "−"} ${Math.abs(signed)}% = **${value}**.`);
    }
    steps.push("Проверка: проценты считаются от новой суммы на каждом шаге, поэтому складывать их напрямую нельзя.");
    return "## Многошаговое рассуждение\n\n" + steps.map((s,i) => `${i+1}. ${s}`).join("\n");
  }
  const together = t.match(/один.*?(\d+(?:[.,]\d+)?)\s*(?:час|часа|часов).*?другой.*?(\d+(?:[.,]\d+)?)\s*(?:час|часа|часов)/);
  if (together && has(t,"вместе","вдвоем","вдвоём","работ")) {
    const a = Number(together[1].replace(",", ".")), b = Number(together[2].replace(",", "."));
    if (a > 0 && b > 0) {
      const result = Math.round((a*b/(a+b))*100)/100;
      return `## Задача на совместную работу\n\n1. Первый за час делает 1/${a} работы.\n2. Второй за час делает 1/${b} работы.\n3. Вместе за час: 1/${a} + 1/${b}.\n4. Время вместе: **${result} часа**.\n\nПроверка: вместе быстрее, чем каждый по отдельности.`;
    }
  }
  const meeting = t.match(/(\d+(?:[.,]\d+)?)\s*км\/ч.*?(\d+(?:[.,]\d+)?)\s*км\/ч.*?(\d+(?:[.,]\d+)?)\s*км/);
  if (meeting && has(t,"навстречу","встрет","расстояние")) {
    const v1 = Number(meeting[1].replace(",", ".")), v2 = Number(meeting[2].replace(",", ".")), dist = Number(meeting[3].replace(",", "."));
    if (v1+v2 > 0) return `## Встречное движение\n\n1. Скорость сближения: ${v1} + ${v2} = **${v1+v2} км/ч**.\n2. Время встречи: ${dist} ÷ ${v1+v2} = **${Math.round(dist/(v1+v2)*100)/100} часа**.\n\nПроверка: за это время вместе они пройдут исходное расстояние.`;
  }
  if (has(t,"если все","можно ли утверждать","следует ли","логически")) {
    return "## Проверка логики\n\n1. Выпиши посылки отдельно от вывода.\n2. Проверь слова «все», «некоторые» и «ни один»: они меняют силу утверждения.\n3. Ищи контрпример: один настоящий контрпример ломает общий вывод.\n4. Не путай «после этого» и «из-за этого».\n\nПришли утверждение целиком — разберу, следует ли вывод.";
  }
  return null;
}
function businessAnswer(text, t) {
  const unit = t.match(/(\d+(?:[.,]\d+)?)\s*(?:пользователей|клиентов).*?(\d+(?:[.,]\d+)?)\s*(?:евро|€|руб).*?(?:расход|затрат|стоит).*?(\d+(?:[.,]\d+)?)/);
  if (has(t,"юнит эконом","юнит-экономик","посчитай бизнес","окупаемост") && unit) {
    const users = Number(unit[1].replace(",", ".")), price = Number(unit[2].replace(",", ".")), cost = Number(unit[3].replace(",", "."));
    const revenue = users * price;
    return `## Юнит-экономика по шагам\n\n1. Пользователей: **${users}**.\n2. Доход: ${users} × ${price} = **${revenue}**.\n3. Расходы из твоего условия: **${cost}**.\n4. Остаток до налогов и прочих затрат: **${revenue-cost}**.\n\nПроверка: если привлечение одного пользователя дороже цены, рост числа пользователей сам по себе не спасёт.`;
  }
  if (has(t,"юнит эконом","юнит-экономик","окупаемост","сколько брать за подписку","какую цену поставить")) {
    return "## Юнит-экономика Tabi\n\nПосчитай по шагам:\n\n1. **Цена** одного платящего пользователя в месяц.\n2. **Переменные расходы** на пользователя: сервер, база, поддержка, комиссии.\n3. **Привлечение**: сколько стоит привести одного платящего.\n4. **Удержание**: сколько месяцев он в среднем остаётся.\n\nФормула: ценность пользователя ≈ (цена − переменные расходы) × месяцы − стоимость привлечения.\n\nПришли числа так: «100 пользователей, цена 5 евро, расходы 200 евро» — посчитаю и проверю.";
  }
  if (has(t,"swot","сильные и слабые стороны","стратегия студии","бизнес план","бизнес-план")) {
    return "## Стратегия Tabigat Studio\n\n| Сильные стороны | Слабые стороны |\n|---|---|\n| Свои проекты и независимый Tabi | Маленькая команда и время |\n| Быстрые обновления и прямая связь с игроками | Общие знания Tabi пока уже, чем у гигантов |\n\n| Возможности | Риски |\n|---|---|\n| Личный ИИ, игры и сайт одной студии | Сломать рабочее большим обновлением |\n| Плагины и конструктор сайтов внутри Tabi | Зависимость от платформ публикации |\n\n**Следующий шаг:** одна измеримая цель на неделю, проверка на настоящем телефоне и честный отчёт без выдумок.";
  }
  if (has(t,"как заработать","монетизация tabi","монетизация таби","платная подписка tabi")) {
    return "## Монетизация Tabi честно\n\n1. Бесплатный вход, чтобы люди попробовали чат, память и генераторы.\n2. Платный плюс за больше лимитов, длинные тексты, сайты/приложения и приоритетные обновления.\n3. Владельцу и команде — без лимита.\n4. Не продавать чужие модели как свои и не обещать нейросетевое видео, если генератор процедурный.\n\nСначала польза и удержание, потом цена.";
  }
  return null;
}
function examAnswer(text, t, history) {
  const prevAssistant = [...previousMessages(history)].reverse().find((m) => m.role === "assistant");
  if (prevAssistant && prevAssistant.body.includes("Экзамен Tabi:")) {
    const topicLine = prevAssistant.body.split("\n")[0];
    const quiz = QUIZZES.find((q) => prevAssistant.body.includes(q.question)) || QUIZZES[0];
    const others = QUIZZES.filter((q) => q !== quiz).slice(0, 2);
    const exam = [quiz, ...others];
    const answerParts = text.split(/\n|;|\d+[.)]/).map((s) => norm(s)).filter(Boolean);
    let score = 0;
    const lines = exam.map((q, i) => {
      const part = answerParts[i] || t;
      const ok = q.expected.some((word) => part.includes(word));
      if (ok) score += 1;
      return `${i+1}. ${ok ? "Верно" : "Пока не точно"} — ${q.hint.replace("Подсказка: ","")}`;
    });
    return `## Результат экзамена\n\n${lines.join("\n")}\n\nИтог: **${score} из ${exam.length}**. ${score === exam.length ? "Сильно. Следующий уровень — объяснить тему своими словами без подсказок." : "Повтори слабые места и попроси новый экзамен, я задам вопросы ещё раз."}`;
  }
  if (has(t,"экзамен","проверь меня по","три вопроса","3 вопроса","контрольная")) {
    const first = QUIZZES.find((q) => q.keys.some((k) => t.includes(k))) || QUIZZES[0];
    const exam = [first, ...QUIZZES.filter((q) => q !== first).slice(0, 2)];
    return `Экзамен Tabi: ${first.question}\n\nОтветь на три вопроса по номерам:\n` +
      exam.map((q,i) => `${i+1}. ${q.question}`).join("\n") +
      "\n\nЯ проверю каждый ответ и честно покажу слабые места.";
  }
  if (has(t,"карточки для запоминания","флешкарточки","карточки по теме")) {
    const entry = findKnowledgeSmart(text);
    if (entry) return `## Карточки: ${entry.title}\n\n**Вопрос:** Что главное нужно знать про ${entry.title.toLowerCase()}?\n**Ответ:** ${entry.text.replace(/\*\*/g,"").split(".")[0]}.\n\n**Вопрос:** Как объяснить это простыми словами?\n**Ответ:** ${SIMPLE_ANALOGIES[entry.title] || "Своими словами, с одним примером из жизни."}`;
  }
  return null;
}
function conversationSummaryAnswer(text, t, history) {
  if (!has(t,"что мы обсуждали","кратко наш разговор","итог разговора","резюме разговора")) return null;
  const prev = previousMessages(history).filter((m) => m.role === "user").slice(-6);
  if (!prev.length) return "Мы только начали разговор. Задай первый вопрос, и я смогу подвести итог.";
  return "## Что мы обсуждали\n\n" + prev.map((m) => "- " + String(m.body).slice(0, 140)).join("\n") +
    "\n\nМогу продолжить с последнего пункта, сделать план или проверить мой прошлый ответ.";
}
function seniorDevAnswer(text, t) {
  if (has(t,"ревью архитектуры","архитектурное ревью","как старший разработчик","senior review","проверь проект как разработчик")) {
    const tpl = CODE_TEMPLATES.find((c) => c.title === "Ревью как старший разработчик");
    return `## ${tpl.title}\n\n${tpl.text}`;
  }
  if (has(t,"спроектируй приложение","архитектура приложения","как построить приложение","технический план приложения")) {
    return "## Архитектура приложения по надёжности\n\n1. **Интерфейс:** один главный экран, мобильная компоновка, состояния загрузки и ошибки.\n2. **API:** проверка входа и владельца записи на сервере, единый формат ошибок, лимиты.\n3. **База:** таблицы пользователей, сессий, данных и аудита; индексы под частые запросы.\n4. **Безопасность:** хэши паролей, HttpOnly-сессии, секреты вне кода, защита от XSS и SQL-инъекций.\n5. **Тесты:** главный сценарий, чужой доступ, пустые данные, повторный запрос.\n6. **Публикация:** резервная копия, живой адрес, настоящий телефон, путь отката.\n\nСкажи, какое приложение строим, и я разложу таблицы, экраны и API по шагам.";
  }
  return null;
}
function pluginGateAnswer(t, plugins) {
  if (!plugins) return null;
  const off = (name) => plugins[name] === false;
  const deny = (label) => `Плагин **«${label}»** сейчас выключен в настройках Tabi, поэтому честно не работаю с ним. Включи его в **«Настройки» → «Плагины Tabi»**, и я продолжу.`;
  if (off("memory") && has(t,"запомни","поправка","что ты помнишь","моя память")) return deny("Память");
  if (off("sites") && has(t,"создай сайт","сделай сайт","создать сайт","веб приложение","веб-приложение","/site","/app")) return deny("Сайты и приложения");
  if (off("code") && has(t,"код","javascript","html","css","sql","worker","функци","ошибк в коде","программ")) return deny("Код");
  if (off("math") && has(t,"сколько будет","посчитай","процент","уравнение","корень из","среднее чисел")) return deny("Математика");
  if (off("texts") && has(t,"исправь текст","заголовок","напиши письмо","напиши пост","сценарий","сократи текст","расширь текст")) return deny("Тексты");
  if (off("images") && has(t,"картинк","нарисуй","изображение")) return deny("Картинки");
  if (off("video") && has(t,"видео","ролик","монтаж")) return deny("Видео");
  if (off("music") && has(t,"музык","трек","песн","мелоди")) return deny("Музыка");
  if (off("voice") && has(t,"озвучь","голосом","автоозвучк","выбор голоса")) return deny("Голос");
  return null;
}



// ===== Кормёж Tabi 1.5: уровень мечты «Astra + Fable» в нашем масштабе =====
// Цель Даниэля: как ChatGPT 6.3 Astra и Claude Fable 5.2 по силе текстов,
// кода, рассуждений и аккуратности. Честно: это мечта и направление роста,
// а не равенство большим моделям. Внешних моделей здесь нет.
KNOWLEDGE.push(
  { keys:["chatgpt 6.3","astra","астра","claude fable","fable 5.2","фейбл","как chatgpt 6","уровень мечты"], title:"Tabi 1.5 и уровень мечты", text:"**Tabi 1.5** — наш шаг к уровню мечты, который Даниэль назвал «как ChatGPT 6.3 Astra и Claude Fable 5.2»: сильные тексты, код, рассуждения и аккуратность.\n\nЧестно: Tabi не равен большим моделям и не использует их внутри. Это собственный мозг Tabigat Studio: база знаний, шаблоны, рассуждение по шагам, самопроверка и память. Чем больше кормёж, тем ближе наш масштаб к мечте." },
  { keys:["критическое мышление","как думать критически"], title:"Критическое мышление", text:"**Критическое мышление** — проверять утверждения, а не верить на слово: кто источник, какие доказательства, что может быть неверно, есть ли другое объяснение и какой вывод следует из фактов, а не из эмоций." },
  { keys:["логическая ошибка","ошибки мышления","когнитивное искажение"], title:"Ошибки мышления", text:"Частые ошибки мышления: подмена причины совпадением, обобщение по одному примеру, спор с выдуманной версией чужой мысли и вера только в удобные факты. Лекарство — контрпример и проверка источника." },
  { keys:["вероятность","шанс события","теория вероятностей"], title:"Вероятность", text:"**Вероятность** измеряет шанс от 0 до 1, или от 0% до 100%. Независимые события перемножаются: два раза подряд выпадет орёл с шансом 1/2 × 1/2 = 1/4, то есть 25%." },
  { keys:["статистика","среднее и медиана","медиана"], title:"Статистика", text:"**Среднее** складывает все числа и делит на их количество, а **медиана** — среднее по порядку значение. Медиана устойчивее к выбросам: одно огромное число сильно тянет среднее, но почти не двигает медиану." },
  { keys:["экономика","спрос и предложение","рынок"], title:"Экономика", text:"**Спрос** — сколько люди готовы купить по цене, **предложение** — сколько готовы продать. Цена часто движется туда, где спрос и предложение встречаются, но на неё влияют конкуренция, дефицит и доверие." },
  { keys:["инфляция","почему растут цены"], title:"Инфляция", text:"**Инфляция** — общее роста цен со временем: на те же деньги можно купить меньше. Причины бывают разные: спрос выше предложения, дорожает сырьё и энергия, меняется денежная политика." },
  { keys:["сложный процент","проценты на проценты"], title:"Сложный процент", text:"**Сложный процент** начисляется не только на начальную сумму, но и на уже накопленные проценты. Поэтому время работает сильнее, чем кажется: рост ускоряется как снежный ком." },
  { keys:["психология","привычки человека","как формируются привычки"], title:"Привычки", text:"Привычка держится на петле: сигнал → действие → награда. Чтобы изменить привычку, легче поменять сигнал и сделать нужное действие маленьким и лёгким, чем полагаться только на силу воли." },
  { keys:["сон","здоровый сон","сколько спать"], title:"Сон", text:"Взрослым обычно нужно около 7–9 часов сна. Регулярное время подъёма, темнота и прохлада в комнате и меньше яркого экрана перед сном помогают засыпать. Это общее объяснение, а не медицинский совет." },
  { keys:["питание","здоровое питание","белки жиры углеводы"], title:"Питание", text:"Пища даёт энергию и строительный материал: белки для тканей, жиры для гормонов и энергии, углеводы как топливо, а вода, клетчатка, витамины и минералы поддерживают работу организма. Разнообразие обычно важнее одной «супер-еды»." },
  { keys:["спорт","тренировка","физическая активность"], title:"Спорт", text:"Регулярное движение укрепляет сердце, мышцы и настроение. Начинать лучше постепенно, с разминкой и отдыхом, а нагрузку повышать маленькими шагами. При боли или болезни нужна консультация врача." },
  { keys:["история человечества","древние цивилизации"], title:"Древние цивилизации", text:"Первые большие цивилизации выросли у рек: Египет у Нила, Месопотамия у Тигра и Евфрата, Индия у Инда, Китай у Хуанхэ. Вода давала урожай, а урожай — города, письмо и государства." },
  { keys:["вторая мировая","мировая война"], title:"Вторая мировая война", text:"**Вторая мировая война** шла с 1939 по 1945 год и затронула большую часть мира. Она началась с нападения нацистской Германии на Польшу и закончилась поражением Германии и Японии. Это была самая разрушительная война в истории человечества." },
  { keys:["философия","смысл жизни","что такое сознание"], title:"Философия", text:"**Философия** задаёт глубокие вопросы: что такое сознание, добро, свобода и смысл. У неё нет одного лабораторного ответа, зато она учит точно формулировать вопрос и видеть скрытые допущения." },
  { keys:["этика","что такое добро","моральный выбор"], title:"Этика", text:"**Этика** изучает, как поступать правильно. Разные подходы смотрят на последствия поступка, на долг и правила или на характер человека. Сильный ответ честно называет, кому помогает и кому вредит выбор." },
  { keys:["языкознание","как устроены языки","лингвистика"], title:"Языки мира", text:"В мире тысячи языков. Они различаются звуками, грамматикой и порядком слов, но все умеют выражать мысли, вопросы, прошлое и будущее. Родственные языки происходят от общего предка." },
  { keys:["литература","как читать книги","анализ произведения"], title:"Литература", text:"Сильный разбор книги смотрит на героя и его желание, конфликт, переломные сцены, язык автора и тему — главную мысль, которая остаётся после финала. Пересказ сюжета ещё не анализ." },
  { keys:["искусство","живопись","композиция картины"], title:"Искусство и композиция", text:"В картине работают композиция, свет, цвет и ритм форм. Глаз ведут контраст и линии, а пустое пространство так же важно, как детали: оно даёт главному дышать." },
  { keys:["кинематограф","режиссура","язык кино"], title:"Язык кино", text:"Кино рассказывает планами: общий план показывает место, средний — действие, крупный — эмоцию. Монтаж, звук и паузы между кадрами создают смысл не меньше, чем слова героев." },
  { keys:["архитектура зданий","проектирование зданий"], title:"Архитектура", text:"Хорошее здание соединяет пользу, прочность и красоту. Архитектор думает о свете, движении людей, материалах, климате и о том, как здание будет стареть." },
  { keys:["биология","эволюция","естественный отбор"], title:"Эволюция", text:"**Эволюция** — изменение живых организмов за многие поколения. Наследственные различия, которые помогают выживать и оставлять потомство, постепенно становятся чаще в популяции. Это естественный отбор." },
  { keys:["иммунитет","иммунная система","вакцина"], title:"Иммунитет", text:"**Иммунная система** распознаёт чужие микроорганизмы и борется с ними. Вакцина заранее знакомит иммунитет с безопасной версией угрозы, чтобы при настоящей встрече ответ был быстрее." },
  { keys:["химия","химическая реакция","молекула"], title:"Химия", text:"**Химия** изучает вещества и их превращения. Молекула — группа атомов, соединённых связями; в реакции атомы перестраиваются, но не исчезают." },
  { keys:["физика","законы ньютона","энергия в физике"], title:"Физика", text:"**Физика** описывает движение, силы, энергию и строение материи. Законы Ньютона связывают силу, массу и ускорение, а энергия сохраняется, только меняет форму." },
  { keys:["электричество дома","напряжение и ток","вольт ампер"], title:"Ток и напряжение", text:"Напряжение — как давление воды в трубе, ток — как поток воды, сопротивление — как узкое место. Закон Ома: напряжение = ток × сопротивление." },
  { keys:["климат земли","глобальное потепление","парниковый эффект"], title:"Климат и потепление", text:"Парниковые газы удерживают часть тепла Земли. Сжигание угля, нефти и газа добавляет углекислый газ в атмосферу, поэтому средняя температура планеты растёт, а погода становится экстремальнее." },
  { keys:["океан","морские течения","глубина океана"], title:"Океан", text:"Океан регулирует климат, даёт кислород через фитопланктон и дом огромному числу видов. Течения переносят тепло между экватором и полюсами." },
  { keys:["вулкан","землетрясение","тектонические плиты"], title:"Вулканы и землетрясения", text:"Поверхность Земли состоит из движущихся плит. Где плиты сталкиваются или расходятся, возникают горы, землетрясения и вулканы." },
  { keys:["астрономия","черная дыра","чёрная дыра","звезды и планеты"], title:"Чёрные дыры", text:"**Чёрная дыра** — область, где гравитация так сильна, что даже свет не может вырваться наружу. Вокруг неё вещество нагревается и светится, поэтому учёные видят её тень и окружение." },
  { keys:["программирование","как научиться программировать","алгоритм"], title:"Программирование", text:"**Алгоритм** — точный порядок шагов для решения задачи. Программирование — умение разложить задачу на шаги, выразить их кодом и проверить результат тестами, включая крайние случаи." },
  { keys:["структуры данных","стек и очередь","хеш таблица","хэш таблица"], title:"Структуры данных", text:"Массив хранит порядок, стек работает как стопка тарелок, очередь — как очередь людей, а хеш-таблица быстро находит значение по ключу. Выбор структуры решает скорость программы." },
  { keys:["сложность алгоритма","big o","о большое"], title:"Сложность алгоритма", text:"Сложность показывает, как растёт время работы с размером данных. Бинарный поиск по отсортированному списку — O(log n): каждый шаг отбрасывает половину, поэтому миллион элементов проверяется примерно за 20 шагов." },
  { keys:["кибербезопасность","фишинг","двухфакторная","2fa"], title:"Кибербезопасность", text:"Главные защиты: длинные разные пароли, двухфакторная проверка, обновления и осторожность с ссылками. Фишинг подделывает письма и сайты, чтобы украсть пароль, поэтому адрес проверяют глазами." },
  { keys:["облако","сервер и клиент","как работает сайт"], title:"Как работает сайт", text:"Браузер запрашивает страницу у сервера, сервер или Worker собирает ответ, база хранит данные, а JavaScript на странице делает её живой. HTTPS шифрует дорогу между браузером и сервером." },
  { keys:["дизайн интерфейса","ux дизайн","удобный интерфейс"], title:"Дизайн интерфейса", text:"Удобный интерфейс показывает главное действие сразу, не прячет важное, даёт понятную обратную связь и прощает ошибки. Красота без понятности — только картинка." },
  { keys:["маркетинг","как продвигать продукт","аудитория продукта"], title:"Маркетинг", text:"Маркетинг начинается не с рекламы, а с понимания: кому продукт помогает, какую боль снимает и почему ему доверят. Сначала польза и доверие, потом охваты." },
  { keys:["стартап","бизнес модель","как начать бизнес"], title:"Стартап", text:"Стартап проверяет гипотезу маленькой версией продукта: есть ли люди, которым это нужно, и готовы ли они платить или возвращаться. Сначала доказательства спроса, потом масштаб." },
  { keys:["переговоры","как договариваться","конфликт в команде"], title:"Переговоры", text:"Сильные переговоры отделяют людей от проблемы: понять интерес другой стороны, предложить варианты, где выигрывают оба, и зафиксировать договорённость письменно." },
  { keys:["продуктивность","управление временем","как все успевать","как всё успевать"], title:"Продуктивность", text:"Продуктивность — не делать больше, а делать важное. Помогают короткий список главных дел, блоки времени без отвлечений и честный отказ от лишнего." },
  { keys:["память человека","как запоминать","метод интервалов"], title:"Как запоминать", text:"Память крепнет от повторения с интервалами и от активного вспоминания: закрыть текст и рассказать своими словами полезнее, чем перечитывать десять раз." },
);
CODE_TEMPLATES.push(
  { keys:["рекурс","факториал"], title:"Рекурсия", text:"```javascript\nfunction factorial(n) {\n  if (n <= 1) return 1;          // базовый случай\n  return n * factorial(n - 1);   // шаг к базовому случаю\n}\n```\n\nУ рекурсии всегда два правила: базовый случай и движение к нему, иначе стек переполнится." },
  { keys:["бинарный поиск","binary search"], title:"Бинарный поиск", text:"```javascript\nfunction binarySearch(list, target) {\n  let lo = 0, hi = list.length - 1;\n  while (lo <= hi) {\n    const mid = (lo + hi) >> 1;\n    if (list[mid] === target) return mid;\n    if (list[mid] < target) lo = mid + 1; else hi = mid - 1;\n  }\n  return -1;\n}\n```\n\nРаботает только на отсортированном списке, сложность O(log n)." },
  { keys:["сортировка","отсортировать список","sort"], title:"Сортировка", text:"```javascript\nconst sorted = [...items].sort((a, b) => a.price - b.price);\n```\n\nКопия через `...` защищает исходный список. Для строк по-русски: `a.name.localeCompare(b.name, 'ru')`." },
  { keys:["кэш","кеширование","cache"], title:"Кэш", text:"Кэш хранит готовый ответ, чтобы не считать заново. Главные вопросы кэша: когда данные устаревают и как их сбросить. Для статики помогает версия в имени файла или заголовок Cache-Control." },
  { keys:["очередь задач","фоновая задача","queue"], title:"Очередь задач", text:"Тяжёлую работу выносят из запроса в очередь: запрос быстро отвечает «принято», а работник выполняет задачу позже и повторяет при сбое. Так интерфейс не висит." },
  { keys:["пагинация","страницы списка","pagination"], title:"Пагинация", text:"```sql\nSELECT id, title FROM posts ORDER BY created_at DESC LIMIT ? OFFSET ?;\n```\n\nДля больших списков надёжнее курсор по последнему id, чем большой OFFSET." },
  { keys:["идемпотент","повторный запрос","двойной клик"], title:"Идемпотентность", text:"Идемпотентная операция при повторе даёт тот же результат, а не дубль. Помогает ключ операции: сервер запоминает ключ и второй раз возвращает первый ответ." },
  { keys:["логирование","логи сервера","как писать логи"], title:"Логи", text:"Логируй событие, время, id пользователя и код ошибки, но никогда пароли, токены и секреты. Хороший лог отвечает: что случилось, у кого и как повторить." },
  { keys:["тестирование кода","юнит тест","unit test","как писать тесты"], title:"Тесты", text:"```javascript\nimport assert from 'node:assert';\nassert.equal(add(2, 3), 5);\nassert.equal(add(-1, 1), 0);\n```\n\nТестируй главный сценарий, пустые данные, границы и чужой доступ. Тест, который никогда не падал, ничего не доказывает." },
  { keys:["xss","межсайтовый скриптинг"], title:"Защита от XSS", text:"XSS — когда чужой текст становится кодом на странице. Защита: вставлять текст через `textContent`, а не `innerHTML`, и экранировать всё, что пришло от пользователя." },
  { keys:["csrf","подделка запроса"], title:"Защита от CSRF", text:"CSRF подделывает запрос от имени вошедшего пользователя. Защита: SameSite cookie, проверка Origin и токен формы для важных действий." },
  { keys:["sql инъекц","sql-инъекц","инъекция в базу"], title:"Защита от SQL-инъекций", text:"Никогда не склеивай SQL с вводом пользователя. Только параметры:\n\n```javascript\nawait env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();\n```" },
  { keys:["доступность сайта","a11y","скринридер"], title:"Доступность", text:"Доступный сайт: подписи у полей, видимый фокус, контраст текста, кнопки настоящими `<button>` и управление с клавиатуры. Это помогает всем, не только людям с ограничениями." },
  { keys:["производительность сайта","ускорить сайт","оптимизация загрузки"], title:"Производительность", text:"Сначала измерь, потом чини: тяжёлые картинки, лишний JavaScript и медленные запросы к базе — обычные виновники. Кэш, сжатие и меньше кода дают больше, чем микро-оптимизации." },
);
function astraNumbers(t) {
  return (t.match(/-?\d+(?:[.,]\d+)?/g) || []).map((x) => Number(x.replace(",", ".")));
}
function astraDecisionAnswer(text, t) {
  const nums = astraNumbers(t);
  if (has(t,"сложный процент","сложные проценты") && nums.length >= 3) {
    const [sum, rate, years] = nums;
    const total = sum * Math.pow(1 + rate / 100, years);
    return `## Сложный процент по шагам\n\n1. Начальная сумма: **${sum}**.\n2. Ставка: **${rate}%** в год, срок: **${years}**.\n3. Формула: сумма × (1 + ставка)^срок.\n4. Итог: **${total.toFixed(2)}**, прирост **${(total - sum).toFixed(2)}**.\n\nПроверка: проценты начисляются и на прошлые проценты, поэтому итог больше простого процента.`;
  }
  if (has(t,"точка безубыточности","безубыточность") && nums.length >= 3) {
    const [fixed, price, cost] = nums;
    if (price <= cost) return "Точки безубыточности нет: цена не выше переменных расходов на единицу, каждая продажа не покрывает даже свои расходы. Сначала цена выше или расходы ниже.";
    const units = Math.ceil(fixed / (price - cost));
    return `## Точка безубыточности\n\n1. Постоянные расходы: **${fixed}**.\n2. Вклад одной продажи: ${price} − ${cost} = **${price - cost}**.\n3. Нужно продаж: ${fixed} ÷ ${price - cost} = **${units}**.\n\nПроверка: ${units} продаж дают вклад ${units * (price - cost)}, что покрывает постоянные расходы.`;
  }
  if (has(t,"матрица решения","прими решение","помоги выбрать между","оцени риски","анализ рисков")) {
    return "## Решение по-умному\n\n| Критерий | Вариант А | Вариант Б |\n|---|---|---|\n| Польза | что даёт | что даёт |\n| Цена | время и деньги | время и деньги |\n| Риск | что может пойти не так | что может пойти не так |\n| Обратимость | легко ли откатить | легко ли откатить |\n\nПравило Tabi: сначала надёжность, потом масштаб. Если вариант обратим и дёшев — пробуй маленькой версией и измеряй. Напиши сами варианты, и я заполню таблицу по ним.";
  }
  if (has(t,"корень проблемы","пять почему","5 почему","первопричина","почему так происходит")) {
    return "## Корень проблемы: пять «почему»\n\n1. Что именно сломалось или не нравится? Факт, а не эмоция.\n2. Почему это произошло?\n3. Почему возникла эта причина?\n4. Почему система позволила этому случиться?\n5. Что изменить в системе, чтобы не повторялось?\n\nОписывай проблему одним предложением с фактами, и я пройду цепочку вместе с тобой до корня.";
  }
  if (has(t,"первопринцип","first principles","с нуля рассужд")) {
    return "## Рассуждение от первопринципов\n\n1. Отбрось привычное «так принято».\n2. Что точно известно и проверено?\n3. Из каких частей состоит задача на самом деле?\n4. Собери решение из частей заново, самым простым надёжным способом.\n5. Проверь: где допущение, а где факт?\n\nНазови задачу, и разберём её от фактов, а не от привычек.";
  }
  if (has(t,"оценка ферми","оцени порядок","сколько примерно","прикинь количество")) {
    return "## Оценка порядка величины\n\n1. Разбей неизвестное на части, которые можно прикинуть.\n2. Каждую часть оцени круглым числом, честно назвав допущение.\n3. Перемножь или сложи части.\n4. Проверь результат другим путём: порядок должен совпасть.\n\nТочность здесь не цель: цель — не ошибиться в десять раз. Напиши, что оцениваем.";
  }
  if (has(t,"приоритет задач","что делать сначала","расставь приоритеты","матрица эйзенхауэра")) {
    return "## Приоритеты\n\n1. **Важно и срочно** — делай сейчас.\n2. **Важно, не срочно** — запланируй, здесь живёт рост.\n3. **Срочно, не важно** — быстро или делегируй.\n4. **Не важно и не срочно** — честно убери.\n\nПришли список задач, и я разложу каждую по этим четырём полкам с причиной.";
  }
  if (has(t,"гипотеза","проверь идею","как проверить идею")) {
    return "## Проверка гипотезы\n\n1. **Гипотеза:** если сделаем X, то получим Y, потому что Z.\n2. **Самый дешёвый тест:** маленькая версия, один экран, одна группа людей.\n3. **Метрика успеха:** число, которое заранее считаем победой.\n4. **Срок и стоп-правило:** когда честно признаём, что не сработало.\n\nНапиши идею одной фразой, и я соберу такой тест.";
  }
  return null;
}
function astraCritiqueAnswer(text, t) {
  if (!has(t,"покритикуй","адвокат дьявола","контраргумент","слабые места идеи","найди слабые места","честная критика")) return null;
  return "## Честная критика по-умному\n\n1. **Самая сильная версия идеи:** сначала поймём её честно, без карикатуры.\n2. **Главный риск:** что должно быть правдой, чтобы идея сработала, и насколько это вероятно?\n3. **Контрпример:** где похожая идея уже ломалась?\n4. **Цена ошибки:** что теряем, если неправы, и обратимо ли это?\n5. **Как усилить:** самый дешёвый тест слабого места.\n\nПришли саму идею или текст, и я пройду по этим пяти пунктам конкретно, а не общими словами.";
}
function fableTextAnswer(text, t) {
  if (has(t,"напиши эссе","эссе на тему","сочинение на тему")) {
    const topic = cleanTopic(text.replace(/напиши эссе|эссе|сочинение/i, "").replace(/на тему/i, "")) || "важная тема";
    return `## Эссе: ${topic}\n\nЕсть темы, которые кажутся простыми, пока не попробуешь объяснить их честно. ${topic} — именно такая: за привычными словами скрывается выбор, который каждый делает сам.\n\nС одной стороны, привычный взгляд удобен: он экономит силы и даёт готовые ответы. С другой — удобство легко превращается в слепоту, и человек перестаёт замечать, как меняется мир вокруг него.\n\nСильная позиция рождается не из громких слов, а из проверки: что здесь факт, что мнение, а что просто привычка? Тот, кто задаёт эти вопросы, уже думает самостоятельно.\n\nПоэтому вывод простой: ${topic} требует не готового ответа, а честного разговора с самим собой. И этот разговор стоит начинать рано.`;
  }
  if (has(t,"напиши рассказ","короткий рассказ","историю про")) {
    const topic = cleanTopic(text.replace(/напиши рассказ|короткий рассказ|историю/i, "").replace(/\bпро\b/i, "")) || "маленькое чудо";
    return `## Рассказ: ${topic}\n\nВечером, когда город уже зажигал окна, герой вдруг понял: ${topic} — это не мелочь, а начало. Он остановился посреди улицы, и обычный день впервые за долгое время показался ему важным.\n\nСначала всё шло не так: планы рушились, время убегало, а сомнение шептало, что лучше вернуться домой. Но герой сделал один маленький шаг — именно тот, который откладывал неделями.\n\nИ мир ответил. Не громко и не сразу, а тихо: нужная дверь оказалась открытой, а рядом нашёлся человек, который тоже ждал этого шага.\n\nДомой герой вернулся тем же путём, но уже другим человеком. Иногда история меняется не от больших событий, а от одного честного решения.`;
  }
  if (has(t,"напиши стихотворение","стихотворение про","стихи про","стих про")) {
    const topic = cleanTopic(text.replace(/напиши стихотворение|стихотворение|стихи|стих/i, "").replace(/\bпро\b/i, "")) || "свет";
    return `## Стихотворение: ${topic}\n\nКогда над городом темнеет,\nи тишина идёт по крышам,\n${topic} в сердце тихо греет,\nи голос мечты становится слышен.\n\nМы не сдаёмся на полпути,\nмы держим курс и верим в дело:\nкому дано вперёд идти,\nтот встретит утро смело.`;
  }
  if (has(t,"улучши стиль","отредактируй как редактор","редактура текста","сделай текст красивее")) {
    const body = text.split(/[:\n]/).slice(1).join(" ").trim();
    if (body.length > 20) {
      const clean = body.replace(/\s+/g, " ").replace(/\bочень очень\b/gi, "очень").trim();
      return `## Отредактированный вариант\n\n${clean.charAt(0).toUpperCase() + clean.slice(1)}\n\nЧто я сделал как редактор: убрал повторы и лишние пробелы, сохранил твой смысл и голос. Пришли текст целиком после двоеточия, и я пройдусь глубже: ритм, сильные глаголы, лишние слова.`;
    }
    return "Пришли текст после двоеточия, и я отредактирую как редактор: ритм, сильные глаголы, лишние слова и честная структура, без потери твоего голоса.";
  }
  return null;
}
function feynmanAnswer(text, t) {
  if (!has(t,"метод феймана","объясни как ребенку","объясни как ребёнку","простыми словами как пятилетнему")) return null;
  const entry = findKnowledgeSmart(text);
  if (entry) return `## ${entry.title} простыми словами\n\n${SIMPLE_ANALOGIES[entry.title] || entry.text.replace(/\*\*/g, "")}\n\nТеперь твоя очередь по методу Фейнмана: объясни это мне своими словами в двух предложениях, а я честно покажу, где мысль ещё шатается.`;
  return "По методу Фейнмана: назови тему, я объясню её простыми словами с примером, а потом ты перескажешь своими словами, и мы найдём слабые места.";
}

// ===== Кормёж Tabi 1.5: ещё шире мозг =====
KNOWLEDGE.push(
  { keys:["теорема пифагора","пифагор","гипотенуза"], title:"Теорема Пифагора", text:"В прямоугольном треугольнике квадрат гипотенузы равен сумме квадратов катетов: **c² = a² + b²**. Например, катеты 3 и 4 дают гипотенузу 5, потому что 9 + 16 = 25." },
  { keys:["площадь круга","длина окружности","число пи"], title:"Круг и число π", text:"Длина окружности **C = 2πr**, площадь круга **S = πr²**, где r — радиус, а π ≈ 3,14159. Если радиус удвоить, длина вырастет в 2 раза, а площадь — в 4 раза." },
  { keys:["дроби","как складывать дроби"], title:"Дроби", text:"Дробь показывает часть целого. Чтобы сложить дроби с разными знаменателями, их приводят к общему знаменателю: 1/2 + 1/3 = 3/6 + 2/6 = 5/6." },
  { keys:["бюджет семьи","личный бюджет","как копить деньги"], title:"Бюджет и накопления", text:"Простой бюджет: сначала обязательные расходы, потом накопления, потом желания. Даже маленькая регулярная сумма растёт от привычки и сложного процента. Подушка безопасности обычно — несколько месяцев обязательных расходов, но точная сумма зависит от жизни человека. Это общее объяснение, не финансовый совет." },
  { keys:["налоги","что такое налог"], title:"Налоги", text:"**Налог** — обязательный платёж государству, из которого оплачивают дороги, школы, медицину и безопасность. Виды налогов и ставки сильно различаются по странам, поэтому точные правила смотрят по своей стране." },
  { keys:["мозг человека","как работает мозг","нейроны"], title:"Мозг человека", text:"Мозг состоит из миллиардов нейронов, соединённых синапсами. Память и навыки — это укрепление связей между нейронами, поэтому повторение и сон так важны для учёбы." },
  { keys:["эмоции","как справляться со стрессом","стресс"], title:"Эмоции и стресс", text:"Эмоции — сигналы, а не приказы. При стрессе помогают сон, движение, дыхание с длинным выдохом, разговор с близким человеком и разбиение большой задачи на маленький шаг. Если тяжело долго, важно обратиться к врачу или психологу." },
  { keys:["общение","как слушать человека","активное слушание"], title:"Общение", text:"Активное слушание: не перебивать, пересказать услышанное своими словами и спросить, правильно ли понял. Люди доверяют тем, кто сначала понимает, а потом спорит." },
  { keys:["учить немецкий","немецкий язык","deutsch lernen"], title:"Немецкий язык", text:"Немецкий любят за точные сложные слова и порядок в предложении: глагол часто стоит на втором месте, а в придаточном уходит в конец. Учить лучше короткими фразами из жизни: Guten Morgen — доброе утро, Danke schön — большое спасибо, Wie geht es dir? — как дела?" },
  { keys:["учить английский","английский язык","english learning"], title:"Английский язык", text:"Английский быстрее растёт от коротких ежедневных фраз, а не от редких марафонов: слушай, повторяй вслух и сразу используй в своих предложениях. Hello — привет, Thank you — спасибо, How are you? — как дела?" },
  { keys:["германия","бавария","мюнхен"], title:"Германия и Бавария", text:"**Германия** — страна в центре Европы, столица Берлин. **Бавария** — самая большая по площади земля Германии, её столица Мюнхен, а на юге Баварии стоят Альпы." },
  { keys:["европа","страны европы","столицы европы"], title:"Европа", text:"Европа — часть света с десятками стран и языков. Крупные столицы: Берлин, Париж, Рим, Мадрид, Вена и Варшава. Географию Европы удобно учить по карте и соседям каждой страны." },
  { keys:["горы альпы","альпы","самая высокая гора"], title:"Горы", text:"Альпы тянутся через несколько стран Европы, их высшая точка — Монблан. Самая высокая гора Земли — Эверест в Гималаях, около 8849 метров." },
  { keys:["реки мира","самая длинная река","дунай","рейн"], title:"Реки", text:"Реки несут воду с гор и равнин в моря и озёра, а люди строят города на их берегах. Дунай протекает через многие страны Европы, Рейн — одна из главных рек Германии." },
  { keys:["роботы","робототехника","как устроен робот"], title:"Роботы", text:"Робот соединяет датчики, которые видят мир, программу, которая решает, и моторы, которые действуют. Хороший робот безопасен: он останавливается при ошибке и не вредит людям." },
  { keys:["дизайн игр","как сделать игру","геймдизайн"], title:"Дизайн игр", text:"Хорошая игра даёт ясную цель, честную сложность и награду за усилие. Игрок должен понимать правила за минуту, а мастерство должно расти неделями. Сначала надёжность и удовольствие, потом новые функции." },
  { keys:["шахматы","как играть в шахматы"], title:"Шахматы", text:"В шахматах цель — поставить мат королю соперника. Сила игрока растёт от контроля центра, развития фигур, безопасности короля и расчёта вариантов на несколько ходов вперёд." },
  { keys:["футбол","правила футбола"], title:"Футбол", text:"В футболе две команды по 11 игроков стараются забить мяч в ворота соперника, не играя руками, кроме вратаря в штрафной. Матч обычно длится два тайма по 45 минут." },
  { keys:["теория музыки","ноты и аккорды","гамма в музыке"], title:"Теория музыки", text:"Музыка строится из нот, ритма и гармонии. Гамма — лестница нот тональности, аккорд — несколько нот вместе, а мелодия — история, которую эти ноты рассказывают по очереди." },
  { keys:["сценарий фильма","как написать сценарий"], title:"Сценарий", text:"Сценарий держится на герое, его желании и препятствии. Каждая сцена должна двигать историю или раскрывать героя, иначе её честно вырезают." },
  { keys:["фотография","как фотографировать","композиция фото"], title:"Фотография", text:"Сильное фото: один главный объект, чистый фон, свет сбоку и правило третей — главное не строго в центре. Сначала смысл кадра, потом настройки камеры." },
  { keys:["рисование","как научиться рисовать"], title:"Рисование", text:"Рисование начинается не с таланта, а с наблюдения: формы, пропорции, свет и тень. Короткие ежедневные наброски учат глаз быстрее редких больших работ." },
  { keys:["кулинария","как готовить","базовые блюда"], title:"Кулинария", text:"В готовке решают температура, время и соль. Начинай с простых блюд, пробуй по ходу и записывай, что сработало: так рождается собственный вкус." },
  { keys:["безопасность в интернете для детей","незнакомцы в интернете"], title:"Безопасность онлайн", text:"В интернете нельзя отправлять незнакомцам адрес, школу, фото и пароли. Если сообщение пугает или просит секрет, его показывают взрослому, которому доверяют, и не отвечают." },
  { keys:["экология","защита природы","переработка отходов"], title:"Экология", text:"Экология изучает связи живых существ и среды. Помогают природе простые вещи: меньше лишнего мусора, экономия энергии, уважение к воде и лесам." },
  { keys:["возобновляемая энергия","солнечная энергия","ветровая энергия"], title:"Энергия будущего", text:"Солнце, ветер и вода дают энергию без сжигания топлива. Главная задача — хранить её на ночь и безветрие, поэтому батареи и умные сети так важны." },
  { keys:["самолет","самолёт","как летает самолет","как летает самолёт"], title:"Как летает самолёт", text:"Крыло самолёта создаёт подъёмную силу: воздух над крылом движется быстрее, давление там ниже, и крыло тянет вверх. Двигатели дают скорость, без скорости нет подъёмной силы." },
  { keys:["поезда","железная дорога","как работает поезд"], title:"Поезда", text:"Поезд едет по рельсам с малым трением, поэтому может везти много груза с меньшими затратами энергии, чем грузовики. Электропоезда получают энергию от контактной сети." },
  { keys:["космические ракеты","как работает ракета","полет в космос","полёт в космос"], title:"Ракеты", text:"Ракета летит по закону сохранения импульса: выбрасывает газ назад и движется вперёд. Чтобы выйти на орбиту Земли, нужна скорость около 7,9 км в секунду." },
  { keys:["динозавры","вымирание динозавров"], title:"Динозавры", text:"Динозавры господствовали на Земле больше 160 миллионов лет. Около 66 миллионов лет назад удар астероида и его последствия погубили большинство из них, а птицы — их живые потомки." },
  { keys:["древний египет","пирамиды египта","фараон"], title:"Древний Египет", text:"Древний Египет вырос на берегах Нила. Пирамиды строили как гробницы фараонов, а иероглифы были его письмом, которое учёные расшифровали по Розеттскому камню." },
  { keys:["средневековье","рыцари и замки"], title:"Средневековье", text:"Средневековье в Европе — время замков, рыцарей, монастырей и растущих городов. Печатный станок в конце этой эпохи изменил мир сильнее многих войн." },
  { keys:["изобретения","великие изобретения человечества"], title:"Изобретения", text:"Колесо, письмо, печать, электричество, антибиотики и интернет изменили жизнь человечества. Каждое большое изобретение сначала было маленькой проверкой идеи." },
  { keys:["таблица умножения","как выучить умножение"], title:"Умножение", text:"Умножение — быстрое сложение одинаковых чисел: 4 × 3 значит 4 + 4 + 4 = 12. Таблицу учат короткими повторениями и связями: 6 × 7 = 42." },
  { keys:["время и календарь","почему в году 365 дней","високосный год"], title:"Календарь", text:"Земля делает оборот вокруг Солнца примерно за 365,25 суток. Поэтому каждые четыре года добавляют 29 февраля — високосный год, чтобы календарь не уехал от времён года." },
);
CODE_TEMPLATES.push(
  { keys:["debounce","задержка ввода","поиск с задержкой"], title:"Debounce", text:"```javascript\nfunction debounce(fn, ms = 300) {\n  let timer;\n  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };\n}\n```\n\nПоиск не дёргает сервер на каждую букву, а ждёт паузу в вводе." },
  { keys:["повтор запроса","retry fetch","fetch с повтором"], title:"Fetch с повтором", text:"```javascript\nasync function fetchRetry(url, tries = 3) {\n  for (let i = 0; i < tries; i++) {\n    try { const r = await fetch(url); if (r.ok) return r; } catch {}\n    await new Promise(r => setTimeout(r, 400 * (i + 1)));\n  }\n  throw new Error('Сеть не отвечает');\n}\n```\n\nПовторяй только безопасные запросы, иначе можно создать дубль." },
  { keys:["localstorage","сохранить в браузере","локальное хранилище"], title:"localStorage", text:"```javascript\nlocalStorage.setItem('tabi-theme', 'dark');\nconst theme = localStorage.getItem('tabi-theme');\n```\n\nТуда нельзя класть пароли и токены: любой скрипт страницы их прочитает." },
  { keys:["валидация формы","проверка формы","form validation"], title:"Проверка формы", text:"Проверяй форму и на странице для удобства, и на сервере для безопасности. Клиентскую проверку легко обойти, серверная — настоящая граница." },
  { keys:["websocket","вебсокет","чат в реальном времени"], title:"WebSocket", text:"WebSocket держит открытое соединение, поэтому сервер сам присылает сообщения без опроса. Для чатов нужны ещё авторизация, лимиты и переподключение с паузой." },
  { keys:["регулярное выражение","regex","регулярка"], title:"Регулярные выражения", text:"```javascript\nconst ok = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email);\n```\n\nРегулярка хороша для простой проверки формы, но настоящую почту подтверждает письмо с кодом." },
  { keys:["методы массивов","map filter reduce","массив javascript"], title:"Методы массивов", text:"```javascript\nconst names = users.filter(u => u.active).map(u => u.name);\nconst total = prices.reduce((sum, p) => sum + p, 0);\n```\n\nfilter отбирает, map превращает, reduce сворачивает в одно значение." },
  { keys:["promise all","параллельные запросы","async await"], title:"Async и параллельность", text:"```javascript\nconst [user, posts] = await Promise.all([loadUser(), loadPosts()]);\n```\n\nНезависимые запросы запускай вместе, зависимые — по очереди. Ошибку лови try/catch и показывай человеку понятный текст." },
  { keys:["секреты в коде","env переменные","api ключ хранить"], title:"Секреты и ключи", text:"Ключи живут в секретах сервера, а не в коде и не в браузере. В GitHub секрет не коммитят: если ключ утёк, его сразу отзывают и выпускают новый." },
  { keys:["cors ошибка","что такое cors"], title:"CORS", text:"CORS — правило браузера: страница с одного адреса не читает ответы другого адреса без разрешения сервера. Сервер разрешает только свои адреса, а не все подряд." },
  { keys:["rate limit","лимит запросов","защита от спама запросов"], title:"Лимит запросов", text:"Лимит запросов защищает сервер от спама и случайных циклов: считай запросы пользователя за минуту и честно отвечай 429, когда лимит превышен." },
);
function deepMathAnswer(text, t) {
  const nums = astraNumbers(t);
  if (has(t,"математическое ожидание","ожидаемый выигрыш") && nums.length >= 2) {
    const [chance, win] = nums; const p = chance > 1 ? chance / 100 : chance;
    return `## Математическое ожидание\n\n1. Шанс: **${(p*100).toFixed(1)}%**, выигрыш: **${win}**.\n2. Ожидание = шанс × выигрыш = **${(p*win).toFixed(2)}**.\n\nЭто средний результат на длинной дистанции, а не обещание одного раза.`;
  }
  if (has(t,"теорема байеса","байес","вероятность после теста") ) {
    return "## Теорема Байеса простыми словами\n\nНовое доказательство обновляет старую уверенность, но не заменяет её полностью. Если событие редкое, даже точный тест даёт много ложных тревог. Порядок честного расчёта: сначала базовая частота, потом точность теста, потом обновлённая вероятность.";
  }
  if (has(t,"платеж по кредиту","платёж по кредиту","аннуитет") && nums.length >= 3) {
    const [sum, rate, months] = nums; const r = rate / 100 / 12;
    const pay = r === 0 ? sum / months : sum * r / (1 - Math.pow(1 + r, -months));
    return `## Платёж по кредиту\n\n1. Сумма: **${sum}**, ставка: **${rate}%** в год, срок: **${months}** месяцев.\n2. Ежемесячный платёж: **${pay.toFixed(2)}**.\n3. Всего выплат: **${(pay*months).toFixed(2)}**, переплата **${(pay*months-sum).toFixed(2)}**.\n\nЭто расчёт без комиссий и страховок, не финансовый совет.`;
  }
  if (has(t,"изменение в процентах","на сколько процентов вырос","на сколько процентов упал") && nums.length >= 2) {
    const [a,b] = nums; if (!a) return "От нуля процентное изменение не считают: сначала нужно ненулевое начальное значение.";
    return `## Изменение в процентах\n\nОт **${a}** до **${b}**: (${b} − ${a}) ÷ ${a} × 100 = **${(((b-a)/a)*100).toFixed(2)}%**.`;
  }
  if (has(t,"площадь прямоугольника","периметр прямоугольника") && nums.length >= 2) {
    const [a,b]=nums; return `Прямоугольник ${a} × ${b}: площадь **${a*b}**, периметр **${2*(a+b)}**.`;
  }
  if (has(t,"скорость время расстояние","сколько ехать","время в пути") && nums.length >= 2) {
    const [dist,speed]=nums; if(!speed) return "Скорость не может быть нулём.";
    return `Расстояние **${dist}** при скорости **${speed}**: время = ${dist} ÷ ${speed} = **${(dist/speed).toFixed(2)}** часа, то есть примерно **${Math.round(dist/speed*60)}** минут.`;
  }
  if (has(t,"цельсий в фаренгейт","фаренгейт в цельсий","переведи температуру") && nums.length >= 1) {
    const c=nums[0]; return `**${c} °C** = **${(c*9/5+32).toFixed(1)} °F**. Обратно: °C = (°F − 32) × 5 ÷ 9.`;
  }
  return null;
}
function debateAnswer(text, t) {
  if (!has(t,"за и против","аргументы за и против","обе стороны","дебаты на тему")) return null;
  const topic = cleanTopic(text.replace(/за и против|аргументы|обе стороны|дебаты/i,"").replace(/на тему/i,"")) || "этой темы";
  return `## За и против: ${topic}\n\n**Сильнейшие аргументы за:** польза для людей, свобода выбора, развитие и новые возможности.\n\n**Сильнейшие аргументы против:** риски, цена ошибки, несправедливость для тех, кто не готов, и побочные эффекты.\n\n**Честный вывод:** спор решают не громкие слова, а доказательства: что измерено, у кого сработало и какой риск мы готовы принять. Напиши свою позицию, и я проверю её самым сильным контраргументом.`;
}
function analogyAnswer(text, t) {
  if (!has(t,"придумай аналогию","объясни через аналогию","на что это похоже")) return null;
  const entry = findKnowledgeSmart(text);
  if (entry && SIMPLE_ANALOGIES[entry.title]) return `## Аналогия: ${entry.title}\n\n${SIMPLE_ANALOGIES[entry.title]}\n\nАналогия помогает понять, но у неё есть граница: дальше начинаются настоящие детали темы.`;
  return "Назови тему, и я придумаю аналогию из обычной жизни, а потом честно покажу, где аналогия заканчивается и начинаются настоящие детали.";
}
function dayPlanAnswer(text, t) {
  if (!has(t,"план на день","план на неделю","расписание дня","организуй мой день")) return null;
  return "## План без перегруза\n\n1. **Главное дело дня** — одно, самое важное, первым блоком.\n2. **Два средних дела** — после главного, с перерывами.\n3. **Мелочи одним списком** — не размазывать по всему дню.\n4. **Отдых в расписании** — сон, движение и паузы тоже дела.\n5. **Вечерняя проверка** — что сделано, что переносится, чему научился.\n\nПришли свои дела списком, и я разложу их по этому плану с приоритетами.";
}
function codeReviewChecklistAnswer(text, t) {
  if (!has(t,"ревью кода по чеклисту","чеклист ревью","проверь код по пунктам")) return null;
  return "## Чеклист ревью кода\n\n1. **Правильность:** главный сценарий, пустые данные, границы, ошибки сети.\n2. **Безопасность:** чужой доступ, инъекции, секреты, лимиты.\n3. **Надёжность:** повторы, откат, логи без секретов.\n4. **Читаемость:** имена, маленькие функции, честные комментарии.\n5. **Тесты:** что упадёт первым при следующем изменении?\n\nПришли код, и я пройду по пунктам конкретно.";
}

// Города Баварии в собственной базе: Даниэль поймал, что Tabi не знал Пассау.
KNOWLEDGE.push(
  { keys:["пассау","пасау","passau","город трех рек","город трёх рек"], title:"Пассау", text:"**Пассау (Passau)** — город в Баварии на границе с Австрией, его называют **городом трёх рек**: здесь сливаются **Дунай, Инн и Ильц**. В старом городе стоит собор Святого Стефана с одним из самых больших церковных органов мира, а над слиянием рек возвышается крепость Оберхаус (Veste Oberhaus). В Пассау есть университет, а набережные Дуная и Инна — главное место прогулок. Живёт там около пятидесяти тысяч человек." },
  { keys:["регенсбург","regensburg"], title:"Регенсбург", text:"**Регенсбург (Regensburg)** — старинный город в Баварии на Дунае. Его старый город внесён в список Всемирного наследия ЮНЕСКО: Каменный мост XII века, готический собор Святого Петра и узкие средневековые улицы. Рядом с городом стоит мемориал Валхалла." },
  { keys:["нюрнберг","nurnberg","nürnberg"], title:"Нюрнберг", text:"**Нюрнберг (Nürnberg)** — большой город в баварской Франконии. Известен императорской крепостью Кайзербург, старым городом, художником Альбрехтом Дюрером и рождественской ярмаркой Christkindlesmarkt. Через город течёт река Пегниц." },
  { keys:["аугсбург","augsburg"], title:"Аугсбург", text:"**Аугсбург (Augsburg)** — один из старейших городов Германии, основан римлянами ещё до нашей эры. В Баварии он известен банкирской семьёй Фуггеров, ратушей эпохи Возрождения и кварталом Фуггерай — старейшим социальным жильём в мире." },
  { keys:["вюрцбург","wurzburg","würzburg"], title:"Вюрцбург", text:"**Вюрцбург (Würzburg)** — город в баварской Франконии на реке Майн. Главная достопримечательность — резиденция князей-епископов, объект ЮНЕСКО, а вокруг города виноградники, поэтому Вюрцбург известен вином. Над Майном стоит крепость Мариенберг." },
  { keys:["бамберг","bamberg"], title:"Бамберг", text:"**Бамберг (Bamberg)** — город в баварской Франконии, старый город целиком в списке ЮНЕСКО. Ратуша стоит прямо на острове посреди реки Регниц, а местное копчёное пиво Rauchbier известно по всей Германии." },
  { keys:["ингольштадт","ingolstadt"], title:"Ингольштадт", text:"**Ингольштадт (Ingolstadt)** — город в Баварии на Дунае, известный автомобильной промышленностью Audi и старым университетом, где по роману Мэри Шелли учился Виктор Франкенштейн." },
  { keys:["ландсхут","landshut"], title:"Ландсхут", text:"**Ландсхут (Landshut)** — город в Баварии на реке Изар с высокой церковью Святого Мартина и замком Траусниц. Раз в четыре года там проходит большой исторический праздник «Ландсхутская свадьба»." },
  { keys:["розенхайм","rosenheim"], title:"Розенхайм", text:"**Розенхайм (Rosenheim)** — город в Верхней Баварии между Мюнхеном и Альпами, у реки Инн и недалеко от озера Кимзее. Это ворота к баварским Альпам и озеру Кимзее с дворцом Херренкимзее." },
  { keys:["мюнхен","munchen","münchen","munich"], title:"Мюнхен", text:"**Мюнхен (München)** — столица Баварии и третий по величине город Германии. Известен площадью Мариенплац с Новой ратушей, Английским садом, музеями, футбольным клубом «Бавария» и праздником Октоберфест. Через город течёт река Изар, а к югу начинаются Альпы." },
  { keys:["города баварии","баварские города","какие города в баварии"], title:"Города Баварии", text:"Главные города **Баварии**: **Мюнхен** — столица земли, **Нюрнберг** и **Аугсбург** — крупные исторические города, **Регенсбург** и **Пассау** стоят на Дунае, **Вюрцбург** и **Бамберг** — во Франконии, ещё **Ингольштадт, Ландсхут, Розенхайм и Эрланген**. Спроси про любой из них — расскажу подробнее." },
);

function brainReply(history, memories, user, plugins = null) {
  const last = [...history].reverse().find((m) => m.role === "user");
  const text = String(last?.body || "").trim();
  const t = norm(text);
  if (has(t,"что ты умеешь","твои возможности") && t.length < 80) {
    return "## Что я умею в версии 1.5\n\n- Кормёж 1.5: ещё шире знания, математика ожидания и кредитов, дебаты за и против, аналогии, план дня и чеклист ревью кода.\n- Уровень мечты Даниэля «Astra + Fable» в нашем масштабе: сильные тексты, код, рассуждения и аккуратность, честно без равенства большим моделям.\n- Решения и риски: матрица решения, пять «почему», первопринципы, оценка порядка, приоритеты и проверка гипотез.\n- Честная критика идеи, эссе, рассказы, стихи, редактура и метод Фейнмана.\n- Глубже понимаю русский и контекст, исправляю ложные предпосылки и держу тему разговора.\n- Многошаговые рассуждения с проверкой ответа и самопроверкой слабых мест.\n- Длинные тексты: главное, ключевые слова, числа, вопросы и ответы фрагментами из текста.\n- Учёба: объясняю просто, карточки и экзамен из трёх вопросов с оценкой.\n- Программирование как старший разработчик: архитектура, модель угроз, тесты, отладка и ревью.\n- Бизнес Tabigat Studio: юнит-экономика, стратегия, монетизация и анализ конкурентов.\n- Создаю сайты и веб-приложения в предпросмотре со скачиванием файла.\n- Плагины Tabi в настройках: код, картинки, видео, музыка, голос, память, сайты, математика и тексты.\n- Собственные генераторы картинок, видео до 4K и музыки в браузере, честно не нейросетевые.\n- Знаю города Баварии, включая Пассау — город трёх рек.\n- Если вопроса нет в моей базе, ищу в интернете по открытым источникам (Wikipedia без ключей) и честно подписываю источник; попроси прямо: «Найди в интернете …».\n- Показываю настоящие фото городов из Wikimedia/Wikipedia с подписью источника: нажми «Картинка» и напиши город, например «Пассау», или попроси «Покажи настоящее фото города Пассау». Настоящее фото не выдаю за генерацию.\n\nЯ конкурент ChatGPT в развитии и пока слабее по широте знаний. Если и в интернете не нашлось, честно скажу и предложу научить через «Запомни».";
  }
  const parts = text.split(/\s+(?:и ещё|и еще|а также)\s+|;\s+/i).map((p) => p.trim()).filter((p) => p.length > 8);
  if (parts.length > 1 && parts.length <= 3 && !text.includes("```") && !/^(исправь|сократи|расширь|запомни)/i.test(text)) {
    return parts.map((part, i) => `## ${i + 1}. ${part.replace(/[?.!]+$/,"")}\n\n${brainReply([...previousMessages(history), { role:"user", body:part }], memories, user, plugins)}`).join("\n\n");
  }
  return pluginGateAnswer(t, plugins)
    || falsePremiseAnswer(t)
    || analyzeLongText(text, t, history)
    || answerFromLongText(text, t, history)
    || selfCheckAnswer(text, t, history)
    || examAnswer(text, t, history)
    || deepMathAnswer(text, t)
    || debateAnswer(text, t)
    || analogyAnswer(text, t)
    || dayPlanAnswer(text, t)
    || codeReviewChecklistAnswer(text, t)
    || astraDecisionAnswer(text, t)
    || astraCritiqueAnswer(text, t)
    || fableTextAnswer(text, t)
    || feynmanAnswer(text, t)
    || complexReasoningAnswer(text, t)
    || businessAnswer(text, t)
    || seniorDevAnswer(text, t)
    || conversationSummaryAnswer(text, t, history)
    || contextAnswer(text, t, history)
    || studyAnswer(text, t, history)
    || clarifyAnswer(text, t)
    || choiceAnswer(text, t)
    || reasoningAnswer(text, t)
    || decompositionAnswer(text, t)
    || smartTextAnswer(text, t)
    || codeSmartAnswer(text, t)
    || paraphraseAnswer(text, t)
    || brainReplyBase(history, memories, user);
}

// Потоковый вывод собственного ответа по частям, как у больших ассистентов.
function brainStream(text, onDone) {
  const encoder = new TextEncoder();
  const chunks = String(text).match(/[\s\S]{1,60}(?=\s|$)|[\s\S]+/g) || [text];
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      try {
        for (const chunk of chunks) {
          send({ type: "delta", text: chunk });
          await new Promise((r) => setTimeout(r, 12));
        }
        await onDone(text);
        send({ type: "done", reply: text, model: "tabi-brain-1.5", model_label: MODEL_LABEL });
      } catch {
        send({ type: "error", error: "Не удалось сохранить ответ, попробуй ещё раз." });
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
  });
}

// ===== Интернет-поиск Tabi: открытые источники без ключей =====
// По слову Даниэля Tabi берёт информацию и из интернета: если вопроса нет
// в собственной базе или пользователь прямо просит поискать, Worker ходит
// в Wikipedia (русская, затем немецкая и английская) по открытому API без
// ключей. Хост фиксированный, запрос только текстом поиска — чужой адрес
// подставить нельзя. Ответ честно подписан источником; если источник не
// ответил или ничего подходящего не нашлось, Tabi не выдумывает.
const WIKI_LANGS = [
  { code: "ru", label: "русская Wikipedia" },
  { code: "de", label: "немецкая Wikipedia" },
  { code: "en", label: "английская Wikipedia" },
];
function webSearchQuery(text) {
  let q = String(text || "").trim().replace(/[?!.]+$/g, "");
  for (let i = 0; i < 3; i++) {
    const before = q;
    q = q.replace(/^(?:пожалуйста[,\s]+)?(?:найди|поищи|посмотри|проверь|узнай)(?:\s+в\s+интернете|\s+в\s+википедии|\s+в\s+wikipedia)?[,\s:]+/i, "");
    q = q.replace(/^(?:что такое|кто такой|кто такая|кто такие|расскажи(?:\s+мне)?(?:\s+про|\s+о|\s+об)?|где находится|где расположен[аоы]?|когда был[ао]?|когда жил[ао]?|что значит)[,\s:]+/i, "");
    if (q === before) break;
  }
  q = q.replace(/\s+(?:в интернете|в википедии|в wikipedia)$/i, "").trim();
  // Служебные слова не должны уводить поиск к случайной статье.
  const words = q.split(/\s+/).filter((w) => !/^(город|города|такое|такой|такая|это)$/i.test(w));
  if (words.length) q = words.join(" ");
  return q.slice(0, 120);
}
function wantsWebSearch(t) {
  return has(t, "в интернете", "найди в интернете", "поищи в интернете", "посмотри в интернете",
    "в википедии", "в wikipedia", "поищи", "найди информацию", "загугли");
}
function isUnknownReply(reply) {
  return /пока не знает|выдумывать (?:я )?не буду|в моей базе .* пока нет/.test(String(reply || ""));
}
async function wikiLookup(query) {
  const generic = new Set(["город", "города", "такое", "такой", "найди", "поищи", "интернете", "википедии", "расскажи"]);
  const stems = norm(query).split(/[^a-zа-я0-9]+/i).filter((w) => w.length > 3 && !generic.has(w)).map((w) => w.slice(0, 5));
  for (const lang of WIKI_LANGS) {
    const api = `https://${lang.code}.wikipedia.org/w/api.php?action=query&format=json&generator=search`
      + `&gsrsearch=${encodeURIComponent(query)}&gsrlimit=3&prop=extracts|info`
      + `&exintro=1&explaintext=1&exsentences=4&inprop=url&origin=*`;
    let data;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(api, {
        signal: controller.signal,
        headers: { "user-agent": "Tabi/1.5 (Tabigat Studio; собственный ИИ, поиск фактов)", accept: "application/json" },
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      data = await res.json();
    } catch { continue; }
    const pages = Object.values(data?.query?.pages || {})
      .filter((p) => p && typeof p.extract === "string" && p.extract.trim().length > 60)
      .sort((a, b) => (a.index || 99) - (b.index || 99));
    for (const page of pages) {
      const hay = norm(`${page.title} ${page.extract}`);
      // Защита от случайного результата: хоть одно значимое слово запроса
      // должно встречаться в заголовке или тексте статьи.
      if (stems.length && !stems.some((s) => hay.includes(s))) continue;
      const extract = page.extract.trim().replace(/\s+/g, " ").slice(0, 1100);
      return { title: page.title, extract, url: page.fullurl || `https://${lang.code}.wikipedia.org/wiki/${encodeURIComponent(page.title)}`, source: lang.label };
    }
  }
  return null;
}
async function webSearchAnswer(text) {
  const query = webSearchQuery(text);
  if (!query || query.length < 3 || text.includes("```")) return null;
  const hit = await wikiLookup(query);
  if (!hit) {
    return "Честно: поискал в интернете по открытым источникам (Wikipedia), но подходящего ответа не нашёл, а выдумывать не буду.\n\n"
      + "Попробуй сформулировать короче, например «Что такое Пассау?», или научи меня: «Запомни, что …» — сохраню факт в твою личную память.";
  }
  return `## ${hit.title}\n\n${hit.extract}\n\n> Нашёл в интернете, источник: ${hit.source} — ${hit.url}\n> Мозг у меня собственный, а этот факт я взял из открытого источника и честно его подписал.`;
}

async function modelReply(env, history, memories, user, plugins = null) {
  const last = [...history].reverse().find((m) => m.role === "user");
  const text = String(last?.body || "").trim();
  const t = norm(text);
  // Прямая просьба поискать — сразу в интернет, даже если база что-то знает.
  if (wantsWebSearch(t) && text.length <= 200) {
    const web = await webSearchAnswer(text);
    if (web) return { mode: "tabi-brain+web", model: "tabi-brain-1.5", text: web };
  }
  const own = brainReply(history, memories, user, plugins);
  // Вопроса нет в собственной базе — пробуем открытый интернет, а не сдаёмся.
  if (isUnknownReply(own) && text.length <= 200 && !/^(запомни|поправка|исправь|сократи|расширь)/.test(t)) {
    const web = await webSearchAnswer(text);
    if (web) return { mode: "tabi-brain+web", model: "tabi-brain-1.5", text: web };
  }
  return { mode: "tabi-brain", model: "tabi-brain-1.5", text: own };
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const origin = request.headers.get("origin");
      if (url.pathname.startsWith("/api/") && origin && origin !== url.origin && origin !== PAGES_ORIGIN) {
        return err(403, "Этот адрес не разрешён для Tabi API");
      }
      if (url.pathname.startsWith("/api/") && request.method === "OPTIONS") {
        if (origin !== PAGES_ORIGIN) return err(403, "Этот адрес не разрешён для Tabi API");
        return withCors(request, new Response(null, { status: 204 }));
      }
      return withCors(request, await handle(request, env));
    } catch (error) {
      console.error('tabi_error', String(error?.stack || error));
      return withCors(request, err(500, 'Внутренняя ошибка Tabi, попробуй ещё раз'));
    }
  },
};

// Временный внешний генератор фото: FLUX.1 Schnell в Cloudflare Workers AI.
// Мозг Tabi при этом полностью собственный; внешний только этот плагин,
// потом будет наш собственный генератор. Промпт собираем по-английски,
// потому что FLUX понимает его лучше; «кто» в запросе — кот.
function photoPrompt(raw) {
  const t = String(raw || "").toLowerCase();
  const words = t.replace(/[^a-zа-яё0-9]+/gi, " ").split(/\s+/).filter(Boolean);
  const cat = /(^|\s)(кот|кота|коту|котом|коте|коты|котов|котик|котика|котики|кошка|кошки|кошку|кошечка|котёнок|котенок|котёнка|котенка|котята|мурзик|милка|cat|cats|kitten|kitty)(\s|$)/.test(" " + words.join(" ") + " ")
    || words.includes("кто");
  const bits = [];
  if (cat) {
    const color = /чёрн|черн/.test(t) ? "black" : /бел/.test(t) ? "white" : /сер/.test(t) ? "grey tabby" : "orange tabby";
    bits.push(`photorealistic close-up portrait of a beautiful ${color} cat, main subject large in frame, detailed fur, green eyes with catchlights, whiskers, pink nose, natural window light, shallow depth of field, sharp focus, shot on a full-frame camera`);
  }
  const scenes = [
    [/лес|дерев/, "in a sunlit forest"], [/гор/, "in the mountains"], [/море|океан|пляж/, "by the ocean at golden hour"],
    [/город|улиц/, "on a city street"], [/закат/, "at sunset"], [/снег|зима/, "in the snow"],
    [/луг|цветы|весна/, "in a flower meadow"], [/дом|комнат/, "cozy at home"], [/космос|планет/, "with stars and a planet in the sky"],
    [/дождь/, "in soft rain"], [/ночь|ночной/, "at night with warm lights"],
  ];
  for (const [re, text] of scenes) if (re.test(t)) bits.push(text);
  if (!cat) bits.push(`photorealistic photograph: ${String(raw || "").slice(0, 400)}, natural light, highly detailed, sharp focus, shot on a full-frame camera`);
  return bits.join(", ");
}

// ===== Настоящие фото городов из открытых источников =====
// По слову Даниэля Tabi умеет реальные изображения городов: по запросу
// города показывает настоящее фото из Wikimedia/Wikipedia без ключей и
// честно подписывает источник. Настоящее фото не выдаётся за генерацию,
// а генерация FLUX/процедурная — за настоящее фото. Если фото не нашлось,
// честно говорим и предлагаем генератор, а не подсовываем чужую картинку.
const KNOWN_CITIES = ["пассау","пасау","passau","мюнхен","munchen","регенсбург","нюрнберг","аугсбург","вюрцбург","бамберг","ингольштадт","ландсхут","розенхайм","берлин","гамбург","кёльн","кельн","франкфурт","штутгарт","дюссельдорф","лейпциг","дрезден","ганновер","бремен","фрайбург","гейдельберг","париж","лондон","рим","мадрид","вена","прага","варшава","киев","москва","санкт-петербург","нью-йорк","токио","стамбул"];
function cityPhotoQuery(prompt) {
  const t = norm(prompt);
  const cat = /(^|\s)(кот|котик|кошка|котёнок|котенок|кто)(\s|$)/.test(" " + t + " ");
  if (cat) return null;
  const wantsReal = has(t, "реальн", "настоящ", "reale", "real ", "фото города", "фотографию города", "изображение города", "картинку города", "фото ", "фотографию ");
  const generate = has(t, "нарисуй", "сгенерируй", "придумай", "фантастическ", "будущего", "мульт");
  if (generate && !wantsReal) return null;
  const known = KNOWN_CITIES.find((c) => t.includes(c));
  const cityWord = has(t, "город", "города", "городе");
  if (!known && !cityWord && !wantsReal) return null;
  let q = String(prompt || "").trim();
  for (let i = 0; i < 3; i++) {
    const before = q;
    q = q.replace(/^(?:пожалуйста[,\s]+)?(?:покажи|сделай|дай|найди|пришли|хочу|нужно|надо)[,\s:]+/i, "");
    q = q.replace(/^(?:реальное|настоящее|reale|real)?\s*(?:фото|фотографию|фотография|изображение|картинку|картинка|image|photo)\s+(?:города\s+|город\s+)?/i, "");
    q = q.replace(/^(?:города|город|городе)\s+/i, "");
    if (q === before) break;
  }
  q = q.replace(/[?!.]+$/g, "").trim();
  return q.length >= 3 ? q.slice(0, 80) : (known || null);
}
async function cityPhotoLookup(query) {
  const badTitle = /flag|wappen|coat|logo|map|karte|plan|liniennetz|accident|diagram|seal|emblem/i;
  const fetchJson = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { "user-agent": "Tabi/1.5 (Tabigat Studio; city photos; contact via tabigat-studio.github.io)", accept: "application/json" },
      });
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; } finally { clearTimeout(timer); }
  };
  // 1) Wikimedia Commons: настоящие фотографии, а не флаг из карточки статьи.
  // Известные города ищем и по латинскому имени: так Commons находит точнее.
  const latin = { "пассау":"Passau","пасау":"Passau","мюнхен":"Munich","регенсбург":"Regensburg","нюрнберг":"Nuremberg","аугсбург":"Augsburg","вюрцбург":"Wurzburg","бамберг":"Bamberg","ингольштадт":"Ingolstadt","ландсхут":"Landshut","розенхайм":"Rosenheim","берлин":"Berlin","гамбург":"Hamburg","кёльн":"Cologne","кельн":"Cologne","франкфурт":"Frankfurt","штутгарт":"Stuttgart","дюссельдорф":"Dusseldorf","лейпциг":"Leipzig","дрезден":"Dresden","ганновер":"Hanover","бремен":"Bremen","фрайбург":"Freiburg","гейдельберг":"Heidelberg","париж":"Paris","лондон":"London","рим":"Rome","мадрид":"Madrid","вена":"Vienna","прага":"Prague","варшава":"Warsaw","киев":"Kyiv","москва":"Moscow","токио":"Tokyo","стамбул":"Istanbul" }[norm(query)] || query;
  const commons = await fetchJson("https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search"
    + `&gsrsearch=${encodeURIComponent(latin + " filetype:bitmap")}&gsrnamespace=6&gsrlimit=10`
    + "&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=1200&origin=*");
  const commons2 = commons?.query?.pages ? commons : await fetchJson("https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search"
    + `&gsrsearch=${encodeURIComponent(latin + " filetype:bitmap")}&gsrnamespace=6&gsrlimit=10`
    + "&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=1200&origin=*");
  const files = Object.values(commons2?.query?.pages || {})
    .filter((p) => p?.imageinfo?.[0]?.mime === "image/jpeg" && !badTitle.test(p.title))
    .sort((a, b) => (a.index || 99) - (b.index || 99));
  for (const file of files) {
    const info = file.imageinfo[0];
    const image = info.thumburl || info.url;
    if (!/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(image)) continue;
    if ((info.width || 0) < 640) continue;
    return {
      title: query, image,
      source_url: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(file.title)}`,
      source: "Wikimedia Commons",
    };
  }
  // 2) Запасной путь: главное изображение статьи Wikipedia, но не флаг и не SVG.
  const stems = [...norm(query).split(/[^a-zа-я0-9]+/i), ...norm(latin).split(/[^a-zа-я0-9]+/i)]
    .filter((w) => w.length > 3).map((w) => w.slice(0, 5));
  for (const lang of WIKI_LANGS) {
    const data = await fetchJson(`https://${lang.code}.wikipedia.org/w/api.php?action=query&format=json&generator=search`
      + `&gsrsearch=${encodeURIComponent(lang.code === "ru" ? query : latin)}&gsrlimit=3&prop=pageimages|info`
      + "&piprop=thumbnail|original&pithumbsize=1200&inprop=url&origin=*");
    const pages = Object.values(data?.query?.pages || {})
      .filter((p) => p && (p.thumbnail?.source || p.original?.source))
      .sort((a, b) => (a.index || 99) - (b.index || 99));
    for (const page of pages) {
      if (stems.length && !stems.some((st) => norm(page.title).includes(st))) continue;
      const image = page.thumbnail?.source || page.original?.source;
      if (!/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(image)) continue;
      if (/\.svg|flag|wappen|coat/i.test(image)) continue;
      return {
        title: page.title, image,
        source_url: page.fullurl || `https://${lang.code}.wikipedia.org/wiki/${encodeURIComponent(page.title)}`,
        source: `Wikimedia / ${lang.label}`,
      };
    }
  }
  return null;
}


// ===== Tabi 2.0: строгая модерация отзывов и объявления владельца =====
const FEEDBACK_CATEGORIES = ["positive", "negative", "bug", "suggestion", "question", "other"];
const FEEDBACK_PROFANITY = [
  /\\b(?:fuck|shit|bitch|asshole|motherfucker|cunt)\\w*\\b/giu,
  /(?:хуй\\w*|ху[её]\\w*|пизд\\w*|еба?\\w*|бля\\w*|сука\\w*|муда[кч]\\w*|долбо[её]б\\w*)/giu,
];
function moderateFeedback(raw) {
  let message = String(raw || "").replace(/<[^>]*>/g, " ").replace(/[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]/g, " ").replace(/\\s+/g, " ").trim();
  if (message.length < 8) return { error: "Отзыв слишком короткий: напиши хотя бы 8 символов." };
  if (message.length > 1200) return { error: "Максимальная длина отзыва — 1200 символов." };
  message = message.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/giu, "[контакт скрыт]");
  message = message.replace(/(?:\\+?\\d[\\d ()-]{7,}\\d)/g, "[номер скрыт]");
  message = message.replace(/https?:\\/\\/\\S+/giu, "[ссылка скрыта]");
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
const safeAnnouncementCategory = (value) => ["news", "event", "maintenance", "update"].includes(value) ? value : "news";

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
        mode: "tabi-brain",
        model: "tabi-brain-1.5",
        image_model: "external-photo-flux-1-schnell", image_fallback: "own-procedural-browser-cinematic",
        generators: { images: "external-photo-flux-1-schnell", images_fallback: "own-browser-cinematic-scenes", video: "own-browser-cinematic-montage-4k-1.5", video_qualities: ["720p", "1080p", "4k"], video_max: "3840x2160", music: "own-browser-rich-composer-1.5", sites: "own-browser-builder", plugins: true, voices: "own-browser-formant-synth", voice_engines: ["own", "device"], voice_presets: ["malik", "tabi", "daniel"] },
        model_label: MODEL_LABEL,
        web_search: "wikipedia-api-no-key", web_sources: ["ru.wikipedia.org", "de.wikipedia.org", "en.wikipedia.org"],
        city_photos: "wikimedia-wikipedia-real-photos",
        streaming: true,
        video: "browser-cinematic-montage-4k-1.5",
        music: "browser-rich-composer-1.5",
        db: Boolean(env.DB), frontend: "https://tabigat-studio.github.io/tabi/", api: "https://tabi.mrmalyuskinyt.workers.dev",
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

    // --- Общие объявления и приватные отзывы ---
    if (path === "/api/announcements" && request.method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id, title, body, category, published_at FROM announcements WHERE status = 'published' ORDER BY published_at DESC LIMIT 30"
      ).all();
      return json({ ok: true, announcements: rows.results });
    }
    if (path === "/api/feedback" && request.method === "POST") {
      const checked = moderateFeedback(body.message);
      if (checked.error) return err(400, checked.error);
      if (FEEDBACK_CATEGORIES.includes(body.category) && body.category !== "other") checked.category = body.category;
      const recent = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM feedback WHERE user_id = ? AND created_at >= datetime('now', '-1 day')"
      ).bind(user.id).first();
      if ((recent?.n || 0) >= 5 && user.role !== "owner") return err(429, "Лимит отзывов: не более 5 за сутки.");
      const id = uid();
      await env.DB.prepare(
        "INSERT INTO feedback (id, user_id, message, category, status, moderation_reason) VALUES (?, ?, ?, ?, 'pending', ?)"
      ).bind(id, user.id, checked.message, checked.category, checked.moderation_reason).run();
      await audit(env, user.id, "feedback_submit", checked.category);
      return json({ ok: true, id, category: checked.category, status: "pending",
        message: checked.moderation_reason === "profanity_masked"
          ? "Отзыв отправлен владельцу. Ненормативная лексика автоматически замаскирована; публикация не происходит без проверки."
          : "Отзыв отправлен владельцу на проверку. Он не публикуется автоматически." }, 201);
    }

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
      const regenerate = body.regenerate === true;
      const plugins = body.plugins && typeof body.plugins === "object" ? Object.fromEntries(
        ["code","images","video","music","voice","memory","sites","math","texts"].map((k) => [k, body.plugins[k] !== false])
      ) : null;
      const text = regenerate ? "" : String(body.message || "").trim();
      const maxChars = parseInt(env.MAX_MESSAGE_CHARS || "4000", 10) || 4000;
      if (!text && !regenerate) return err(400, "Пустое сообщение");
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
          `SELECT (SELECT COUNT(*) FROM messages WHERE user_id = ? AND role = 'user' AND date(created_at) = date('now'))
                + (SELECT COUNT(*) FROM audit_events WHERE actor_user_id = ? AND action = 'chat_regenerate' AND date(created_at) = date('now')) AS n`
        ).bind(user.id, user.id).first();
        if ((today?.n || 0) >= dailyLimit) {
          return err(429, `Дневной лимит сообщений исчерпан: ${dailyLimit} в сутки. Он нужен, чтобы бесплатного лимита Cloudflare хватило всем. Попробуй завтра после 00:00 UTC.`);
        }
      }

      let convId = String(body.conversation_id || "");
      if (regenerate && !convId) return err(400, "Нет чата для повторной генерации");
      if (convId) {
        const conv = await env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND user_id = ?")
          .bind(convId, user.id).first();
        if (!conv) return err(404, "Чат не найден");
      } else {
        convId = uid();
        await env.DB.prepare("INSERT INTO conversations (id, user_id, title) VALUES (?, ?, ?)")
          .bind(convId, user.id, text.slice(0, 60)).run();
      }
      if (regenerate) {
        // Повторная генерация: убираем последний ответ Tabi и отвечаем заново
        // на последнее сообщение пользователя, не дублируя его.
        const lastAssistant = await env.DB.prepare(
          "SELECT id FROM messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 1"
        ).bind(convId).first();
        if (lastAssistant) await env.DB.prepare("DELETE FROM messages WHERE id = ?").bind(lastAssistant.id).run();
        await audit(env, user.id, "chat_regenerate", convId);
      } else {
        await env.DB.prepare("INSERT INTO messages (id, conversation_id, user_id, role, body) VALUES (?, ?, ?, 'user', ?)")
          .bind(uid(), convId, user.id, text).run();
      }
      // Обучение из памяти и поправок: «Запомни, что …» и «Поправка: …»
      // сохраняются только в память этого пользователя.
      if (!regenerate && plugins?.memory !== false) {
        const learn = text.match(/^(?:запомни(?:,?\s+что)?|поправка)[:\s]+(.{3,500})$/i);
        if (learn) {
          await env.DB.prepare("INSERT INTO memories (id, user_id, body) VALUES (?, ?, ?)")
            .bind(uid(), user.id, learn[1].trim().slice(0, 500)).run();
        }
      }
      const history = (await env.DB.prepare(
        "SELECT role, body FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 20"
      ).bind(convId).all()).results.reverse();
      const memories = (await env.DB.prepare(
        "SELECT body FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT 20"
      ).bind(user.id).all()).results;
      if (body.stream === true) {
        const saveReply = async (replyText) => {
          await env.DB.prepare("INSERT INTO messages (id, conversation_id, user_id, role, body) VALUES (?, ?, ?, 'assistant', ?)")
            .bind(uid(), convId, user.id, replyText).run();
          await env.DB.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").bind(nowIso(), convId).run();
        };
        const reply = await modelReply(env, history, plugins?.memory === false ? [] : memories, user, plugins);
        const replyText = reply.text;
        const response = brainStream(replyText, saveReply);
        const headers = new Headers(response.headers);
        headers.set("x-conversation-id", convId);
        return new Response(response.body, { status: 200, headers });
      }
      let reply;
      try {
        reply = await modelReply(env, history, plugins?.memory === false ? [] : memories, user, plugins);
      } catch (error) {
        if (error instanceof ModelError) return err(error.status, error.message);
        return err(502, "Модель сейчас недоступна, сообщение сохранено");
      }
      await env.DB.prepare("INSERT INTO messages (id, conversation_id, user_id, role, body) VALUES (?, ?, ?, 'assistant', ?)")
        .bind(uid(), convId, user.id, reply.text).run();
      await env.DB.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").bind(nowIso(), convId).run();
      return json({ ok: true, conversation_id: convId, mode: reply.mode, model: reply.model || null, model_label: MODEL_LABEL, reply: reply.text });
    }

    // --- Фото: временный внешний плагин FLUX, запасной — наш процедурный ---
    if (path === "/api/image" && request.method === "POST") {
      const prompt = String(body.prompt || "").trim().slice(0, 1000);
      if (!prompt) return err(400, "Опиши картинку");
      // Запрос города: сначала настоящее фото из открытого источника.
      const cityQuery = cityPhotoQuery(prompt);
      if (cityQuery) {
        const photo = await cityPhotoLookup(cityQuery);
        if (photo) {
          await audit(env, user.id, "city_photo", photo.title.slice(0, 120));
          return json({ ok: true, model: "wikimedia-city-photo", real: true, external: true,
            image: photo.image, title: photo.title, source: photo.source, source_url: photo.source_url,
            note: `Настоящее фото города ${photo.title}, источник: ${photo.source}. Это не генерация Tabi и не FLUX.` });
        }
        return err(404, `Настоящее фото по запросу «${cityQuery}» в открытых источниках Wikimedia/Wikipedia не нашлось, чужую картинку подсовывать не буду. Могу вместо этого сгенерировать: напиши «нарисуй ${cityQuery}» — сделает внешний FLUX, а если он не ответит, наш процедурный генератор.`);
      }
      if (!env.AI) return err(503, "Внешний генератор фото сейчас недоступен, сработает наш процедурный");
      if (user.role !== "owner") {
        const limit = parseInt(env.DAILY_IMAGE_LIMIT_PER_USER || "10", 10) || 10;
        const today = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM audit_events WHERE actor_user_id = ? AND action = 'image_photo' AND date(created_at) = date('now')"
        ).bind(user.id).first();
        if ((today?.n || 0) >= limit) return err(429, `Дневной лимит фото исчерпан: ${limit} в сутки, сработает наш процедурный генератор`);
      }
      try {
        const result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", {
          prompt: photoPrompt(prompt), steps: 6,
        });
        if (!result?.image) throw new Error("empty image");
        await audit(env, user.id, "image_photo", prompt.slice(0, 120));
        return json({ ok: true, model: "flux-1-schnell", external: true,
          image: `data:image/jpeg;base64,${result.image}`,
          note: "Внешний генератор фото FLUX (временный плагин), мозг Tabi собственный" });
      } catch (error) {
        console.error("tabi_photo_error", String(error?.message || error));
        return err(502, "Внешний генератор фото не ответил, сработает наш процедурный");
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
      if (path === "/api/admin/feedback" && request.method === "GET") {
        const status = ["pending", "approved", "rejected"].includes(url.searchParams.get("status"))
          ? url.searchParams.get("status") : "pending";
        const category = FEEDBACK_CATEGORIES.includes(url.searchParams.get("category"))
          ? url.searchParams.get("category") : null;
        const rows = await env.DB.prepare(
          "SELECT f.id, f.message, f.category, f.status, f.moderation_reason, f.created_at, u.display_name " +
          "FROM feedback f JOIN users u ON u.id = f.user_id " +
          "WHERE f.status = ? AND (? IS NULL OR f.category = ?) ORDER BY f.created_at ASC LIMIT 100"
        ).bind(status, category, category).all();
        return json({ ok: true, feedback: rows.results });
      }
      const feedbackMatch = path.match(/^\\/api\\/admin\\/feedback\\/([\\w-]+)$/);
      if (feedbackMatch && request.method === "PATCH") {
        const id = feedbackMatch[1];
        const status = ["approved", "rejected"].includes(body.status) ? body.status : null;
        const category = FEEDBACK_CATEGORIES.includes(body.category) ? body.category : null;
        if (!status && !category) return err(400, "Укажи статус или категорию.");
        const exists = await env.DB.prepare("SELECT id FROM feedback WHERE id = ?").bind(id).first();
        if (!exists) return err(404, "Отзыв не найден.");
        await env.DB.prepare(
          "UPDATE feedback SET status = COALESCE(?, status), category = COALESCE(?, category), reviewed_at = ?, reviewed_by = ? WHERE id = ?"
        ).bind(status, category, status ? nowIso() : null, status ? user.id : null, id).run();
        await audit(env, user.id, "moderate_feedback", id);
        return json({ ok: true });
      }
      if (path === "/api/admin/announcements" && request.method === "POST") {
        const title = String(body.title || "").replace(/<[^>]*>/g, "").trim().slice(0, 100);
        const message = String(body.body || "").replace(/<[^>]*>/g, "").trim().slice(0, 1800);
        if (!title || message.length < 5) return err(400, "Нужны заголовок и текст объявления.");
        const category = safeAnnouncementCategory(body.category);
        const id = uid();
        await env.DB.prepare(
          "INSERT INTO announcements (id, created_by, title, body, category, status, published_at) VALUES (?, ?, ?, ?, ?, 'published', ?)"
        ).bind(id, user.id, title, message, category, nowIso()).run();
        await audit(env, user.id, "announcement_publish", category);
        return json({ ok: true, id }, 201);
      }
      if (path === "/api/admin/announcements" && request.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id, title, body, category, status, created_at, published_at FROM announcements ORDER BY created_at DESC LIMIT 50"
        ).all();
        return json({ ok: true, announcements: rows.results });
      }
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
