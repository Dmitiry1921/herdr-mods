// ygg-sidebar: сессии агентов, начатые вне Herdr (приложение Claude, приложение и CLI Codex), чтобы левая панель
// показывала их рядом со своими и открывала здесь.
//   node external.mjs [машина…]   → {"mac": {items, known}, "machines": {"<имя>": {items}}}
//   node external.mjs --here      → {items, known} этой машины (так скрипт гоняется на сервере через hc exec)
// items: {kind, id, title, cwd, at, born, busy, parent}. born — когда сессия заведена (панель ставит старые выше новых). busy — сессия сейчас открыта приложением Claude (процесс с её id);
// parent — id сессии Claude, из которой эта запущена (боковые сессии), панель вкладывает её под родителя.
// known: [{chat, id}] сессии чатов Herdr (состояния herdr-chat). Панель прячет только те, чья вкладка сейчас открыта:
// состояние остаётся и после закрытия вкладки (⌘W), а сессия должна вернуться в список.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

const H = os.homedir();
const APP = process.env.HERDR_APP_HOME ?? path.join(H, ".config/herdr-app");
// Все неархивные сессии, как в списках Codex и Claude: лишнее панель прячет под «Показать больше».
const since = 0;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const CODEX = process.env.CODEX_HOME || path.join(H, ".codex");

function desktopState() {
  try { return JSON.parse(fs.readFileSync(path.join(CODEX, ".codex-global-state.json"), "utf8")); }
  catch { return {}; }
}

// Название треда Codex: имя, которое дал Codex, иначе первая строка запроса без служебной шапки про вложения.
const nice = (name, title) => {
  if (name) return name;
  let t = String(title ?? "");
  const m = t.indexOf("## My request:");
  if (m >= 0) t = t.slice(m + 14);
  return t.replace(/\s+/g, " ").trim().slice(0, 90) || "Без названия";
};

// Треды Codex: без субагентов и ревьюеров ({subagent…}), без запусков codex exec (автоматизации) и пустых (ни одного сообщения).
function codex(desktop, projects) {
  const dbs = fs.readdirSync(CODEX).filter((f) => /^state_\d+\.sqlite$/.test(f))
    .sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
  if (!dbs.length) return [];
  process.removeAllListeners("warning");
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite"); // Node 22.5+, без флагов в 24
  const db = new DatabaseSync(path.join(CODEX, dbs[0]), { readOnly: true });
  try {
    const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
    if (tables.has("projects") && tables.has("project_roots")) {
      const roots = db.prepare("select p.id, p.name, r.path from projects p join project_roots r on r.project_id = p.id order by p.position, r.position").all();
      for (const r of roots) projects.push({ id: r.id, title: r.name, folder: r.path });
    }
    for (const r of db.prepare("select id from threads where archived = 1").all()) gone.push(r.id);
    const hasProject = db.prepare("pragma table_info(threads)").all().some((c) => c.name === "project_id");
    const rows = db.prepare(`select id, name, title, cwd, updated_at, created_at, ${hasProject ? "project_id" : "null as project_id"} from threads
      where archived = 0 and (first_user_message <> '' or title <> '') and source not like '{%' and source <> 'exec'
      and coalesce(originator, '') <> 'codex_exec' and updated_at >= ? order by updated_at desc`).all(Math.floor(since / 1000));
    const pinned = new Set(desktop["pinned-thread-ids"] ?? []); // закреплённые в Codex — у него отдельным блоком, здесь в «Закреплённом»
    return rows.map((r) => {
      const assignment = desktop["thread-project-assignments"]?.[r.id];
      return { kind: "codex", id: r.id, title: nice(r.name, r.title), cwd: r.cwd,
        projectId: r.project_id ?? (assignment?.projectKind === "local" ? assignment.projectId : null),
        at: r.updated_at * 1000, born: (r.created_at ?? r.updated_at) * 1000, busy: false, ...(pinned.has(r.id) ? { starred: true } : {}) };
    });
  } finally { db.close(); }
}

