// Проверка окна новой сессии без Herdr: node mods/ygg-new/launch.check.mjs [<выгрузка `herdr-app ls`>]
// Запускает настоящий launch() с заглушками модулей Herdr и смотрит, в какой папке откроется чат.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname, tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ygg-new-")));
const real = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], "utf8")).spaces : null;
const calls = [];
const H = globalThis.__herdr = {
  list: [], calls, home: path.join(tmp, "app"), known: {},
  exec: (cmd, args) => new Promise((ok) => {
    if (cmd === "git" && args.includes("add")) { calls.push(["worktree", args[1], args.at(-1)]); return ok({ code: 0, stdout: "", stderr: "" }); }
    if (cmd === "sleep" || args.some((a) => String(a).endsWith("start.mjs"))) return ok({ code: 0, stdout: "", stderr: "" });
    execFile(cmd, args, (e, stdout, stderr) => ok({ code: e ? e.code : 0, stdout, stderr }));
  }),
};
const stub = {
  "gpui-kit": "export class View {} export const div=()=>{}, svg=div, image=div;",
  "gpui-base": "export const v_flex=()=>{}, h_flex=v_flex, Input={}, InputState={}, Popover={}, TextareaState={}, Textarea={};",
  herdr: `const H=globalThis.__herdr; export const spaces=()=>H.list, terminals=()=>[], machines=()=>[], run=(...a)=>H.calls.push(a), exec=(...a)=>H.exec(...a),
    theme=()=>({}), appHome=()=>H.home, props=()=>({}), openOverlay=()=>{}, closeOverlay=()=>{}, shared=()=>null, readTextFile=async()=>"";`,
};
let src = fs.readFileSync(path.join(here, "main.js"), "utf8").replace("./claude-profiles.mjs", pathToFileURL(path.join(here, "../ygg-settings/claude-profiles.mjs")).href);
for (const [name, code] of Object.entries(stub)) { fs.writeFileSync(path.join(tmp, `${name}.mjs`), code); src = src.replace(`from "${name}"`, `from "./${name}.mjs"`); }
fs.writeFileSync(path.join(tmp, "main.mjs"), src);
const { default: YggNew } = await import(pathToFileURL(path.join(tmp, "main.mjs")).href);

async function launch(space, known, worktree = false) {
  H.list = [space]; calls.length = 0;
  const v = Object.assign(new YggNew(), { ids: [space.id], known, cfg: {}, git: {}, images: [], agent: "claude", model: 0, effort: "", mode: "auto", worktree, claudeProfile: "", input: { value: () => "задача" } });
  await v.launch({ notify() {} });
  const tab = calls.find((c) => c[0] === "tab.new")?.[1];
  return { error: v.error, space: tab?.space, cwd: tab?.props.cwd, from: calls.find((c) => c[0] === "worktree")?.[1] };
}
const sp = (folder, name = "avia") => ({ id: "sp1", name, folder, machine: null, tabs: [{}, {}] });
try {
  if (real) {
    const known = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/herdr-app/data/ygg-sidebar/known.json"), "utf8"));
    for (const s of real.filter((x) => !x.machine)) {
      const a = await launch(s, known), b = await launch(s, known, true);
      console.log(`${s.name}: ${s.folder}\n   папка проекта → ${a.error ?? a.cwd}\n   новый worktree → ${b.error ?? `${b.cwd} (от ${b.from ?? "— не git"})`}`);
      assert.equal(a.error, null); assert.equal(a.space, s.id); assert.ok(fs.existsSync(a.cwd));
    }
  }
  const repo = path.join(tmp, "avia"), other = path.join(tmp, "other"), task = path.join(tmp, "avia-worktrees/AVIA-1");
  for (const d of [repo, other]) fs.mkdirSync(d);
  execFileSync("git", ["init", "-q", repo]);
  // worktree удалён: чат в основном чекауте, в том же пространстве
  assert.deepEqual(await launch(sp(task), {}), { error: null, space: "sp1", cwd: repo, from: undefined });
  // новый worktree — от основного чекаута и рядом с ним, а не внутри worktree задачи
  const w = await launch(sp(task), {}, true);
  assert.equal(w.from, repo); assert.equal(path.dirname(w.cwd), `${repo}-worktrees`);
  // worktree ещё жив — всё равно папка проекта
  fs.mkdirSync(task, { recursive: true });
  assert.equal((await launch(sp(task), {})).cwd, repo);
  // папка не вида X-worktrees — из known.json; обычная остаётся своей
  assert.equal((await launch(sp(path.join(tmp, "gone")), { avia: { folder: other, machine: null } })).cwd, other);
  assert.equal((await launch(sp(other), {})).cwd, other);
  // ничего живого нет — ошибка, вкладка не создаётся
  const none = await launch(sp(path.join(tmp, "gone")), {});
  assert.match(none.error, /нет/); assert.equal(none.cwd, undefined);
  console.log("ok");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
