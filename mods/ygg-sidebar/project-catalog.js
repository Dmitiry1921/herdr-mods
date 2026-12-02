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
