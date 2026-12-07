// node mods/ygg-settings/claude-profiles.check.mjs [--large]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { claudeEnvArgs, claudeSubscriptionActive, parseProfiles, profileForSession, profilePath, profilesFile } from "./claude-profiles.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ygg-claude-check-"));
const app = path.join(tmp, "herdr");
const home = path.join(tmp, "home");
const cwd = path.join(tmp, "project");
const data = path.join(app, "data/ygg-panel");
const env = { ...process.env, HOME: home, HERDR_APP_HOME: app, ANTHROPIC_API_KEY: "fixture" };
delete env.CLAUDE_CONFIG_DIR;
const run = (relative, ...args) => JSON.parse(execFileSync(process.execPath,
  [fileURLToPath(new URL(relative, import.meta.url)), ...args], { env, encoding: "utf8" }));
const write = (file, text, options) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, options);
};

try {
  const profiles = [{ id: "personal", name: "Личный" }, { id: "signed-out", name: "Ещё один" }];
  assert.deepEqual(parseProfiles(JSON.stringify(profiles)), [{ id: "", name: "Основной" }, ...profiles]);
  const renamed = [{ id: "", name: "Рабочий" }, { id: "personal", name: "Личный Max" }, profiles[1]];
  write(profilesFile(app), JSON.stringify(renamed));
  assert.deepEqual(parseProfiles(JSON.stringify(renamed)), renamed);
  const signedIn = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" };
  assert.equal(claudeSubscriptionActive(signedIn), true);
  assert.equal(claudeSubscriptionActive({ ...signedIn, loggedIn: false }), false);
  assert.equal(claudeSubscriptionActive({ ...signedIn, authMethod: "api_key" }), false);
  assert.throws(() => profilePath(app, "../escape"));
  const original = "eafdc822-fdd2-44d8-88bd-e99e9aaedb47";
  const projectDir = fs.realpathSync(tmp).concat("/project").replace(/[^A-Za-z0-9]/g, "-");
  const source = path.join(home, ".claude/projects", projectDir, `${original}.jsonl`);
  const record = { type: "user", sessionId: original, message: { content: "Тестовый ход" }, cwd };
  const text = JSON.stringify(record) + '\n{"type":"assis';
  write(source, text);
  fs.mkdirSync(cwd);
  const ops = "../ygg-sidebar/session-ops.mjs";
  const clone = run(ops, "fork", "claude", original, cwd, "personal");
  assert.equal(clone.ok, true, clone.error);
  assert.equal(profileForSession(app, clone.path), "personal");
  assert.equal(path.dirname(clone.path), path.join(profilePath(app, "personal"), "projects", projectDir));
  const moved = JSON.parse(fs.readFileSync(clone.path));
  assert.notEqual(moved.sessionId, original);
  assert.equal(path.basename(clone.path), `${moved.sessionId}.jsonl`);
  assert.deepEqual({ ...moved, sessionId: original }, record);
  assert.equal(fs.readFileSync(source, "utf8"), text);
  assert.equal(fs.statSync(clone.path).mode & 0o777, 0o600);
  const returned = run(ops, "fork", "claude", clone.path, cwd, "");
  assert.equal(returned.ok, true, returned.error);
  assert.equal(path.dirname(returned.path), path.dirname(source));
  assert.equal(JSON.parse(fs.readFileSync(returned.path)).message.content, record.message.content);
  assert.equal(run(ops, "fork", "claude", `${clone.path}.missing`, cwd, "").code, "missing");

  const final = { type: "system", subtype: "compact_boundary", sessionId: original };
  write(source, `${JSON.stringify(record)}\n${JSON.stringify(final)}`);
  const compacted = run(ops, "fork", "claude", source, cwd, "personal");
  assert.ok(compacted.ok, compacted.error);
  assert.equal(fs.readFileSync(compacted.path, "utf8").trim().split("\n").map(JSON.parse).at(-1).subtype, final.subtype);
  write(source, `${JSON.stringify(record)}\n{corrupt}\n`);
  assert.equal(run(ops, "fork", "claude", source, cwd, "personal").ok, false);
  assert.ok(!fs.readdirSync(path.dirname(clone.path)).some((name) => name.endsWith(".tmp")));
  write(source, JSON.stringify(record) + "\n");

  const registry = path.join(app, "data/herdr-chat/chats/c-fixture.json");
  write(registry, JSON.stringify({ chat: "c-fixture", provider: "claude", cwd, sessionFile: clone.path }));
  const sidebar = run("../ygg-sidebar/external.mjs", "--here");
  assert.equal(sidebar.items.find((s) => s.id === moved.sessionId)?.file, clone.path);
  assert.ok(sidebar.known.some((s) => s.chat === "c-fixture" && s.id === moved.sessionId));
  const route = { profile: "personal", session: clone.path, at: 2, retired: [source] };
  write(path.join(app, "data/herdr-chat/claude-accounts/c-fixture.json"), JSON.stringify(route));
  write(registry, JSON.stringify({ chat: "c-fixture", provider: "claude", cwd, sessionFile: source, startedAt: 1 }));
  const switched = run("../ygg-sidebar/external.mjs", "--here");
  assert.deepEqual(switched.routes["c-fixture"], route);
  assert.ok(switched.items.some((s) => s.id === moved.sessionId));
  assert.ok(switched.known.some((s) => s.chat === "c-fixture" && s.id === moved.sessionId));
  assert.ok(!switched.items.some((s) => s.id === original));

  if (process.argv.includes("--large")) {
    const count = 1420;
    const payload = "я".repeat(512 * 1024);
    const fd = fs.openSync(source, "w");
    try {
      for (let seq = 0; seq < count; seq++) fs.writeSync(fd, JSON.stringify({ ...record, seq, payload }) + "\n");
      fs.writeSync(fd, JSON.stringify(final) + '\n{"type":"assis');
    } finally { fs.closeSync(fd); }
    const copy = run(ops, "fork", "claude", source, cwd, "personal");
    assert.ok(copy.ok, copy.error);
    const newId = path.basename(copy.path, ".jsonl");
    let lines = 0;
    for await (const line of createInterface({ input: fs.createReadStream(copy.path), crlfDelay: Infinity })) {
      const entry = JSON.parse(line);
      assert.equal(entry.sessionId, newId);
      if (lines < count) {
        assert.equal(entry.seq, lines);
        assert.equal(entry.payload, payload);
      } else assert.equal(entry.subtype, final.subtype);
      lines++;
    }
    assert.equal(lines, count + 1);
    process.stdout.write(`large transcript: ${fs.statSync(source).size} bytes, ${lines} records verified\n`);
  }

  const cli = path.join(tmp, "claude");
  write(cli, `#!/bin/sh
case "$CLAUDE_CONFIG_DIR" in
  */signed-out) echo '{"loggedIn":false}'; exit 1 ;;
  */personal) test -z "$ANTHROPIC_API_KEY" || exit 2; usage=0.41 ;;
  *) test "$ANTHROPIC_API_KEY" = fixture || exit 2; usage=0.97 ;;
esac
if [ "$1" = auth ]; then
  echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}'
else
  printf '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"seven_day":{"utilization":%s,"resetsAt":4102444800}}}}\\n' "$usage"
fi
`, { mode: 0o700 });
  assert.deepEqual(claudeEnvArgs(app, "personal").slice(-1), [`CLAUDE_CONFIG_DIR=${profilePath(app, "personal")}`]);
  write(path.join(app, "mods/chat/config.json"), JSON.stringify({ claude: cli }));
  fs.mkdirSync(path.join(home, ".codex/sessions"), { recursive: true });
  write(path.join(data, "codex-status.json"), "{}");
  const collector = "../ygg-panel/collect.mjs";
  for (const id of ["", "personal", "signed-out"]) {
    execFileSync(process.execPath, [fileURLToPath(new URL(collector, import.meta.url)), "", "", "", "bg-claude-limits", id], { env });
  }
  const limits = run(collector, "", "", "", "limits");
  assert.equal(limits.claude.name, renamed[0].name);
  assert.equal(limits.claude.rows[0].pct, 97);
  assert.equal(limits.claudeProfiles[0].name, renamed[1].name);
  assert.equal(limits.claudeProfiles[0].rows[0].pct, 41);
  assert.equal(limits.claudeProfiles[1].status, "Нужен вход Claude Code");
  assert.deepEqual(limits.claudeProfiles[1].rows, []);
  process.stdout.write("ok\n");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
