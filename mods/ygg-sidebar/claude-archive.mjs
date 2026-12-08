// ygg-sidebar: архив сессии в самом приложении Claude — как его кнопка «Архивировать»: поля isArchived и archiveSetAtMs
// в записи сессии (claude-code-sessions/<аккаунт>/<орг>/local_*.json). Один архив для Herdr и Claude (пользователь, 08.12.2026).
//   node claude-archive.mjs archive|unarchive <cliSessionId>   → {"ok":true,"file":…} | {"ok":false,"error":…}
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [, , op, id] = process.argv;
const out = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };
if (!["archive", "unarchive"].includes(op) || !/^[0-9a-f-]{36}$/i.test(id ?? "")) out({ ok: false, error: "usage: archive|unarchive <id>" });
const root = path.join(os.homedir(), "Library/Application Support/Claude/claude-code-sessions");
let hit = null;
try {
  for (const a of fs.readdirSync(root)) for (const b of fs.readdirSync(path.join(root, a))) {
    const dir = path.join(root, a, b);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((x) => /^local_.*\.json$/.test(x))) {
      const p = path.join(dir, f), raw = fs.readFileSync(p, "utf8");
      if (!raw.includes(id)) continue;
      const s = JSON.parse(raw);
      if (s.cliSessionId === id) hit = { p, s };
    }
  }
} catch (e) { out({ ok: false, error: e.message }); }
if (!hit) out({ ok: false, error: "сессии нет в приложении Claude" });
const { p, s } = hit, raw0 = fs.readFileSync(p, "utf8");
if (op === "archive") { s.isArchived = true; s.archiveSetAtMs = Date.now(); }
else { s.isArchived = false; delete s.archiveSetAtMs; }
const tmp = `${p}.ygg-${process.pid}`;
fs.writeFileSync(tmp, JSON.stringify(s, null, raw0.startsWith("{\n") ? 2 : 0));
fs.renameSync(tmp, p);
out({ ok: true, file: p });