// Сессии, которые пользователь заархивировал в приложениях Claude и Codex: их спящие вкладки панель закрывает.
const gone = [];
// Пул-реквесты сессий приложения Claude (поле prs его записи) — и архивных: копия на другом аккаунте наследует их от исходной.
const appPrs = new Map();
const appVisible = new Set(); // сессии, которые приложение Claude показывает в проектах

function claude() {
  const root = path.join(H, "Library/Application Support/Claude/claude-code-sessions");
  if (!fs.existsSync(root)) return [];
  let ps = "";
  try { ps = execFileSync("ps", ["-axo", "command"], { maxBuffer: 1 << 24 }).toString(); } catch {}
  const running = new Set([...ps.matchAll(/--(?:resume|session-id)[= ]([0-9a-f-]{36})/g)].map((m) => m[1]));
  const out = [], cli = new Map();
  for (const a of fs.readdirSync(root)) for (const b of fs.readdirSync(path.join(root, a)).filter((x) => !x.startsWith("."))) {
    const dir = path.join(root, a, b);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((x) => /^local_.*\.json$/.test(x))) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        const at = s.lastActivityAt ?? s.createdAt ?? 0;
        if (s.cliSessionId) cli.set(s.sessionId, s.cliSessionId);
        if (s.cliSessionId && s.prs?.length) appPrs.set(s.cliSessionId, s.prs.map((x) => ({ n: x.prNumber, repo: x.repo, url: x.url, state: x.state })));
        if (s.isArchived && s.cliSessionId) gone.push(s.cliSessionId);
        // Прогоны рутин («Work log», scheduledTaskId) приложение Claude в списке проекта не показывает — они в рутинах.
        if (s.isArchived || s.scheduledTaskId || at < since || !s.cliSessionId || !s.cwd) continue;
        appVisible.add(s.cliSessionId);
        out.push({ kind: "claude", id: s.cliSessionId, title: s.title || "Без названия", cwd: s.cwd, at, born: s.createdAt ?? at, busy: running.has(s.cliSessionId), from: s.spawnedFrom?.sessionId ?? null, ...(s.isStarred ? { starred: true } : {}) });
      } catch {}
    }
  }
  for (const e of out) { e.parent = cli.get(e.from) ?? null; delete e.from; }
  return out;
}

