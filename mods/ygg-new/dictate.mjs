// Диктовка с текстом по ходу речи. node dictate.mjs <base>
// ffmpeg пишет микрофон в <base>.pcm, whisper-server держит модель в памяти. Готовая фраза (до паузы) распознаётся
// один раз и больше не меняется, раз в долю секунды заново распознаётся только текущая: текст в <base>.txt растёт
// с конца, как диктовка в Claude, а не переписывается целиком (раньше каждый проход брал запись с начала, и середина
// текста менялась, пока говоришь: «4,89» терялось через минуту).
// Звук на старте и на стопе — системные звуки macOS.
// Файл <base>.stop — остановить: последний проход, <base>.done. Ошибка — <base>.err.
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
const RATE = 16000, BYTES = 2; // моно, 16 бит
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const put = (ext, s) => { fs.writeFileSync(`${base}.${ext}.tmp`, s); fs.renameSync(`${base}.${ext}.tmp`, `${base}.${ext}`); };
// Файлы — под ~/.config/herdr-app/data/dictate: моды Herdr читают только в домашней папке и пишут только туда.
fs.mkdirSync(base.slice(0, base.lastIndexOf("/")), { recursive: true });
for (const e of ["pcm", "txt", "stop", "done", "err", "lvl", "srv"]) fs.rmSync(`${base}.${e}`, { force: true });
// Записи прошлых диктовок, которые не дописываются дольше 5 минут: их скрипт умер, не убрав за собой
// (так копились .pcm на 14 и 24 часа звука). Идущая запись обновляется каждые 80 мс и под это не попадает.
const DIR = base.slice(0, base.lastIndexOf("/"));
for (const f of fs.readdirSync(DIR)) {
  if (!f.endsWith(".pcm")) continue;
  try { if (Date.now() - fs.statSync(`${DIR}/${f}`).mtimeMs > 5 * 60000) fs.rmSync(`${DIR}/${f}`, { force: true }); } catch {}
}

