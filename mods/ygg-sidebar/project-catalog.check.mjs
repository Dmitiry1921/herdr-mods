// node project-catalog.check.mjs — проекты из сессий: вкладка уходит в репозиторий своей сессии, worktree — к основному.
import assert from "node:assert";
import { sessionProjects } from "./project-catalog.js";

const live = [
  { id: "a", name: "avia", folder: "/w/avia-worktrees/T-1", tabs: [{ id: "t1" }, { id: "t2" }] },
  { id: "d", name: "DrumApp", folder: "/w/DrumApp", tabs: [{ id: "t3" }] },
];
const cwd = { t1: "/w/avia-worktrees/T-1", t2: "/w/DrumApp/src", t3: "/w/new-repo" };
const ext = { mac: { home: "/h", roots: { "/w/DrumApp": "/w/DrumApp", "/w/x/.claude/worktrees/y": "/w/x" },
  items: [{ id: "e1", cwd: "/w/x/.claude/worktrees/y" }, { id: "e2", cwd: "/h" }, { id: "e3", cwd: "/w/avia-worktrees/T-9/sub" }] } };
const by = Object.fromEntries(sessionProjects({ live, known: {}, ext, cwdOf: (t) => cwd[t.id] }).map((u) => [u.name, u]));
assert.deepEqual(by.avia.items.map((i) => i.tab.id), ["t1"]);
assert.equal(by.avia.ext[0].id, "e3");
assert.deepEqual(by.DrumApp.items.map((i) => i.tab.id), ["t2"]);
assert.equal(by.DrumApp.items[0].s.id, "a"); // вкладка открывается в своём пространстве
assert.equal(by["new-repo"].items[0].s.id, "d");
assert.equal(by.x.ext[0].id, "e1");
assert.equal(by["Без проекта"].ext[0].id, "e2");
console.log("ok");
