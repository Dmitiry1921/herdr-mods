// Диктовка с текстом по ходу речи. node dictate.mjs <base>
// ffmpeg пишет микрофон в <base>.pcm, whisper-server держит модель в памяти. Готовая фраза (до паузы) распознаётся
// один раз и больше не меняется, раз в долю секунды заново распознаётся только текущая: текст в <base>.txt растёт
// с конца, как диктовка в Claude, а не переписывается целиком (раньше каждый проход брал запись с начала, и середина
// текста менялась, пока говоришь: «4,89» терялось через минуту).
// Звук на старте и на стопе — системные звуки macOS.
// Файл <base>.stop — остановить: последний проход, <base>.done. Ошибка — <base>.err. <base>.cancel вместе со .stop — без прохода.
// Общий для чата (overrides/chat/composer.js) и окна новой сессии (ygg-new).
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";

const base = process.argv[2];
const H = os.homedir();
const PATH = `/opt/homebrew/bin:/usr/local/bin:${H}/.local/bin:/usr/bin:/bin`;
const env = { ...process.env, PATH };
// DICTATE_FILE: вместо микрофона файл в реальном времени (проверка без голоса).
const MODEL = `${H}/.cache/whisper-cpp/ggml-large-v3-turbo.bin`;
// Детектор речи Silero: в модель попадает только голос. На шуме пауз whisper выдумывал титры субтитров («Редактор
// субтитров А.Семкин Корректор А.Егорова» — на розовом шуме 3 из 3, с детектором пусто; пользователь, 08.12.2026).
// Файл ~1 МБ, качается при первом запуске сервера; не скачался — сервер без детектора, остаётся фильтр junk.
const VAD = `${H}/.cache/whisper-cpp/ggml-silero-v5.1.2.bin`;
const VAD_URL = "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin";
const SERVER_REV = 2; // меняется с флагами сервера: общий сервер со старыми флагами заменяется
const RATE = 16000, BYTES = 2; // моно, 16 бит
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
// Термины, которые whisper без подсказки пишет по-русски («Гербер», «Клод», «России» вместо Yggdrasil). Свои — по строке
// или через запятую в ~/.config/herdr-app/data/dictate/glossary.txt.
const GLOSSARY = ["Claude", "Claude Code", "Codex", "Herdr", "Whisper", "Yggdrasil", "Jira", "Confluence", "Bitbucket", "GitHub",
  "Jenkins", "PR", "worktree", "commit", "push", "merge", "sandbox", "staging", "prod", "TypeScript", "Node"];
// Когда текст менялся в последний раз: 3 минуты без новых слов — запись кончается сама (брошенное окно, забытая кнопка).
let heardAt = Date.now(), heardTxt = "";
const put = (ext, s) => {
  if (ext === "txt" && s !== heardTxt) { heardTxt = s; heardAt = Date.now(); }
  fs.writeFileSync(`${base}.${ext}.tmp`, s); fs.renameSync(`${base}.${ext}.tmp`, `${base}.${ext}`);
};
// Файлы — под ~/.config/herdr-app/data/dictate: моды Herdr читают только в домашней папке и пишут только туда.
fs.mkdirSync(base.slice(0, base.lastIndexOf("/")), { recursive: true });
let words = GLOSSARY;
try { words = [...new Set([...GLOSSARY, ...fs.readFileSync(`${base.slice(0, base.lastIndexOf("/"))}/glossary.txt`, "utf8").split(/[\n,]/).map((w) => w.trim()).filter(Boolean)])]; } catch {}
// Пример фразы с терминами сильнее голого списка: whisper подражает стилю подсказки.
// Без «Термины:» — на шуме whisper повторял это слово («Терминат, Терминат…», «Термина: Девчонкин, Казахстан»).
const HINT = `В Herdr открыл чат Claude, в Yggdrasil задача из Jira, PR в Bitbucket. Ещё говорю про ${words.join(", ")}.`;
for (const e of ["pcm", "txt", "stop", "cancel", "done", "err", "lvl", "live", "beat"]) fs.rmSync(`${base}.${e}`, { force: true });
// Брошенные записи: процесс убили снаружи (Herdr перезагрузил мод, таймаут exec), а ffmpeg писал дальше — файлы
// по 2–3 ГБ за сутки. Идущая запись дописывается каждую секунду, так что всё, что не менялось час, — мусор.
{
  const dir = base.slice(0, base.lastIndexOf("/"));
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".pcm")) continue;
    try { if (Date.now() - fs.statSync(`${dir}/${f}`).mtimeMs > 3600000) fs.rmSync(`${dir}/${f}`, { force: true }); } catch {}
  }
}

