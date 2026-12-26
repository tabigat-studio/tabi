"use strict";
const $ = (id) => document.getElementById(id);
let mode = "login";
let conversationId = null;
let me = null;

// Голос Tabi: бесплатный браузерный speechSynthesis, без ключей и без сервера.
// На iPhone голос выбирается из голосов самого устройства, русский — если есть.
const voiceSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
let autoVoice = false;
let selectedVoiceKey = "";
let voiceRate = 1;
try {
  autoVoice = localStorage.getItem("tabi-auto-voice") === "1";
  selectedVoiceKey = localStorage.getItem("tabi-voice") || "";
  const savedRate = Number(localStorage.getItem("tabi-voice-rate"));
  if ([0.8, 0.9, 1, 1.1, 1.25].includes(savedRate)) voiceRate = savedRate;
} catch { /* localStorage может быть недоступен */ }
let speakingToken = 0;
let activeSpeakButton = null;

function voiceKey(voice) {
  return voice ? `${voice.voiceURI || voice.name}|${voice.lang || ""}` : "";
}
function availableVoices() {
  if (!voiceSupported) return [];
  const seen = new Set();
  const voices = window.speechSynthesis.getVoices().filter((voice) => {
    const key = voiceKey(voice);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Русские голоса первыми, затем голос устройства по умолчанию и остальные по имени.
  return voices.sort((a, b) => {
    const aRu = (a.lang || "").toLowerCase().startsWith("ru") ? 0 : 1;
    const bRu = (b.lang || "").toLowerCase().startsWith("ru") ? 0 : 1;
    if (aRu !== bRu) return aRu - bRu;
    if (Boolean(a.default) !== Boolean(b.default)) return a.default ? -1 : 1;
    return String(a.name).localeCompare(String(b.name), "ru");
  });
}
function selectedVoice() {
  const voices = availableVoices();
  return voices.find((voice) => voiceKey(voice) === selectedVoiceKey)
    || voices.find((voice) => (voice.lang || "").toLowerCase() === "ru-ru")
    || voices.find((voice) => (voice.lang || "").toLowerCase().startsWith("ru"))
    || voices.find((voice) => voice.default)
    || voices[0]
    || null;
}
function friendlyVoiceName(voice) {
  const cleanName = String(voice.name || "Голос устройства")
    .replace(/^Microsoft\s+/i, "")
    .replace(/\s*-\s*(Russian|Русский).*$/i, "")
    .trim();
  let language = voice.lang || "";
  try {
    const names = new Intl.DisplayNames(["ru"], { type: "language" });
    language = names.of((voice.lang || "").split("-")[0]) || language;
    language = language.charAt(0).toUpperCase() + language.slice(1);
  } catch { /* покажем код языка как есть */ }
  const marks = [];
  if ((voice.lang || "").toLowerCase().startsWith("ru")) marks.push("русский");
  if (voice.default) marks.push("по умолчанию");
  const details = [language, ...marks].filter(Boolean).join(" · ");
  return details ? `${cleanName} — ${details}` : cleanName;
}
function renderVoiceSettings() {
  const select = $("voice-select");
  const rateSelect = $("voice-rate");
  const preview = $("voice-preview");
  const hint = $("voice-hint");
  if (!select || !rateSelect || !preview || !hint) return;
  rateSelect.value = String(voiceRate);
  if (!voiceSupported) {
    select.innerHTML = "";
    const option = document.createElement("option");
    option.textContent = "Голоса недоступны";
    select.appendChild(option);
    select.disabled = true;
    rateSelect.disabled = true;
    preview.disabled = true;
    hint.textContent = "Этот браузер не умеет озвучивать текст. Открой Tabi в Safari, Chrome или Edge.";
    return;
  }
  const voices = availableVoices();
  select.innerHTML = "";
  if (!voices.length) {
    const option = document.createElement("option");
    option.textContent = "Голоса ещё загружаются…";
    select.appendChild(option);
    select.disabled = true;
    preview.disabled = true;
    hint.textContent = "Список голосов пока пустой: устройство ещё не отдало его браузеру. Подожди несколько секунд или обнови страницу. На iPhone русские голоса добавляются в Настройки → Универсальный доступ → Устный контент → Голоса.";
    return;
  }
  select.disabled = false;
  preview.disabled = false;
  for (const voice of voices) {
    const option = document.createElement("option");
    option.value = voiceKey(voice);
    option.textContent = friendlyVoiceName(voice);
    select.appendChild(option);
  }
  const current = selectedVoice();
  if (current) select.value = voiceKey(current);
  const russianCount = voices.filter((voice) => (voice.lang || "").toLowerCase().startsWith("ru")).length;
  hint.textContent = russianCount
    ? `Русских голосов на этом устройстве: ${russianCount}. Они стоят первыми, выбор сохраняется в этом браузере.`
    : "Русского голоса на этом устройстве не нашлось, поэтому Tabi будет читать выбранным голосом. На iPhone русский голос можно добавить в Настройки → Универсальный доступ → Устный контент → Голоса.";
}
if (voiceSupported && window.speechSynthesis.addEventListener) {
  // Голоса на многих устройствах появляются не сразу, а чуть позже загрузки.
  window.speechSynthesis.addEventListener("voiceschanged", renderVoiceSettings);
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
    activeSpeakButton.textContent = activeSpeakButton.dataset.idleLabel || "Озвучить";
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
    const voice = selectedVoice();
    const chunks = speechChunks(clean);
    chunks.forEach((chunk, index) => {
      const utterance = new SpeechSynthesisUtterance(chunk);
      utterance.lang = voice?.lang || "ru-RU";
      if (voice) utterance.voice = voice;
      utterance.rate = voiceRate;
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
    const voice = selectedVoice();
    utterance.lang = voice?.lang || "ru-RU";
    if (voice) utterance.voice = voice;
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
  btn.dataset.idleLabel = "Озвучить";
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
  highlightCode(codeEl, code);
  pre.appendChild(codeEl);
  wrap.append(head, pre);
  parent.appendChild(wrap);
}
// Красивый безопасный Markdown: всё вставляется только через textContent,
// HTML из ответа никогда не выполняется.
function addInline(parent, text) {
  const re = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith("**")) { const el = document.createElement("strong"); el.textContent = tok.slice(2, -2); parent.appendChild(el); }
    else if (tok.startsWith("`")) { const el = document.createElement("code"); el.className = "inline-code"; el.textContent = tok.slice(1, -1); parent.appendChild(el); }
    else if (tok.startsWith("[")) {
      const link = tok.match(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/);
      const a = document.createElement("a"); a.href = link[2]; a.textContent = link[1];
      a.target = "_blank"; a.rel = "noopener noreferrer"; parent.appendChild(a);
    } else { const el = document.createElement("em"); el.textContent = tok.slice(1, -1); parent.appendChild(el); }
    last = m.index + tok.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}
function highlightCode(codeEl, code) {
  const re = /(\/\/[^\n]*|#[^\n]*|'[^'\n]*'|"[^"\n]*"|`[^`\n]*`|\b(?:const|let|var|function|return|await|async|if|else|for|while|new|class|import|from|export|try|catch|throw)\b|\b\d+(?:\.\d+)?\b)/g;
  let last = 0, m;
  while ((m = re.exec(code))) {
    if (m.index > last) codeEl.appendChild(document.createTextNode(code.slice(last, m.index)));
    const span = document.createElement("span");
    const tok = m[0];
    span.className = tok.startsWith("//") || tok.startsWith("#") ? "tok-comment"
      : /^['"`]/.test(tok) ? "tok-string" : /^\d/.test(tok) ? "tok-number" : "tok-keyword";
    span.textContent = tok;
    codeEl.appendChild(span);
    last = m.index + tok.length;
  }
  if (last < code.length) codeEl.appendChild(document.createTextNode(code.slice(last)));
}
function renderMarkdown(parent, text) {
  parent.innerHTML = "";
  const parts = String(text).split(/```([\w+-]*)\n?([\s\S]*?)(?:```|$)/g);
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i]) renderMarkdownText(parent, parts[i]);
    if (i + 2 < parts.length && parts[i + 2] !== undefined && parts[i + 1] !== undefined) {
      addCodeBlock(parent, parts[i + 2].replace(/\n$/, ""), parts[i + 1]);
    }
  }
}
function renderMarkdownText(parent, text) {
  const lines = text.split("\n");
  let list = null, listType = null, table = null;
  const closeList = () => { list = null; listType = null; };
  const closeTable = () => { table = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { closeList(); closeTable(); continue; }
    const heading = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList(); closeTable();
      const h = document.createElement("h" + Math.min(4, heading[1].length + 2));
      h.className = "md-h"; addInline(h, heading[2]); parent.appendChild(h); continue;
    }
    if (/^---+$/.test(trimmed)) { closeList(); closeTable(); parent.appendChild(document.createElement("hr")); continue; }
    if (trimmed.startsWith(">")) {
      closeList(); closeTable();
      const q = document.createElement("blockquote"); q.className = "md-quote";
      addInline(q, trimmed.replace(/^>\s?/, "")); parent.appendChild(q); continue;
    }
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      const cells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      closeList();
      if (!table) {
        table = document.createElement("table"); table.className = "md-table";
        parent.appendChild(table);
      }
      const tr = document.createElement("tr");
      const isHead = table.children.length === 0;
      for (const cell of cells) {
        const td = document.createElement(isHead ? "th" : "td");
        addInline(td, cell); tr.appendChild(td);
      }
      table.appendChild(tr); continue;
    }
    closeTable();
    const bullet = trimmed.match(/^[-*•]\s+(.*)$/);
    const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const type = bullet ? "ul" : "ol";
      if (!list || listType !== type) {
        list = document.createElement(type); list.className = "md-list"; listType = type;
        parent.appendChild(list);
      }
      const li = document.createElement("li");
      addInline(li, (bullet || numbered)[1]); list.appendChild(li); continue;
    }
    closeList();
    const p = document.createElement("p"); p.className = "md-p";
    addInline(p, trimmed); parent.appendChild(p);
  }
}
function makeActionButton(label, onClick) {
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "speak-btn"; btn.textContent = label;
  btn.onclick = onClick;
  return btn;
}

