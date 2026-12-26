// ygg-new: модели Claude, как их сейчас отдаёт Claude Code (control_request initialize, без вызова модели, ~0,3 с).
// Пишет <appHome>/data/ygg-new/claude-models.json: [{id, name, tip, efforts}] — алиасы (opus, sonnet…), они сами
// ведут на новейшую версию. Раньше список был зашит в main.js и новые модели не появлялись (пользователь, 27.12.2026).
// node claude-models.mjs <appHome> [CLAUDE_CONFIG_DIR аккаунта]
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";

const [, , app, configDir] = process.argv;
const HOME = os.homedir();
const PATH = `${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}`;
const env = { ...process.env, PATH, ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}) };
const p = spawn("claude", ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], { stdio: ["pipe", "pipe", "ignore"], env });
const quit = (code) => { p.kill(); process.exit(code); };
let buf = "";
p.on("error", () => process.exit(2));
p.stdout.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\n")) >= 0;) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.type !== "control_response") continue;
    const models = (m.response?.response ?? m.response)?.models ?? [];
    // Алиасы, без «default» (в диалоге это «По умолчанию») и без закреплённых версий claude-…
    const list = models.filter((x) => x?.value && x.value !== "default" && !String(x.value).startsWith("claude-"))
      .map((x) => ({ id: String(x.value), name: String(x.displayName ?? x.value).replace(/\s*\(recommended\)\s*$/i, ""),
        tip: typeof x.description === "string" ? x.description : "", efforts: Array.isArray(x.supportedEffortLevels) ? x.supportedEffortLevels : [] }));
    if (!list.length) quit(3);
    fs.mkdirSync(`${app}/data/ygg-new`, { recursive: true });
    fs.writeFileSync(`${app}/data/ygg-new/claude-models.json`, JSON.stringify(list));
    process.stdout.write(JSON.stringify(list));
    quit(0);
  }
});
p.stdin.write(`${JSON.stringify({ type: "control_request", request_id: "1", request: { subtype: "initialize" } })}\n`);
setTimeout(() => quit(4), 20000);