// Один whisper-server на все диктовки (пользователь, 08.12.2026: «не первый раз — сделай стабильно»). Раньше каждая
// запускала свой и грузила модель 1,6 ГБ: две диктовки сразу или холодный диск — сервер не успевал за 12 с, и запись
// падала с «Не поднялся whisper-server». Теперь: server.json — порт и pid общего; поднимает его первая диктовка под
// замком (server.lock), остальные ждут его до минуты; отдельный сторож гасит сервер через 10 минут без диктовок
// (server.used — когда им пользовались).
const DIR = base.slice(0, base.lastIndexOf("/"));
// Движок: GigaAM v4 от Сбера (пользователь, 08.12.2026: «ставь её сразу» — whisper выдумывал титры субтитров на паузах);
// whisper — запасной: пока GigaAM ставится (gigaam-setup.sh, в фоне при первой диктовке), если не поднялась, или
// если в <dictate>/engine.txt написано «whisper». У каждого движка свой общий сервер: server[-gigaam].json/.used/.lock.
const GIGA = `${H}/.cache/gigaam`, HERE = new URL(".", import.meta.url).pathname;
const want = (() => { try { return fs.readFileSync(`${DIR}/engine.txt`, "utf8").trim(); } catch { return ""; } })();
if (want !== "whisper" && !fs.existsSync(`${GIGA}/ready`)) {
  let started = 0;
  try { started = fs.statSync(`${GIGA}/setup.started`).mtimeMs; } catch {}
  if (Date.now() - started > 30 * 60000) {
    try { fs.mkdirSync(GIGA, { recursive: true }); fs.writeFileSync(`${GIGA}/setup.started`, ""); } catch {}
    spawn("sh", [`${HERE}gigaam-setup.sh`], { env, stdio: "ignore", detached: true }).unref();
  }
}
let engine = want !== "whisper" && fs.existsSync(`${GIGA}/ready`) ? "gigaam" : "whisper";
let SRV, USED, LOCK;
const useEngine = (e) => { engine = e; const x = e === "gigaam" ? "-gigaam" : ""; SRV = `${DIR}/server${x}.json`; USED = `${DIR}/server${x}.used`; LOCK = `${DIR}/server${x}.lock`; };
useEngine(engine);
const touch = () => { try { fs.writeFileSync(USED, String(Date.now())); } catch {} };
const alive = async (p) => { try { await fetch(`http://127.0.0.1:${p}/`, { signal: AbortSignal.timeout(5000) }); return true; } catch { return false; } };
const REAPER = `const fs=require("fs");const [srv,used,pid]=process.argv.slice(1);setInterval(()=>{let s=null;try{s=JSON.parse(fs.readFileSync(srv,"utf8"))}catch{}
if(!s||String(s.pid)!==pid)process.exit(0);let m=0;try{m=fs.statSync(used).mtimeMs}catch{}let gone=false;try{process.kill(+pid,0)}catch{gone=true}
if(gone||Date.now()-m>600000){try{process.kill(+pid)}catch{}try{fs.rmSync(srv)}catch{}process.exit(0)}},30000);`;
async function ensureServer() {
  const until = Date.now() + 60000;
  while (Date.now() < until) {
    let cur = null;
    try { cur = JSON.parse(fs.readFileSync(SRV, "utf8")); } catch {}
    // процесс сервера жив — он наш: занятый распознаванием отвечает не сразу, ждать, а не поднимать второй
    let pidAlive = false;
    if (cur?.pid) { try { process.kill(cur.pid, 0); pidAlive = true; } catch {} }
    // сервер старой версии (без детектора речи) — погасить, поднимется новый
    if (engine === "whisper" && cur?.port && pidAlive && cur.rev !== SERVER_REV && !(cur.rev === 0 && !fs.existsSync(VAD))) {
      try { process.kill(cur.pid); } catch {}
      fs.rmSync(SRV, { force: true });
      await sleep(300);
      continue;
    }
    if (cur?.port && pidAlive) {
      if (await alive(cur.port)) { touch(); return cur.port; }
      await sleep(300);
      continue;
    }
    let fd = null;
    try { fd = fs.openSync(LOCK, "wx"); } catch {
      // поднимает другая диктовка; замок старше 90 с — брошенный
      try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 90000) fs.rmSync(LOCK, { force: true }); } catch {}
      await sleep(200);
      continue;
    }
    try {
      const port = 47600 + Math.floor(Math.random() * 300);
      if (engine === "whisper" && !fs.existsSync(VAD)) {
        try {
          const r = await fetch(VAD_URL, { signal: AbortSignal.timeout(20000) });
          const b = Buffer.from(await r.arrayBuffer());
          if (r.ok && b.length > 500000) { fs.writeFileSync(`${VAD}.tmp`, b); fs.renameSync(`${VAD}.tmp`, VAD); }
        } catch {}
      }
      const vad = fs.existsSync(VAD) ? ["--vad", "-vm", VAD] : [];
      const srv = engine === "gigaam" ? spawn(`${GIGA}/venv/bin/python`, [`${HERE}gigaam-server.py`, String(port)], { env, stdio: "ignore", detached: true })
        : spawn("whisper-server", ["-m", MODEL, "-l", "ru", "-t", String(Math.max(4, Math.min(8, os.availableParallelism() - 2))), ...vad, "--host", "127.0.0.1", "--port", String(port)], { env, stdio: "ignore", detached: true });
      srv.unref();
      // без детектора — rev 0: заменится, когда файл детектора появится; скачать снова — при следующем запуске сервера
      fs.writeFileSync(SRV, JSON.stringify({ port, pid: srv.pid, at: Date.now(), rev: vad.length ? SERVER_REV : 0 }));
      touch();
      spawn(process.execPath, ["-e", REAPER, SRV, USED, String(srv.pid)], { stdio: "ignore", detached: true }).unref();
      while (Date.now() < until && srv.exitCode === null) { if (await alive(port)) return port; await sleep(150); }
    } finally { try { fs.closeSync(fd); } catch {} fs.rmSync(LOCK, { force: true }); }
  }
  return null;
}
let port = null;
const ding = (name) => new Promise((r) => { const p = spawn("afplay", ["-v", "0.5", `/System/Library/Sounds/${name}.aiff`], { stdio: "ignore" }); p.on("exit", r); p.on("error", r); });
// Микрофон — сразу. Раньше сначала ждали конца звука Tink (afplay 1,4 с), а холодный микрофон открывается до 4 с:
// кнопка уже показывала запись, а первые слова не писались вовсе (пользователь, 07.12.2026). Теперь Tink звучит,
// когда первые байты записи уже пришли: звук — знак «говори», а поле до него пишет «включаю микрофон» (<base>.live).
const mic = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", ...(process.env.DICTATE_FILE ? ["-re", "-i", process.env.DICTATE_FILE] : ["-f", "avfoundation", "-i", ":default"]), "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-flush_packets", "1", "-y", `${base}.pcm`], { env, stdio: ["ignore", "ignore", "pipe"] });
// Herdr убивает диктовку и SIGKILL (перезагрузка мода, таймаут exec): обработчики сигналов ниже не успевают, а ffmpeg
// осиротевшим писал микрофон часами (09.12.2026: шесть записей, 1,6 ГБ, самая старая с утра). Сторож снаружи гасит его.
spawn(process.execPath, ["-e", `const [p,m]=process.argv.slice(1).map(Number);const alive=(x)=>{try{process.kill(x,0);return true}catch{return false}};
setInterval(()=>{if(!alive(m))process.exit(0);if(!alive(p)){try{process.kill(m,"SIGINT")}catch{}process.exit(0)}},1000);`, String(process.pid), String(mic.pid)],
  { stdio: "ignore", detached: true }).unref();