function addMessage(role, text, options = {}) {
  const div = document.createElement("div");
  div.className = "msg " + role;
  const body = document.createElement("div");
  body.className = "msg-body";
  if (role === "assistant") renderMarkdown(body, text);
  else body.textContent = text;
  div.appendChild(body);
  let speakButton = null;
  if (role === "assistant" && !options.noActions) {
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    const copyBtn = makeActionButton("Копировать", async () => {
      try { await navigator.clipboard.writeText(text); copyBtn.textContent = "Скопировано"; }
      catch { copyBtn.textContent = "Не удалось"; }
      setTimeout(() => { copyBtn.textContent = "Копировать"; }, 1600);
    });
    actions.appendChild(copyBtn);
    if (voiceSupported) { speakButton = makeSpeakButton(text); actions.appendChild(speakButton); }
    if (options.canRegenerate) {
      actions.appendChild(makeActionButton("Повторить", () => regenerateReply(div)));
    }
    div.appendChild(actions);
  }
  $("messages").appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
  if (role === "assistant" && options.autoSpeak && autoVoice) speakText(text, speakButton);
  return div;
}
function showSuggestions() {
  const box = $("suggestions");
  if (!box) return;
  box.innerHTML = "";
  const examples = [
    "Объясни просто, почему небо голубое",
    "Что лучше: GitHub Pages или Cloudflare Worker?",
    "Проверь меня по фотосинтезу",
    "Разбери задачу: план развития Tabi",
    "Сценарий видео про Mystery World",
    "Как защитить приложение от XSS?",
  ];
  for (const example of examples) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "suggestion"; btn.textContent = example;
    btn.onclick = () => { $("message").value = example; $("chat-form").requestSubmit(); };
    box.appendChild(btn);
  }
  box.classList.remove("hidden");
}
function hideSuggestions() { $("suggestions")?.classList.add("hidden"); }
async function streamChat(payload, replaceDiv = null) {
  hideSuggestions();
  let div = replaceDiv;
  if (!div) {
    div = document.createElement("div");
    div.className = "msg assistant";
    $("messages").appendChild(div);
  }
  div.innerHTML = "";
  const thinking = document.createElement("div");
  thinking.className = "thinking";
  thinking.textContent = "Tabi думает";
  div.appendChild(thinking);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...payload, stream: true }),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    div.remove();
    throw new Error(data.error || "Ошибка запроса");
  }
  const newConv = res.headers.get("x-conversation-id");
  if (newConv) conversationId = newConv;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", full = "", lastRender = 0;
  const body = document.createElement("div");
  body.className = "msg-body";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim().startsWith("data:")) continue;
      let event;
      try { event = JSON.parse(line.trim().slice(5)); } catch { continue; }
      if (event.type === "delta") {
        full += event.text;
        if (thinking.parentNode) { div.innerHTML = ""; div.appendChild(body); }
        const now = Date.now();
        if (now - lastRender > 60) { renderMarkdown(body, full); lastRender = now; div.scrollIntoView({ block: "end" }); }
      } else if (event.type === "error") {
        div.remove();
        throw new Error(event.error || "Ошибка запроса");
      } else if (event.type === "done") {
        full = event.reply || full;
      }
    }
  }
  div.remove();
  addMessage("assistant", full, { autoSpeak: true, canRegenerate: true });
  loadConversations();
}
async function regenerateReply(div) {
  if (!conversationId) return;
  stopSpeech();
  $("chat-error").textContent = "";
  try {
    await streamChat({ regenerate: true, conversation_id: conversationId }, div);
  } catch (error) {
    $("chat-error").textContent = error.message;
  }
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
      hideSuggestions();
      history.messages.forEach((m, i) => addMessage(m.role, m.body,
        { canRegenerate: m.role === "assistant" && i === history.messages.length - 1 }));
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
    addMessage("assistant", `Привет, ${user.display_name}! Я Tabi, собственный ИИ Tabigat Studio со своим мозгом 1.2 без чужих моделей. Помогаю с кодом и текстами, рисую картинки, сочиняю музыку, монтирую видео и говорю выбранным голосом.`, { noActions: true });
    showSuggestions();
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
  addMessage("assistant", "Новый чат. Напиши сообщение или выбери пример ниже.", { noActions: true });
  showSuggestions();
};

