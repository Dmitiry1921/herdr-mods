// ygg-sidebar: операции с сессией агента. Итог — строка JSON в stdout.
//   node session-ops.mjs find <claude|codex> <id>      путь к файлу сессии по id
//   node session-ops.mjs fork <claude|codex> <id> <cwd> новая сессия-копия, путь к её файлу
//   node session-ops.mjs archive|unarchive codex <id>   архив в самом Codex (thread/archive), как кнопка в его приложении
// Codex: форк через app-server (thread/fork), как в самом Codex. Claude: как claude --fork-session,
// копия переписки с новым sessionId рядом с исходной.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { profilePath } from "../ygg-settings/claude-profiles.mjs";

const [, , op, kind, id, cwd = os.homedir(), profile] = process.argv;
const out = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };
const HOME = os.homedir();
const APP = process.env.HERDR_APP_HOME ?? path.join(HOME, ".config/herdr-app");
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const find = () => {
  if (id.startsWith("/")) return fs.existsSync(id) ? id : null;
  if (!UUID.test(id)) return null;
  const cmd = kind === "claude"
    ? `ls "${HOME}"/.claude/projects/*/"${id}".jsonl 2>/dev/null | head -1`
    : `ls "${HOME}"/.codex/sessions/*/*/*/rollout-*-"${id}".jsonl "${HOME}"/.codex/archived_sessions/rollout-*-"${id}".jsonl 2>/dev/null | head -1`;
  return execFileSync("sh", ["-c", cmd]).toString().trim() || null;
};

const file = find();
if (op === "find") out({ ok: Boolean(file), path: file });
if (!["fork", "archive", "unarchive"].includes(op)) out({ ok: false, error: `неизвестная операция ${op}` });

const missing = { ok: false, code: "missing", error: "файл сессии не найден" };

async function forkClaude() {
  const source = file ?? id;
  const old = path.basename(source, ".jsonl"), fresh = randomUUID();
  if (!UUID.test(old) || path.extname(source) !== ".jsonl" || !path.isAbsolute(source)) return missing;
  // Сохраняем каталог проекта, который уже вычислил Claude Code для этой папки.
  const dir = profile === undefined ? path.dirname(source) : path.join(
    profile ? profilePath(APP, profile) : process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"),
    "projects", path.basename(path.dirname(source)));
  const dest = path.join(dir, `${fresh}.jsonl`);
  // Herdr может передать этот путь Claude как новый session-id, если истории ещё нет.
  if (!file) return { ...missing, path: dest };
  // Копия этой переписки уже есть там (та же первая запись) и не старее исходной — она, а не новая: «продолжить под
  // аккаунтом» дважды плодил копии (RR-3236, RR-9571 по две в personal; сессия Yggdrasil, 08.12.2026). Исходная
  // продолжилась после копии — копия отстала, нужна новая.
  const firstUuid = (f) => {
    try {
      const fd = fs.openSync(f, "r");
      try { const b = Buffer.alloc(16384); const t = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString("utf8");
        for (const line of t.split("\n")) { try { const u = JSON.parse(line).uuid; if (u) return u; } catch {} } } finally { fs.closeSync(fd); }
    } catch {}
    return null;
  };
  const mine = firstUuid(file), srcAt = fs.statSync(file).mtimeMs;
  if (mine) {
    let best = null;
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!f.endsWith(".jsonl")) continue;
      const p = path.join(dir, f);
      if (p === path.resolve(file)) continue;
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (st.mtimeMs < srcAt || firstUuid(p) !== mine) continue;
      if (!best || st.mtimeMs > best.at) best = { path: p, at: st.mtimeMs, born: st.birthtimeMs };
    }
    if (best) return { ok: true, path: best.path, born: best.born, reused: true };
  }
  const empty = { ok: false, code: "empty", error: "В сессии ещё нет сохранённой истории", path: dest };
  const { size, birthtimeMs: born } = fs.statSync(file);
  if (!size) return empty;

  function rewrite(line, partial = false) {
    if (!line.trim()) return "";
    let record;
    try { record = JSON.parse(line); } catch (e) { if (partial) return ""; throw e; }
    if (record.sessionId === old) record.sessionId = fresh;
    return JSON.stringify(record) + "\n";
  }
  // Read a fixed snapshot. An external Claude can still be appending to a manual fork's source.
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${dest}.tmp`;
  let written = 0;
  try {
    await pipeline(fs.createReadStream(file, { encoding: "utf8", end: size - 1 }), async function* (input) {
      let rest = "";
      for await (const chunk of input) {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop();
        for (const line of lines) {
          const record = rewrite(line);
          if (record) { written++; yield record; }
        }
      }
      const last = rewrite(rest, true);
      if (last) { written++; yield last; }
    }, fs.createWriteStream(tmp, { mode: 0o600, flags: "wx" }));
    if (!written) return empty;
    fs.renameSync(tmp, dest);
    return { ok: true, path: dest, born };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

if (op === "fork" && kind === "claude") {
  try { out(await forkClaude()); } catch (e) { out({ ok: false, error: e.message }); }
}
if (!file) out(missing);

const thread = path.basename(file, ".jsonl").match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/)?.[1];
const p = spawn("codex", ["app-server"], { stdio: ["pipe", "pipe", "ignore"], cwd });
let buf = "", n = 0;
const wait = new Map();
p.stdout.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\n")) >= 0;) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    try { const m = JSON.parse(line); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } } catch {}
  }
});
const req = (method, params) => new Promise((r) => { const k = ++n; wait.set(k, r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: k, method, params }) + "\n"); });
setTimeout(() => { p.kill(); out({ ok: false, error: "timeout" }); }, 30000);
await req("initialize", { clientInfo: { name: "ygg-sidebar", version: "0" }, capabilities: { experimentalApi: true } });
p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }) + "\n");
if (op !== "fork") { const a = await req(`thread/${op}`, { threadId: thread }); p.kill(); out(a.error ? { ok: false, error: a.error.message } : { ok: true }); }
const r = await req("thread/fork", { threadId: thread });
p.kill();
const t = r.result?.thread;
out(t ? { ok: true, path: t.path ?? t.rolloutPath ?? null, id: t.id } : { ok: false, error: r.error?.message ?? "нет ответа" });
