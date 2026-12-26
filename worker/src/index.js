// Tabi (Tabigat Studio) — Worker: аккаунты, личные чаты, память D1, модерация.
// Собственный мозг Tabi 1.1 в этом коде: без внешних ИИ-моделей для текста,
// картинок, музыки и видео. Картинки, музыка и видео генерируются в браузере.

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

// ===== Собственный мозг Tabi 1.1 =====
// Никаких внешних ИИ-моделей для текста: понимание намерений, база знаний,
// математика, логика и шаблоны программирования живут прямо в этом коде.
// Честная граница: Tabi не выдумывает факты вне своей базы и памяти.
const MODEL_LABEL = "Собственный мозг Tabi 1.1 · без внешних ИИ-моделей";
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
    text: "Я **Tabi** — собственный ИИ Tabigat Studio. У меня свой мозг версии 1.1 прямо в коде: без чужих моделей для текста. Я конкурент ChatGPT в развитии, пока слабее по общим знаниям, но полностью свой.\n\nЯ умею:\n- отвечать по своей базе знаний и твоей памяти;\n- считать и решать логические задачи;\n- помогать с программированием по собственным шаблонам;\n- рисовать процедурные картинки, сочинять музыку и монтировать видео в браузере;\n- говорить выбранным голосом устройства.\n\nЧего пока не умею, скажу честно, а не выдумаю." },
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

// Первый большой кормёж Tabi 1.1: аккуратные общие знания без выдумок.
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
  { keys:["искусственный интеллект","нейросет","машинное обучение"], title:"Искусственный интеллект", text:"**Искусственный интеллект** — программы, которые выполняют задачи, обычно требующие человеческого мышления: понимают текст, распознают изображения, планируют и генерируют ответы. Я, Tabi, устроен иначе: мой мозг 1.1 — собственный код, база знаний, шаблоны и память, без внешней нейросети." },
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
  return "Этой столицы в моей базе Tabi 1.1 пока нет, выдумывать не буду. Напиши «Запомни, что столица … — …», и я сохраню это в твою память.";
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
    return `## Черновик\n\nПривет! Хочу рассказать про ${topic}. Это важно, потому что тема напрямую касается результата и удобства. Я сделал первый шаг и готов показать, как это работает на практике.\n\nЕсли интересно, напиши мне — обсудим детали и следующий шаг.\n\n> Это честный шаблон Tabi 1.1. Скажи, кому пишем и каким тоном, и я сделаю точнее.`;
  }
  if (has(t,"переведи","перевод на английский")) {
    const dict = {"привет":"hello","спасибо":"thank you","пока":"bye","игра":"game","студия":"studio","друг":"friend","помощь":"help","код":"code","музыка":"music","видео":"video","картинка":"image","голос":"voice","память":"memory"};
    const body = norm(afterColon || text.replace(/переведи|перевод на английский/gi,""));
    const words = body.split(" ").filter(Boolean);
    if (words.length && words.every((w) => dict[w])) return "Перевод: **" + words.map((w) => dict[w]).join(" ") + "**";
    return "Мой словарь Tabi 1.1 пока маленький: привет, спасибо, пока, игра, студия, друг, помощь, код, музыка, видео, картинка, голос, память. Длинные переводы пока честно не выдумываю.";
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

function brainReply(history, memories, user) {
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
    return "Честно: этого мой собственный мозг Tabi 1.1 пока не знает, а будущее и свежие события я не выдумываю.\n\n> Научи меня через «Запомни, что …», если это известный факт, или спроси из моей базы: наука, география, история, технологии, тексты, код и проекты студии.";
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
  return "Честно: этого мой собственный мозг Tabi 1.1 пока не знает, а выдумывать я не буду.\n\n" +
    "Я уже умею: общие знания из своей базы, столицы, тексты, математику и логику, код по шаблонам, разбор ошибок, идеи и планы, память, картинки, музыку, видео и голос.\n\n" +
    "> Научи меня: напиши «Запомни, что …» — я сохраню факт в твою личную память и буду отвечать им. Или переформулируй вопрос короче.";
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
        send({ type: "done", reply: text, model: "tabi-brain-1.1", model_label: MODEL_LABEL });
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
async function modelReply(env, history, memories, user) {
  return { mode: "tabi-brain", model: "tabi-brain-1.1", text: brainReply(history, memories, user) };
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
        mode: "tabi-brain",
        model: "tabi-brain-1.1",
        image_model: "procedural-browser",
        model_label: MODEL_LABEL,
        streaming: true,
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
      const regenerate = body.regenerate === true;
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
      if (!regenerate) {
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
        const replyText = brainReply(history, memories, user);
        const response = brainStream(replyText, saveReply);
        const headers = new Headers(response.headers);
        headers.set("x-conversation-id", convId);
        return new Response(response.body, { status: 200, headers });
      }
      let reply;
      try {
        reply = await modelReply(env, history, memories, user);
      } catch (error) {
        if (error instanceof ModelError) return err(error.status, error.message);
        return err(502, "Модель сейчас недоступна, сообщение сохранено");
      }
      await env.DB.prepare("INSERT INTO messages (id, conversation_id, user_id, role, body) VALUES (?, ?, ?, 'assistant', ?)")
        .bind(uid(), convId, user.id, reply.text).run();
      await env.DB.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").bind(nowIso(), convId).run();
      return json({ ok: true, conversation_id: convId, mode: reply.mode, model: reply.model || null, model_label: MODEL_LABEL, reply: reply.text });
    }

    // --- Картинки: собственные процедурные, генерируются в браузере ---
    if (path === "/api/image" && request.method === "POST") {
      return json({ ok: true, model: "procedural-browser",
        note: "Картинку рисует сам браузер Tabi без внешних моделей: кнопка «Картинка» в интерфейсе." });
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
