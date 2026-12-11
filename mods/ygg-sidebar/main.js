// ygg-sidebar: проекты → сессии деревом, как в Claude.
// Группы (Работа/Личное), алиас, иконка и цвет проекта — data/ygg-sidebar/projects.json
// (ключ — имя пространства в Herdr). Проект сворачивается кликом по строке.
// Клик по сессии: спящая (вкладка Yggdrasil с ygg.parked) на этом Mac открывается чатом
// herdr-chat на её сессии, остальные — переходом на свою вкладку.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, terminals, panes, machines, layout, shared, setShared, openOverlay, closeOverlay, props, run, theme, appHome, readTextFile, writeTextFile, exec, notify, checking } from "herdr";
import { randomBytes } from "crypto";
import { sameFolder, sessionProjects } from "./project-catalog.js";
import { ProjectDialog } from "./project-dialog.js";
import { ACCOUNT_PICKER_KEY, ACCOUNT_ROUTES_KEY, PRIMARY, PROFILES_KEY, SESSION_NODE as RUN, SESSION_OP_TIMEOUT, claudeEnvArgs, parseProfiles, profileForSession, profilesFile, sessionOpsArgs } from "./claude-profiles.mjs";

// Пустая вкладка новорождённого пространства. space.new всегда кладёт в него вкладку с оболочкой; сессия открывается
// второй вкладкой, а первая висела «⌘ 1» (пользователь, 08.12.2026: «убери эти вкладки лишние, а лучше не создавать»).
// Закрывается только безымянная вкладка с одним терминалом-оболочкой без программы, созданным меньше минуты назад.
// tab.new доходит до spaces() не сразу: без ожидания вкладка в пространстве ещё одна, и «1» висела, пока её не убирала
// панель (sweepBlank), ~5 с (22:35, 08.12.2026). Ждём новую вкладку до 3 с.
async function dropBlankTabs(spaceId) {
  for (let i = 0; i < 20 && (spaces().find((s) => s.id === spaceId)?.tabs.length ?? 0) < 2; i++) await exec("sleep", ["0.15"]).catch(() => {});
  const sp = spaces().find((s) => s.id === spaceId);
  if (!sp || sp.tabs.length < 2) return;
  const terms = terminals();
  for (const tab of sp.tabs) {
    if (tab.named || tab.panes !== 1) continue;
    const own = terms.filter((x) => x.labels?.["herdr.tab"] === tab.id.split("/").pop());
    const shell = (a) => (a ?? []).length <= 2 && /(^|\/)-?(zsh|bash|fish|sh)$/.test(a?.[0] ?? "");
    if (own.length === 1 && shell(own[0].argv) && (!own[0].foreground || shell(own[0].foreground.argv))
      && Date.now() - (own[0].created_ms ?? 0) < 60000) run("tab.close", { id: tab.id });
  }
}

// Прокрутка с тонким полупрозрачным ползунком (2 px). Ширину встроенной полосы gpui задать не даёт, а смещение не отдаёт,
// поэтому прокрутка своя, как в ленте чата: колесо и трекпад двигают содержимое, ползунок рисуется по тем же числам.
// fill: true растягивается (flex_1), "full" во весь родитель, число — высота в пикселях.
const SCROLL = new Map();
const POP_MAX = 720; // всплывашка свёрнутой панели: полный список, длиннее — прокрутка
const thin = (id, el, fill) => {
  const s = SCROLL.get(id) ?? SCROLL.set(id, { top: 0, view: 0, content: 0 }).get(id);
  const max = Math.max(0, s.content - s.view);
  s.top = Math.min(Math.max(0, s.top), max);
  const h = max > 0 ? Math.max(24, (s.view * s.view) / s.content) : 0;
  const y = max > 0 ? ((s.view - h) * s.top) / max : 0;
  return div().id(`${id}-thin`).relative().w_full().overflow_hidden()
    .when(fill === "full", (d) => d.size_full().min_h(0)).when(fill === true, (d) => d.flex_1().min_h(0))
    .when(typeof fill === "number", (d) => d.h(fill).flex_none())
    .on_size_change((z, cx) => { if (z.height !== s.view) { s.view = z.height; cx.notify(); } })
    .on_scroll_wheel((e, cx) => {
      const top = Math.min(Math.max(0, s.top - e.delta.y), Math.max(0, s.content - s.view));
      if (top !== s.top) { s.top = top; cx.notify(); }
    })
    .child(div().absolute().left(0).right(0).top(-s.top)
      .on_size_change((z, cx) => { if (z.height !== s.content) { s.content = z.height; cx.notify(); } }).child(el))
    .when(h > 0, (d) => d.child(div().absolute().right(1).top(y).w(2).h(h).rounded(1).bg(theme().muted).opacity(0.5)));
};

const ICONS = "mods/ygg-sidebar/icons";
const CONFIG = () => `${appHome()}/data/ygg-sidebar/projects.json`;
// Проекты, которые были открыты: Herdr убирает пространство с последней вкладкой, а проект в панели остаётся.
const KNOWN = () => `${appHome()}/data/ygg-sidebar/known.json`;
// Архив сессий: ушедшие из панели, их можно вернуть из меню проекта.
const ARCHIVE = () => `${appHome()}/data/ygg-sidebar/archive.json`;
const SPLIT = () => `${appHome()}/mods/ygg-sidebar/split.mjs`;
const EXTERNAL = () => `${appHome()}/mods/ygg-sidebar/external.mjs`;
const newProject = () => openOverlay({ mod: "ygg-sidebar", kind: "dialog", width: 530, height: 520, props: { newProject: true } });

// SSH-цель машины Herdr (её host из hc machine ls); чат Codex на ней ходит в демон Codex по ssh.
let TARGETS = null;
const sshTarget = async (name) => {
  if (!TARGETS) {
    try {
      const r = await exec("sh", ["-c", 'PATH="$HOME/.local/bin:$PATH" exec hc machine ls --json'], { timeout: 10000 });
      TARGETS = Object.fromEntries((JSON.parse(r.stdout).machines ?? []).map((m) => [m.name, m.host ?? m.target ?? m.name]));
    } catch { TARGETS = {}; }
  }
  return TARGETS[name] ?? name;
};
// Архив в самом приложении Claude (claude-archive.mjs): сессия или исходная её копии, которую знает Claude.
const claudeArchiveRun = (op, id) => exec("sh", ["-c", RUN, `${appHome()}/mods/ygg-sidebar/claude-archive.mjs`, op, id], { timeout: 20000 })
  .then((r) => JSON.parse(r.stdout || "{}")).catch((e) => ({ ok: false, error: String(e) }));
const ops = (...args) => exec("env", sessionOpsArgs(appHome(), ...args), { timeout: args[0] === "fork" && args[1] === "claude" ? SESSION_OP_TIMEOUT : 40000 }).then((r) => JSON.parse(r.stdout || "{}")).catch((e) => ({ ok: false, error: String(e) }));
const shellQuote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
// LC_CTYPE: без него pbcopy читает текст как MacRoman, и кириллица приходила кракозябрами (09.12.2026).
const copy = (text) => exec("sh", ["-c", 'printf %s "$0" | LC_CTYPE=UTF-8 pbcopy', text]);
// ponytail: временный лог кликов, убрать после разбора.
const readJSON = async (file, d) => { try { return JSON.parse((await readTextFile(file)) ?? "null") ?? d; } catch { return d; } };
// Правка projects.json: перечитать, поменять, записать (expected — защита от чужой записи между ними).
const editConfig = async (fn) => {
  const raw = await readTextFile(CONFIG());
  const cfg = JSON.parse(raw ?? "{}");
  cfg.projects ??= {};
  fn(cfg.projects);
  await writeTextFile(CONFIG(), `${JSON.stringify(cfg, null, 2)}\n`, raw);
};
const LINE = "#3d3d40";
const ROW = 28;
const STUB = 14; // середина строки: туда приходит ветка
// Семантика Yggdrasil: работает синий, ждёт тебя жёлтый, готово зелёный, простой серый.
// Значок PR у сессии, как в приложении Claude: есть открытый — открытый, иначе черновик, иначе влит, иначе закрыт.
// Цвета — GitHub (открыт зелёный, влит фиолетовый), как у Claude; черновик и закрытый — как в ygg-panel.
const PR = { OPEN: ["git-pull-request", "#3fb950", "открыт"], DRAFT: ["git-pull-request-draft", "#9fadbc", "черновик"],
  MERGED: ["git-merge", "#a371f7", "влит"], CLOSED: ["git-pull-request-closed", "#f87168", "закрыт"] };
const C = { working: "#579dff", blocked: "#e5b45b", done: "#2abb7f", idle: "#9fadbc", error: "#dc4136" }; // error — тон bad Yggdrasil
// Свой цвет названия сессии (правый клик → «Цвет»): та же палитра, что у проектов в ygg-settings, без серых.
const SESSION_COLORS = ["#579dff", "#6cc3e0", "#9f8fef", "#e774bb", "#f87168", "#d97757", "#fea362", "#f5cd47", "#b3df72", "#4bce97", "#1f845a", "#ae8e6a"];
// Машина: доступна зелёный, отвалилась красный, подключается серый.
const M = { ready: ["#2abb7f", "доступен"], unavailable: ["#f87168", "недоступен"], loading: ["#9fadbc", "подключается"] };
const RANK = { blocked: 5, error: 4, done: 3, working: 2, idle: 1 }; // ошибка — после «ждёт тебя», выше остального
const AGENT = { claude: "claude", "claude-code": "claude", codex: "codex", deepseek: "deepseek", dsh: "deepseek", "dsh-tui": "deepseek" };
const TIP = {
  working: "Агент работает. Клик — открыть сессию",
  blocked: "Агент ждёт тебя. Клик — открыть сессию",
  error: "Агент упал с ошибкой (например, кончился лимит). Клик — открыть сессию",
  done: "Агент закончил, ты ещё не смотрел. Клик — открыть сессию",
  idle: "Сессия открыта, агент простаивает. Клик — открыть сессию",
  parked: "Сессия спит. Клик — продолжить её чатом",
  remote: "Сессия спит на сервере. Клик — продолжить её чатом",
};

// Сессия без заголовка паркуется с id треда вместо имени: показываем коротко.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const label = (name, kind) => (!name ? "Без названия" : UUID.test(name) ? `Без названия · ${name.slice(0, 8)}` : name);
const top = (list) => list.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);

const loadJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k) ?? "null") ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
// Порядок по сохранённому списку; новые в конце, в исходном порядке.
const byOrder = (list, order, key) => [...list].sort((a, b) => {
  const i = order.indexOf(key(a)), j = order.indexOf(key(b));
  return (i < 0 ? 1e9 : i) - (j < 0 ? 1e9 : j);
});
const move = (order, from, to) => { const o = order.filter((x) => x !== from); o.splice(Math.max(0, o.indexOf(to)), 0, from); return o; };

const find = (n, id) => { if (!n || typeof n !== "object") return null; if (n.id === id) return n; for (const c of n.children ?? []) { const r = find(c, id); if (r) return r; } return null; };
// Свёрнутая панель у Herdr — это узкая ширина (как в workspace-chrome), не флаг.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
const RAIL = 52;
/** Сессия, открытая сейчас: активная вкладка активного пространства. */
const current = (x) => Boolean(!x.ext && x.tab?.active && x.s?.active);
// Ссылка на сессию для другой сессии и агента: название и id (по id агент найдёт журнал), клик в чате открывает её
// (пользователь, 09.12.2026: «скопировать сессию… чтобы при клике… открывалась та сессия»).
const bareId = (id) => String(id ?? "").split("/").pop().replace(/\.jsonl$/, "").replace(/^rollout-.*?-([0-9a-f]{8}-[0-9a-f-]{27})$/, "$1");
const sessionLink = (title, kind, id) => `[${String(title || "Сессия").replace(/[\[\]]/g, "")}](herdr://session/${kind}/${bareId(id)})`;
const unfold = () => { setShared("sidebar.collapsed", false); run("layout.resize", { id: "sidebar", px: shared("sidebar.width") ?? 268 }); };

export default class YggSidebar extends View {
  init(_p, cx) {
    // перерисовка, отложенная окном в 400 мс (render), и запись замеров медленных отрисовок
    cx.timer.every(450, (cx) => { this.openSignal(); if (this.memoDirty) { this.memoDirty = false; this.memo = null; cx.notify(); } });
    cx.timer.every(10000, () => {
      if (!this.slowDirty || props()?.popup || props()?.menu || props()?.smenu) return;
      this.slowDirty = false;
      writeTextFile(`${appHome()}/data/ygg-sidebar/slow.log`, `${this.slowLog.join("\n")}\n`).catch(() => {});
    });
    if (props()?.newProject) {
      this.projectDialog = new ProjectDialog(cx);
      return;
    }
    this.popup = props()?.popup ?? null; // копия мода во всплывашке свёрнутой панели
    this.menu = props()?.menu ?? null; // копия мода в меню проекта (правый клик)
    this.smenu = props()?.smenu ?? null; // копия мода в меню сессии: { tab, space }
    this.view = props()?.view ?? null; // подменю проекта: "merge" | "group"
    this.archive = [];
    this.claudeProfiles = [PRIMARY];
    this.known = {};
    this.cfg = { groups: ["Работа", "Личное"], projects: {} };
    this.folded = new Set(loadJSON("ygg.folded", []));
    this.pins = new Set(loadJSON("ygg.pins", [])); // "p:<проект>", "s:<вкладка>"
    this.colors = loadJSON("ygg.colors", {}); // вкладка -> цвет названия
    this.order = loadJSON("ygg.order", []); // проекты
    this.sorder = loadJSON("ygg.sorder", {}); // проект -> вкладки
    this.groupOf = loadJSON("ygg.groupOf", {});
    // Перенос старых перетаскиваний между группами из памяти мода в projects.json.
    if (Object.keys(this.groupOf).length) {
      const old = this.groupOf;
      editConfig((pr) => { for (const [k, g] of Object.entries(old)) { pr[k] = { ...pr[k], group: g }; if (g === "Без группы") delete pr[k].group; } })
        .then(() => save("ygg.groupOf", {})).catch(() => {});
    }
    this.more = new Set(loadJSON("ygg.more", [])); // проекты, где показаны все сессии // проект, перетащенный в другую группу
    this.drag = null; // { type: "p"|"s", id, scope }
    this.over = null;
    this.hovered = null;
    const load = (cx) => cx.spawn(async (cx) => {
      try {
        const txt = await readTextFile(CONFIG());
        if (txt && txt !== this.raw) { this.raw = txt; this.cfg = { ...this.cfg, ...JSON.parse(txt) }; cx.notify(); }
      } catch {}
      this.archive = await readJSON(ARCHIVE(), []);
      try {
        const raw = await readTextFile(profilesFile(appHome()));
        if (raw !== this.claudeProfilesRaw) {
          this.claudeProfiles = parseProfiles(raw);
          this.claudeProfilesRaw = raw;
          if (!this.menu && !this.smenu && !this.popup && JSON.stringify(shared(PROFILES_KEY)) !== JSON.stringify(this.claudeProfiles)) {
            setShared(PROFILES_KEY, this.claudeProfiles);
          }
          cx.notify();
        }
      } catch {}
      try {
        const k = await readTextFile(KNOWN());
        if (k && k !== this.knownRaw) { this.knownRaw = k; this.known = JSON.parse(k); cx.notify(); }
      } catch {}
    });
    load(cx);
    cx.timer.every(3000, load); // правки projects.json видны без перезапуска
    // Сессии, начатые вне Herdr (приложения Claude и Codex, Codex на сервере): опрашивает только основная панель,
    // копии (меню, всплывашка) берут готовое из shared.
    if (!checking() && !this.menu && !this.smenu && !this.popup) {
      this.scanExternal(cx);
      cx.timer.every(30000, (cx) => this.scanExternal(cx));
    }
  }

