// Match by machine and folder, so a project already added to Herdr keeps its settings.
// Каталог и боковая панель зовут folderKey и inProject тысячи раз за отрисовку, а регулярки в движке модов
// Herdr медленные: render дольше ~50 мс Herdr обрывает («This view could not be re-rendered»). Ответы зависят
// только от строк, поэтому запоминаются.
const memo = (f) => { const m = new Map(); return (k) => { let r = m.get(k); if (r === undefined) { if (m.size > 20000) m.clear(); m.set(k, r = f(k)); } return r; }; };
// Корень проекта, а не его worktree: папка пространства Herdr уезжает в worktree вкладки (DrumApp-worktrees/<имя>),
// и проект видел только сессии этого worktree, а остальные уходили в одноимённый проект Codex с корнем репозитория.
export const folderKey = memo((folder) => (folder?.replace(/\/+$/, "") || "/").replace(/-worktrees\/[^/]+$/, ""));
export const sameFolder = (a, b) => (a.machine || null) === (b.machine || null)
  && folderKey(a.folder) === folderKey(b.folder);

// Includes worktrees Herdr and Codex create next to or outside a project.
const inProjectKey = memo((k) => { const i = k.indexOf("\0"); return inProjectNow(k.slice(0, i), k.slice(i + 1)); });
export function inProject(cwd, folder) {
  return Boolean(cwd && folder) && inProjectKey(`${cwd}\0${folder}`);
}
function inProjectNow(cwd, folder) {
  const root = folderKey(folder);
  if (root === "/") return cwd.startsWith("/");
  if (cwd === root || cwd.startsWith(root + "/") || cwd.startsWith(root + "-worktrees/")) return true;
  return cwd.match(/\/\.codex\/worktrees\/[^/]+\/([^/]+)/)?.[1] === root.split("/").at(-1);
}

// Самый точный проект для папки сессии: сессия в ~/WebstormProjects/DrumApp принадлежит DrumApp, а не заодно и проекту
// с папкой ~/WebstormProjects (иначе одна сессия рисовалась в обоих). Отдаёт корень проекта (folderKey) или null.
export function ownerRoot(cwd, machine, catalog) {
  let best = null;
  for (const p of catalog) {
    if ((p.machine ?? null) !== machine || !inProject(cwd, p.folder)) continue;
    const r = folderKey(p.folder);
    if (best === null || r.length > best.length) best = r;
  }
  return best;
}

const codexChats = (machine) => machine ? `Codex chats · ${machine}` : "Codex chats";

export function codexProjectFor(thread, machine, catalog) {
  const fallback = codexChats(machine);
  const candidates = catalog.filter((p) => (p.machine ?? null) === machine);
  const assigned = thread.projectId ? candidates.filter((p) => p.codexIds?.includes(thread.projectId)) : [];
  if (assigned.length) return assigned.find((p) => inProject(thread.cwd, p.folder)) ?? assigned[0];
  return candidates.filter((p) => p.name !== fallback && inProject(thread.cwd, p.folder))
    .sort((a, b) => b.folder.length - a.folder.length)[0] ?? candidates.find((p) => p.name === fallback);
}

export function projectCatalog(live, known, external) {
  const list = [...live, ...Object.entries(known).filter(([name]) => !live.some((s) => s.name === name))
    .map(([name, k]) => ({ ...k, machine: k.machine ?? null, id: null, name, tabs: [], absent: true }))];
  const sources = [
    ...(external?.mac?.projects ?? []),
    ...(external?.remoteProjects ?? []),
    ...Object.entries(external?.machines ?? {}).flatMap(([machine, data]) =>
      (data?.projects ?? []).map((p) => ({ ...p, machine }))),
  ];
  for (const p of sources) {
    if (!p.id || !p.title || !p.folder?.startsWith("/")) continue;
    const index = list.findIndex((s) => sameFolder(s, p));
    const current = list[index];
    if (current) {
      list[index] = { ...current, codexIds: [...new Set([...(current.codexIds ?? []), p.id])],
        codexTitle: current.codexTitle ?? (current.name.startsWith(p.title + " · ") ? p.title : null) };
      continue;
    }
    const taken = new Set(list.map((s) => s.name));
    const suffix = p.machine || p.folder.split("/").filter(Boolean).at(-1) || "Mac";
    let name = p.title;
    if (taken.has(name)) name = `${p.title} · ${suffix}`;
    for (let n = 2; taken.has(name); n++) name = `${p.title} · ${suffix} (${n})`;
    list.push({ id: null, name, folder: p.folder, machine: p.machine ?? null, tabs: [], absent: true,
      codexTitle: p.title, codexIds: [p.id], codexDiscovered: true });
  }
  for (const [machine, data] of [[null, external?.mac], ...Object.entries(external?.machines ?? {})]) {
    if (!data?.home || !data.items?.some((t) => t.kind === "codex" && !codexProjectFor(t, machine, list))) continue;
    list.push({ id: null, name: codexChats(machine), folder: data.home, machine, tabs: [], absent: true,
      codexTitle: "Чаты Codex", codexDiscovered: true });
  }
  return list;
}

