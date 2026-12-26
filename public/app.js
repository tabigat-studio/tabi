"use strict";
const $ = (id) => document.getElementById(id);
let mode = "login";
let conversationId = null;
let me = null;

// Голос Tabi: бесплатный браузерный speechSynthesis, без ключей и без сервера.
// На iPhone голос выбирается из голосов самого устройства, русский — если есть.
const voiceSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
let autoVoice = false;
try { autoVoice = localStorage.getItem("tabi-auto-voice") === "1"; } catch { /* localStorage может быть недоступен */ }
let speakingToken = 0;
let activeSpeakButton = null;

function russianVoice() {
  if (!voiceSupported) return null;
  const voices = window.speechSynthesis.getVoices();
  return voices.find((v) => v.lang && v.lang.toLowerCase() === "ru-ru")
    || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("ru"))
    || null;
}
if (voiceSupported && window.speechSynthesis.addEventListener) {
  // Голоса на многих устройствах появляются не сразу, а чуть позже загрузки.
  window.speechSynthesis.addEventListener("voiceschanged", () => { russianVoice(); });
}
function textForSpeech(text) {
  // Блоки кода вслух не читаем: заменяем короткой фразой.
  return String(text)
    .replace(/```[\w+-]*\n?[\s\S]*?```/g, " Код показан на экране. ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/https?:\/\/\S+/g, " ссылка ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/[*_~>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
function speechChunks(text) {
  // Длинные ответы режем на короткие фразы: так надёжнее на iPhone и в Chrome.
  const sentences = text.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) || [text];
  const chunks = [];
  let current = "";
  for (const sentence of sentences) {
    const part = sentence.trim();
    if (!part) continue;
    if (part.length > 180) {
      if (current) { chunks.push(current); current = ""; }
      let piece = "";
      for (const word of part.split(" ")) {
        if ((piece + " " + word).trim().length > 180 && piece) { chunks.push(piece); piece = word; }
        else piece = (piece + " " + word).trim();
      }
      if (piece) chunks.push(piece);
    } else if ((current + " " + part).trim().length > 180 && current) {
      chunks.push(current);
      current = part;
    } else {
      current = (current + " " + part).trim();
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
function resetSpeakButton() {
  if (activeSpeakButton) {
    activeSpeakButton.textContent = "Озвучить";
    activeSpeakButton.setAttribute("aria-pressed", "false");
  }
  activeSpeakButton = null;
}
function stopSpeech() {
  speakingToken += 1;
  if (voiceSupported) window.speechSynthesis.cancel();
  resetSpeakButton();
}
function speakText(text, button = null) {
  if (!voiceSupported) return;
  const clean = textForSpeech(text);
  if (!clean) return;
  const token = ++speakingToken;
  const wasSpeaking = window.speechSynthesis.speaking || window.speechSynthesis.pending;
  window.speechSynthesis.cancel();
  resetSpeakButton();
  activeSpeakButton = button;
  if (button) {
    button.textContent = "Остановить";
    button.setAttribute("aria-pressed", "true");
  }
  const start = () => {
    if (token !== speakingToken) return;
    const voice = russianVoice();
    const chunks = speechChunks(clean);
    chunks.forEach((chunk, index) => {
      const utterance = new SpeechSynthesisUtterance(chunk);
      utterance.lang = "ru-RU";
      if (voice) utterance.voice = voice;
      utterance.rate = 1;
      utterance.pitch = 1;
      if (index === chunks.length - 1) {
        const done = () => { if (token === speakingToken) resetSpeakButton(); };
        utterance.onend = done;
        utterance.onerror = done;
      }
      window.speechSynthesis.speak(utterance);
    });
  };
  // Сразу после cancel() iPhone иногда теряет новую фразу, поэтому короткая пауза.
  if (wasSpeaking) setTimeout(start, 80);
  else start();
}
function primeSpeech() {
  // iPhone разрешает голос после нажатия человека. Тихая фраза при отправке
  // сообщения открывает голос, чтобы ответ потом прочитался сам.
  if (!voiceSupported || !autoVoice) return;
  try {
    const utterance = new SpeechSynthesisUtterance(" ");
    utterance.lang = "ru-RU";
    utterance.volume = 0;
    window.speechSynthesis.speak(utterance);
  } catch { /* голос просто не откроется, кнопка «Озвучить» всё равно работает */ }
}
function renderVoiceToggle() {
  const btn = $("voice-toggle");
  if (!btn) return;
  if (!voiceSupported) {
    btn.disabled = true;
    btn.textContent = "Автоозвучка недоступна";
    btn.setAttribute("aria-pressed", "false");
    return;
  }
  btn.textContent = autoVoice ? "Автоозвучка: включена" : "Автоозвучка: выключена";
  btn.setAttribute("aria-pressed", String(autoVoice));
  btn.classList.toggle("on", autoVoice);
}
function makeSpeakButton(text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "speak-btn";
  btn.textContent = "Озвучить";
  btn.setAttribute("aria-pressed", "false");
  btn.onclick = () => {
    if (activeSpeakButton === btn && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
      stopSpeech();
    } else {
      speakText(text, btn);
    }
  };
  return btn;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Ошибка запроса");
  return data;
}
function addCodeBlock(parent, code, language) {
  const wrap = document.createElement("div");
  wrap.className = "codeblock";
  const head = document.createElement("div");
  head.className = "codehead";
  const label = document.createElement("span");
  label.textContent = language || "код";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "copy-code";
  copy.textContent = "Копировать";
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      copy.textContent = "Скопировано";
    } catch {
      copy.textContent = "Не удалось";
    }
    setTimeout(() => { copy.textContent = "Копировать"; }, 1600);
  };
  head.append(label, copy);
  const pre = document.createElement("pre");
  const codeEl = document.createElement("code");
  codeEl.textContent = code;
  pre.appendChild(codeEl);
  wrap.append(head, pre);
  parent.appendChild(wrap);
}
function addMessage(role, text, options = {}) {
  const div = document.createElement("div");
  div.className = "msg " + role;
  // Блоки кода ```язык ... ``` показываем отдельно с кнопкой копирования.
  // Весь текст вставляем только через textContent: HTML из ответа не выполняется.
  const parts = String(text).split(/```([\w+-]*)\n?([\s\S]*?)```/g);
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i]) {
      const span = document.createElement("span");
      span.textContent = parts[i];
      div.appendChild(span);
    }
    if (i + 2 < parts.length) addCodeBlock(div, parts[i + 2].replace(/\n$/, ""), parts[i + 1]);
  }
  let speakButton = null;
  if (role === "assistant" && voiceSupported) {
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    speakButton = makeSpeakButton(text);
    actions.appendChild(speakButton);
    div.appendChild(actions);
  }
  $("messages").appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
  // Автоозвучка только для новых ответов, не для истории чата и приветствия.
  if (role === "assistant" && options.autoSpeak && autoVoice) speakText(text, speakButton);
}
async function loadConversations() {
  const data = await api("/api/conversations");
  const list = $("conversations");
  list.innerHTML = "";
  for (const conv of data.conversations) {
    const li = document.createElement("li");
    li.textContent = conv.title;
    li.onclick = async () => {
      stopSpeech();
      conversationId = conv.id;
      $("messages").innerHTML = "";
      const history = await api(`/api/conversations/${conv.id}/messages`);
      for (const m of history.messages) addMessage(m.role, m.body);
    };
    list.appendChild(li);
  }
}
async function loadMemories() {
  const data = await api("/api/memories");
  const list = $("memories");
  list.innerHTML = "";
  for (const memory of data.memories) {
    const li = document.createElement("li");
    li.textContent = memory.body;
    list.appendChild(li);
  }
}
async function loadAdmin() {
  if (me?.role !== "owner") return;
  $("admin").classList.remove("hidden");
  const data = await api("/api/admin/users");
  const list = $("admin-users");
  list.innerHTML = "";
  for (const user of data.users) {
    const li = document.createElement("li");
    li.textContent = `${user.display_name} · ${user.email} · ${user.role} · ${user.status}`;
    if (user.id !== me.id) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = user.status === "banned" ? "Разбанить" : "Забанить";
      btn.onclick = async () => {
        await api(`/api/admin/users/${user.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: user.status === "banned" ? "active" : "banned" }),
        });
        loadAdmin();
      };
      li.appendChild(btn);
    }
    list.appendChild(li);
  }
}
async function showChat(user) {
  me = user;
  $("auth").classList.add("hidden");
  $("chat").classList.remove("hidden");
  $("userbox").classList.remove("hidden");
  $("username").textContent = `${user.display_name} (${user.role === "owner" ? "владелец" : "пользователь"})`;
  await Promise.all([loadConversations(), loadMemories(), loadAdmin()]);
  if (!$("messages").children.length) {
    addMessage("assistant", `Привет, ${user.display_name}! Я Tabi, помощник Tabigat Studio. Помогаю с программированием и текстами, генерирую картинки кнопкой «Картинка» и собираю видео из кадров кнопкой «Видео из кадров». Включи сверху «Автоозвучка», и я буду читать ответы вслух.`);
  }
}
function setMode(next) {
  mode = next;
  $("tab-login").classList.toggle("active", mode === "login");
  $("tab-register").classList.toggle("active", mode === "register");
  $("name-row").classList.toggle("hidden", mode !== "register");
  $("auth-submit").textContent = mode === "login" ? "Войти" : "Создать аккаунт";
  $("password").autocomplete = mode === "login" ? "current-password" : "new-password";
}
$("tab-login").onclick = () => setMode("login");
$("tab-register").onclick = () => setMode("register");
$("auth-form").onsubmit = async (event) => {
  event.preventDefault();
  $("auth-error").textContent = "";
  try {
    const payload = { email: $("email").value, password: $("password").value };
    if (mode === "register") payload.display_name = $("name").value;
    const data = await api(`/api/auth/${mode}`, { method: "POST", body: JSON.stringify(payload) });
    await showChat(data.user);
  } catch (error) {
    $("auth-error").textContent = error.message;
  }
};
$("logout").onclick = async () => {
  stopSpeech();
  await api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
  location.reload();
};
$("new-chat").onclick = () => {
  stopSpeech();
  conversationId = null;
  $("messages").innerHTML = "";
  addMessage("assistant", "Новый чат. Напиши сообщение.");
};

function addMediaMessage(kind, src, caption) {
  const div = document.createElement("div");
  div.className = "msg assistant media";
  const media = document.createElement(kind);
  media.src = src;
  if (kind === "video") { media.controls = true; media.playsInline = true; }
  if (kind === "img") media.alt = caption || "Картинка Tabi";
  const text = document.createElement("div");
  text.textContent = caption || "";
  const download = document.createElement("a");
  download.href = src;
  download.download = kind === "video" ? "tabi-video.webm" : "tabi-image.jpg";
  download.textContent = kind === "video" ? "Скачать видео" : "Скачать картинку";
  div.append(media, text, download);
  let speakButton = null;
  if (voiceSupported && caption) {
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    speakButton = makeSpeakButton(caption);
    actions.appendChild(speakButton);
    div.appendChild(actions);
  }
  $("messages").appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
  if (autoVoice && caption) speakText(caption, speakButton);
}
async function requestImage(prompt) {
  const data = await api("/api/image", { method: "POST", body: JSON.stringify({ prompt }) });
  return data.image;
}
async function makeImage(prompt) {
  addMessage("user", "Картинка: " + prompt);
  addMessage("assistant", "Генерирую картинку на бесплатном Workers AI…");
  const src = await requestImage(prompt);
  addMediaMessage("img", src, "Готово. Картинка не сохраняется в истории чата, скачай её, если нужна.");
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
async function assembleVideo(frames) {
  // Честная сборка видео из кадров: движение камеры по картинкам, запись в WebM.
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error("Этот браузер не умеет собирать видео. Попробуй Chrome или Edge.");
  }
  const images = await Promise.all(frames.map(loadImage));
  const canvas = document.createElement("canvas");
  canvas.width = 1280; canvas.height = 720;
  const ctx = canvas.getContext("2d");
  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
  const chunks = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  const done = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start();
  const perFrameMs = 2200;
  for (const img of images) {
    const start = performance.now();
    while (performance.now() - start < perFrameMs) {
      const t = (performance.now() - start) / perFrameMs;
      const scale = 1.08 + t * 0.12;
      const w = canvas.width * scale, h = canvas.height * scale;
      ctx.fillStyle = "#071426";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }
  recorder.stop();
  await done;
  return URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
}
async function makeVideo(prompt) {
  addMessage("user", "Видео: " + prompt);
  addMessage("assistant", "Генерирую три кадра и собираю видео с движением камеры. Это не полноценная видеомодель, а честная сборка из картинок.");
  const scenes = [
    prompt + ", opening scene, cinematic wide shot",
    prompt + ", middle scene, closer view, same style and characters",
    prompt + ", final scene, beautiful ending shot, same style and characters",
  ];
  const frames = [];
  for (const scene of scenes) frames.push(await requestImage(scene));
  const src = await assembleVideo(frames);
  addMediaMessage("video", src, "Готово: видео собрано из трёх сгенерированных кадров. Скачай его, в истории чата оно не сохраняется.");
}
async function runMedia(kind, prompt) {
  stopSpeech();
  primeSpeech();
  $("chat-error").textContent = "";
  try {
    if (kind === "image") await makeImage(prompt);
    else await makeVideo(prompt);
  } catch (error) {
    $("chat-error").textContent = error.message;
  }
}
$("make-image").onclick = () => {
  const prompt = $("message").value.trim();
  if (!prompt) { $("chat-error").textContent = "Сначала опиши картинку в поле сообщения."; return; }
  $("message").value = "";
  runMedia("image", prompt);
};
$("make-video").onclick = () => {
  const prompt = $("message").value.trim();
  if (!prompt) { $("chat-error").textContent = "Сначала опиши видео в поле сообщения."; return; }
  $("message").value = "";
  runMedia("video", prompt);
};

$("chat-form").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("message").value.trim();
  if (!text) return;
  stopSpeech();
  primeSpeech();
  const command = text.match(/^\/(image|video|картинка|видео)\s+([\s\S]+)$/i);
  if (command) {
    $("message").value = "";
    runMedia(/image|картинка/i.test(command[1]) ? "image" : "video", command[2].trim());
    return;
  }
  $("chat-error").textContent = "";
  addMessage("user", text);
  $("message").value = "";
  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ message: text, conversation_id: conversationId }),
    });
    conversationId = data.conversation_id;
    addMessage("assistant", data.reply, { autoSpeak: true });
    loadConversations();
  } catch (error) {
    $("chat-error").textContent = error.message;
  }
};
$("memory-form").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("memory-input").value.trim();
  if (!text) return;
  await api("/api/memories", { method: "POST", body: JSON.stringify({ body: text }) });
  $("memory-input").value = "";
  loadMemories();
};
(async () => {
  try {
    const health = await api("/api/health");
    $("status").textContent = health.mode === "workers-ai"
      ? "Tabi работает бесплатно на Cloudflare Workers AI"
      : health.mode === "openai-compatible"
        ? "Tabi подключён к запасной модели"
        : "Tabi в демо-режиме: Workers AI ещё не подключён";
    const data = await api("/api/me");
    await showChat(data.user);
  } catch {
    // Гость видит форму входа, это нормально.
  }
})();

renderVoiceToggle();
$("voice-toggle").onclick = () => {
  if (!voiceSupported) return;
  autoVoice = !autoVoice;
  try { localStorage.setItem("tabi-auto-voice", autoVoice ? "1" : "0"); } catch { /* выбор просто не сохранится */ }
  renderVoiceToggle();
  if (autoVoice) {
    speakText("Автоозвучка включена. Теперь я буду читать ответы вслух.");
  } else {
    stopSpeech();
  }
};

for (const btn of document.querySelectorAll("[data-prompt]")) {
  btn.onclick = () => {
    $("message").value = btn.dataset.prompt;
    $("message").focus();
  };
}