  scanExternal(cx) {
    // Скан, оборванный перезагрузкой мода, не держит замок дольше своего таймаута.
    if (this.scanning && Date.now() - this.scanning < 90000) return;
    this.scanning = Date.now();
    // Сессии сервера читаются через hc exec и без открытой в Herdr раскладки машины: пока Herdr переподключается
    // к ней, её сессии не пропадают и новые видны.
    const ms = [...new Set([...machines().map((x) => x.name), ...[...spaces(), ...Object.values(this.known)].map((x) => x.machine)].filter(Boolean))];
    // Папки вкладок и пространств: сканер найдёт и их репозитории, вкладка встанет в проект своей сессии.
    const cwds = {};
    for (const x of terminals()) if (x.cwd) { const m = String(x.address).includes("/") ? String(x.address).split("/")[0] : ""; (cwds[m] ??= []).push(x.cwd); }
    for (const x of spaces()) if (x.folder) (cwds[x.machine ?? ""] ??= []).push(x.folder);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("env", [`HERDR_APP_HOME=${appHome()}`, "sh", "-c", RUN, EXTERNAL(), ...ms, "--cwds", JSON.stringify(cwds)], { timeout: 60000 });
        const d = JSON.parse(r.stdout || "null");
        if (d) {
          this.opening?.clear();
          const old = shared("ygg.ext");
          for (const m of ms) if (!d.machines[m]?.items && old?.machines?.[m]) d.machines[m] = old.machines[m];
          d.stamp = Date.now(); // новый скан: панели пересчитывают, чьи это сессии
          setShared("ygg.ext", d);
          cx.notify();
        }
      } catch {}
      this.scanning = false;
    });
  }

  // Сессии проекта, начатые вне Herdr и ещё не открытые здесь. Чьи они — решил корень репозитория (sessionProjects).
  // starred: избранные в приложении Claude — у него они не в списке проекта, а отдельным блоком сверху; здесь — в «Закреплённом».
  external(ss, taken, starred = false) {
    const d = this.ext;
    if (!d) return [];
    // Чат Herdr прячет свою сессию, только пока его вкладка открыта; старый формат (строки) — как раньше.
    const known = new Set([...(d.mac?.known ?? []).flatMap((k) => (typeof k === "string" ? [k] : this.openChats?.has(k.chat) ? [k.id] : [])), ...taken, ...[...(this.chatIds ?? [])].filter(([c]) => this.openChats?.has(c)).map(([, id]) => id)]);
    // ygg: сессии, которые вёл чат Herdr, видны и после закрытия вкладки, даже если приложение Claude их не знает
    // (аккаунт из ygg-settings, свой CLAUDE_CONFIG_DIR): иначе закрытая сессия пропадала совсем (пользователь, 10.12.2026:
    // «найти теперь не могу сессию»).
    const herdr = new Set((d.mac?.known ?? []).flatMap((k) => (typeof k === "string" ? [] : [k.id])));
    const out = [], seen = new Set();
    for (const sp of ss) for (const e of sp.ext ?? []) {
      const app = e.kind === "claude" && !sp.machine && this.ext?.mac?.claudeApp?.includes(e.id);
      if (e.kind === "claude" && !sp.machine && !this.inClaudeApp(e.id) && !herdr.has(e.id)) continue;
      if (Boolean(e.starred) !== starred || this.retired.has(e.file) || known.has(e.id) || seen.has(e.id)
        || (!app && (this.hiddenIds?.has(e.id) || this.archive.some((a) => String(a.session ?? "").includes(e.id))))) continue;
      seen.add(e.id);
      out.push({ s: sp, ext: e });
    }
    return out.sort((a, b) => b.ext.at - a.ext.at);
  }

  // Свёрнутые группы. Лениво: при перезагрузке мода на месте конструктор не перезапускается.
  groupsFolded() { return (this.gfolded ??= new Set(loadJSON("ygg.gfolded", []))); }

  // Когда сессия заведена: из списка сессий агентов (born), иначе когда панель впервые увидела вкладку (запоминается).
  born(x, sid) {
    const d = this.ext;
    if (this.bornRaw !== d) {
      this.bornRaw = d;
      const all = [...(d?.mac?.items ?? []), ...Object.values(d?.machines ?? {}).flatMap((m) => m?.items ?? [])];
      this.bornOf = new Map(all.map((e) => [e.id, e.born ?? e.at]));
      this.titleOf = new Map(all.map((e) => [e.id, e.title]));
    }
    if (x.ext) return x.ext.born ?? x.ext.at;
    const original = this.claudeRoutes[x.info.chatId]?.born;
    if (original) return original;
    const id = sid(x), known = id && this.bornOf.get(id);
    if (known) return known;
    this.seen ??= loadJSON("ygg.seen", {});
    if (!this.seen[x.tab.id]) { this.seen[x.tab.id] = Date.now(); save("ygg.seen", this.seen); }
    return this.seen[x.tab.id];
  }

  // Вкладка открытого чата Herdr с этой сессией: выбрать её. false — такого чата нет.
  // Клик по ссылке на сессию в чате (rich.js): открыть её здесь — вкладку, если она открыта, иначе строку панели.
  // Из отрисовки и из таймера: сигнал из другого мода перерисовку панели не будит.
  openSignal() {
    const go = shared("ygg.openSession");
    if (!go || go.n === this.lastGo || this.smenu || this.popup || this.menu) return;
    this.lastGo = go.n;
    if (go.n < (this.bornAt ??= Date.now()) || Date.now() - go.n > 60000 || this.goToChat(go.id)) return;
    const same = (k) => bareId(k) === go.id;
    let x = this.itemOf?.get(go.id) ?? [...(this.itemOf ?? [])].find(([k]) => same(k))?.[1]; // ключ бывает путём к файлу
    // проект в свёрнутой группе панель не рисовала: ищем вкладку и внешнюю сессию напрямую
    if (!x) for (const sp of spaces()) for (const tab of sp.tabs ?? []) {
      const info = this.session(tab, this.memo?.tabTerms ?? {}, this.memo?.ps ?? [], this.memo?.kids ?? {});
      if ([info.sleepId, info.parked, info.docSession, this.chatIds?.get(info.chatId)].some((k) => k && same(k))) x = { s: sp, tab, info };
    }
    // начатая вне Herdr: у проекта панели (rows[].ss[].ext) — она и её пространство
    const home = !x && (this.memo?.rows ?? []).flatMap((r) => r.ss).find((u) => (u.ext ?? []).some((e) => same(e.id)));
    const ext = home && home.ext.find((e) => same(e.id));
    if (x?.tab) this.open(x.s, x.tab, x.info);
    else if (x?.ext) this.openExternal(x.s, x.ext);
    else if (ext && home) this.openExternal(home, ext);
    else notify({ title: "Сессия не найдена", body: `В Herdr нет сессии ${go.id}: она в архиве или на другом компьютере.`, level: "warning" });
  }

  goToChat(id) {
    for (const k of shared("ygg.ext")?.mac?.known ?? []) {
      if (typeof k === "string" || k.id !== id || !this.openChats?.has(k.chat)) continue;
      const tab = panes().find((p) => p.props?.chat === k.chat)?.tab
        ?? terminals().find((x) => x.labels?.["herdr-chat.chat"] === k.chat && x.labels?.["herdr.tab"])?.labels["herdr.tab"];
      const s = tab && spaces().find((x) => (x.tabs ?? []).some((t) => t.id === tab));
      if (!s) continue;
      run("space.select", { id: s.id });
      run("tab.select", { id: tab });
      return true;
    }
    return false;
  }

  // Открыть здесь сессию, начатую вне Herdr. Занятую приложением Claude — копией (форк), иначе два процесса
  // пишут в один файл сессии. Codex сервера — чатом во вкладке этого Mac, как и свои спящие.
  async openExternal(sp, e) {
    if (this.popup) { setShared("ygg.popHover", false); setShared("ygg.popKey", null); closeOverlay(props().overlay); }
    // Уже открыта чатом здесь (список ещё не обновился) — перейти в ту вкладку, а не заводить второй чат на ту же сессию.
    // До заведения пространства: иначе оно оставалось с одной пустой вкладкой «1».
    if (!sp.machine && this.goToChat(e.id)) return;
    let to = sp.id;
    if (sp.machine) to = await this.hostSpace(sp);
    else if (!to) [to] = await this.ensure([sp]);
    if (!to) return;
    (this.opening ??= new Set()).add(e.id);
    run("space.select", { id: to });
    let session = e.file ?? e.id, name = e.title;
    if (e.busy && e.kind === "claude") {
      const r = await ops("fork", "claude", session, e.cwd);
      if (!r?.ok) return;
      session = r.path; name = `${e.title} · копия`;
    }
    // Чат знает свою сессию сразу, а не со следующим опросом списка: строка не пропадает и не прыгает (пользователь, 21.11.2026).
    const chat = await this.openChat(to, name, e.kind, e.cwd, session, sp.machine ?? null);
    // через shared: открыть могут и из всплывающего списка, это другая копия мода
    const id = String(session).split("/").pop()?.replace(/\.jsonl$/, "");
    if (chat && id && UUID.test(id)) setShared("ygg.chatIds", { ...(shared("ygg.chatIds") ?? {}), [chat]: id });
  }

  extNode(sp, e, last, t) {
    const remote = Boolean(sp.machine);
    const busy = e.busy;
    const profile = this.claudeProfiles.find((p) => p.id && p.id === profileForSession(appHome(), e.file));
    const row = h_flex().id(`ext-${e.id}`).relative().h(ROW).px(6).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { this.openExternal(sp, e); cx.notify(); })
      // Меню есть у любой такой сессии (раньше — только у Claude при нескольких аккаунтах, и в нём был лишь выбор аккаунта).
      .on_mouse_down("right", (event) =>
        openOverlay({ mod: "ygg-sidebar", kind: "popup", width: 280, height: this.extMenuHeight(e, remote),
          at: { x: event.position?.x ?? 40, y: event.position?.y ?? 80 }, props: { smenu: {
            external: e, project: { id: sp.id, name: sp.name, folder: sp.folder, absent: sp.absent, machine: sp.machine ?? null },
          } } }))
      .child(this.withGlobe(div().flex_none().opacity(0.55).child(this.agentIcon(e.kind, t)), remote ? sp.machine : null, t))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(label(e.title, e.kind)))
      .when(Boolean(profile), (el) => el.child(div().max_w(64).truncate().text_size(10).text_color(t.dim).child(profile.name)))
      .children([this.prBadge(`ext-${e.id}`, e.prs, t)].filter(Boolean))
      .child(this.slot(busy ? div().id(`busy-${e.id}`).tooltip("Открыта в приложении Claude. Клик — копия здесь")
        .child(svg(`${ICONS}/app-window.svg`).size(12).text_color(C.working)) : null));
    return v_flex().relative().child(this.branch(last)).child(row);
  }

  // PR сессии по её id: список внешних сессий знает их у всех (и у открытых чатов, и у вкладок).
  // Сессия Claude видна в приложении Claude — сама или как её копия на другом аккаунте (копия → исходная по маршрутам).
  // Пользователь, 08.12.2026: «в Herdr я должен видеть ровно то же самое, что в Claude».
  inClaudeApp(id) {
    const app = this.ext?.mac?.claudeApp;
    if (!app || !id) return true; // старый сканер без списка — не прячем
    if (this.appRaw !== this.ext) {
      this.appRaw = this.ext;
      this.appSet = new Set(app);
      const base = (f) => String(f ?? "").split("/").pop().replace(/\.jsonl$/, "");
      this.origOf = new Map(Object.values(this.claudeRoutes ?? {}).flatMap((r) => (r?.session ? (r.retired ?? []).map((f) => [base(r.session), base(f)]) : [])));
    }
    for (let x = id, i = 0; x && i < 8; x = this.origOf.get(x), i++) if (this.appSet.has(x)) return true;
    return false;
  }

  // Архивировать/вернуть в Claude: id или путь сессии → та, что есть в приложении Claude (через копии); нет её там — ничего.
  async claudeArchive(op, idOrFile) {
    const id = String(idOrFile ?? "").split("/").pop().replace(/\.jsonl$/, "");
    this.inClaudeApp(id); // заполняет origOf
    for (let x = id, i = 0; x && i < 8; x = this.origOf?.get(x), i++) {
      const r = await claudeArchiveRun(op, x); // нет её в приложении — {ok:false}, идём к исходной
      if (r.ok) return r;
    }
    return { ok: false };
  }

  chatSidOf(chat) {
    if (!chat) return null;
    return this.chatIds?.get(chat) ?? (this.ext?.mac?.known ?? []).find((k) => typeof k !== "string" && k.chat === chat)?.id ?? null;
  }

  prsFor(id) {
    if (!id) return null;
    if (this.prsRaw !== this.ext) {
      this.prsRaw = this.ext;
      const all = [...(this.ext?.mac?.items ?? []), ...Object.values(this.ext?.machines ?? {}).flatMap((m) => m?.items ?? [])];
      this.prsMap = new Map(all.filter((e) => e.prs?.length).map((e) => [e.id, e.prs]));
    }
    return this.prsMap.get(id) ?? null;
  }

  prBadge(key, prs, t) {
    if (!prs?.length) return null;
    const state = ["OPEN", "DRAFT", "MERGED", "CLOSED"].find((st) => prs.some((x) => x.state === st)) ?? "OPEN";
    const [ico, color] = PR[state];
    const main = [...prs].reverse().find((x) => x.state === state) ?? prs.at(-1);
    const tip = prs.map((x) => `#${x.n} — ${PR[x.state]?.[2] ?? "состояние неизвестно"}`).join("\n") + `\nКлик — открыть #${main.n}`;
    return h_flex().id(`pr-${key}`).flex_none().gap(3).items_center().cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (main.url) exec("open", [main.url]).catch(() => {}); })
      .child(svg(`${ICONS}/${ico}.svg`).size(13).text_color(color))
      .when(prs.length > 1, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(prs.length))));
  }

  fold(key, cx) {
    this.folded.has(key) ? this.folded.delete(key) : this.folded.add(key);
    save("ygg.folded", [...this.folded]);
    cx.notify();
  }

  pin(key, cx) {
    this.pins.has(key) ? this.pins.delete(key) : this.pins.add(key);
    save("ygg.pins", [...this.pins]);
    cx.notify();
  }

  // Перетаскивание: нажал на строку, отпустил на другой того же вида — перенос; на той же — клик.
  draggable(el, type, id, scope, onClick) {
    const target = this.drag && this.drag.type === type && this.drag.id !== id && (type === "p" || this.drag.scope === scope) && this.over === id;
    return el
      .when(this.drag?.id === id && this.over && this.over !== id, (e) => e.opacity(0.4))
      .when(Boolean(target), (e) => e.child(div().absolute().left(0).right(0).top(0).h(2).bg(C.working)))
      .on_mouse_down("left", () => { this.drag = { type, id, scope }; this.over = id; })
      .on_mouse_move((_e, cx) => { if (this.drag && this.over !== id) { this.over = id; cx.notify(); } })
      .on_mouse_up("left", (e, cx) => {
        const d = this.drag;
        this.drag = null; this.over = null;
        if (!d) return;
        if (d.id === id) onClick(e, cx);
        else if (d.type === type && type === "p") this.dropProject(d.id, id, scope);
        else if (d.type === type && type === "g") this.dropGroup(d.id, id);
        else if (d.type === type && d.scope === scope) { this.sorder[scope] = move(this.sorder[scope] ?? [], d.id, id); save("ygg.sorder", this.sorder); }
        cx.notify();
      });
  }

  // Порядок групп — перетаскиванием заголовка, как проекты (пользователь, 07.12.2026). Хранится порядком groups в
  // projects.json (тем же, что в настройках); «Без группы» всегда последняя и в список не пишется.
  dropGroup(from, to) {
    const next = move(this.groupsShown ?? this.cfg.groups ?? [], from, to).filter((g) => g !== "Без группы");
    this.cfg = { ...this.cfg, groups: next };
    this.memo = null; // порядок групп — в посчитанном: пересчитать
    (async () => {
      const raw = await readTextFile(CONFIG());
      const cfg = JSON.parse(raw ?? "{}");
      cfg.groups = next;
      await writeTextFile(CONFIG(), `${JSON.stringify(cfg, null, 2)}\n`, raw);
    })().catch(() => {});
  }

  dropProject(from, to, group) {
    // Группа живёт в projects.json, как и в окне настроек; groupOf остаётся до записи файла, чтобы строка не мигала.
    const conf = this.cfg.projects?.[from] ?? {};
    if ((conf.group ?? "Без группы") !== group) {
      this.groupOf[from] = group;
      editConfig((pr) => { pr[from] = { ...pr[from], group }; if (group === "Без группы") delete pr[from].group; });
    }
    this.order = move(this.order, from, to);
    save("ygg.order", this.order);
  }

  // Пространства проекта: убранные Herdr заводим заново (в той же папке и на той же машине).
  async ensure(ss) {
    const findSpace = (x) => spaces().find((y) => y.name === x.name && sameFolder(x, y));
    for (const x of ss.filter((y) => y.absent)) run("space.new", { name: x.name, folder: x.folder, machine: x.machine ?? "", focus: false });
    for (let i = 0; i < 20 && ss.some((x) => x.absent && !findSpace(x)); i++) await exec("sleep", ["0.15"]).catch(() => {});
    return ss.map((x) => (x.absent ? findSpace(x)?.id : x.id)).filter(Boolean);
  }

  // Пустая вкладка «1» нового пространства: Herdr кладёт её в каждое (space.new), сессия открывается рядом второй
  // вкладкой — кем угодно: панелью, окном «Новая сессия», Ariadne, Yggdrasil. Закрывается безымянная вкладка с одной
  // оболочкой без программы, если в том же пространстве в течение 15 с после неё появился другой терминал и ей меньше
  // 5 минут (пользователь, 08.12.2026: «опять появляется эта залупа с единицей»). Свой терминал, открытый руками, не
  // трогается, если рядом сразу не открыли сессию.
  sweepBlank(live, all) {
    const now = Date.now();
    if (now - (this.sweptAt ?? 0) < 1000) return;
    this.sweptAt = now;
    const shell = (a) => (a ?? []).length <= 2 && /(^|\/)-?(zsh|bash|fish|sh)$/.test(a?.[0] ?? "");
    for (const sp of live) {
      if (sp.machine || (sp.tabs ?? []).length < 2) continue;
      // Соседи — и уже завершённые: чат, ради которого создавалось пространство, мог успеть закрыться (Ariadne, 08.12:
      // хост c-4eb922d0 прожил 10 с, следующий чат открылся через 15,2 с после пустой вкладки — и «1» осталась).
      const inSpace = all.filter((x) => x.labels?.["herdr.space"] === sp.id);
      for (const tab of sp.tabs) {
        if (tab.named || tab.panes !== 1) continue;
        const own = inSpace.filter((x) => x.labels?.["herdr.tab"] === tab.id && x.state === "live");
        const b = own[0];
        if (own.length !== 1 || !shell(b.argv) || (b.foreground && !shell(b.foreground.argv)) || now - (b.created_ms ?? 0) > 300000) continue;
        const next = inSpace.some((x) => x !== b && x.labels?.["herdr.tab"] !== tab.id && x.created_ms >= b.created_ms && x.created_ms - b.created_ms < 60000);
        if (next) Promise.resolve().then(() => run("tab.close", { id: tab.id, confirmed: true }));
      }
    }
    this.autoChat(live, all);
  }

  // Сессия Claude терминалом → чат, как кнопка «Открыть чатом», только сама: кто бы её ни открыл (Yggdrasil доставляет
  // ответы из Loop через `claude --resume <id> <сообщение>` в новой вкладке). Пользователь, 08.12.2026: «мне в Herdr эти
  // терминалы не нужны… там нельзя голосом». Ждёт конца хода (агент не работает и не спрашивает): чат продолжит ту же
  // переписку с того же файла, аккаунт — по папке файла. Вкладка с одним терминалом Claude, не спящая, на этом Mac.
  autoChat(live, all) {
    const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
    this.autoFile ??= {};
    this.autoAt ??= {};
    this.autoDone ??= new Set();
    for (const sp of live) {
      if (sp.machine) continue;
      for (const tab of sp.tabs ?? []) {
        if (tab.panes !== 1 || this.autoDone.has(tab.id)) continue;
        const own = all.filter((x) => x.labels?.["herdr.tab"] === tab.id && x.state === "live");
        const term = own[0];
        if (own.length !== 1 || term.labels?.["herdr-chat.role"] || term.labels?.["ygg.parked"]) continue;
        const argv = (term.argv ?? []).join(" ");
        // ygg: `claude <задание>` без id (так запускают продолжения другие сессии) — по папке: свежий файл сессии в ней
        // (пользователь, 10.12.2026: «где возможность открыть сессию в UI чата»). ponytail: две сессии Claude в одной
        // папке — возьмётся самая свежая; различать по времени запуска терминала, если такое понадобится.
        const id = argv.match(new RegExp(`--(?:resume|session-id)[ =]${UUID}`))?.[1] ?? (/\bclaude\b/.test(argv) && term.cwd ? `cwd:${term.cwd}` : null);
        if (!id) continue;
        const st = typeof term.status === "string" ? term.status : term.status?.state;
        if (st !== "done" && st !== "idle") continue;
        if (!(id in this.autoFile) || (this.autoFile[id] === null && Date.now() - (this.autoAt[id] ?? 0) > 5000)) {
          this.autoAt[id] = Date.now();
          if (!(id in this.autoFile)) this.autoFile[id] = undefined;
          const byCwd = id.startsWith("cwd:"), dir = byCwd ? id.slice(4).replace(/[^A-Za-z0-9]/g, "-") : "";
          exec("sh", ["-c", byCwd
            ? 'ls -t "$HOME"/.claude/projects/"$0"/*.jsonl "$1"/data/ygg-settings/claude/*/projects/"$0"/*.jsonl 2>/dev/null | head -1'
            : 'ls "$HOME"/.claude/projects/*/"$0".jsonl "$1"/data/ygg-settings/claude/*/projects/*/"$0".jsonl 2>/dev/null | head -1', byCwd ? dir : id, appHome()])
            .then((r) => { this.autoFile[id] = r.stdout.trim() || null; }).catch(() => { this.autoFile[id] = null; });
          continue;
        }
        const file = this.autoFile[id];
        if (!file) continue;
        this.autoDone.add(tab.id);
        const p = { chat: `c-${randomBytes(4).toString("hex")}`, provider: "claude", cwd: term.cwd || sp.folder, session: file };
        Promise.resolve().then(() => {
          run("tab.new", { space: sp.id, name: tab.name, mod: "chat", props: p, focus: Boolean(sp.active && tab.active) });
          run("tab.close", { id: tab.id, confirmed: true });
        });
      }
    }
  }

  // Меню проекта: объединить с другим, архив его сессий, разъединить, убрать пустой, файл настроек.
  // Высота окна считается заранее (menuHeight): всплывашка не растёт под содержимое.
  menuItems(r) {
    const archived = this.archive.filter((a) => r.ss.some((x) => x.name === a.space)).slice(0, 6);
    return { archived, split: r.ss.length > 1, absent: r.ss.every((x) => x.absent && !x.items?.length && !x.ext?.length) };
  }
  menuHeight(r) {
    const m = this.menuItems(r);
    return 12 + 28 + 28 + 9 + (m.archived.length ? 24 + m.archived.length * 28 + 9 : 0) + (m.split ? 28 : 0) + (m.absent ? 28 : 0) + 28;
  }

  menuView(rows, t) {
    const r = rows.find((x) => x.s.name === this.menu);
    if (!r) return div();
    const close = () => closeOverlay(props().overlay);
    const item = (id, icon, text, tip, act, right = null) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((st) => st.bg(t.hover)).on_click((_e, cx) => act(cx))
      .child(icon).child(div().flex_1().min_w(0).truncate().child(text)).when(Boolean(right), (el) => el.child(right));
    const ico = (name, color = t.muted) => svg(`${ICONS}/${name}.svg`).size(14).flex_none().text_color(color);
    const head = (text) => div().h(24).px(8).pt(6).text_size(11).text_color(t.dim).child(text.toUpperCase());
    const line = () => div().h(1).my(4).bg(t.border);
    // Сначала дело, потом закрыть меню: меню — отдельное окно, с ним пропадает и незаконченная работа пункта.
    const done = (fn) => async (cx) => { try { await fn(cx); } finally { close(); } };
    const root = v_flex().w_full().bg(t.popover ?? t.chrome).p(6).text_size(13).text_color(t.foreground);
    const others = rows.filter((x) => x !== r);
    // Подменю открываем заново своей высоты: всплывашка не растёт, а список в 1 строку не видно.
    const sub = (view, n) => () => {
      close();
      openOverlay({ mod: "ygg-sidebar", kind: "popup", width: 280, height: view ? 12 + 28 + 9 + Math.min(n, 12) * 28 : this.menuHeight(r),
        at: props().at, props: { menu: r.s.name, at: props().at, view } });
    };
    const back = (text) => item("back", ico("chevron-left"), text, "Клик — назад к меню проекта", sub(null));
    const setAll = (patch) => done(() => editConfig((pr) => { for (const x of r.ss) {
      pr[x.name] = { ...pr[x.name], ...patch };
      for (const k of Object.keys(patch)) if (patch[k] == null) delete pr[x.name][k];
    } }));
    if (this.view === "merge") {
      return root.child(back(`Объединить «${r.title}» с`)).child(line())
        .child(thin("merge-list", v_flex().id("merge-list").w_full().children(others.map((o) =>
          item(`merge-${o.s.name}`, ico(o.conf.icon ?? "folder", o.conf.color ?? t.muted), o.title,
            `Один проект «${o.title}», сессии обоих вместе. Клик — объединить`,
            setAll({ alias: o.title, group: o.conf.group ?? null, icon: o.conf.icon ?? null, color: o.conf.color ?? null })))), Math.min(others.length, 12) * 28));
    }
    if (this.view === "group") {
      const gs = [...(this.cfg.groups ?? []), "Без группы"];
      return root.child(back(`Группа «${r.title}»`)).child(line())
        .child(thin("group-list", v_flex().id("group-list").w_full()
          .children(gs.map((g) => item(`group-${g}`, ico("folder", g === r.group ? t.foreground : t.dim), g, null,
            g === r.group ? done(() => {}) : setAll({ group: g === "Без группы" ? null : g })).when(g === r.group, (el) => el.bg(t.selected))))
          .child(item("group-new", ico("plus"), "Новая группа", "Клик — назвать группу в настройках, проект попадёт в неё",
            done(() => openOverlay({ mod: "ygg-settings", kind: "dialog", width: 640, height: 560, props: { newGroupFor: r.ss.map((x) => x.name) } })))), Math.min(gs.length + 1, 12) * 28));
    }
    const m = this.menuItems(r);
    return root
      .child(item("merge", ico("merge"), "Объединить с проектом", "Два проекта под одним именем, например Mac и сервер. Клик — выбрать проект",
        sub("merge", others.length), svg(`${ICONS}/chevron-right.svg`).size(12).text_color(t.dim)))
      .child(item("group", ico("folder-input"), "Группа", `Сейчас «${r.group}». Клик — выбрать группу`,
        sub("group", (this.cfg.groups ?? []).length + 2), h_flex().gap(4).items_center()
          .child(div().max_w(90).truncate().text_size(12).text_color(t.dim).child(r.group))
          .child(svg(`${ICONS}/chevron-right.svg`).size(12).text_color(t.dim))))
      .child(line())
      .when(m.archived.length > 0, (el) => el.child(head("Архив")).children(m.archived.map((a, i) =>
        item(`restore-${i}`, ico("archive-restore"), a.name ?? "Без названия", `В архиве с ${new Date(a.at).toLocaleDateString("ru")}. Клик — вернуть чатом`, done(async () => {
          if (!a.session) return;
          setShared("ygg.hidden", (shared("ygg.hidden") ?? []).filter((id) => !String(a.session).includes(id)));
          // с сервера: просто снова в списке проекта (открыть — кликом по ней), чатом отсюда её не поднять
          if (!a.machine) {
            if (a.kind === "codex") await ops("unarchive", "codex", a.session);
            if (a.kind === "claude") await this.claudeArchive("unarchive", a.session);
            const [to] = await this.ensure(r.ss.filter((x) => x.name === a.space));
            if (to) await this.openChat(to, a.name, a.kind, a.cwd, a.session);
          }
          const raw = await readTextFile(ARCHIVE());
          const list = JSON.parse(raw ?? "[]").filter((x) => !(x.at === a.at && x.session === a.session));
          await writeTextFile(ARCHIVE(), `${JSON.stringify(list, null, 2)}\n`, raw);
        })))).child(line()))
      .when(m.split, (el) => el.child(item("split", ico("split"), "Разъединить", "Каждое место проекта снова отдельным проектом. Клик — разъединить",
        done(() => editConfig((pr) => { for (const x of r.ss) if (x !== r.s) pr[x.name] = { ...pr[x.name], alias: `${r.title} · ${x.machine ?? x.name}` }; })))))
      .when(m.absent, (el) => el.child(item("forget", ico("eye-off"), "Убрать из панели", "Проект без сессий. Клик — больше не показывать (папка не трогается)",
        done(async () => { const raw = await readTextFile(KNOWN()); const k = JSON.parse(raw ?? "{}"); for (const x of r.ss) delete k[x.name]; await writeTextFile(KNOWN(), `${JSON.stringify(k, null, 2)}\n`, raw); }))))
      .child(item("settings", ico("settings"), "Настройки панели", "Проекты, группы, иконки и число сессий. Клик — открыть настройки", done(() => openOverlay({ mod: "ygg-settings", kind: "dialog", width: 640, height: 560 }))));
  }

  // Файл или id сессии вкладки: спящая знает id, чат — путь в своём состоянии.
  async sessionOf(info) {
    if (info.chatId) { const st = await readJSON(`${appHome()}/data/herdr-chat/chats/${info.chatId}.json`, {}); if (st.sessionFile) return st.sessionFile; }
    return info.sleepId ?? null;
  }

  // Открыть сессию чатом во вкладке пространства (путь к файлу: у Claude по голому id заводится новая).
  // split: {direction: right|left|down|up|grid} — чат рядом с открытым в панели, а не новой вкладкой (split.mjs).
  async openChat(spaceId, name, kind, cwd, session, machine = null, split = null) {
    // На сервере файл сессии не ищем: хост продолжает тред Codex по id в демоне машины.
    // DeepSeek (ACP) продолжает сессию по id, файла не ищем.
    const found = !machine && session && !session.startsWith("/") && kind !== "deepseek" ? (await ops("find", kind, session)).path : session;
    const remote = machine ? await sshTarget(machine) : null;
    const chat = `c-${randomBytes(4).toString("hex")}`;
    const p = { chat, provider: kind, cwd, session: found ?? session, ...(remote ? { remote } : {}) };
    if (split) {
      const r = await exec("sh", ["-c", RUN, SPLIT(), split.direction, JSON.stringify(p)], { timeout: 20000 }).then((x) => JSON.parse(x.stdout || "{}")).catch((e) => ({ ok: false, error: String(e) }));
      if (!r.ok) throw new Error(r.error ?? "не открылось рядом");
    }
    else run("tab.new", { space: spaceId, name, mod: "chat", props: p });
    if (!split) void dropBlankTabs(spaceId);
    return chat;
  }

  claudeTransfer(root, source, open, back, t) {
    const button = (id, text, tip, act) => div().id(id).px(8).py(6).rounded(6).cursor_pointer()
      .hover((el) => el.bg(t.hover)).tooltip(tip).on_click((_e, cx) => act(cx)).child(text);
    return root
      .child(back ? button("back", "‹ Продолжить под аккаунтом", "Вернуться к меню сессии", back) : div().px(8).py(4).child("Продолжить под аккаунтом"))
      .child(v_flex().id("claude-transfer-list").max_h(214).overflow_y_scroll()
        .children(this.claudeProfiles.filter((p) => p.id !== source).map((p) =>
          button(`transfer-${p.id}`, p.name, `Открыть копию переписки под аккаунтом «${p.name}»`, (cx) => {
            if (this.transferring) return;
            this.transferring = true;
            cx.spawn(async (cx) => {
              try {
                await open(p);
                closeOverlay(props().overlay);
              } catch (e) {
                notify({ title: "Не удалось продолжить сессию", body: e.message, level: "error" });
              } finally { this.transferring = false; }
            });
          }))));
  }

  async transferClaude(profile, id, cwd, project, name) {
    if (!id) throw new Error("У сессии ещё нет сохранённой истории");
    let to = project.id;
    if (!to) [to] = await this.ensure([project]);
    if (!to) throw new Error("Не удалось открыть проект");
    const r = await ops("fork", "claude", id, cwd, profile.id);
    if (!r.ok) throw new Error(r.error ?? "Не удалось скопировать историю");
    await this.openChat(to, name || "Сессия", "claude", cwd, r.path);
  }

  // Высота меню сессии вне Herdr: пункты по 28, разделители по 9, поля 12.
  extMenuHeight(e, remote) {
    const accounts = !remote && e.kind === "claude" && this.claudeProfiles.length > 1;
    const menu = 12 + 28 + (accounts ? 28 : 0) + 9 + 28 * 3 + 9 + 28;
    return accounts ? Math.max(menu, Math.min(280, 54 + this.claudeProfiles.length * 30)) : menu; // и список аккаунтов влезает
  }

  // Запись в архив панели: сессия уходит из списка, вернуть её можно из меню проекта.
  async toArchive(entry) {
    const raw = await readTextFile(ARCHIVE()).catch(() => null);
    const list = JSON.parse(raw ?? "[]");
    list.unshift({ ...entry, at: Date.now() });
    await writeTextFile(ARCHIVE(), `${JSON.stringify(list, null, 2)}\n`, raw ?? null);
  }

  // Меню сессии, начатой вне Herdr и не открытой здесь: открыть, аккаунт, скопировать, архивировать.
  externalMenu(root, t) {
    const { external: e, project } = this.smenu;
    const remote = Boolean(project.machine);
    const source = profileForSession(appHome(), e.file);
    const transfer = () => this.claudeTransfer(root, source, (p) => this.transferClaude(p, e.file ?? e.id, e.cwd, project, e.title),
      (cx) => { this.view = null; cx.notify(); }, t);
    if (this.view === "claude-profile") return transfer();
    const close = () => closeOverlay(props().overlay);
    const done = (fn) => async (cx) => { try { await fn(cx); } finally { close(); } };
    const item = (id, icon, text, tip, act, on = true, why = "", right = null) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6)
      .text_color(on ? t.foreground : t.dim).tooltip(on ? tip : `Недоступно: ${why}`)
      .when(on, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => act(cx)))
      .child(svg(`${ICONS}/${icon}.svg`).size(14).flex_none().text_color(on ? t.muted : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(text))
      .when(Boolean(right), (el) => el.child(right));
    const line = () => div().h(1).my(4).bg(t.border);
    const bare = String(e.id ?? "");
    return root
      .child(item("open", "chat", "Открыть", e.busy && e.kind === "claude" ? "Открыта в приложении Claude: здесь откроется копия. Клик — открыть" : "Клик — открыть чатом здесь",
        done(() => this.openExternal(project, e))))
      .when(!remote && e.kind === "claude" && this.claudeProfiles.length > 1, (el) => el.child(
        item("claude-profile", "users", "Продолжить под аккаунтом", "Выбрать аккаунт для копии переписки",
          (cx) => { this.view = "claude-profile"; cx.notify(); }, true, "", svg(`${ICONS}/chevron-right.svg`).size(12).text_color(t.dim))))
      .child(line())
      .child(item("copy-link", "link", "Скопировать ссылку на сессию", "Вставь в чат: там она с названием, клик открывает сессию. Клик — скопировать",
        done(() => copy(sessionLink(e.title, e.kind, bare))), Boolean(bare && e.kind), "у сессии нет id"))
      .child(item("copy-cmd", "terminal", "Скопировать команду продолжения", "Команда, которая откроет эту сессию в терминале. Клик — скопировать", done(() => {
        const env = source ? `env ${claudeEnvArgs(appHome(), source).map(shellQuote).join(" ")} ` : "";
        copy(`cd ${shellQuote(e.cwd)} && ${e.kind === "codex" ? `codex resume ${bare}` : `${env}claude --resume ${bare}`}`);
      }), Boolean(bare && e.cwd), "у сессии нет id или папки"))
      .child(item("copy-dir", "copy", "Скопировать путь к папке", `${e.cwd}. Клик — скопировать`, done(() => copy(e.cwd)), Boolean(e.cwd), "папка неизвестна"))
      .child(line())
      .child(item("archive", "archive", "Архивировать", "Сессия уходит из панели, вернуть её можно из меню проекта (правый клик). Клик — архивировать", done(async () => {
        // Строка пропадает сразу (панель — другая копия мода, ей сигнал через shared), архив в Codex — потом: он долгий.
        setShared("ygg.hidden", [...(shared("ygg.hidden") ?? []).slice(-50), e.id]);
        // Codex — по id: файл после архива переезжает в archived_sessions, и старый путь «вернуть» уже не найдёт.
        const session = e.kind === "codex" ? e.id : e.file ?? e.id;
        await this.toArchive({ name: e.title ?? null, kind: e.kind, session, cwd: e.cwd, space: project.name, machine: project.machine ?? null });
        // На сервере — только из панели: Codex там архивирует свой демон, отсюда его не достать (пользователь,
        // 08.12.2026: «с хуя ли я не могу архивировать сессию на сервере»).
        if (e.kind === "codex" && !remote) await ops("archive", "codex", session);
        // Claude — в самом Claude, как его кнопка: иначе список, построенный по приложению Claude, вернёт строку (08.12.2026)
        if (e.kind === "claude" && !remote) await this.claudeArchive("archive", e.id);
      })));
  }

  // Меню сессии (правый клик): переименовать, закрепить, форк, перенести, скопировать, архивировать.
  sessionMenu(rows, tabTerms, ps, kids, t) {
    const root = v_flex().w_full().bg(t.popover ?? t.chrome).p(6).text_size(13).text_color(t.foreground);
    if (this.smenu.external) return this.externalMenu(root, t);
    const { tab: tabId, space: spaceId } = this.smenu;
    const s = spaces().find((x) => x.id === spaceId);
    const tab = s?.tabs?.find((x) => x.id === tabId);
    if (!s || !tab) return div();
    const info = this.session(tab, tabTerms, ps, kids);
    const local = !s.machine, agent = Boolean(info.kind) && Boolean(info.chat || info.sleepId);
    const close = () => closeOverlay(props().overlay);
    const why = !local ? "она на сервере" : !(info.kind && (info.chat || info.sleepId)) ? "это не сессия агента" : "она уже открыта здесь";
    // Пункт меню: значок, подпись, справа — подсказка-стрелка. Недоступный — серый, в подсказке почему.
    const item = (id, icon, text, tip, act, on = true, right = null) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6)
      .text_color(on ? t.foreground : t.dim).when(!on, (el) => el.tooltip(`Недоступно: ${why}`))
      .when(on, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => act(cx)))
      .child(svg(`${ICONS}/${icon}.svg`).size(14).flex_none().text_color(on ? t.muted : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(text))
      .when(Boolean(right), (el) => el.child(right));
    const line = () => div().h(1).my(4).bg(t.border);
    const pinned = this.pins.has(`s:${tab.id}`);
    const cwd = info.cwd || s.folder;
    const here = rows.find((r) => r.ss.some((x) => x.id === s.id));
    const targets = rows.filter((r) => r !== here && r.ss.some((x) => !x.machine));
    if (this.view === "claude-profile") {
      return this.claudeTransfer(root, info.claudeProfile,
        async (p) => this.transferClaude(p, await this.sessionOf(info), cwd, s, tab.name),
        (cx) => { this.view = null; cx.notify(); }, t);
    }
    if (this.view === "move") {
      return root
        .child(item("back", "chevron-left", "Перенести в проект", "Клик — назад к меню сессии", (cx) => { this.view = null; cx.notify(); }))
        .child(line())
        .child(thin("move-list", v_flex().id("move-list").w_full().children(targets.map((r) =>
          h_flex().id(`move-${r.s.name}`).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer().hover((st) => st.bg(t.hover))
            .on_click(async () => {
              close();
              const id = await this.sessionOf(info);
              const [to] = await this.ensure(r.ss.filter((x) => !x.machine));
              if (!id || !to) return;
              await this.openChat(to, tab.name, info.kind, cwd, id);
              run("tab.close", { id: tab.id });
            })
            .child(svg(`${ICONS}/${r.conf.icon ?? "folder"}.svg`).size(14).flex_none().text_color(r.conf.color ?? t.muted))
            .child(div().flex_1().min_w(0).truncate().child(r.title)))), 186));
    }
    // Сначала дело, потом закрыть меню: меню — отдельное окно, с ним пропадает и незаконченная работа пункта.
    const done = (fn) => async (cx) => { try { await fn(cx); } finally { close(); } };
    if (this.view === "split") {
      const can = local && agent && !(tab.active && s.active);
      const side = (dir, icon, text, tip) => item(`split-${dir}`, icon, text, `${tip}. Клик — открыть`, done(async () => {
        const id = await this.sessionOf(info);
        if (!id) return;
        await this.openChat(s.id, tab.name, info.kind, cwd, id, null, { direction: dir });
        run("tab.close", { id: tab.id, confirmed: true });
      }), can);
      return root
        .child(item("back", "chevron-left", "Разделить окно", "Клик — назад к меню сессии", (cx) => { this.view = null; cx.notify(); }))
        .child(line())
        .child(side("right", "panel-right", "Справа", "Панель справа от чата в фокусе"))
        .child(side("left", "panel-left", "Слева", "Панель слева от чата в фокусе"))
        .child(side("down", "panel-bottom", "Снизу", "Панель под чатом в фокусе"))
        .child(side("up", "panel-top", "Сверху", "Панель над чатом в фокусе"))
        .child(side("grid", "layout-grid", "В сетку", "Делится самая большая панель вкладки: 4 окна встают 2×2, 6 окон 3×2"))
        .child(line())
        .child(item("split-even", "columns-3", "Выровнять панели", "Все панели вкладки в фокусе равной ширины и высоты. Клик — выровнять",
          done(() => exec("sh", ["-c", RUN, SPLIT(), "even"], { timeout: 20000 }))));
    }
    if (this.view === "color") {
      const mine = this.colors[tab.id];
      const pick = (color) => done(() => setShared("ygg.colorCmd", { tab: tab.id, color, n: Date.now() }));
      return root
        .child(item("back", "chevron-left", "Цвет", "Клик — назад к меню сессии", (cx) => { this.view = null; cx.notify(); }))
        .child(line())
        .child(h_flex().flex_wrap().gap(4).px(6).py(2).children(SESSION_COLORS.map((col) => div().id(`col-${col}`).size(36).flex().items_center().justify_center()
          .rounded(6).cursor_pointer().hover((st) => st.bg(t.hover)).when(col === mine, (el) => el.bg(t.selected)).on_click((_e, cx) => pick(col)(cx))
          .child(div().size(16).rounded(8).bg(col)))))
        .child(line())
        .child(item("color-none", "x", "Без цвета", "Название обычным цветом. Клик — убрать цвет", pick(null), Boolean(mine)));
    }
    return root
      .child(item("rename", "pencil", "Переименовать", "Имя сессии в панели. Клик — переименовать", done(() => run("tab.rename", { id: tab.id }))))
      .child(item("pin", "pin", pinned ? "Открепить" : "Закрепить", pinned ? "Сессия наверху панели. Клик — открепить" : "Клик — закрепить наверху панели",
        done(() => setShared("ygg.pinCmd", { key: `s:${tab.id}`, n: Date.now() }))))
      .child(item("color", "palette", "Цвет", "Название сессии своим цветом, чтобы быстрее найти. Клик — выбрать цвет",
        (cx) => { this.view = "color"; cx.notify(); }, true, svg(`${ICONS}/chevron-right.svg`).size(12).text_color(this.colors[tab.id] ?? t.dim)))
      .child(line())
      .child(item("fork", "git-branch", "Форк", "Новая сессия с той же перепиской, дальше идёт отдельно. Клик — сделать форк", done(async () => {
        const id = await this.sessionOf(info);
        const r = id && await ops("fork", info.kind, id, cwd);
        if (r?.ok) this.openChat(s.id, `${tab.name ?? "Сессия"} · форк`, info.kind, cwd, r.path);
      }), local && agent))
      .when(local && agent && info.kind === "claude" && this.claudeProfiles.length > 1, (el) => el.child(
        item("claude-profile", "users", "Продолжить под аккаунтом", info.chat ? "Выбрать аккаунт в этой вкладке" : "Выбрать аккаунт для копии переписки",
          (cx) => {
            if (!info.chat) { this.view = "claude-profile"; cx.notify(); return; }
            close();
            this.open(s, tab, info);
            setShared(ACCOUNT_PICKER_KEY, { chat: info.chatId, at: Date.now() });
          }, true, svg(`${ICONS}/chevron-right.svg`).size(12).text_color(t.dim))))
      // Рядом с открытым чатом: сессия переезжает из своей вкладки в панель рядом (два чата на одну сессию нельзя).
      .child(item("split", "columns-3", "Разделить окно", "Сессия рядом с открытым чатом, в той же вкладке. Клик — выбрать сторону",
        (cx) => { this.view = "split"; cx.notify(); }, true, svg(`${ICONS}/chevron-right.svg`).size(12).text_color(t.dim)))
      .child(item("move", "folder-input", "Перенести в проект", "Сессия продолжится в другом проекте. Клик — выбрать проект",
        (cx) => { this.view = "move"; cx.notify(); }, local && agent, svg(`${ICONS}/chevron-right.svg`).size(12).text_color(t.dim)))
      .child(line())
      .child(item("copy-link", "link", "Скопировать ссылку на сессию", "Вставь в чат: там она с названием, клик открывает сессию. Клик — скопировать", done(async () => {
        const id = await this.sessionOf(info);
        if (id) copy(sessionLink(tab.name, info.kind, id));
      }), agent))
      .child(item("copy-cmd", "terminal", "Скопировать команду продолжения", "Команда, которая откроет эту сессию в терминале. Клик — скопировать", done(async () => {
        const id = await this.sessionOf(info);
        const bare = String(id ?? "").split("/").pop().replace(/\.jsonl$/, "").replace(/^rollout-.*?-([0-9a-f]{8}-[0-9a-f-]{27})$/, "$1");
        const profile = info.claudeProfile || profileForSession(appHome(), id);
        const env = profile ? `env ${claudeEnvArgs(appHome(), profile).map(shellQuote).join(" ")} ` : "";
        copy(`cd ${shellQuote(cwd)} && ${info.kind === "codex" ? `codex resume ${bare}` : `${env}claude --resume ${bare}`}`);
      }), agent))
      .child(item("copy-dir", "copy", "Скопировать путь к папке", `${cwd}. Клик — скопировать`, done(() => copy(cwd))))
      .child(line())
      // Вкладка без агента (терминал, у которого агент завершился): архивировать нечего, на месте архива пункт «Закрыть».
      .child(!info.kind ? item("close", "x", "Закрыть", "Терминал без агента. Клик — закрыть вкладку", done(() => run("tab.close", { id: tab.id, confirmed: true })))
        : item("archive", "archive", "Архивировать", "Сессия уходит из панели, вернуть её можно из меню проекта (правый клик). Клик — архивировать", done(async () => {
        const id = await this.sessionOf(info);
        if (info.kind === "codex" && local && id) await ops("archive", "codex", id);
        if (info.kind === "claude" && local && id) await this.claudeArchive("archive", id);
        await this.toArchive({ name: tab.name ?? null, kind: info.kind, session: id, cwd, space: s.name, machine: s.machine ?? null });
        run("tab.close", { id: tab.id, confirmed: true });
      })));
  }

  // «+» у проекта: окно новой сессии (ygg-new) с местами запуска этого проекта.
  newButton(ss, title, conf, t, show) {
    return div().id(`new-${ss[0].name}`).size(18).flex_none().flex().items_center().justify_center().rounded(4)
      .when(!show, (e) => e.opacity(0))
      .hover((st) => st.bg(t.hover))
      .tooltip("Новая сессия")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => {
        cx.stop_propagation(); this.drag = null;
        openOverlay({ mod: "ygg-new", kind: "dialog", frame: "none", width: 720, height: 430, props: { spaces: ss.filter((x) => !x.absent).map((x) => x.id),
          projects: ss.map((x) => ({ id: x.id ?? null, name: x.name, folder: x.folder, machine: x.machine ?? null, absent: Boolean(x.absent) })), title, icon: conf.icon, color: conf.color } });
      })
      .child(svg(`${ICONS}/plus.svg`).size(13).text_color(t.muted));
  }

  pinButton(key, t, show) {
    const on = this.pins.has(key);
    return div().id(`pin-${key}`).size(18).flex_none().flex().items_center().justify_center().rounded(4)
      .when(!on && !show, (e) => e.opacity(0))
      .hover((st) => st.bg(t.hover))
      .tooltip(on ? "Открепить" : "Закрепить")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); this.drag = null; this.pin(key, cx); })
      .child(svg(`${ICONS}/pin.svg`).size(12).text_color(on ? t.foreground : t.dim));
  }

  // Сессия заархивирована в приложении Claude или Codex: её вкладка на этом Mac закрывается, панель не держит
  // протухшие сессии. Только спящие и чаты без работающего агента, кроме той, что сейчас перед глазами. Вернуть:
  // разархивировать в Claude или Codex, сессия снова появится в проекте.
  sweep(sp) {
    const gone = this.ext?.mac?.gone;
    if (!gone?.length || this.swept === this.ext.stamp) return;
    this.swept = this.ext.stamp;
    const ids = new Set(gone);
    const chatSid = new Map([...(this.ext.mac.known ?? []).filter((k) => typeof k !== "string").map((k) => [k.chat, k.id]), ...(this.chatIds ?? [])]);
    // Вкладку, открытую уже на архивной сессии (вернул её чатом сам), не трогаем: архив был до неё.
    const first = !this.wasGone;
    this.wasGone ??= new Map();
    for (const u of sp) for (const { s, tab, info } of u.items) {
      const id = info && (info.sleepId ?? chatSid.get(info.chatId));
      if (!this.wasGone.has(tab.id)) this.wasGone.set(tab.id, !first && Boolean(id && ids.has(id)));
      if (s.machine || !info || info.status || (tab.active && s.active) || this.wasGone.get(tab.id)) continue;
      if (id && ids.has(id)) run("tab.close", { id: tab.id, confirmed: true });
    }
  }

  // Что за сессия во вкладке: агент, статус, спит ли, id сессии для чата.
  session(tab, tabTerms, ps, kids) {
    const ts = tabTerms.get(tab.id) ?? [];
    const mine = ps.filter((p) => p.tab === tab.id);
    const chatPane = mine.find((p) => p.mod === "chat");
    let kind = null, parked = null, cwd = null, chatId = null, title = null, claudeId = null;
    for (const t of ts) {
      const l = t?.labels ?? {};
      // Вкладки, запаркованные без меток (codex1), узнаются по команде: codex resume / claude --resume.
      const argv = (t?.argv ?? []).join(" ");
      const byArgv = /\bcodex\b/.test(argv) ? "codex" : /\bclaude\b/.test(argv) ? "claude" : /\bdsh(-tui)?\b/.test(argv) ? "deepseek" : null;
      kind ??= AGENT[l["ygg.kind"]] ?? AGENT[l["herdr-chat.provider"]] ?? AGENT[t.report?.app] ?? AGENT[t.program?.key] ?? byArgv;
      // Codex, проснувшийся в терминале (codex resume <id>), тоже знает свой тред: по нему откроется чат.
      parked ??= l["ygg.parked"] ?? (kind === "codex" ? argv.match(/\bresume\b.*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/)?.[1] : null) ?? null;
      if (kind === "claude" && !l["herdr-chat.chat"]) claudeId ??= argv.match(/--(?:resume|session-id)(?:=| )([0-9a-f-]{36})\b/i)?.[1];
      chatId ??= l["herdr-chat.chat"] ?? null;
      // Запаркованная сессия несёт своё название в команде: sh -c <скрипт> <id> <название>.
      if (l["ygg.parked"] && t?.argv?.[3] === l["ygg.parked"]) title ??= t.argv[4] || null;
      cwd ??= t?.cwd ?? null;
    }
    if (!kind && chatPane) kind = chatPane.props?.provider ?? AGENT[tab.name?.toLowerCase()] ?? "claude";
    // спящая вкладка чата: панелей в panes() нет — агент и сессия из документа раскладки (сканер, tabDocs)
    const doc = this.ext?.tabDocs?.[tab.id];
    if (!kind && doc) kind = AGENT[doc.provider] ?? doc.provider ?? "claude";
    const st = tab.status ?? top(ts.map((t) => t.status).filter(Boolean));
    // Упал с ошибкой (кончился лимит) — жёлтая точка, как «ждёт тебя»; открыл сессию — увидел, точка гаснет до следующей
    // ошибки (пользователь, 08.12.2026: «открыл 100500 раз, а жёлтый значок не уходит»). Отметку ставит render (errAck).
    // красная точка — не «ждёт тебя» (пользователь, 08.12.2026: «пускай показывает такие ошибки красной точкой»)
    const status = st === "error" ? (this.errAck?.has(tab.id) ? null : "error") : st;
    const subs = ts.flatMap((t) => kids.get(t.address) ?? []);
    chatId ??= chatPane?.props?.chat ?? this.ext?.tabChats?.[tab.id] ?? null;
    // Что говорит сам чат — первым: он знает, под каким аккаунтом работает сейчас.
    const claudeProfile = this.chatAccounts?.[chatId] ?? this.claudeRoutes[chatId]?.profile ?? (chatPane?.props?.claudeProfile || profileForSession(appHome(), chatPane?.props?.session));
    return { kind, status, parked: !status && parked ? parked : null, sleepId: parked ?? claudeId, chatId, docSession: doc?.session ?? null,
      cwd: chatPane?.props?.cwd ?? cwd, subs, chat: Boolean(chatPane), title, claudeProfile };
  }
  // Чат Codex сервера живёт во вкладке на этом Mac: herdr-chat находит свою вкладку только в раскладке
  // этого Mac. Вкладка встаёт в здешнее пространство того же проекта (его нет — заводится). Пространство
  // на сервере не закрывается: последняя его вкладка остаётся, в ней только гасится терминал.
  async hostSpace(s) {
    const title = (x) => this.cfg.projects?.[x.name]?.alias ?? x.codexTitle ?? x.name;
    let to = spaces().find((x) => !x.machine && title(x) === title(s))?.id;
    if (!to) {
      const k = this.catalog?.find((x) => !x.machine && x.absent && title(x) === title(s));
      const home = (await exec("sh", ["-c", "echo $HOME"])).stdout.trim();
      [to] = await this.ensure([k ?? { name: title(s), folder: home, absent: true }]);
    }
    return to;
  }
  async remoteChat(s, tab, info) {
    const to = await this.hostSpace(s);
    if (!to) return run("tab.select", { id: tab.id });
    await this.openChat(to, tab.name, "codex", info.cwd || s.folder, info.sleepId, s.machine);
    if ((s.tabs?.length ?? 0) > 1) return run("tab.close", { id: tab.id });
    const own = tab.id.split("/").pop();
    for (const t of terminals().filter((x) => x.address.startsWith(`${s.machine}/`) && x.labels?.["herdr.tab"] === own))
      exec("sh", ["-c", 'PATH="$HOME/.local/bin:$PATH" exec hc kill "$0"', t.address]).catch(() => {});
  }
  open(s, tab, info) {
    if (this.popup) { setShared("ygg.popHover", false); setShared("ygg.popKey", null); closeOverlay(props().overlay); }
    run("space.select", { id: s.id });
    // Codex на сервере открывается чатом и спящий, и проснувшийся в терминале, пока он не занят ходом
    // или вопросом: терминал закрывается, тред продолжает демон Codex машины.
    const busy = info.status === "working" || info.status === "blocked";
    if (s.machine && info.kind === "codex" && info.sleepId && !info.chat && !busy) {
      this.remoteChat(s, tab, info);
    } else if (info.parked && !s.machine && info.kind) {
      // herdr-chat ждёт у Claude путь к файлу сессии: по голому id он заводит новую с тем же id
      // и Claude отвечает «Session ID … is already in use». Codex без пути открывается без истории.
      const id = info.parked;
      // у Claude — в папке любого аккаунта: основного и аккаунтов Herdr (data/ygg-settings/claude/<id>)
      const find = info.kind === "claude"
        ? 'ls "$HOME"/.claude/projects/*/"$0".jsonl "$1"/data/ygg-settings/claude/*/projects/*/"$0".jsonl 2>/dev/null | head -1'
        : 'ls "$HOME"/.codex/sessions/*/*/*/rollout-*-"$0".jsonl "$HOME"/.codex/archived_sessions/rollout-*-"$0".jsonl 2>/dev/null | head -1';
      const where = exec("sh", ["-c", find, id, appHome()]).then((r) => r.stdout.trim() || id).catch(() => id);
      where.then((session) => {
        const chat = `c-${randomBytes(4).toString("hex")}`;
        run("tab.new", { space: s.id, name: tab.name, mod: "chat", props: { chat, provider: info.kind, cwd: info.cwd || s.folder, session } });
        run("tab.close", { id: tab.id });
      });
      return;
    }
    run("tab.select", { id: tab.id });
  }

  // Сессия или проект на другой машине: как в Codex, зелёная планетка в правом нижнем углу своего значка
  // (пользователь, 21.11.2026), цвет по состоянию машины, имя и состояние в подсказке.
  withGlobe(el, name, t, what = "Сессия работает там") {
    if (!name) return el;
    const st = machines().find((m) => m.name === name)?.layout ?? "loading";
    const [color, word] = M[st] ?? M.loading;
    return div().id(`globe-${name}-${what.length}`).relative().flex_none().tooltip(`${what}: ${name} ${word}`).child(el)
      .child(div().absolute().right(-3).bottom(-3).size(10).rounded(5).bg(t.background).flex().items_center().justify_center()
        .child(svg(`${ICONS}/globe.svg`).size(8).text_color(color)));
  }

  // Сервер — всегда один значок без подписи: имя и состояние в подсказке.
  machineMark(name, t, what = "Сессия работает там") {
    const st = machines().find((m) => m.name === name)?.layout ?? "loading";
    const [color, word] = M[st] ?? M.loading;
    return div().id(`srv-${name}`).size(14).flex_none().flex().items_center().justify_center()
      .tooltip(`${name} ${word}`)
      .child(svg(`${ICONS}/server.svg`).size(12).text_color(color));
  }

  // Колонка статуса у правого края: одной ширины у проектов и сессий, чтобы значки стояли в линию.
  slot(el) { return div().w(14).flex_none().flex().items_center().justify_center().when(Boolean(el), (d) => d.child(el)); }

  // Кнопки строки появляются при наведении левее значка статуса: он остаётся виден, и на нём подсказка, что он значит.
  // `keep`: в колонке статуса что-то есть, кнопки встают левее; пустая колонка — кнопки у самого края строки.
  actions(buttons, bg, keep = true) {
    // Подсветка строки полупрозрачная: под кнопками сплошной фон панели, иначе сквозь них видно название.
    return div().absolute().right(keep ? 24 : 0).top(0).bottom(0).rounded(6).bg(theme().chrome)
      .child(h_flex().h_full().pl(6).pr(4).gap(2).items_center().rounded(6).bg(bg).children(buttons));
  }

  agentIcon(kind, t, size = 15) {
    if (kind) return image(`${ICONS}/${kind === "deepseek" ? "deepseek-badge" : kind}.svg`).w(size).h(size).flex_none();
    return svg(`${ICONS}/command.svg`).size(size - 2).flex_none().text_color(t.dim);
  }

  mark(info, remote, t) {
    if (info.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(C.working).spin(900);
    // Ждёт тебя — жёлтая точка, как в Yggdrasil и Claude (не плашка с «!»).
    if (info.status === "blocked") return div().size(8).mx(3).flex_none().rounded(4).bg(C.blocked);
    if (info.status === "error") return div().size(8).mx(3).flex_none().rounded(4).bg(C.error);
    if (info.status === "done") return div().size(7).mx(3).flex_none().rounded(4).bg(C.done);
    if (info.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(C.idle);
    if (info.parked || remote) return svg(`${ICONS}/moon.svg`).size(11).flex_none().text_color(t.dim);
    return div().size(7).mx(3).flex_none();
  }

  // Ветка дерева слева от узла: сквозная линия, если ниже есть соседи, иначе уголок.
  branch(last) {
    return last
      ? div().absolute().left(-STUB).top(0).w(10).h(STUB).border_l_1().border_b_1().border_color(LINE).rounded_bl(6)
      : div().absolute().left(-STUB).top(0).bottom(0).w(10)
          .child(div().absolute().left(0).top(0).bottom(0).w(1).bg(LINE))
          .child(div().absolute().left(0).top(STUB).w(10).h(1).bg(LINE));
  }

  // Вкладка с именем-номером («1») или id вместо названия: название сессии, если оно известно. Herdr называет вкладку
  // номером, когда её создали без имени; переименовываем один раз, чтобы и заголовок чата был нормальным.
  // Заголовок, который агент в терминале сам себе поставил («Вын. возврат MU, аннулированные сегменты»), как в верхней
  // полосе (ygg-tabs label): сессии, поднятые Yggdrasil терминалом, иначе звались номером вкладки «6» (пользователь,
  // 07.12.2026). Без значка статуса; путь, адрес терминала и имя программы — не название.
  liveTitle(tab) {
    // чат: его панель зовётся по сессии (чат сам ставит pane.rename — название сессии)
    const chatPane = (this.memo?.ps ?? []).find((p) => p.tab === tab.id && p.mod === "chat" && p.name);
    if (chatPane) return chatPane.name;
    const term = (this.memo?.tabTerms?.get(tab.id) ?? []).find((x) => x.state === "live" && x.labels?.["herdr-chat.role"] !== "host");
    const raw = String(term?.title ?? "");
    const live = raw.replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
    const path = /^[~/]|^[A-Za-z]:\\/.test(raw.replace(/^[^\p{L}\p{N}~/]+/u, ""));
    if (!live || path || live.includes("@") || live === term?.address || /^(claude|claude-code|codex|zsh|bash|sh|node)$/i.test(live)) return null;
    return live.slice(0, 80);
  }

  tabName(tab, info) {
    // Ключ задачи, которым вкладку назвал открывший (Yggdrasil: «RR-9571»), — не название, если название сессии с него
    // начинается («RR-9571: синхронизация справочника станций ИМ»): показываем полное, как в шапке чата.
    const key = /^[A-Z][A-Z0-9]*-\d+$/.test(tab.name ?? "") ? this.liveTitle(tab) : null;
    if (key?.startsWith(tab.name) && key !== tab.name) return key;
    if (tab.name && !/^\d+$/.test(tab.name) && !UUID.test(tab.name)) return tab.name;
    this.born({ ext: {} }, null); // сводка id → сессия на эту отрисовку
    const id = info.sleepId;
    const title = info.title ?? (id && this.titleOf?.get(id)) ?? null;
    if (!title) return this.liveTitle(tab) ?? tab.name;
    if (!this.popup && !this.menu && !this.smenu && !(this.renamed ??= new Set()).has(tab.id)) { this.renamed.add(tab.id); run("tab.rename", { id: tab.id, name: title.slice(0, 60) }); }
    return title;
  }

  sessionNode(s, tab, info, last, t, flat = false) {
    const remote = Boolean(s.machine);
    const sleeping = !info.status && !tab.active;
    const tip = info.status ? TIP[info.status] : remote ? TIP.remote : info.parked ? TIP.parked : "Терминал. Клик — открыть вкладку";
    const pkey = `s:${tab.id}`;
    const mk = this.mark(info, remote, t);
    const profile = !remote && info.kind === "claude" && this.claudeProfiles.length > 1
      ? this.claudeProfiles.find((p) => p.id === info.claudeProfile) : null;
    const row = this.draggable(h_flex().id(`${flat ? "pin" : "ses"}-${tab.id}`).relative().h(ROW).px(6).gap(8).items_center().rounded(6).cursor_pointer()
      .when(tab.active && s.active, (el) => el.bg(t.selected))
      .when(!(tab.active && s.active), (el) => el.hover((st) => st.bg(t.hover)))
      .on_mouse_down("right", (e) => openOverlay({ mod: "ygg-sidebar", kind: "popup", width: 280,
        height: !remote && info.kind === "claude" && this.claudeProfiles.length > 1 ? 351 : 319,
        at: { x: e.position?.x ?? 40, y: e.position?.y ?? 80 }, props: { smenu: { tab: tab.id, space: s.id } } }))
      .on_hover((h, cx) => { this.hovered = h ? pkey : this.hovered === pkey ? null : this.hovered; this.hoverOnly = true; cx.notify(); }), "s", tab.id, flat ? "__pins" : s.name, () => this.open(s, tab, info))
      .child(this.withGlobe(div().flex_none().when(sleeping, (el) => el.opacity(0.55)).child(this.agentIcon(info.kind, t)), remote ? s.machine : null, t))
      .child(div().flex_1().min_w(0).truncate().text_color(this.colors[tab.id] ?? (sleeping ? t.dim : t.foreground)).child(label(this.tabName(tab, info), info.kind)))
      .when(Boolean(profile) && !flat, (el) => el.child(div().max_w(64).truncate().text_size(10).text_color(t.dim).child(profile.name)))
      .when(flat, (el) => el.child(div().flex_none().max_w(90).truncate().text_size(11).text_color(t.dim).child((this.cfg.projects?.[s.name]?.alias) ?? s.name)))
      .children([this.prBadge(`${flat ? "pin" : "ses"}-${tab.id}`, this.prsFor(info.sleepId ?? this.chatSidOf(info.chatId)), t)].filter(Boolean))
      .child(div().id(`st-${flat ? "pin" : "ses"}-${tab.id}`).flex_none().tooltip(tip).child(this.slot(mk)))
      .when(this.hovered === pkey, (el) => el.child(this.actions([this.pinButton(pkey, t, true)], tab.active && s.active ? t.selected : t.hover, Boolean(mk))));
    if (flat) return row;
    const subs = info.subs.map((k, i) => v_flex().relative()
      .child(this.branch(i === info.subs.length - 1))
      .child(h_flex().h(ROW - 2).px(6).gap(8).items_center().text_color(t.dim)
        .child(this.agentIcon(info.kind, t, 13))
        .child(div().flex_1().min_w(0).truncate().child(k.name || k.title || k.address || "субагент"))
        .child(this.mark({ status: k.status === "error" ? "blocked" : k.status }, false, t))));
    return v_flex().relative()
      .child(this.branch(last))
      .child(row)
      .when(subs.length > 0, (el) => el.child(v_flex().relative().ml(13).pl(STUB).children(subs)));
  }

  // Проект — одно или несколько пространств с одним видимым именем (Vita на Mac и Vita на codex1).
  // only: проект в свёрнутой группе — виден лишь ради открытой сейчас сессии, и только она.
  project(key, title, ss, conf, group, tabTerms, ps, kids, t, only = false) {
    const s = ss.find((x) => !x.machine) ?? ss[0];
    const folded = only || (!this.popup && this.folded.has(key));
    const all = ss.flatMap((u) => u.items).filter((i) => !this.pins.has(`s:${i.tab.id}`));
    // Свой порядок, если его задали перетаскиванием; иначе в порядке появления вкладок.
    const items = byOrder(all, this.sorder[key] ?? [], (i) => i.tab.id);
    if (!this.sorder[key]?.length) this.sorder[key] = items.map((i) => i.tab.id);
    else for (const i of items) if (!this.sorder[key].includes(i.tab.id)) this.sorder[key].push(i.tab.id);
    const color = conf.color ?? t.muted;
    const lit = [...new Set(items.map((i) => i.info.status).filter((x) => x === "working" || x === "blocked"))];
    const pkey = `p:${key}`;
    const head = this.draggable(h_flex().id(`prj-${key}`).relative().h(ROW + 2).px(6).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_hover((h, cx) => { this.hovered = h ? pkey : this.hovered === pkey ? null : this.hovered; this.hoverOnly = true; cx.notify(); }), "p", key, group, (_e, cx) => this.fold(key, cx))
      .on_mouse_down("right", (e) => openOverlay({ mod: "ygg-sidebar", kind: "popup", width: 280, height: this.menuHeight({ ss }),
        at: { x: e.position?.x ?? 40, y: e.position?.y ?? 80 }, props: { menu: key, at: { x: e.position?.x ?? 40, y: e.position?.y ?? 80 } } }))
      .child(this.withGlobe(svg(`${ICONS}/${conf.icon ?? "folder"}.svg`).size(15).flex_none().text_color(color), [...new Set(ss.map((x) => x.machine).filter(Boolean))][0], t, "Проект живёт и там"))
      .child(div().flex_initial().min_w(0).truncate().font_medium().text_color(t.foreground).child(title))
      .child(svg(`${ICONS}/chevron-${folded ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
      .child(div().flex_1())
      .when(this.pins.has(pkey), (el) => el.child(this.slot(svg(`${ICONS}/pin.svg`).size(11).text_color(t.dim))))
      // Свёрнутый проект показывает в колонке статуса самое важное из своих сессий.
      .child(this.slot(folded && lit.length ? this.mark({ status: top(lit) }, false, t) : null))
      .when(this.hovered === pkey, (el) => el.child(this.actions([
        ...(this.popup ? [] : [this.newButton(ss, title, conf, t, true)]), this.pinButton(pkey, t, true)], t.hover, Boolean(folded && lit.length))));
    // Как в Codex: активные видны всегда, спящие добирают до N (visible в projects.json, по умолчанию 5),
    // остальные под «Показать больше».
    const limit = conf.visible ?? this.cfg.visible ?? 5;
    const open = this.popup || this.more.has(key);
    // Под своими — сессии этого проекта, начатые вне Herdr (свежие сверху): тоже под «Показать больше».
    const taken = all.flatMap((i) => [i.info.sleepId, i.info.parked].filter(Boolean));
    const ext = this.external(ss.filter((x) => !this.cfg.projects?.[x.name]?.noExternal), taken);
    // Боковые сессии Claude — под родителем, как в Claude. Родитель — сессия списка или вкладка (спящая или чат).
    const chatSid = new Map([...(this.chatIds ?? []), ...(this.ext?.mac?.known ?? []).filter((k) => typeof k !== "string").map((k) => [k.chat, k.id])]);
    const sid = (x) => (x.ext ? x.ext.id : x.info.sleepId ?? chatSid.get(x.info.chatId) ?? x.info.docSession ?? null);
    // Одна сессия — одна строка. Спящие вкладки той же сессии (её открывали чатом снова — новой вкладкой) и вкладки
    // исходной, уведённой на другой аккаунт, когда у копии своя строка, — лишние (пользователь, 08.12.2026: в avia
    // четыре вкладки «AVIA-14299» одной d5f4f5c9 и её копия 9a2d3efe). Работающую и открытую сейчас не прячем.
    const base = (f) => String(f ?? "").split("/").pop().replace(/\.jsonl$/, "");
    const movedTo = new Map(Object.values(this.claudeRoutes ?? {}).flatMap((r) => (r?.session ? (r.retired ?? []).map((f) => [base(f), base(r.session)]) : [])));
    const quiet = (x) => !x.ext && !x.info.status && !(x.tab.active && x.s.active);
    const present = new Set([...items, ...ext].map(sid).filter(Boolean));
    const drop = new Set();
    for (const x of items) if (quiet(x) && movedTo.has(sid(x)) && present.has(movedTo.get(sid(x)))) drop.add(x);
    const bySid = new Map();
    for (const x of items) { const id = sid(x); if (id && !drop.has(x)) bySid.set(id, [...(bySid.get(id) ?? []), x]); }
    for (const list of bySid.values()) {
      if (list.length < 2) continue;
      const keep = list.find((x) => !quiet(x)) ?? list.at(-1);
      for (const x of list) if (x !== keep && quiet(x)) drop.add(x);
    }
    const busy = (x) => ["working", "blocked"].includes(x.info.status) || (x.tab.active && x.s.active);
    // сессия неизвестна (у вкладки чата Claude нет даже записи о сессии) — в Claude её тоже нет.
    // Чат Herdr не фильтруем: он запускает claude CLI сам, в приложение Claude его сессия не попадает никогда, и фильтр
    // прятал все чаты проекта, кроме открытого (пользователь, 08.12.2026: «сессии запущены, а в проекте их нет»).
    for (const x of items) if (!busy(x) && !x.s.machine && !x.info.chatId && x.info.kind === "claude" && (!sid(x) || !this.inClaudeApp(sid(x)))) drop.add(x);
    for (let i = items.length - 1; i >= 0; i--) if (drop.has(items[i])) items.splice(i, 1);
    const ids = new Set([...all.map(sid), ...ext.map(sid)].filter(Boolean));
    const kidsOf = new Map();
    // Родитель есть и у открытых чатов: список внешних сессий знает всех, а не только тех, что показывает.
    const parentOf = new Map([...(this.ext?.mac?.items ?? []), ...Object.values(this.ext?.machines ?? {}).flatMap((m) => m?.items ?? [])]
      .filter((e) => e.parent).map((e) => [e.id, e.parent]));
    // Родитель в архиве (его в списке нет): как в Claude, братья с общим родителем идут под старшего из них.
    const orphans = new Map();
    for (const x of [...all, ...ext]) { const id = sid(x); if (id) { this.nextHome.set(id, key); this.nextItem.set(id, x); } }
    const par = (id) => id && (parentOf.get(id) ?? null);
    const away = new Set(); // свои, чей родитель живёт в другом проекте: рисуются там
    for (const x of [...items, ...ext]) {
      const id = sid(x), p = x.ext ? x.ext.parent : par(id);
      if (!p || p === id) continue;
      if (ids.has(p)) kidsOf.set(p, [...(kidsOf.get(p) ?? []), x]);
      else if (this.home.has(p) && this.home.get(p) !== key) away.add(x);
      else orphans.set(p, [...(orphans.get(p) ?? []), x]);
    }
    for (const list of orphans.values()) {
      if (list.length < 2) continue;
      const [eldest, ...rest] = [...list].sort((a, b) => this.born(a, sid) - this.born(b, sid));
      const id = sid(eldest);
      if (id) kidsOf.set(id, [...(kidsOf.get(id) ?? []), ...rest]);
    }
    // чужие, чей родитель здесь (по прошлой отрисовке)
    for (const [id, x] of this.itemOf) {
      const p = par(id);
      if (p && ids.has(p) && this.home.get(id) !== key && !(kidsOf.get(p) ?? []).includes(x)) kidsOf.set(p, [...(kidsOf.get(p) ?? []), x]);
    }
    const nested = new Set([...kidsOf.values()].flat(), ...away);
    const nest = (x, seen = new Set()) => {
      const id = sid(x), list = id && !seen.has(id) ? kidsOf.get(id) ?? [] : [];
      seen.add(id);
      return list.length ? [v_flex().relative().ml(13).pl(STUB).children(list.map((k, i) => (k.ext ? this.extNode(k.s, k.ext, i === list.length - 1, t)
        : this.sessionNode(k.s, k.tab, k.info, i === list.length - 1, t)).children(nest(k, seen))))] : [];
    };
    // Начатые вне Herdr за последние сутки — сразу после работающих, раньше своих спящих: новое видно без «Показать больше».
    const roots = ext.filter((x) => !nested.has(x));
    const day = Date.now() - 86400000, fresh = roots.filter((x) => x.ext.at > day);
    // Старые сверху, новые снизу, по времени создания, а не по статусу или активности: ничего не прыгает, а старые
    // наверху просят решить, нужны ли они ещё (пользователь, 21.11.2026). Вкладка без известной даты — с момента, как её
    // увидела панель. Работающие и свежие внешние видны всегда, остальные добирают до N сверху, то есть самые старые.
    const every = [...items.filter((x) => !nested.has(x)), ...roots].sort((a, b) => this.born(a, sid) - this.born(b, sid));
    const visible = (i) => i.info?.status || (i.tab?.active && i.s.active) || (i.ext && i.ext.at > day);
    let room = Math.max(0, limit - items.filter(visible).length - fresh.length);
    const shown = open ? every : every.filter((i) => visible(i) || room-- > 0);
    const hidden = every.length - shown.length;
    const more = !this.popup && (open || hidden > 0) ? [div().id(`more-${key}`).ml(4).mt(2).mb(4).px(8).h(24).flex().items_center().self_start().rounded(6)
      .text_size(12).text_color(t.dim).bg(t.hover).cursor_pointer().hover((st) => st.text_color(t.foreground))
      .on_click((_e, cx) => { open ? this.more.delete(key) : this.more.add(key); save("ygg.more", [...this.more]); cx.notify(); })
      .child(open ? "Свернуть" : "Показать больше")] : [];
    // Свёрнутый проект всё равно показывает открытую сейчас сессию: её не надо искать по панели (пользователь, 09.12.2026).
    const here = folded ? items.find(current) : null;
    const body = here ? [v_flex().relative().ml(13).pl(STUB).child(this.sessionNode(here.s, here.tab, here.info, true, t))]
      : folded || !every.length ? [] : [v_flex().relative().ml(13).pl(STUB)
      .children(shown.map((x, i) => (x.ext ? this.extNode(x.s, x.ext, i === shown.length - 1, t) : this.sessionNode(x.s, x.tab, x.info, i === shown.length - 1, t)).children(nest(x)))), ...more];
    return v_flex().child(head).children(body);
  }

  // Всплывашка свёрнутой панели (как в Codex): наведение на значок открывает проект с его сессиями.
  // Закрывается, когда указатель ушёл и со значка, и со всплывашки.
  pop(key, n, again = false) {
    // В модах Herdr нет setTimeout: отложенное закрытие отменяется поколением (popGen), а не clearTimeout.
    this.popGen = (this.popGen ?? 0) + 1;
    if (shared("ygg.popKey") === key && this.popId && !again) return;
    if (this.popId) closeOverlay(shared("ygg.popId") ?? this.popId);
    // Какой список сейчас текущий — общий для копий мода: прежний, ещё не успевший переоткрыться своей высоты,
    // видит, что он уже не текущий, и закрывается сам (иначе два списка висели друг на друге).
    this.popKey = key;
    setShared("ygg.popKey", key);
    const at = { x: (find(layout(), "sidebar")?.size?.px ?? RAIL) + 4, y: Math.max(8, (this.at?.y ?? 80) - 22) };
    const h = Math.min(POP_MAX, 52 + Math.max(1, n) * ROW);
    this.popId = openOverlay({ mod: "ygg-sidebar", kind: "popup", width: 320, height: h, at, props: { popup: key, at, h } });
    setShared("ygg.popId", this.popId);
  }

  unpop(cx) {
    const gen = this.popGen = (this.popGen ?? 0) + 1;
    cx.spawn(async (cx) => {
      await cx.sleep(350);
      if (gen !== this.popGen || shared("ygg.popHover") || !this.popId) return;
      // Всплывашка могла переоткрыться своей высоты (render, ветка popup): закрываем ту, что открыта сейчас.
      closeOverlay(shared("ygg.popId") ?? this.popId); this.popId = null; this.popKey = null; setShared("ygg.popKey", null);
    });
  }

  // Свёрнутая панель: кнопка «развернуть», затем значки проектов по группам с точкой статуса.
  // Клик по проекту — его самая важная сессия (ждёт, работает, готово, иначе первая).
  rail(sections, tabTerms, ps, kids, t) {
    // Встроенный workspace-chrome сворачивает в 76 под светофор macOS; рельсу хватает 52 (ячейка 36 + поля),
    // светофор ygg-tabs обходит отступом слева.
    if ((find(layout(), "sidebar")?.size?.px ?? RAIL) > RAIL) run("layout.resize", { id: "sidebar", px: RAIL });
    const cell = (id) => div().id(id).size(36).flex_none().flex().items_center().justify_center().rounded(8).relative().cursor_pointer().hover((st) => st.bg(t.hover));
    const icons = sections.flatMap(({ g, list }, gi) => [
      ...(gi ? [div().w(24).h(1).my(6).flex_none().bg(LINE)] : []),
      ...list.map(({ s, ss, title, conf }) => {
        const items = ss.flatMap((u) => u.items);
        const st = top(items.map((i) => i.info.status).filter(Boolean));
        const active = ss.some((x) => x.active);
        // Серые значки, свой цвет только у проекта открытой сессии. Клик, как и наведение, — всплывашка с сессиями:
        // сессию выбирают там (пользователь, 21.11.2026: «а не просто хуй пойми какую сессию чтобы открывало»).
        return cell(`rail-${s.name}`).when(active, (el) => el.bg(t.selected))
          .on_mouse_move((e) => { this.at = e.position; })
          .on_hover((h, cx) => (h ? this.pop(s.name, items.length) : this.unpop(cx)))
          .on_click(() => this.pop(s.name, items.length, true))
          .child(svg(`${ICONS}/${conf.icon ?? "folder"}.svg`).size(17).text_color(active ? conf.color ?? t.foreground : t.muted))
          .when(st === "working" || st === "blocked" || st === "done" || st === "error", (el) => el.child(div().absolute().top(5).right(5).size(7).rounded(4).bg(C[st])));
      }),
    ]);
    return v_flex().size_full().min_h(0).bg(t.chrome).items_center()
      .child(cell("rail-unfold").mt(6).tooltip("Развернуть панель").on_click(unfold)
        .child(svg(`${ICONS}/sidebar.svg`).size(15).text_color(t.muted)))
      .child(cell("rail-new-project").tooltip("Новый проект").on_click(newProject)
        .child(svg(`${ICONS}/folder-input.svg`).size(16).text_color(t.muted)))
      .child(thin("ygg-rail", v_flex().id("ygg-rail").w_full().items_center().gap(2).py(6).children(icons), true));
  }

  // Замер: отрисовка дольше 50 мс — строкой в data/ygg-sidebar/slow.log (сколько всего, сколько пересчёт, сколько
  // вкладок), чтобы искать тормоза по цифрам, а не наугад. Файл пишется не чаще раза в 10 с, хранит 300 строк.
  render() {
    const t0 = Date.now();
    const el = this.renderInner();
    const dt = Date.now() - t0;
    if (dt > 50 && !this.popup && !this.menu && !this.smenu) {
      (this.slowLog ??= []).push(`${new Date().toISOString()} всего ${dt} мс · пересчёт ${this.tReuse ? "готовый" : `${this.tCompute} мс`} · вкладок ${spaces().reduce((n, x) => n + (x.tabs?.length ?? 0), 0)}`);
      if (this.slowLog.length > 300) this.slowLog.splice(0, this.slowLog.length - 300);
      this.slowDirty = true;
    }
    return el;
  }

  renderInner() {
    if (this.projectDialog) return this.projectDialog.render();
    // Где какая сессия по прошлой отрисовке: дочерняя из другого проекта встаёт под родителя (как в Claude, где дерево
    // по сессиям, а не по папкам). Отстаёт на кадр: если раскладка поменялась, перерисуемся ещё раз.
    this.home = this.nextHome ?? new Map(); this.itemOf = this.nextItem ?? new Map();
    this.nextHome = new Map(); this.nextItem = new Map();
    this.chatIds = new Map(Object.entries(shared("ygg.chatIds") ?? {}));
    const t = theme();
    // Закрепление из меню сессии (меню — отдельная копия мода): команда через shared.
    const cmd = shared("ygg.pinCmd");
    if (cmd && cmd.n !== this.lastPinCmd && !this.smenu && !this.popup && !this.menu) { this.lastPinCmd = cmd.n; if (cmd.n > (this.bornAt ??= Date.now())) { this.pins.has(cmd.key) ? this.pins.delete(cmd.key) : this.pins.add(cmd.key); save("ygg.pins", [...this.pins]); } }
    const ccmd = shared("ygg.colorCmd");
    if (ccmd && ccmd.n !== this.lastColorCmd && !this.smenu && !this.popup && !this.menu) {
      this.lastColorCmd = ccmd.n;
      if (ccmd.n > (this.bornAt ??= Date.now())) { if (ccmd.color) this.colors[ccmd.tab] = ccmd.color; else delete this.colors[ccmd.tab]; save("ygg.colors", this.colors); }
    }
    this.openSignal();
    // ygg: наведение на строку перерисовывает панель, а пересчёт всех сессий и проектов (копия ygg.ext, session()
    // каждой вкладки) дорогой — панель тормозила под курсором (пользователь, 07.12.2026). Перерисовка только от
    // наведения берёт посчитанное за последние 1,5 с: от наведения меняются лишь кнопки строки.
    // и любая перерисовка чаще раза в 400 мс (статусы при 9 работающих агентах меняются непрерывно, а Herdr прерывал
    // слишком долгую отрисовку: «This view could not be re-rendered», 07.12.2026) — тоже по посчитанному
    const t0 = Date.now();
    const fresh = this.memo && !this.menu && !this.smenu && !this.popup;
    const reuse = fresh && ((this.hoverOnly && t0 - this.memo.at < 1500) || t0 - this.memo.at < 400);
    // досчитать, когда пройдёт окно (таймер в init): иначе последнее изменение статуса так и не дорисуется
    // и при наведении тоже: вкладка, закрывшаяся под курсором, висела в списке до следующего события («⌘ 1» в Ariadne
    // через 4 с после закрытия; пользователь, 08.12.2026)
    if (reuse) this.memoDirty = true;
    this.hoverOnly = false;
    let ps, all, tabTerms, kids, projects, groups, live, sp, rows, sections, pinnedSorted;
    if (reuse) ({ ps, all, tabTerms, kids, projects, groups, live, sp, rows, sections, pinnedSorted } = this.memo);
    else {
      ps = panes();
      all = terminals();
      // Терминалы вкладки — по метке herdr.tab: панели есть не у всех вкладок (не открытых с запуска).
      tabTerms = new Map();
      kids = new Map(); // субагенты: терминалы с parent
      for (const x of all) {
        const tb = x.labels?.["herdr.tab"];
        if (tb) {
          const m = String(x.address).includes("/") ? `${String(x.address).split("/")[0]}/` : "";
          const id = tb.includes("/") ? tb : m + tb;
          tabTerms.set(id, [...(tabTerms.get(id) ?? []), x]);
        }
        if (x.parent && x.state === "live") kids.set(x.parent, [...(kids.get(x.parent) ?? []), x]);
      }
      // Только что убранные в архив из меню: прячем сразу, не дожидаясь, пока архив перечитается (раз в 3 с).
      this.hiddenIds = new Set(shared("ygg.hidden") ?? []);
      this.ext = shared("ygg.ext"); // один разбор за отрисовку: shared() отдаёт копию, а сортировка звала его на каждое сравнение
      this.claudeRoutes = { ...this.ext?.mac?.routes, ...shared(ACCOUNT_ROUTES_KEY) };
      this.chatAccounts = shared("ygg.chatAccount") ?? {};
      this.retired = new Set(Object.values(this.claudeRoutes).flatMap((r) => r?.retired ?? []));
      this.openChats = new Set([...all.map((x) => x.labels?.["herdr-chat.chat"]), ...ps.map((p) => p.props?.chat)].filter(Boolean));
      this.sweepBlank(spaces(), all);
      for (const p of ps) if (p.terminal && !tabTerms.has(p.tab)) { const x = all.find((y) => y.address === p.terminal); if (x) tabTerms.set(p.tab, [x]); }
      projects = this.cfg.projects ?? {};
      groups = [...(this.cfg.groups ?? [])];
      live = spaces();
      // Проекты из сессий: вкладка — в проекте папки своей сессии, внешние сессии — по своему репозиторию.
      const infoOf = new Map();
      sp = this.catalog = sessionProjects({ live, known: this.known, ext: this.ext, cwdOf: (tab) => {
        const info = this.session(tab, tabTerms, ps, kids);
        infoOf.set(tab.id, info);
        return info.cwd;
      } });
      for (const u of sp) for (const i of u.items) i.info = infoOf.get(i.tab.id);
      // ошибка увидена: вкладка открыта сейчас; ошибка прошла — отметку снять, следующая снова загорится
      if (!this.menu && !this.smenu && !this.popup) {
        this.errAck ??= new Set();
        for (const u of sp) for (const { s: sp1, tab } of u.items) {
          const term = (tabTerms.get(tab.id) ?? []).map((x) => x.status).find(Boolean);
          const err = (tab.status ?? term) === "error";
          if (!err) this.errAck.delete(tab.id);
          else if (tab.active && sp1.active && !this.errAck.has(tab.id)) { this.errAck.add(tab.id); this.memoDirty = true; }
        }
      }
      if (!this.menu && !this.smenu && !this.popup) this.sweep(sp);
      // Проекты без открытых пространств — для окна новой сессии (ygg-new), только когда их состав поменялся.
      if (!this.menu && !this.smenu && !this.popup) {
        const pub = sp.filter((u) => u.absent).map(({ name, folder, machine, codexTitle }) => ({ id: null, name, folder, machine, codexTitle: codexTitle ?? null, absent: true }));
        const sig = JSON.stringify(pub);
        if (sig !== this.pubSig) { this.pubSig = sig; setShared("ygg.projectCatalog", pub); }
      }
      // Пространства с одним видимым именем — один проект. Ключ хранения — имя главного (локального)
      // пространства, чтобы порядок, свёрнутость и закрепление не терялись.
      const byTitle = new Map();
      for (const s of sp) { const title = projects[s.name]?.alias ?? s.codexTitle ?? s.name; byTitle.set(title, [...(byTitle.get(title) ?? []), s]); }
      rows = byOrder([...byTitle].map(([title, ss]) => {
        const main = ss.find((x) => !x.machine) ?? ss[0];
        const conf = { ...ss.reduce((c, x) => ({ ...projects[x.name], ...c }), {}), ...projects[main.name] };
        return { s: main, ss, title, conf, group: conf.group ?? this.groupOf[main.name] ?? "Без группы" };
      }), this.order, (r) => r.s.name);
      for (const r of rows) if (!groups.includes(r.group)) groups.push(r.group);
      // Закреплённые проекты — первыми в своей группе.
      this.groupsShown = groups;
      sections = groups.map((g) => ({ g, list: rows.filter((r) => r.group === g)
        .sort((a, b) => Number(this.pins.has(`p:${b.s.name}`)) - Number(this.pins.has(`p:${a.s.name}`))) })).filter((x) => x.list.length);
      const pinned = [];
      for (const u of sp) for (const i of u.items) if (this.pins.has(`s:${i.tab.id}`)) pinned.push(i);
      pinnedSorted = byOrder(pinned, this.sorder.__pins ?? [], (i) => i.tab.id);
    this.memo = { at: Date.now(), ps, all, tabTerms, kids, projects, groups, live, sp, rows, sections, pinnedSorted };
    }
    this.tCompute = Date.now() - t0; this.tStart = t0; this.tReuse = reuse;
    if (this.menu) return this.menuView(rows, t);
    if (this.smenu) return this.sessionMenu(rows, tabTerms, ps, kids, t);
    if (this.popup) {
      const r = rows.find((x) => x.s.name === this.popup);
      // Всплывашка по размеру содержимого: список внутри thin() стоит абсолютно и своей высоты не даёт, поэтому
      // высота — измеренная высота списка (первый кадр 200), не больше 548; длиннее — прокрутка.
      // Окно открывается с высотой по открытым вкладкам, а в списке ещё спящие и внешние сессии. Когда список
      // измерен, всплывашка один раз переоткрывается своей полной высоты (менять размер открытого окна Herdr не даёт).
      const pp = props(), content = SCROLL.get("ygg-pop-list")?.content || 0;
      if (shared("ygg.popKey") !== this.popup) { closeOverlay(pp.overlay); return div(); }
      const need = Math.min(POP_MAX, content + 14);
      if (content > 0 && !this.popResized && Math.abs(need - (pp.h ?? 0)) > 4) {
        this.popResized = true;
        const id = openOverlay({ mod: "ygg-sidebar", kind: "popup", width: 320, height: need, at: pp.at, props: { popup: this.popup, at: pp.at, h: need } });
        setShared("ygg.popId", id);
        closeOverlay(pp.overlay);
      }
      const ph = Math.max(40, (pp.h ?? 200) - 14);
      return v_flex().id("ygg-pop").w_full().bg(t.popover ?? t.chrome).p(6).text_size(13)
        .on_hover((h, cx) => {
          setShared("ygg.popHover", h);
          if (!h) cx.spawn(async (cx) => {
            await cx.sleep(350);
            if (shared("ygg.popHover")) return;
            if (shared("ygg.popKey") === this.popup) setShared("ygg.popKey", null);
            closeOverlay(props().overlay);
          });
        })
        .child(r ? thin("ygg-pop-list", v_flex().id("ygg-pop-list").w_full().child(this.project(r.s.name, r.title, r.ss, r.conf, r.group, tabTerms, ps, kids, t)), ph) : div());
    }
    if (narrow()) return this.rail(sections, tabTerms, ps, kids, t);
    // Заголовок группы: клик сворачивает всю группу (вся работа или все личные проекты разом), правый клик — настройки панели.
    // Свёрнутая группа показывает справа самое важное из своих сессий: ждущую или работающую видно и так.
    // «Новый проект» — иконкой справа в первом заголовке, а не отдельной строкой над списком (пользователь, 07.12.2026).
    const addProject = div().id("new-project").size(20).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Новый проект. Клик — добавить папку")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); newProject(); })
      .child(svg(`${ICONS}/folder-plus.svg`).size(14));
    let first = true;
    const header = (g, list = []) => {
      const add = first; first = false;
      const shut = this.groupsFolded().has(g);
      const lit = shut ? [...new Set(list.flatMap((r) => r.ss.flatMap((u) => u.items.map((i) => i.info.status)))
        .filter((x) => x === "working" || x === "blocked"))] : [];
      const fold = (_e, cx) => { shut ? this.groupsFolded().delete(g) : this.groupsFolded().add(g); save("ygg.gfolded", [...this.gfolded]); cx.notify(); };
      const base = h_flex().id(`hdr-${g}`).relative().h(26).px(8).pt(10).gap(4).flex_none().items_center().text_size(11).text_color(t.dim).cursor_pointer()
        .hover((st) => st.text_color(t.muted));
      // настоящая группа перетаскивается (клик — свернуть), «Закреплённое» — нет
      return (g === "Закреплённое" ? base.on_click(fold) : this.draggable(base, "g", g, "__groups", fold))
        .on_mouse_down("right", () => openOverlay({ mod: "ygg-settings", kind: "dialog", width: 640, height: 560 }))
        .child(g.toUpperCase())
        .child(svg(`${ICONS}/chevron-${shut ? "right" : "down"}.svg`).size(11).flex_none())
        .child(div().flex_1())
        .child(this.slot(lit.length ? this.mark({ status: top(lit) }, false, t) : null))
        .when(add, (el) => el.child(addProject));
    };
    const starredExt = this.popup ? [] : this.external(sp, [], true);
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      // Ни одного заголовка (проектов ещё нет) — кнопке негде встать, она отдельной строкой.
      .when(!pinnedSorted.length && !starredExt.length && !sections.length, (el) => el.child(h_flex().px(8).pt(6).justify_end().flex_none().child(addProject)))
      .child(thin("ygg-list", v_flex().id("ygg-list").w_full().px(8).pb(14)
        .on_mouse_up("left", (_e, cx) => { if (this.drag) { this.drag = null; this.over = null; cx.notify(); } })
        .when(pinnedSorted.length + starredExt.length > 0, (el) => el.child(header("Закреплённое"))
          .children(pinnedSorted.map(({ s, tab, info }) => this.sessionNode(s, tab, info, false, t, true)))
          .children(starredExt.map(({ s, ext }) => this.extNode(s, ext, true, t))))
        .children(sections.flatMap(({ g, list }) => [
          header(g, list),
          // Свёрнутая группа оставляет проект с открытой сейчас сессией, а в нём — только её.
          ...(this.groupsFolded().has(g) ? list.filter((r) => r.ss.some((u) => u.items.some(current))) : list)
            .map(({ s, ss, title, conf, group }) => this.project(s.name, title, ss, conf, group, tabTerms, ps, kids, t, this.groupsFolded().has(g))),
        ])), true));
  }
}