function addMediaMessage(kind, src, caption, ext) {
  const div = document.createElement("div");
  div.className = "msg assistant media";
  const media = document.createElement(kind);
  media.src = src;
  if (kind === "video" || kind === "audio") { media.controls = true; media.playsInline = true; }
  if (kind === "img") media.alt = caption || "Картинка Tabi";
  const text = document.createElement("div");
  text.textContent = caption || "";
  const download = document.createElement("a");
  download.href = src;
  download.download = kind === "video" ? `tabi-video.${ext || "webm"}` : kind === "audio" ? "tabi-music.wav" : "tabi-image.jpg";
  download.textContent = kind === "video" ? "Скачать видео" : kind === "audio" ? "Скачать музыку" : "Скачать картинку";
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
// Собственная процедурная картинка Tabi: рисует сам браузер по описанию,
// без внешних моделей. Палитра и композиция зависят от слов описания.
async function requestImage(prompt) {
  const rand = seededRandom(hashSeed(prompt));
  const t = String(prompt).toLowerCase();
  const palettes = [
    ["#071126", "#2563eb", "#22d3ee", "#f2f6ff"],
    ["#160b2e", "#7c3aed", "#ec4899", "#fff7ed"],
    ["#052e22", "#059669", "#a3e635", "#ecfdf5"],
    ["#2b1207", "#ea580c", "#facc15", "#fffbeb"],
  ];
  let palette = palettes[Math.floor(rand() * palettes.length)];
  if (/космос|звезд|планет|ноч|лун/.test(t)) palette = palettes[0];
  if (/лес|природ|эколог|зелен/.test(t)) palette = palettes[2];
  if (/закат|огон|тепл|солнц/.test(t)) palette = palettes[3];
  const canvas = document.createElement("canvas");
  canvas.width = 1024; canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 1024, 1024);
  grad.addColorStop(0, palette[0]); grad.addColorStop(1, palette[1]);
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 1024, 1024);
  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = `rgba(255,255,255,${0.25 + rand() * 0.7})`;
    ctx.beginPath(); ctx.arc(rand() * 1024, rand() * 700, rand() * 2.4 + 0.4, 0, Math.PI * 2); ctx.fill();
  }
  const px = 300 + rand() * 420, py = 280 + rand() * 220, pr = 150 + rand() * 130;
  const planet = ctx.createRadialGradient(px - pr / 3, py - pr / 3, pr / 8, px, py, pr);
  planet.addColorStop(0, palette[3]); planet.addColorStop(0.45, palette[2]); planet.addColorStop(1, palette[1]);
  ctx.fillStyle = planet;
  ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = palette[2]; ctx.lineWidth = 10; ctx.globalAlpha = 0.75;
  ctx.beginPath(); ctx.ellipse(px, py + pr * 0.18, pr * 1.65, pr * 0.42, -0.32, 0, Math.PI * 2); ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = "rgba(3,9,24,0.82)";
  ctx.beginPath();
  ctx.moveTo(0, 1024);
  for (let x = 0; x <= 1024; x += 64) ctx.lineTo(x, 800 + Math.sin(x / 140 + rand() * 2) * 70 + rand() * 30);
  ctx.lineTo(1024, 1024); ctx.closePath(); ctx.fill();
  ctx.fillStyle = palette[3];
  ctx.font = "700 44px system-ui, sans-serif";
  ctx.fillText("Tabi", 48, 960);
  ctx.font = "28px system-ui, sans-serif";
  ctx.globalAlpha = 0.85;
  ctx.fillText(String(prompt).slice(0, 42), 48, 1000);
  ctx.globalAlpha = 1;
  return canvas.toDataURL("image/png");
}
async function makeImage(prompt) {
  addMessage("user", "Картинка: " + prompt);
  addMessage("assistant", "Рисую картинку сам, процедурно в браузере, без внешних моделей…", { noActions: true });
  const src = await requestImage(prompt);
  addMediaMessage("img", src, "Готово. Картинка не сохраняется в истории чата, скачай её, если нужна.");
}
// ===== Студия Tabi: генератор музыки и генератор видео в браузере =====
// Композицию и монтаж честно делает сам браузер, без внешних моделей:
// музыка синтезируется по нотам, видео монтируется из сгенерированных кадров
// с движением камеры, переходами, подписями и этой музыкой.
function hashSeed(text) {
  let h = 2166136261;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seededRandom(seed) {
  let a = seed || 1;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const MUSIC_MOODS = {
  happy: { label: "радостная", root: 60, scale: [0, 2, 4, 7, 9], chords: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]], wave: "triangle", drums: 0.8, bright: 5200 },
  calm: { label: "спокойная", root: 57, scale: [0, 2, 3, 7, 9], chords: [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]], wave: "sine", drums: 0.25, bright: 2600 },
  epic: { label: "эпичная", root: 50, scale: [0, 2, 3, 7, 8], chords: [[0, 3, 7], [8, 12, 15], [10, 14, 17], [7, 10, 14]], wave: "sawtooth", drums: 1, bright: 4200 },
  sad: { label: "грустная", root: 55, scale: [0, 2, 3, 7, 10], chords: [[0, 3, 7], [5, 8, 12], [8, 12, 15], [10, 14, 17]], wave: "triangle", drums: 0.35, bright: 2400 },
  electronic: { label: "электронная", root: 53, scale: [0, 3, 5, 7, 10], chords: [[0, 3, 7], [0, 3, 7], [8, 12, 15], [10, 14, 17]], wave: "square", drums: 1, bright: 6500 },
};
function midiFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
async function composeMusic({ prompt = "", mood = "happy", tempo = 104, duration = 24 }) {
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) throw new Error("Этот браузер не умеет генерировать музыку. Попробуй Safari, Chrome или Edge.");
  const cfg = MUSIC_MOODS[mood] || MUSIC_MOODS.happy;
  const rand = seededRandom(hashSeed(prompt + mood + tempo + Date.now().toString().slice(0, -4)));
  const sampleRate = 44100;
  const ctx = new OfflineCtx(2, Math.ceil(sampleRate * duration), sampleRate);
  const master = ctx.createGain(); master.gain.value = 0.82;
  const comp = ctx.createDynamicsCompressor();
  master.connect(comp); comp.connect(ctx.destination);
  // Лёгкое эхо для объёма.
  const delay = ctx.createDelay(1); delay.delayTime.value = 60 / tempo * 0.75;
  const feedback = ctx.createGain(); feedback.gain.value = 0.24;
  const delayGain = ctx.createGain(); delayGain.gain.value = 0.16;
  master.connect(delay); delay.connect(feedback); feedback.connect(delay);
  delay.connect(delayGain); delayGain.connect(comp);
  const tone = (midi, start, dur, type, gain, bright = cfg.bright) => {
    if (start >= duration) return;
    const osc = ctx.createOscillator(); osc.type = type; osc.frequency.value = midiFreq(midi);
    const filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = bright;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(gain, start + Math.min(0.03, dur / 3));
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(filter); filter.connect(env); env.connect(master);
    osc.start(start); osc.stop(start + dur + 0.05);
  };
  const noiseBuffer = ctx.createBuffer(1, sampleRate, sampleRate);
  const noiseData = noiseBuffer.getChannelData(0);
  for (let i = 0; i < noiseData.length; i += 1) noiseData[i] = rand() * 2 - 1;
  const noise = (start, dur, gain, freq, type = "highpass") => {
    if (start >= duration) return;
    const src = ctx.createBufferSource(); src.buffer = noiseBuffer;
    src.playbackRate.value = 0.8 + rand() * 0.5;
    const filter = ctx.createBiquadFilter(); filter.type = type; filter.frequency.value = freq;
    const env = ctx.createGain();
    env.gain.setValueAtTime(gain, start);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(filter); filter.connect(env); env.connect(master);
    src.start(start); src.stop(start + dur + 0.02);
  };
  const kick = (start, gain) => {
    const osc = ctx.createOscillator(); const env = ctx.createGain();
    osc.frequency.setValueAtTime(130, start);
    osc.frequency.exponentialRampToValueAtTime(42, start + 0.16);
    env.gain.setValueAtTime(gain, start);
    env.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
    osc.connect(env); env.connect(master); osc.start(start); osc.stop(start + 0.25);
  };
  const beat = 60 / tempo;
  const bar = beat * 4;
  const bars = Math.ceil(duration / bar);
  let melodyStep = 4;
  for (let b = 0; b < bars; b += 1) {
    const chord = cfg.chords[b % cfg.chords.length];
    const barStart = b * bar;
    const intro = b === 0 ? 0.55 : 1;
    const outro = b >= bars - 1 ? 0.6 : 1;
    const level = intro * outro;
    // Аккорды-пэды и бас.
    for (const note of chord) {
      tone(cfg.root + note, barStart, bar * 1.02, "sine", 0.055 * level, 1800);
      tone(cfg.root + note + 12, barStart, bar * 1.02, "triangle", 0.022 * level, 2400);
    }
    for (let i = 0; i < 4; i += 1) {
      tone(cfg.root + chord[0] - 12, barStart + i * beat, beat * 0.92, "sine", 0.16 * level, 900);
      if (mood === "electronic" || mood === "epic") {
        tone(cfg.root + chord[0] - 12, barStart + i * beat + beat / 2, beat * 0.4, "triangle", 0.07 * level, 1200);
      }
    }
    // Мелодия: случайная прогулка по гамме от описания, с паузами.
    for (let i = 0; i < 8; i += 1) {
      const start = barStart + i * beat / 2;
      if (rand() < 0.22) continue;
      melodyStep += Math.floor(rand() * 5) - 2;
      melodyStep = Math.max(0, Math.min(cfg.scale.length * 2 - 1, melodyStep));
      const octave = Math.floor(melodyStep / cfg.scale.length);
      const note = cfg.root + 12 + cfg.scale[melodyStep % cfg.scale.length] + octave * 12;
      const long = rand() < 0.25;
      tone(note, start, beat * (long ? 1.7 : 0.48), cfg.wave, 0.11 * level);
      if (rand() < 0.3) tone(note + 12, start, beat * 0.4, "sine", 0.035 * level);
    }
    // Арпеджио.
    for (let i = 0; i < 16; i += 1) {
      if (rand() < 0.35) continue;
      const note = cfg.root + 12 + chord[i % chord.length] + (i % 8 >= 4 ? 12 : 0);
      tone(note, barStart + i * beat / 4, beat * 0.24, "triangle", 0.028 * level, cfg.bright);
    }
    // Ритм: бочка, малый барабан, хэты.
    for (let i = 0; i < 4; i += 1) {
      kick(barStart + i * beat, 0.34 * cfg.drums * level);
      if (i === 1 || i === 3) noise(barStart + i * beat, 0.14, 0.13 * cfg.drums * level, 1600, "bandpass");
      noise(barStart + i * beat + beat / 2, 0.05, 0.045 * cfg.drums * level, 7500);
      noise(barStart + i * beat, 0.035, 0.025 * cfg.drums * level, 8500);
    }
  }
  return ctx.startRendering();
}
function audioBufferToWav(buffer) {
  const channels = Math.min(2, buffer.numberOfChannels);
  const length = buffer.length * channels * 2 + 44;
  const out = new ArrayBuffer(length);
  const view = new DataView(out);
  const writeText = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  writeText(0, "RIFF"); view.setUint32(4, length - 8, true); writeText(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  writeText(36, "data"); view.setUint32(40, length - 44, true);
  const data = [];
  for (let c = 0; c < channels; c += 1) data.push(buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < buffer.length; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const sample = Math.max(-1, Math.min(1, data[c][i]));
      view.setInt16(offset, sample * 32767, true); offset += 2;
    }
  }
  return new Blob([out], { type: "audio/wav" });
}
function checkStudioLimit(kind, max) {
  if (me?.role === "owner") return;
  const key = `tabi-${kind}-${new Date().toISOString().slice(0, 10)}`;
  let count = 0;
  try { count = Number(localStorage.getItem(key)) || 0; } catch { /* без хранилища лимит не посчитать */ }
  if (count >= max) throw new Error(`Дневной лимит на сегодня исчерпан: ${max}. Завтра можно снова.`);
  try { localStorage.setItem(key, String(count + 1)); } catch { /* просто не сохранится */ }
}
function studioSettings() {
  return {
    mood: $("music-mood")?.value || "happy",
    tempo: Number($("music-tempo")?.value) || 104,
    duration: Number($("music-duration")?.value) || 24,
    videoMusic: $("video-music")?.checked !== false,
  };
}
async function makeMusic(prompt) {
  checkStudioLimit("music", 20);
  const { mood, tempo, duration } = studioSettings();
  const title = prompt || `Музыка Tabi: ${MUSIC_MOODS[mood].label}`;
  addMessage("user", "Музыка: " + title);
  addMessage("assistant", "Сочиняю музыку: мелодия, аккорды, бас и ритм…");
  const buffer = await composeMusic({ prompt: title, mood, tempo, duration });
  const src = URL.createObjectURL(audioBufferToWav(buffer));
  addMediaMessage("audio", src, `Готово: ${MUSIC_MOODS[mood].label} музыка, ${tempo} ударов в минуту, ${duration} секунд. Нажми ▶, чтобы послушать, и скачай файл, в истории чата он не сохраняется.`);
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
function wrapCanvasText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const next = line ? line + " " + word : word;
    if (ctx.measureText(next).width > maxWidth && line) { lines.push(line); line = word; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}
async function assembleVideo(frames, prompt, mood, withMusic) {
  // Настоящий монтаж в браузере: движение камеры, переходы, частицы,
  // подписи и сгенерированная музыка. Это не ИИ-видеомодель: движение
  // создаёт монтаж, а не нейросеть, и Tabi честно говорит об этом.
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error("Этот браузер не умеет записывать видео. Попробуй обновлённый Safari, Chrome или Edge.");
  }
  const mimeType = ["video/mp4", "video/webm;codecs=vp9,opus", "video/webm"]
    .find((type) => window.MediaRecorder.isTypeSupported?.(type));
  if (!mimeType) throw new Error("Этот браузер не умеет записывать видео в доступном формате.");
  const images = await Promise.all(frames.map(loadImage));
  const canvas = document.createElement("canvas");
  canvas.width = 1280; canvas.height = 720;
  const ctx = canvas.getContext("2d");
  const perSceneMs = 3600;
  const fadeMs = 700;
  const totalMs = perSceneMs * images.length;
  const stream = canvas.captureStream(30);
  let audioCtx = null;
  if (withMusic) {
    try {
      const buffer = await composeMusic({ prompt, mood, tempo: studioSettings().tempo, duration: totalMs / 1000 + 0.4 });
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const destination = audioCtx.createMediaStreamDestination();
      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      const gain = audioCtx.createGain(); gain.gain.value = 0.9;
      source.connect(gain); gain.connect(destination);
      for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
      var startMusic = () => { audioCtx.resume(); source.start(); };
    } catch { audioCtx = null; }
  }
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6000000 });
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  const done = new Promise((resolve) => { recorder.onstop = resolve; });
  const rand = seededRandom(hashSeed(prompt));
  const particles = Array.from({ length: 70 }, () => ({
    x: rand(), y: rand(), r: 1 + rand() * 2.6, s: 0.008 + rand() * 0.03, o: 0.25 + rand() * 0.6,
  }));
  const drawScene = (img, index, t, alpha) => {
    // Движение камеры: приближение, отъезд и панорама по очереди.
    const moves = [
      { from: 1.06, to: 1.24, x: -34, y: -12 },
      { from: 1.24, to: 1.07, x: 38, y: 10 },
      { from: 1.1, to: 1.22, x: -46, y: 16 },
    ];
    const move = moves[index % moves.length];
    const eased = t * t * (3 - 2 * t);
    const scale = Math.max(canvas.width / img.width, canvas.height / img.height) * (move.from + (move.to - move.from) * eased);
    const w = img.width * scale, h = img.height * scale;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, (canvas.width - w) / 2 + move.x * eased, (canvas.height - h) / 2 + move.y * eased, w, h);
    ctx.restore();
  };
  recorder.start(250);
  if (typeof startMusic === "function") startMusic();
  const started = performance.now();
  await new Promise((resolve) => {
    const frame = () => {
      const elapsed = performance.now() - started;
      const index = Math.min(images.length - 1, Math.floor(elapsed / perSceneMs));
      const local = elapsed - index * perSceneMs;
      const t = Math.min(1, local / perSceneMs);
      ctx.fillStyle = "#050b1c";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      drawScene(images[index], index, t, 1);
      if (local > perSceneMs - fadeMs && index < images.length - 1) {
        drawScene(images[index + 1], index + 1, 0, (local - (perSceneMs - fadeMs)) / fadeMs);
      }
      // Свет и частицы поверх кадра.
      const glow = ctx.createRadialGradient(1080, 90, 40, 1080, 90, 620);
      glow.addColorStop(0, "rgba(34,211,238,0.20)");
      glow.addColorStop(1, "rgba(34,211,238,0)");
      ctx.fillStyle = glow; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#bfe9ff";
      for (const p of particles) {
        const y = ((p.y - elapsed / 1000 * p.s) % 1 + 1) % 1;
        ctx.globalAlpha = p.o * (0.55 + 0.45 * Math.sin(elapsed / 700 + p.x * 9));
        ctx.beginPath(); ctx.arc(p.x * canvas.width, y * canvas.height, p.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      // Затемнение снизу и подпись.
      const shade = ctx.createLinearGradient(0, 470, 0, 720);
      shade.addColorStop(0, "rgba(3,8,24,0)");
      shade.addColorStop(1, "rgba(3,8,24,0.82)");
      ctx.fillStyle = shade; ctx.fillRect(0, 470, canvas.width, 250);
      ctx.fillStyle = "#22d3ee";
      ctx.font = "700 25px system-ui, sans-serif";
      ctx.fillText(index === 0 ? "TABIGAT STUDIO" : `СЦЕНА ${index + 1} ИЗ ${images.length}`, 64, 572);
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 44px system-ui, sans-serif";
      const caption = index === 0 ? prompt : ["Продолжение истории", "Финал"][index - 1] || prompt;
      wrapCanvasText(ctx, caption, 1050).forEach((line, i) => ctx.fillText(line, 64, 626 + i * 50));
      // Полоса прогресса и затухание в начале и конце.
      ctx.fillStyle = "rgba(255,255,255,0.22)"; ctx.fillRect(64, 682, 1152, 5);
      ctx.fillStyle = "#22d3ee"; ctx.fillRect(64, 682, 1152 * Math.min(1, elapsed / totalMs), 5);
      const fade = Math.min(1, elapsed / 450, Math.max(0, (totalMs - elapsed) / 650));
      if (fade < 1) { ctx.fillStyle = `rgba(3,8,24,${1 - fade})`; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      if (elapsed >= totalMs) resolve();
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  recorder.stop();
  await done;
  if (audioCtx) audioCtx.close().catch(() => {});
  const type = mimeType.split(";")[0];
  return { src: URL.createObjectURL(new Blob(chunks, { type })), ext: type === "video/mp4" ? "mp4" : "webm" };
}
async function makeVideo(prompt) {
  checkStudioLimit("video", 5);
  const { mood, videoMusic } = studioSettings();
  addMessage("user", "Видео: " + prompt);
  addMessage("assistant", "Генерирую три сцены, сочиняю музыку и монтирую видео: движение камеры, переходы и подписи. Займёт около минуты.");
  const scenes = [
    prompt + ", opening scene, cinematic wide shot, no text",
    prompt + ", middle scene, closer view, same style and characters, no text",
    prompt + ", final scene, beautiful ending shot, same style and characters, no text",
  ];
  const frames = [];
  for (const scene of scenes) frames.push(await requestImage(scene));
  const { src, ext } = await assembleVideo(frames, prompt, mood, videoMusic);
  addMediaMessage("video", src, `Готово: видео со сценами, движением камеры, переходами, подписями${videoMusic ? " и сгенерированной музыкой" : ""}. Скачай его, в истории чата оно не сохраняется.`, ext);
}
async function runMedia(kind, prompt) {
  stopSpeech();
  primeSpeech();
  $("chat-error").textContent = "";
  try {
    if (kind === "image") await makeImage(prompt);
    else if (kind === "music") await makeMusic(prompt);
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
$("make-music").onclick = () => {
  const prompt = $("message").value.trim();
  $("message").value = "";
  runMedia("music", prompt);
};

$("chat-form").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("message").value.trim();
  if (!text) return;
  stopSpeech();
  primeSpeech();
  const command = text.match(/^\/(image|video|music|картинка|видео|музыка)\s+([\s\S]+)$/i);
  if (command) {
    $("message").value = "";
    runMedia(/image|картинка/i.test(command[1]) ? "image" : /music|музыка/i.test(command[1]) ? "music" : "video", command[2].trim());
    return;
  }
  $("chat-error").textContent = "";
  addMessage("user", text);
  $("message").value = "";
  try {
    await streamChat({ message: text, conversation_id: conversationId });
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
    $("status").textContent = health.model_label || "Собственный мозг Tabi 1.2";
    const modelLabel = $("model-label");
    if (modelLabel) modelLabel.textContent = health.model_label || "Собственный мозг Tabi 1.2 · без внешних ИИ-моделей";
    const data = await api("/api/me");
    await showChat(data.user);
  } catch {
    // Гость видит форму входа, это нормально.
  }
})();

renderVoiceToggle();
renderVoiceSettings();
// На iPhone список голосов иногда приходит с задержкой без события voiceschanged.
setTimeout(renderVoiceSettings, 600);
setTimeout(renderVoiceSettings, 1800);
$("voice-select").onchange = (event) => {
  selectedVoiceKey = event.target.value;
  try { localStorage.setItem("tabi-voice", selectedVoiceKey); } catch { /* выбор просто не сохранится */ }
  renderVoiceSettings();
};
$("voice-rate").onchange = (event) => {
  voiceRate = Number(event.target.value) || 1;
  try { localStorage.setItem("tabi-voice-rate", String(voiceRate)); } catch { /* выбор просто не сохранится */ }
};
$("voice-preview").dataset.idleLabel = "Послушать";
$("voice-preview").onclick = (event) => {
  const btn = event.currentTarget;
  if (activeSpeakButton === btn && voiceSupported && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
    stopSpeech();
  } else {
    speakText("Привет! Я Tabi, помощник Tabigat Studio. Так будет звучать мой голос.", btn);
  }
};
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


// Интерфейс конкурента: боковая колонка, настройки и удобный ввод одной рукой.
function setSidebar(open) {
  document.body.classList.toggle("sidebar-open", open);
  $("sidebar-backdrop")?.classList.toggle("hidden", !open);
}
function setSettings(open) {
  $("settings-panel")?.classList.toggle("hidden", !open);
  $("settings-backdrop")?.classList.toggle("hidden", !open);
}
$("sidebar-open")?.addEventListener("click", () => setSidebar(true));
$("sidebar-close")?.addEventListener("click", () => setSidebar(false));
$("sidebar-backdrop")?.addEventListener("click", () => setSidebar(false));
$("settings-open")?.addEventListener("click", () => setSettings(true));
$("settings-close")?.addEventListener("click", () => setSettings(false));
$("settings-backdrop")?.addEventListener("click", () => setSettings(false));
$("composer-voice")?.addEventListener("click", () => setSettings(true));
$("conversations")?.addEventListener("click", () => { if (window.innerWidth <= 860) setSidebar(false); });
const messageBox = $("message");
function growMessage() {
  if (!messageBox) return;
  messageBox.style.height = "auto";
  messageBox.style.height = Math.min(messageBox.scrollHeight, 160) + "px";
}
messageBox?.addEventListener("input", growMessage);
messageBox?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && window.innerWidth > 860) {
    event.preventDefault();
    $("chat-form").requestSubmit();
  }
});