// Проекты из сессий: проект — git-репозиторий папки сессии (корни считает external.mjs, ключ roots), а не прописанная
// руками папка. Вкладка Herdr попадает в проект своей сессии, в каком бы пространстве ни стояла; пространство с тем
// же корнем даёт проекту имя и место для новых вкладок. Проекты без сессий — только пространства и добавленные
// руками (known.json, диалог «Новый проект»).
// Папка не репозиторий: worktree задачи — к основному, чаты Codex (Documents/Codex/<дата>/<чат>) и черновики Claude
// (scratch-workspaces/…) — каждые в один проект.
const guessRoot = (c) => c.replace(/\/+$/, "").replace(/-worktrees\/[^/]+(\/.*)?$/, "").replace(/\/\.claude\/worktrees\/[^/]+(\/.*)?$/, "")
  .replace(/^(\/.+\/Documents\/Codex)\/.*$/, "$1").replace(/^(\/.+\/Claude\/scratch-workspaces)\/.*$/, "$1");
export function sessionProjects({ live, known, ext, cwdOf }) {
  const data = (m) => (m ? ext?.machines?.[m] : ext?.mac) ?? {};
  const sets = new Map();
  const rootOf = (m, cwd) => {
    if (!cwd) return null;
    const d = data(m), r = d.roots?.[cwd];
    if (r) return r;
    const c = guessRoot(cwd);
    let all = sets.get(m ?? "");
    if (!all) sets.set(m ?? "", all = [...new Set(Object.values(d.roots ?? {}))]);
    let best = null;
    for (const v of all) if ((c === v || c.startsWith(v + "/")) && (!best || v.length > best.length)) best = v;
    return best ?? c;
  };
  const units = new Map();
  const unit = (m, root) => {
    const k = `${m ?? ""}\0${root}`;
    let u = units.get(k);
    if (!u) units.set(k, u = { id: null, name: null, folder: root, root, machine: m ?? null, absent: true, items: [], ext: [] });
    return u;
  };
  const named = (u, x) => { if (!u.name) Object.assign(u, x); };
  for (const s of live) {
    const u = unit(s.machine, rootOf(s.machine, s.folder) ?? s.folder);
    named(u, { id: s.id, name: s.name, folder: s.folder, absent: false, active: s.active });
    if (s.active) u.active = true;
  }
  for (const s of live) for (const tab of s.tabs ?? []) {
    const cwd = cwdOf(tab, s);
    unit(s.machine, rootOf(s.machine, cwd) ?? rootOf(s.machine, s.folder) ?? s.folder).items.push({ s, tab });
  }
  for (const m of [null, ...Object.keys(ext?.machines ?? {})])
    for (const e of data(m).items ?? []) { const r = rootOf(m, e.cwd); if (r) unit(m, r).ext.push(e); }
  for (const [name, k] of Object.entries(known ?? {})) {
    if (!k?.folder || live.some((s) => s.name === name)) continue;
    const u = unit(k.machine, rootOf(k.machine, k.folder) ?? k.folder);
    named(u, { name, folder: k.folder });
  }
  const titles = [...(ext?.mac?.projects ?? []), ...(ext?.remoteProjects ?? []),
    ...Object.entries(ext?.machines ?? {}).flatMap(([machine, d]) => (d?.projects ?? []).map((p) => ({ ...p, machine })))];
  const taken = new Set([...units.values()].map((u) => u.name).filter(Boolean));
  for (const u of units.values()) {
    if (u.name) continue;
    const m = u.machine, base = u.root.split("/").filter(Boolean).at(-1) ?? "/";
    const codex = titles.find((p) => (p.machine ?? null) === m && p.title && p.folder && rootOf(m, p.folder) === u.root)?.title;
    const own = u.root === data(m).home ? "Без проекта" : base === "scratch-workspaces" ? "Claude scratch" : codex ?? base;
    let name = m ? `${m} · ${own}` : own;
    for (let n = 2; taken.has(name); n++) name = `${m ? `${m} · ` : ""}${own} (${n})`;
    taken.add(name);
    u.name = name;
    if (codex && own === codex) u.codexTitle = codex;
  }
  return [...units.values()];
}