let micErr = "";
mic.stderr.on("data", (d) => { micErr += d; });
const micDone = new Promise((r) => mic.on("exit", r));
// Кусок записи со звуком Tink глушится нулями: whisper его не слышит.
let muteFrom = 0, muteTo = 0;
(async () => {
  for (let i = 0; i < 500 && mic.exitCode === null; i++) {
    let size = 0;
    try { size = fs.statSync(`${base}.pcm`).size; } catch {}
    if (size > 0) {
      put("live", "1");
      if (!process.env.DICTATE_FILE) { muteFrom = size - (size % BYTES); muteTo = muteFrom + RATE * BYTES * 0.5; void ding("Tink"); }
      return;
    }
    await sleep(20);
  }
})();
// Убили нас — не оставлять микрофон и сервер работать без хозяина.
for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(sig, () => { try { mic.kill("SIGINT"); } catch {} process.exit(1); });
const end = async (err) => {
  if (!process.env.DICTATE_FILE) await ding(err ? "Basso" : "Pop");
  if (err) put("err", err);
  try { mic.kill("SIGINT"); } catch {}
  fs.rmSync(`${base}.pcm`, { force: true });
  fs.rmSync(`${base}.lvl`, { force: true });
  put("done", "1");
  process.exit(0);
};
setTimeout(() => void end("Запись дольше 15 минут"), 15 * 60000).unref();

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * BYTES, 28); h.writeUInt16LE(BYTES, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
// Громкость кадров по 50 мс в дБ.
const FRAME = RATE * BYTES * 0.05;
function dbs(pcm, from) {
  const out = [];
  for (let o = from; o + FRAME <= pcm.length; o += FRAME) {
    let sum = 0; for (let i = o; i < o + FRAME; i += 2) { const v = pcm.readInt16LE(i) / 32768; sum += v * v; }
    out.push(20 * Math.log10(Math.sqrt(sum / (FRAME / 2)) || 1e-9));
  }
  return out;
}
// Порог тишины: шум комнаты (10-й процентиль) + 10 дБ, в пределах -50…-35 дБ.
const quiet = (d) => Math.min(-35, Math.max(-50, ([...d].sort((a, b) => a - b)[Math.floor(d.length * 0.1)] ?? -60) + 10));
// Где кончается готовая фраза: середина первой паузы от 0,6 с после 3 с речи; без пауз дольше 25 с — самое тихое
// место последних 5 с. 0 — фраза ещё идёт.
function cut(pcm, from) {
  const d = dbs(pcm, from);
  if (d.length < 60) return 0;
  const th = quiet(d);
  for (let i = 60, run = 0; i < d.length; i++) { run = d[i] < th ? run + 1 : 0; if (run >= 12) return from + (i - 6) * FRAME; }
  if (d.length < 500) return 0;
  let best = d.length - 100;
  for (let i = best; i < d.length - 1; i++) if (d[i] + d[i + 1] < d[best] + d[best + 1]) best = i;
  return from + best * FRAME;
}
const read = () => {
  try {
    const b = fs.readFileSync(`${base}.pcm`);
    if (muteTo > muteFrom) b.fill(0, Math.min(muteFrom, b.length), Math.min(muteTo, b.length));
    return b.subarray(0, b.length - (b.length % BYTES));
  } catch { return null; }
};
let done = "";
const join = (a, b) => [a, b].filter(Boolean).join(" ");
// Распознать кусок записи. Подсказка — словарь и конец готового текста: whisper пишет термины латиницей и продолжает
// фразу, а не начинает заново. best — лучом из 5 (медленнее, только для готовых фраз).
async function hear(pcm, best = false) {
  if (pcm.length < RATE * BYTES * 0.3) return "";
  const d = dbs(pcm, 0);
  if (Math.max(...d) < Math.max(quiet(d), -45)) return ""; // тишина: whisper на ней выдумывает «Продолжение следует»
  const form = new FormData();
  form.append("file", new Blob([wav(pcm)], { type: "audio/wav" }), "a.wav");
  form.append("response_format", "text");
  if (best) form.append("beam_size", "5");
  const ask = async (prompt) => {
    form.set("prompt", prompt);
    touch();
    let r;
    // общий сервер мог погаснуть (сторож, сбой) — поднять заново и повторить один раз
    try { r = await fetch(`http://127.0.0.1:${port}/inference`, { method: "POST", body: form }); }
    catch { port = (await ensureServer()) ?? port; r = await fetch(`http://127.0.0.1:${port}/inference`, { method: "POST", body: form }); }
    return (await r.text()).replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
  };
  // GigaAM подсказок не берёт и на паузах не выдумывает: один проход
  if (engine === "gigaam") return fix(junk(await ask("")));
  let t = await ask(join(HINT, done.slice(-200)));
  // С подсказкой whisper иногда принимает речь за её продолжение и съедает начало: ответ начинается с «...» или «- »
  // («...приключилась» вместо «Какая-то хуйня приключилась»). Тогда ещё раз без словаря.
  if (/^(\.\.\.|…|-\s)/.test(t)) {
    const again = await ask(done.slice(-200));
    t = (again && !/^(\.\.\.|…)/.test(again) ? again : t).replace(/^(\.\.\.|…|-)\s*/, "");
  }
  // whisper то берёт всю фразу в «», то нет — от этого прыгал весь текст
  return fix(junk(/^«[^«»]*»[.!?…]?$/.test(t) ? t.replace(/^«|»(?=[.!?…]?$)/g, "") : t));
}
// Выдумки whisper на паузах и шуме. Его учили на субтитрах, и в тишину он дописывает их титры («Редактор субтитров
// А.Семкин Корректор А.Егорова», «Продолжение следует…») или пересказывает подсказку («Термина: Девчонкин, Казахстан.»
// из «Термины: …»; пользователь, 08.12.2026). Вырезаются только эти куски, остальная фраза остаётся.
const NAME = String.raw`\p{Lu}\.\s?\p{Lu}[\p{L}-]+`;
const JUNK = [
  new RegExp(String.raw`(?:Редактор|Корректор|Переводчик|Автор)\s+(?:субтитров\s+)?${NAME}[.,]?`, "gu"),
  /Субтитры\s+(?:сделал|делал|создавал|подготовил|создал)\p{L}*\s+\S+[.!]?/gu,
  /(?:^|\s)Термин\p{L}*\s*:[^.!?]*[.!?]?/gu,
  /(?:Продолжение следует|Спасибо за просмотр|Подписывайтесь на (?:наш )?канал|Ставьте лайки?)[^.!?]*[.!?…]*/giu,
  /\bDimaTorzok\b/g,
];
const junk = (t) => JUNK.reduce((s, re) => s.replace(re, " "), t).replace(/\s+/g, " ").replace(/\s+([,.!?…])/g, "$1").trim();
// Частые промахи по терминам, которые подсказка не всегда исправляет.
// GigaAM пишет английские термины по-русски: «клод», «джира», «хердр» — сюда же.
const W = (re) => new RegExp(String.raw`(^|[^\p{L}])(?:${re})(?![\p{L}])`, "giu");
const FIXES = [[/\b(Clod|Clodd|Clode|Claud|Klod)\b/g, "Claude"], [/(^|[^\p{L}])[Кк]лоу?д(а|у|ом|е)?(?![\p{L}])/gu, "$1Claude"],
  [W("х[её]рд[её]?р\\p{L}{0,2}|гердр\\p{L}{0,2}"), "$1Herdr"], [W("джир\\p{L}{0,2}"), "$1Jira"],
  [W("игг?драсил\\p{L}{0,2}"), "$1Yggdrasil"], [W("гитхаб\\p{L}{0,2}"), "$1GitHub"], [W("битбакет\\p{L}{0,2}"), "$1Bitbucket"],
  [W("конфлюенс\\p{L}{0,2}"), "$1Confluence"], [W("дженкинс\\p{L}{0,2}"), "$1Jenkins"], [W("тайпскрипт\\p{L}{0,2}"), "$1TypeScript"],
  [/\b(Herber|Herder|Herd-r|Hurdr)\b/g, "Herdr"], [/\bJiro\b/g, "Jira"]];
const fix = (t) => FIXES.reduce((s, [re, to]) => s.replace(re, to), t);
// Внутри текущей фразы слово закрепляется, когда два прохода подряд прочли его одинаково (LocalAgreement из
// whisper_streaming): дальше меняется только незакреплённый хвост.
let stable = [], prevWords = [];
const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const same = (a, b) => a.length === b.length && a.every((w, i) => norm(w) === norm(b[i]));
function agree(text) {
  const cur = text ? text.split(" ") : [];
  const n = stable.length;
  const fits = same(cur.slice(0, n), stable);
  if (fits) {
    let i = n;
    // последнее слово не закреплять: оно может быть оборвано на полуслове
    while (i < cur.length - 1 && i < prevWords.length && norm(cur[i]) === norm(prevWords[i])) i++;
    stable = [...stable, ...cur.slice(n, i)];
  }
  prevWords = cur;
  return [...stable, ...cur.slice(fits ? stable.length : Math.min(n, cur.length))].join(" ");
}
// Фраза готова: закреплённое не трогаем, если лучевой проход начинается так же; иначе берём его целиком.
function settle(text) {
  const cur = text ? text.split(" ") : [];
  const out = same(cur.slice(0, stable.length), stable) ? [...stable, ...cur.slice(stable.length)].join(" ") : text;
  stable = []; prevWords = [];
  return out;
}

// Громкость для волны под полем ввода: раз в 80 мс громкость последних 50 мс записи, последние 48 значений 0..1 в <base>.lvl.
const levels = [];
setInterval(() => {
  try {
    const fd = fs.openSync(`${base}.pcm`, "r");
    try {
      const size = fs.fstatSync(fd).size, n = Math.min(size - (size % BYTES), RATE * BYTES * 0.05);
      const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - (size % BYTES) - n);
      let sum = 0; for (let i = 0; i < n; i += 2) { const v = b.readInt16LE(i) / 32768; sum += v * v; }
      // по децибелам: тишина (-60 дБ) — 0, обычная речь (-35…-20 дБ) — середина и выше
      const db = 20 * Math.log10(Math.sqrt(sum / Math.max(1, n / 2)) || 1e-9);
      levels.push(Math.max(0, Math.min(1, (db + 60) / 45)));
    } finally { fs.closeSync(fd); }
  } catch { levels.push(0); }
  if (levels.length > 48) levels.shift();
  try { put("lvl", levels.map((x) => x.toFixed(2)).join(",")); } catch {}
}, 80).unref();