// Вывод сервера — в <base>.srv: без него не разобрать, почему сервер не поднялся. Упавший сервер (порт занят)
// поднимается заново на другом порту.
let port = 0, server = null, srvExit = null;
function startServer() {
  port = 47600 + Math.floor(Math.random() * 300);
  const log = fs.openSync(`${base}.srv`, "a");
  const s = (server = spawn("whisper-server", ["-m", MODEL, "-l", "ru", "--host", "127.0.0.1", "--port", String(port)], { env, stdio: ["ignore", log, log] }));
  fs.closeSync(log);
  srvExit = null;
  s.on("exit", (code, sig) => { if (s === server) srvExit = `вышел с кодом ${code ?? sig}`; });
  s.on("error", (e) => { if (s === server) srvExit = e.message; });
}
const srvTail = () => { try { return fs.readFileSync(`${base}.srv`, "utf8").trim().split("\n").filter((l) => l.trim()).pop()?.slice(0, 160) ?? ""; } catch { return ""; } };
startServer();
// Звук старта — до микрофона, чтобы не попал в запись.
const ding = (name) => new Promise((r) => { const p = spawn("afplay", ["-v", "0.5", `/System/Library/Sounds/${name}.aiff`], { stdio: "ignore" }); p.on("exit", r); p.on("error", r); });
if (!process.env.DICTATE_FILE) await ding("Tink");
// -t: запись не дольше 10 минут. На лимите ffmpeg останавливается сам, хвост дораспознаётся и текст остаётся в поле,
// как после клика «стоп»; так же он останавливается, если скрипт убили и ffmpeg остался сиротой. Раньше такой ffmpeg
// писал микрофон сутками.
const LIMIT = 10 * 60;
const mic = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", ...(process.env.DICTATE_FILE ? ["-re", "-i", process.env.DICTATE_FILE] : ["-f", "avfoundation", "-i", ":default"]), "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-flush_packets", "1", "-t", String(LIMIT), "-y", `${base}.pcm`], { env, stdio: ["ignore", "ignore", "pipe"] });
let micErr = "";
mic.stderr.on("data", (d) => { micErr += d; });
const micDone = new Promise((r) => mic.on("exit", r));
const end = async (err) => {
  if (!process.env.DICTATE_FILE) await ding(err ? "Basso" : "Pop");
  if (err) put("err", err);
  try { server.kill(); } catch {}
  try { mic.kill("SIGINT"); } catch {}
  fs.rmSync(`${base}.pcm`, { force: true });
  if (!err) fs.rmSync(`${base}.srv`, { force: true });
  fs.rmSync(`${base}.lvl`, { force: true });
  put("done", "1");
  process.exit(0);
};
// Страховка, если запись на лимите не остановилась сама (ffmpeg завис): без неё скрипт висел бы до таймаута Herdr.
setTimeout(() => void end(`Запись не остановилась за ${LIMIT / 60} минут`), (LIMIT + 120) * 1000).unref();
// Скрипт остановили сигналом (Herdr закрылся, таймаут exec): микрофон и сервер не должны его пережить.
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => {
  try { mic.kill("SIGKILL"); } catch {}
  try { server.kill("SIGKILL"); } catch {}
  fs.rmSync(`${base}.pcm`, { force: true });
  process.exit(1);
});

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
const read = () => { try { const b = fs.readFileSync(`${base}.pcm`); return b.subarray(0, b.length - (b.length % BYTES)); } catch { return null; } };
let done = "";
const join = (a, b) => [a, b].filter(Boolean).join(" ");
// Распознать кусок записи. Готовый текст идёт подсказкой: whisper продолжает фразу, а не начинает заново.
async function hear(pcm) {
  if (pcm.length < RATE * BYTES * 0.3) return "";
  const d = dbs(pcm, 0);
  if (Math.max(...d) < Math.max(quiet(d), -45)) return ""; // тишина: whisper на ней выдумывает «Продолжение следует»
  const form = new FormData();
  form.append("file", new Blob([wav(pcm)], { type: "audio/wav" }), "a.wav");
  form.append("response_format", "text");
  if (done) form.append("prompt", done.slice(-200));
  const r = await fetch(`http://127.0.0.1:${port}/inference`, { method: "POST", body: form });
  return (await r.text()).replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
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

// Модель грузится около секунды из кэша и дольше с диска или под нагрузкой; запись всё это время идёт, а Enter
// дождётся распознавания. Раньше через 12 с диктовка обрывалась с «Не поднялся whisper-server», и сказанное терялось.
let up = false;
for (let t0 = Date.now(), starts = 1; !up && Date.now() - t0 < 90000;) {
  if (srvExit) { if (starts++ >= 3) break; startServer(); }
  try { await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }); up = true; } catch { await sleep(200); }
}
if (!up) await end(`Не поднялся whisper-server (${srvExit ?? "не ответил за 90 с"})${srvTail() ? `: ${srvTail()}` : ""}`);

let last = 0, from = 0;
// Сначала дописать готовые фразы (каждая — один раз), потом текущую. Показывается готовое + текущее.
async function pass(final) {
  const pcm = read();
  if (!pcm) return;
  for (let c; !final && (c = cut(pcm, from)); from = c) done = join(done, await hear(pcm.subarray(from, c)));
  last = pcm.length;
  put("txt", join(done, await hear(pcm.subarray(from))));
}
while (!fs.existsSync(`${base}.stop`)) {
  if (mic.exitCode !== null) { if (!last) await end(micErr.trim() ? "Нет записи: разреши Herdr микрофон в настройках macOS" : "Запись оборвалась"); break; }
  let size = 0;
  try { size = fs.statSync(`${base}.pcm`).size; } catch {}
  if (size - last >= RATE * BYTES * 0.4) { try { await pass(false); } catch {} }
  else await sleep(150);
}
mic.kill("SIGINT");
await Promise.race([micDone, sleep(2000)]);
try { await pass(true); } catch {}
await end(fs.existsSync(`${base}.txt`) && fs.readFileSync(`${base}.txt`, "utf8") ? null : "Не расслышал");