// Сессии DeepSeek Harness (~/.dsh/sessions/<папка>/session-<uuid>/session.v4.jsonl.zstd): каждая запись — свой кадр zstd,
// CLI zstd читает их подряд. Папка и название — из записей session и session/title; без сообщений пользователя не показываем.
function dsh() {
  const home = process.env.DSH_HOME ?? path.join(H, ".dsh"), root = path.join(home, "sessions");
  if (!fs.existsSync(root)) return [];
  const out = [];
  // Архив и закреплённые — как в самом DeepSeek Harness (storages/workspace.json, global.archivedSessionIds / pinnedSessionIds):
  // одна логика архива для всех агентов (пользователь, 08.12.2026).
  let ws = {};
  try { ws = JSON.parse(fs.readFileSync(path.join(home, "storages/workspace.json"), "utf8"))?.global ?? {}; } catch {}
  const bare = (x) => String(x).replace(/^session-/, "");
  const archived = new Set((ws.archivedSessionIds ?? []).map(bare)), pinned = new Set((ws.pinnedSessionIds ?? []).map(bare));
  for (const id of archived) gone.push(id);
  for (const a of fs.readdirSync(root)) for (const b of fs.readdirSync(path.join(root, a)).filter((x) => x.startsWith("session-"))) {
    const file = path.join(root, a, b, "session.v4.jsonl.zstd");
    try {
      const st = fs.statSync(file), at = st.mtimeMs;
      if (at < since || archived.has(b.slice(8))) continue;
      const recs = execFileSync("zstd", ["-dcq", file], { maxBuffer: 1 << 26, env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}` } }).toString().split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      const cwd = recs.find((r) => r.type === "session")?.cwd;
      const first = recs.find((r) => r.type === "user/message");
      if (!cwd || !first) continue;
      const title = recs.findLast((r) => r.type === "session/title" && r.data?.title)?.data?.title
        ?? first.data?.message?.content?.find?.((c) => c.type === "text")?.text;
      out.push({ kind: "deepseek", id: b.slice(8), title: nice(null, title), cwd, at, born: st.birthtimeMs || at, busy: false, ...(pinned.has(b.slice(8)) ? { starred: true } : {}) });
    } catch {}
  }
  return out;
}

function accountRoutes() {
  const dir = path.join(APP, "data/herdr-chat/claude-accounts");
  const routes = {};
  try {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      try {
        const route = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        if (typeof route?.profile === "string" && Array.isArray(route.retired)) routes[path.basename(f, ".json")] = route;
      } catch {}
    }
  } catch {}
  return routes;
}

// Название сессии Claude из её транскрипта: данное человеком (custom-title), иначе данное Claude (ai-title) — последняя
// запись в хвосте файла, как у моста Yggdrasil (jira-claude-board src/bridge/agents/herdr/chats.ts lastTitle).
function transcriptTitle(file, size) {
  try {
    const n = Math.min(size, 262144), fd = fs.openSync(file, "r");
    let text;
    try { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n); text = b.toString("utf8"); } finally { fs.closeSync(fd); }
    const pick = (re) => [...text.matchAll(re)].at(-1)?.[1] ?? "";
    const raw = pick(/"type":"custom-title","customTitle":"((?:[^"\\]|\\.)*)"/g) || pick(/"type":"ai-title","aiTitle":"((?:[^"\\]|\\.)*)"/g);
    return raw ? JSON.parse(`"${raw}"`) : null;
  } catch { return null; }
}
// Время последней записи переписки (поле timestamp в хвосте): mtime файла не годится — открытие чатом дописывает
// служебные строки, и устаревшая копия выглядела свежей (пользователь, 08.12.2026).
function lastWrite(file, size) {
  try {
    const n = Math.min(size, 262144), fd = fs.openSync(file, "r");
    let text;
    try { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n); text = b.toString("utf8"); } finally { fs.closeSync(fd); }
    const m = [...text.matchAll(/"timestamp":"([^"]+)"/g)].at(-1)?.[1];
    return m ? Date.parse(m) || null : null;
  } catch { return null; }
}
// Пул-реквесты из переписки: Claude Code пишет запись pr-link (номер, ссылка, репозиторий), когда сессия создаёт или
// находит PR, — по ней приложение Claude рисует значок PR у сессии (пользователь, 08.12.2026: «хочу аналогично Claude»).
// Переписки бывают в сотни МБ: дочитываем с места, где остановились (~/.cache/ygg-prlinks.json).
const LINKS = path.join(H, ".cache/ygg-prlinks.json");
let linkCache = null, linkDirty = false;
function prLinks(file, size) {
  linkCache ??= (() => { try { return JSON.parse(fs.readFileSync(LINKS, "utf8")); } catch { return {}; } })();
  let c = linkCache[file];
  if (!c || c.size > size) c = { size: 0, prs: [] };
  if (c.size < size) {
    const fd = fs.openSync(file, "r");
    try {
      const CH = 8 << 20, b = Buffer.alloc(CH);
      let pos = c.size, carry = "";
      while (pos < size) {
        const n = fs.readSync(fd, b, 0, Math.min(CH, size - pos), pos);
        if (!n) break;
        pos += n;
        const text = carry + b.subarray(0, n).toString("latin1"); // номера и ссылки — ASCII
        const cut = text.lastIndexOf("\n");
        for (const m of (cut < 0 ? "" : text.slice(0, cut)).matchAll(/"type":"pr-link"[^\n]*?"prNumber":(\d+),"prUrl":"([^"]+)","prRepository":"([^"]+)"/g))
          if (!c.prs.some((x) => x.n === +m[1] && x.repo === m[3])) c.prs.push({ n: +m[1], url: m[2], repo: m[3] });
        carry = cut < 0 ? text : text.slice(cut + 1);
        if (carry.length > CH) carry = "";
      }
      c.size = pos - Buffer.byteLength(carry, "latin1");
    } finally { fs.closeSync(fd); }
    linkCache[file] = c;
    linkDirty = true;
  }
  return c.prs;
}

// Состояние PR — из gh (кеш ~/.cache/ygg-prstate.json): открытые и неизвестные освежаются раз в 2 минуты отдельным
// процессом в фоне, панель не ждёт сети; влитые и закрытые не меняются.
const STATES = path.join(H, ".cache/ygg-prstate.json");
function prStates(prs) {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(STATES, "utf8")); } catch {}
  const stale = prs.filter((x) => { const c = cache[`${x.repo}#${x.n}`]; return !c || ((c.state === "OPEN" || c.state === "DRAFT") && Date.now() - c.at > 120000); });
  if (stale.length) {
    const lock = `${STATES}.lock`;
    let busy = false;
    try { busy = Date.now() - fs.statSync(lock).mtimeMs < 90000; } catch {}
    if (!busy) {
      try {
        fs.writeFileSync(lock, String(process.pid));
        spawn(process.execPath, [new URL(import.meta.url).pathname, "--pr-refresh", JSON.stringify([...new Set(stale.map((x) => `${x.repo}#${x.n}`))])],
          { detached: true, stdio: "ignore", env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${H}/.local/bin:/usr/bin:/bin` } }).unref();
      } catch {}
    }
  }
  return cache;
}
if (process.argv[2] === "--pr-refresh") {
  const want = JSON.parse(process.argv[3] ?? "[]");
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(STATES, "utf8")); } catch {}
  const byRepo = new Map();
  for (const k of want) { const [repo, n] = k.split("#"); byRepo.set(repo, [...(byRepo.get(repo) ?? []), +n]); }
  const st = (p) => (p.state === "OPEN" && p.isDraft ? "DRAFT" : p.state);
  for (const [repo, ns] of byRepo) {
    try {
      const list = JSON.parse(execFileSync("gh", ["pr", "list", "-R", repo, "--state", "all", "--limit", "300", "--json", "number,state,isDraft"], { timeout: 20000 }));
      for (const p of list) if (ns.includes(p.number) || cache[`${repo}#${p.number}`]) cache[`${repo}#${p.number}`] = { state: st(p), at: Date.now() };
      for (const n of ns.filter((n) => !list.some((p) => p.number === n)).slice(0, 20)) {
        try { const p = JSON.parse(execFileSync("gh", ["pr", "view", String(n), "-R", repo, "--json", "number,state,isDraft"], { timeout: 15000 })); cache[`${repo}#${n}`] = { state: st(p), at: Date.now() }; } catch {}
      }
    } catch {}
  }
  try { fs.mkdirSync(path.dirname(STATES), { recursive: true }); fs.writeFileSync(STATES, JSON.stringify(cache)); } catch {}
  try { fs.rmSync(`${STATES}.lock`, { force: true }); } catch {}
  process.exit(0);
}

// Бриф продолжения от Yggdrasil («🗄 Yggdrasil · продолжение KEY. Работу по KEY вела сессия «KEY: суть» …») — не название:
// из него — название прежней сессии, иначе ключ задачи (сессия Yggdrasil, 08.12.2026: все копии звались «🗄 Yggdrasil · продолжение…»).
function briefTitle(first) {
  const t = String(first ?? "");
  if (!/^\S*\s*Yggdrasil · продолжение/.test(t)) return t;
  return t.match(/вела сессия «([^»]+)»/)?.[1] ?? t.match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0] ?? t;
}

function known(items, routes) {
  const dir = path.join(APP, "data/herdr-chat/chats");
  const profiles = path.join(APP, "data/ygg-settings/claude") + path.sep;
  const out = [];
  try {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        const route = routes[s.chat];
        const file = route && !(s.startedAt >= route.at) ? route.session : s.sessionFile;
        // из пути транскрипта только имя файла: в папке проекта бывает свой UUID (scratch-workspaces/<uuid>/…)
        for (const v of [file && path.basename(file), s.session, s.sessionId, s.threadId]) { const m = String(v ?? "").match(UUID); if (m) out.push({ chat: s.chat, id: m[0] }); }
        const id = file && path.basename(file, ".jsonl");
        // ygg: и сессии основного аккаунта (~/.claude/projects), если приложение Claude их не знает: чат Herdr их вёл,
        // а список приложения — единственный другой источник, и после закрытия вкладки сессия пропадала (пользователь, 10.12.2026).
        const main = path.join(H, ".claude/projects") + path.sep;
        if (s.provider !== "claude" || !s.cwd || !(file?.startsWith(profiles) || file?.startsWith(main)) || !UUID.test(id)) continue;
        if (/\/worktrees\/agent-[0-9a-f]+/.test(s.cwd)) continue; // субагент (hc run в своём worktree): его чат — у родителя
        if (items.some((x) => x.id === id)) continue; // у одной сессии бывает несколько чатов: в списке она одна
        const st = fs.statSync(file);
        const fd = fs.openSync(file, "r");
        let start;
        try {
          const buf = Buffer.alloc(65536);
          start = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
        } finally { fs.closeSync(fd); }
        const first = start.split("\n").flatMap((line) => {
          if (!line.includes('"type":"user"')) return [];
          try {
            const r = JSON.parse(line), c = r.message?.content;
            if (r.isMeta || r.isSidechain) return [];
            return typeof c === "string" ? [c] : c?.filter((b) => b.type === "text").map((b) => b.text) ?? [];
          } catch { return []; }
        }).find(Boolean);
        items.push({ kind: "claude", id, title: nice(transcriptTitle(file, st.size), briefTitle(first)), cwd: s.cwd, file, at: st.mtimeMs, born: route?.born ?? st.birthtimeMs, last: lastWrite(file, st.size) });
      } catch {}
    }
  } catch {}
  return out;
}

// Проект сессии — git-репозиторий её папки, а не прописанная руками папка: worktree (DrumApp-worktrees/x,
// .claude/worktrees/x) приводится к основному репозиторию через --git-common-dir. Ответ на папку запоминается в
// ~/.cache/ygg-roots.json (папка, не ставшая репозиторием, — false), git зовётся только для новых папок.
const ROOTS = path.join(H, ".cache/ygg-roots.json");
// Папка не репозиторий: worktree задачи — к основному, чаты Codex (Documents/Codex/<дата>/<чат>) и черновики Claude
// (scratch-workspaces/…) — каждые в один проект.
const guessRoot = (c) => c.replace(/\/+$/, "").replace(/-worktrees\/[^/]+(\/.*)?$/, "").replace(/\/\.claude\/worktrees\/[^/]+(\/.*)?$/, "")
  .replace(/^(\/.+\/Documents\/Codex)\/.*$/, "$1").replace(/^(\/.+\/Claude\/scratch-workspaces)\/.*$/, "$1");
function gitRoot(c) {
  try {
    const d = execFileSync("git", ["-C", c, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return d ? (path.basename(d) === ".git" ? path.dirname(d) : d.replace(/\.git$/, "")) : false;
  } catch { return false; }
}
function roots(cwds) {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(ROOTS, "utf8")); } catch {}
  const out = {};
  let changed = false;
  for (const c of new Set(cwds.filter((x) => typeof x === "string" && x.startsWith("/")))) {
    if (!(c in cache)) { cache[c] = fs.existsSync(c) ? gitRoot(c) : false; changed = true; }
    out[c] = cache[c] || guessRoot(c);
  }
  // Codex держит worktree в ~/.codex/worktrees/<id>/<имя репо> и удаляет его после работы: такая папка — тот же
  // репозиторий с этим именем, если он нашёлся среди остальных папок.
  const byName = new Map(Object.values(out).filter((r) => !r.includes("/.codex/worktrees/")).map((r) => [path.basename(r), r]));
  for (const [c, r] of Object.entries(out)) {
    const m = r.match(/\/\.codex\/worktrees\/[^/]+\/([^/]+)$/);
    if (m && byName.has(m[1])) out[c] = byName.get(m[1]);
  }
  if (changed) try { fs.mkdirSync(path.dirname(ROOTS), { recursive: true }); fs.writeFileSync(ROOTS, JSON.stringify(cache)); } catch {}
  return out;
}

const here = (desktop = desktopState(), extra = []) => {
  const items = [];
  const projects = [];
  try { items.push(...codex(desktop, projects)); } catch {}
  for (const p of Object.values(desktop["local-projects"] ?? {})) {
    for (const folder of p.rootPaths ?? []) {
      if (!projects.some((r) => r.id === p.id && r.folder === folder)) projects.push({ id: p.id, title: p.name, folder });
    }
  }
  for (const f of [claude, dsh]) { try { items.push(...f()); } catch {} }
  const routes = accountRoutes();
  const chats = known(items, routes);
  // Сессия, которую чат увёл на другой аккаунт, из списка уходит. Сверка по id: у сессий основного аккаунта (из
  // приложения Claude) нет file, по пути их не узнать — исходная висела «внешней», её открывали чатом и уводили на
  // аккаунт ещё раз: вторая копия рядом с первой (пользователь, 08.12.2026, «Процесс код-ревью и тестирования»).
  const retired = new Set(Object.values(routes).flatMap((r) => r?.retired ?? []).map((f) => path.basename(String(f), ".jsonl")));
  // Копия наследует место исходной: родителя знает только приложение Claude и только про исходную, копия выпадала из
  // вложения («Избранные блюда» под «Vita pull-requests review», пользователь, 08.12.2026). Родитель, сам уведённый на
  // другой аккаунт, — это его копия.
  // Копий у одной исходной бывает несколько (её уводили на аккаунт из двух чатов) — родитель у каждой.
  const copyOf = new Map(), copies = new Map();
  for (const r of Object.values(routes)) {
    const copy = r?.session && path.basename(String(r.session), ".jsonl");
    if (!copy) continue;
    for (const f of r.retired ?? []) {
      const orig = path.basename(String(f), ".jsonl");
      copyOf.set(orig, copy);
      copies.set(orig, [...(copies.get(orig) ?? []), copy]);
    }
  }
  // Исходная заархивирована в приложении Claude — её копии на других аккаунтах тоже архивные: архив один, как в Claude
  // (пользователь, 08.12.2026: «архивными в Herdr должны считаться те, что архивные в Claude»).
  // На покое у Yggdrasil (сохранил контекст и закрыл вкладку, работу ведёт новая сессия) — тоже архив: иначе закрытая
  // мостом вкладка тут же возвращалась в проект строкой, и старые сессии задач копились (пользователь, 18.12.2026).
  // Поработал в ней после покоя — снова видна, как на доске (мост: lastActivityAt > покой + минута).
  try {
    const st = JSON.parse(fs.readFileSync(path.join(H, ".config/jira-claude-board/state.json"), "utf8"));
    const rest = new Map(Object.entries(st.retired ?? {}));
    for (const [id, x] of Object.entries(st.successors ?? {})) rest.set(id, Math.max(rest.get(id) ?? 0, x?.at ?? 0));
    const listed = new Set(items.map((e) => e.id));
    for (const e of items) {
      const at = e.kind === "claude" && rest.get(`local_claude-${e.id}`);
      if (at && (e.last ?? e.at) <= at + 60000 && !e.starred && !gone.includes(e.id)) gone.push(e.id);
    }
    // Сессии нет в списке, а вкладка с её завершённым терминалом осталась (вкладки с номером или ключом задачи после покоя): панель
    // закрывает только спящие вкладки, а в них работы нет, продолжают её в другой вкладке.
    for (const id of rest.keys()) {
      const m = /^local_claude-(.+)$/.exec(id);
      if (m && !listed.has(m[1]) && !gone.includes(m[1])) gone.push(m[1]);
    }
  } catch {}
  for (const orig of [...gone]) for (const copy of copies.get(orig) ?? []) if (!gone.includes(copy)) gone.push(copy);
  const parentOf = new Map(items.filter((e) => e.parent).map((e) => [e.id, e.parent]));
  for (const [orig, list] of copies) for (const copy of list) if (parentOf.has(orig) && !parentOf.has(copy)) parentOf.set(copy, parentOf.get(orig));
  for (const e of items) {
    const p = e.parent ?? parentOf.get(e.id) ?? null;
    e.parent = p && copyOf.has(p) ? copyOf.get(p) : p;
  }
  // Копий одной исходной несколько (её уводили на аккаунт из разных чатов): в списке только та, где переписка свежее,
  // остальные — устаревшие дубли с тем же названием; открыл не ту — потерял свежий ответ (пользователь, 08.12.2026).
  const lastOf = new Map(items.filter((e) => e.last).map((e) => [e.id, e.last]));
  const stale = new Set();
  for (const list of copies.values()) {
    const uniq = [...new Set(list)].filter((c) => lastOf.has(c));
    if (uniq.length < 2) continue;
    const best = uniq.reduce((a, b) => (lastOf.get(b) > lastOf.get(a) ? b : a));
    for (const c of uniq) if (c !== best) stale.add(c);
  }
  // PR сессии: свои (приложение Claude, записи pr-link в переписке) и исходной, если это её копия на другом аккаунте.
  const origsOf = new Map();
  for (const [orig, copy] of copyOf) origsOf.set(copy, [...(origsOf.get(copy) ?? []), orig]);
  const allPrs = [];
  for (const e of items) {
    if (e.kind !== "claude") continue;
    let list = [...(appPrs.get(e.id) ?? []), ...(origsOf.get(e.id) ?? []).flatMap((o) => appPrs.get(o) ?? [])];
    if (e.file) { try { list.push(...prLinks(e.file, fs.statSync(e.file).size)); } catch {} }
    const seen = new Set();
    list = list.filter((x) => x?.n && x.repo && !seen.has(`${x.repo}#${x.n}`) && seen.add(`${x.repo}#${x.n}`));
    if (list.length) { e.prs = list; allPrs.push(...list); }
  }
  if (linkDirty) try { fs.mkdirSync(path.dirname(LINKS), { recursive: true }); fs.writeFileSync(LINKS, JSON.stringify(linkCache)); } catch {}
  if (allPrs.length) {
    const cache = prStates(allPrs);
    for (const e of items) if (e.prs) e.prs = e.prs.map((x) => ({ n: x.n, url: x.url, state: cache[`${x.repo}#${x.n}`]?.state ?? x.state ?? null }));
  }
  // Приложение Claude само архивирует сессию через 7 дней без активности (archiveSetAtMs − lastActivityAt ≈ 7,00 сут у его
  // архивов; избранные не трогает). Сессии Claude, которых в приложении нет (начаты в Herdr), — по тому же правилу.
  const WEEK = 7 * 86400000;
  for (const e of items) if (e.kind === "claude" && e.file && !e.starred && e.last && Date.now() - e.last > WEEK && !gone.includes(e.id)) gone.push(e.id);
  const archived = new Set(gone);
  // Что видно в приложении Claude (не архив, не рутина) — панель показывает в проектах ровно эти сессии Claude.
  const claudeApp = [...appVisible];
  return { claudeApp, items: items.filter((e) => !retired.has(e.file ? path.basename(e.file, ".jsonl") : e.id) && !stale.has(e.id) && !archived.has(e.id)), projects, gone, known: chats, routes, home: H,
    roots: roots([...items.map((e) => e.cwd), ...projects.map((p) => p.folder), ...extra]) };
};

// --cwds <JSON {машина: [папки]}> (машина "" — этот Mac): папки вкладок Herdr, чтобы панель знала и их проекты.
const cwdsArg = (() => { const i = process.argv.indexOf("--cwds"); try { return i >= 0 ? JSON.parse(process.argv[i + 1]) : {}; } catch { return {}; } })();
if (process.argv.includes("--here")) {
  process.stdout.write(JSON.stringify(here(undefined, cwdsArg[""] ?? [])));
  process.exit(0);
}
const me = fs.readFileSync(new URL(import.meta.url), "utf8");
const PATH = `/opt/homebrew/bin:/usr/local/bin:${H}/.local/bin:/usr/bin:/bin`;
const desktop = desktopState();
const machines = {};
const names = process.argv.slice(2).filter((x, i, a) => !x.startsWith("-") && a[i - 1] !== "--cwds");
let hosts = {};
try {
  const listing = JSON.parse(execFileSync("hc", ["machine", "ls", "--json"], { env: { ...process.env, PATH }, timeout: 4000 }));
  hosts = Object.fromEntries((listing.machines ?? []).map((m) => [m.name, String(m.host ?? m.target ?? m.name).split("@").at(-1)]));
} catch {}
for (const m of names) {
  try {
    const raw = execFileSync("hc", ["exec", "--on", m, "sh", "-c", 'exec node --input-type=module -e "$0" -- --here --cwds "$1"', me, JSON.stringify({ "": cwdsArg[m] ?? [] })],
      { env: { ...process.env, PATH }, timeout: 20000, maxBuffer: 1 << 24 }).toString();
    machines[m] = JSON.parse(raw);
  } catch { machines[m] = null; }
}
const remoteProjects = (desktop["remote-projects"] ?? []).flatMap((p) => {
  const host = p.hostId?.match(/^remote-ssh-discovered:(.+)$/)?.[1];
  const machine = names.includes(host) ? host : names.find((name) => hosts[name] === host);
  return machine ? [{ id: p.id, title: p.label, folder: p.remotePath, machine }] : [];
});
for (const [machine, data] of Object.entries(machines)) {
  for (const thread of data?.items ?? []) {
    const assignment = desktop["thread-project-assignments"]?.[thread.id];
    if (remoteProjects.some((p) => p.machine === machine && p.id === assignment?.projectId)) thread.projectId = assignment.projectId;
  }
}
// Чат каждой вкладки — из документа раскладки ядра: у спящей вкладки (не открывалась с запуска) панелей в panes() нет,
// а терминалы её чата давно ушли — панель не знала, чья это сессия, и одна сессия висела четырьмя строками (08.12.2026).
const tabChats = {}, tabDocs = {};
try {
  const doc = JSON.parse(fs.readFileSync(path.join(H, ".local/state/herdr-core/default/docs.json"), "utf8"))?.["herdr-app"]?.value;
  const walk = (n, tab) => {
    if (!n) return;
    const pr = n.content?.props, c = pr?.chat;
    if (c && n.content?.mod === "chat") { tabChats[tab] ??= c; tabDocs[tab] ??= { chat: c, provider: pr.provider ?? null, session: pr.session ? path.basename(String(pr.session), ".jsonl") : null }; }
    for (const k of n.children ?? []) walk(k, tab);
  };
  for (const sp of doc?.spaces ?? []) for (const tb of sp.tabs ?? []) walk(tb.root, tb.id);
} catch {}
process.stdout.write(JSON.stringify({ mac: here(desktop, cwdsArg[""] ?? []), machines, remoteProjects, tabChats, tabDocs }));