// Сервер общий: обычно уже поднят. Пока поднимается (холодный — до минуты), запись уже идёт и потом распознаётся.
port = await ensureServer();
if (!port && engine === "gigaam") { useEngine("whisper"); port = await ensureServer(); }
if (!port) await end("Не поднялся сервер распознавания за минуту");

let last = 0, from = 0;
// Сначала дописать готовые фразы (каждая — один раз), потом текущую. Показывается готовое + текущее.
async function pass(final) {
  const pcm = read();
  if (!pcm) return;
  for (let c; !final && (c = cut(pcm, from)); from = c) done = join(done, settle(await hear(pcm.subarray(from, c), true)));
  last = pcm.length;
  if (final) { done = join(done, settle(await hear(pcm.subarray(from), true))); put("txt", done); return; }
  put("txt", join(done, agree(await hear(pcm.subarray(from)))));
}
// Окно, которое диктует, раз в секунду трогает <base>.beat (composer.js, quotebar.js, ygg-new): окно закрыли, а запись
// шла до 15 минут и распознавалась (09.12.2026: «микрофон постоянно записывается»). Нет сердцебиения 5 с — отмена.
const orphaned = () => { try { return Date.now() - fs.statSync(`${base}.beat`).mtimeMs > 5000; } catch { return false; } };
while (!fs.existsSync(`${base}.stop`)) {
  if (orphaned()) { put("cancel", "1"); break; }
  if (Date.now() - heardAt > 180000) break; // тишина 3 минуты: последний проход и конец
  if (mic.exitCode !== null) { if (!last) await end(micErr.trim() ? "Нет записи: разреши Herdr микрофон в настройках macOS" : "Запись оборвалась"); break; }
  let size = 0;
  try { size = fs.statSync(`${base}.pcm`).size; } catch {}
  if (size - last >= RATE * BYTES * 0.4) { try { await pass(false); } catch {} }
  else await sleep(150);
}
mic.kill("SIGINT");
await Promise.race([micDone, sleep(2000)]);
// <base>.cancel рядом со .stop — Esc в чате: распознанное не нужно, последний проход и запись в rec не делаем.
if (fs.existsSync(`${base}.cancel`)) await end(null);
try { await pass(true); } catch {}
// Последние 20 записей с текстом whisper — в <dictate>/rec: сравнить модели на настоящем голосе (пользователь,
// 08.12.2026: «ставь GigaAM»). Только локально; старше 20-й удаляются.
try {
  const pcm = read(), rec = `${DIR}/rec`, name = base.slice(base.lastIndexOf("/") + 1);
  if (pcm && pcm.length > RATE * BYTES && !process.env.DICTATE_FILE) {
    fs.mkdirSync(rec, { recursive: true });
    fs.writeFileSync(`${rec}/${name}.wav`, wav(pcm));
    fs.writeFileSync(`${rec}/${name}.${engine}.txt`, done);
    const old = fs.readdirSync(rec).filter((f) => f.endsWith(".wav")).map((f) => [f, fs.statSync(`${rec}/${f}`).mtimeMs]).sort((x, y) => y[1] - x[1]).slice(20);
    for (const [f] of old) for (const e of [".wav", ".whisper.txt", ".gigaam.txt"]) fs.rmSync(`${rec}/${f.slice(0, -4)}${e}`, { force: true });
  }
} catch {}
await end(fs.existsSync(`${base}.txt`) && fs.readFileSync(`${base}.txt`, "utf8") ? null : "Не расслышал");
