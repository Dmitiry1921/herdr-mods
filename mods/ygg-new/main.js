// ygg-new: окно новой сессии, как «Над чем поработаем?» в Codex.
// Проект и где запускать (этот Mac или сервер проекта), новый worktree или папка проекта,
// агент (Claude или Codex), модель, режим. Enter или стрелка — старт.
// Локально — чат herdr-chat (первый ход отправляет start.mjs), на сервере — терминал агента.
// props: { spaces: [id…], title, icon, color }

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Popover, TextareaState, Textarea } from "gpui-base";
import { spaces, terminals, machines, run, exec, theme, appHome, props, openOverlay, closeOverlay, shared, readTextFile } from "herdr";
import { PRIMARY, accountFor, parseProfiles, profilesFile } from "./claude-profiles.mjs";
import { randomBytes } from "crypto";
import * as fs from "fs/promises";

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

const ICONS = "mods/ygg-new/icons";
const SIDEBAR = "mods/ygg-sidebar/icons";
const GREEN = "#2abb7f", RED = "#f87168", GREY = "#9fadbc", BLUE = "#579dff";
const ORANGE = "#fea362";
// Модели Claude — как их отдаёт Claude Code (claude-models.mjs, кэш data/ygg-new/claude-models.json); этот список —
// только пока кэша нет (пользователь, 27.12.2026: «новые модели не появились динамически»).
const CLAUDE_DEFAULT = { id: "", name: "По умолчанию", tip: "Как в настройках Claude" };
const CLAUDE_MODELS = [CLAUDE_DEFAULT, { id: "opus", name: "Opus" }, { id: "fable", name: "Fable" }, { id: "sonnet", name: "Sonnet" }, { id: "haiku", name: "Haiku" }];
// Уровень рассуждений (effort): у Claude один список (claude --effort), у Codex — свой у каждой модели (models_cache.json).
// Пустой id — как в настройках агента. У DeepSeek выбора здесь нет.
const EFFORT_NAMES = { low: "Низкий", medium: "Средний", high: "Высокий", xhigh: "Очень высокий", max: "Максимум", ultra: "Ultra" };
const EFFORT_TIPS = { low: "Быстрые ответы, мало рассуждений", medium: "Баланс скорости и глубины", high: "Глубже для сложных задач",
  xhigh: "Ещё глубже", max: "Максимальная глубина", ultra: "Максимальная глубина и сам раздаёт задачи субагентам" };
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
// Пояснения моделей Codex приходят по-английски (~/.codex/models_cache.json): известные переводим, новые остаются как есть.
const RU = {
  "For complex work and everyday tasks": "Для сложной работы и повседневных задач",
  "For your toughest challenges": "Для самых трудных задач",
  "Most efficient for simpler tasks": "Экономнее всего на простых задачах",
  "Fastest for quick answers": "Самая быстрая, для коротких ответов",
  "Fast, go-to model for coding and everyday work.": "Быстрая основная модель для кода и повседневной работы",
  "Our most capable model for complex coding and professional work.": "Самая сильная модель для сложного кода и профессиональной работы",
  "Efficient model that excels at visual understanding and computer use.": "Экономная модель, сильна в работе с картинками и управлении компьютером",
  "Previous generation model for coding and everyday work.": "Прошлое поколение: код и повседневная работа",
  "Previous generation model for complex coding and professional work.": "Прошлое поколение: сложный код и профессиональная работа",
  "Legacy model for coding and everyday work.": "Устаревшая модель для кода и повседневной работы",
  "Fast and affordable model for easier tasks.": "Быстрая и дешёвая модель для простых задач",
  "Legacy balanced model for agentic coding.": "Устаревшая сбалансированная модель для работы агентом",
  "Legacy fast model for simpler tasks.": "Устаревшая быстрая модель для простых задач",
};
const AGENTS = [
  { id: "claude", name: "Claude", tip: "Claude Code от Anthropic" },
  { id: "codex", name: "Codex", tip: "Codex от OpenAI" },
  { id: "deepseek", name: "DeepSeek", tip: "DeepSeek Harness (dsh), только на этом Mac" },
];
// Модели DeepSeek Harness: id как в списке моделей чата (группа провайдера в профиле dsh acp).
const DEEPSEEK_MODELS = [
  { id: "", name: "По умолчанию", tip: "Последняя выбранная в чате DeepSeek" },
  { id: "deepseek/deepseek-v4-flash", name: "V4 Flash", tip: "Быстрая и дешёвая" },
  { id: "deepseek/deepseek-v4-pro", name: "V4 Pro", tip: "Сильнее и дороже" },
];
// Общие режимы: один список для всех агентов, у каждого агента свой id режима herdr-chat (нет id — режима у агента нет).
// Claude на сервере идёт терминалом: id режима уходит в --permission-mode.
const MODES = [
  { key: "ask", icon: "hand", name: "Спрашивать", tip: "Спрашивает разрешение перед правками и командами", claude: "default", codex: "untrusted" },
  { key: "edits", icon: "file-pen", name: "Принимать правки", tip: "Правит файлы сам, перед командами спрашивает", claude: "acceptEdits" },
  { key: "auto", icon: "shield-check", name: "Авто", tip: "Решает сам по каждому действию, спрашивает только про рискованное", claude: "auto", codex: "auto" },
  { key: "review", icon: "user-check", name: "Авто с ревьюером", tip: "Как Авто, но на запросы разрешений отвечает агент-ревьюер", codex: "auto-review" },
  { key: "read", icon: "eye", name: "Только чтение", tip: "Читает файлы, перед правками и командами спрашивает", codex: "read-only" },
  { key: "plan", icon: "list-checks", name: "План", tip: "Только читает и предлагает план, без правок", claude: "plan", codex: "plan" },
  { key: "full", icon: "shield-alert", name: "Полный доступ", tip: "Без песочницы и без вопросов: любые файлы и интернет", codex: "full", color: ORANGE },
];
const OLD_MODES = ["ask", "auto", "plan"]; // last.json до списков хранил номер режима
const RUN = 'n=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1); exec "${n:-node}" "$0" "$@"';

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
const PASTE_JXA = `ObjC.import("AppKit");
function run(argv) {
  const pb = $.NSPasteboard.generalPasteboard;
  let data = pb.dataForType("public.png");
  if (data.isNil()) {
    const tiff = pb.dataForType("public.tiff");
    if (tiff.isNil()) {
      const url = pb.stringForType("public.file-url");
      if (!url.isNil()) { const p = $.NSURL.URLWithString(url).path.js; if (/\\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp)$/i.test(p)) return "file:" + p; }
      return "none";
    }
    data = $.NSBitmapImageRep.imageRepWithData(tiff).representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  }
  return data.writeToFileAtomically(argv[0], true) ? "ok" : "fail";
}`;
const PREF = () => `${appHome()}/data/ygg-new/last.json`;

export default class YggNew extends View {
  init(_p, cx) {
    const p = props() ?? {};
    this.ids = p.spaces ?? [spaces().find((s) => s.active)?.id].filter(Boolean);
    // Проект без открытого пространства приходит описанием ({name, folder, machine}), пространство заводится только при
    // запуске: раньше панель заводила его до окна, и закрытое окно оставляло пустую вкладку «1» (пользователь, 08.12.2026).
    if (p.projects?.length) this.sel = p.projects.map((x) => (x.absent ? { id: null, name: x.name, folder: x.folder, machine: x.machine ?? null, absent: true }
      : spaces().find((s) => s.id === x.id))).filter(Boolean);
    this.agent = "claude";
    this.claudeProfile = "";
    this.claudeProfiles = [PRIMARY];
    this.model = 0;
    this.effort = ""; // уровень рассуждений, "" — как в настройках агента
    this.mode = "auto";
    this.cur = { title: p.title, icon: p.icon, color: p.color }; // подпись проекта; выбор в списке её меняет
    this.cfg = {}; this.known = {};
    this.open = null; // открытый список: project, mode, agent, model
    this.worktree = false;
    this.git = {}; // машина|папка → git-репозиторий ли: worktree заводится только в репозитории
    this.codexModels = [{ id: "", name: "По умолчанию" }];
    this.claudeModels = CLAUDE_MODELS;
    // Многострочное поле, как в чате: длинная задача (особенно надиктованная) уезжала в одну строку за край окна
    // (пользователь, 08.12.2026). До 4 строк видно, дальше прокрутка; Enter — запустить, Shift+Enter — новая строка
    // (привязка «YggNewPrompt > Input», как у поля чата composer.js).
    this.input = TextareaState.new({ placeholder: "Опиши задачу для агента" });
    // Поле растёт по тексту с 3 строк до 12 (окно рассчитано под 12: у overlay нет resize), дальше прокрутка;
    // диктовка ведёт курсор в конец — последние слова видны (пользователь, 09.12.2026: не растягивать заранее).
    this.input.set_auto_grow(3, 12);
    try { cx.bind_keys?.([{ keystroke: "enter", action: "yggnew_go", context: "YggNewPrompt > Input" }]); } catch {}
    this.input.on("change", (_e, cx) => cx.notify());
    // Картинка из буфера (⌘V без текста) или перетащенный файл: уходят в первом сообщении вместе с текстом.
    this.input.on("paste_other", (_e, cx) => this.pasteImage(cx));
    this.images = []; // абсолютные пути копий в data/ygg-new/images
    this.projectSearch = InputState.new({ placeholder: "Найти проект" });
    this.projectSearch.on("change", (_e, cx) => cx.notify());
    this.input.focus();
    cx.spawn(async (cx) => {
      try { this.claudeProfiles = parseProfiles(await readTextFile(profilesFile(appHome()))); } catch {}
      try { this.setClaudeModels(JSON.parse(await fs.readFile(`${appHome()}/data/ygg-new/claude-models.json`, "utf8"))); } catch {}
      try {
        const cache = JSON.parse(await fs.readFile(`${appHome().replace(/\/\.config\/herdr-app\/?$/, "")}/.codex/models_cache.json`, "utf8"));
        const list = (cache.models ?? cache).filter((m) => m.visibility !== "hide");
        const lv = (m) => (m.supported_reasoning_levels ?? []).map((x) => x.effort).filter(Boolean);
        this.codexModels = [{ id: "", name: "По умолчанию", tip: "Как в настройках Codex", efforts: [...new Set(list.flatMap(lv))] },
          ...list.map((m) => ({ id: m.slug, name: m.display_name ?? m.slug, tip: RU[m.description] ?? m.description ?? "", efforts: lv(m) }))];
      } catch {}
      // Проекты как в боковой панели: настройки (алиас, иконка, цвет) и проекты без открытых пространств.
      try { this.cfg = JSON.parse(await fs.readFile(`${appHome()}/data/ygg-sidebar/projects.json`, "utf8")); } catch {}
      try { this.known = JSON.parse(await fs.readFile(`${appHome()}/data/ygg-sidebar/known.json`, "utf8")); } catch {}
      try {
        const last = JSON.parse(await fs.readFile(PREF(), "utf8"));
        Object.assign(this, { agent: last.agent ?? this.agent, mode: (typeof last.mode === "number" ? OLD_MODES[last.mode] : last.mode) ?? this.mode, worktree: last.worktree ?? false });
        const models = this.models();
        this.model = Math.max(0, models.findIndex((m) => m.id === last.models?.[this.agent]));
        this.lastModels = last.models ?? {};
        this.lastEfforts = last.efforts ?? {};
        this.effort = this.efforts().includes(this.lastEfforts[this.agent]) ? this.lastEfforts[this.agent] : "";
      } catch { this.lastModels = {}; this.lastEfforts = {}; }
      this.applyAccount();
      this.loaded = true; // known.json прочитан: можно искать папку проекта
      cx.notify();
      // Свежий список у Claude Code (~0,3 с, без вызова модели): новые модели видны сразу при открытии окна.
      try {
        const r = await exec("sh", ["-c", RUN, `${appHome()}/mods/ygg-new/claude-models.mjs`, appHome()], { timeout: 25000 });
        if (r?.code === 0) { this.setClaudeModels(JSON.parse(r.stdout)); cx.notify(); }
      } catch {}
    });
  }

  // Аккаунт Claude по проекту: свой у проекта → у группы → по умолчанию (настройки). Выбранный здесь руками не трогаем.
  applyAccount() {
    if (this.profileTouched) return;
    this.claudeProfile = accountFor(this.cfg, this.claudeProfiles, this.spaces().map((s) => s.name)).id;
  }

  efforts() {
    if (this.agent === "claude") { const e = this.models()[this.model]?.efforts; return e?.length ? e : CLAUDE_EFFORTS; }
    return this.agent === "codex" ? this.models()[this.model]?.efforts ?? [] : [];
  }
  models() { return this.agent === "claude" ? this.claudeModels : this.agent === "deepseek" ? DEEPSEEK_MODELS : this.codexModels; }
  // Новый список: выбранная модель остаётся выбранной (this.model — индекс, при смене списка сдвинулся бы).
  setClaudeModels(list) {
    if (!Array.isArray(list) || !list.length) return;
    const id = this.agent === "claude" ? this.models()[this.model]?.id : null;
    this.claudeModels = [CLAUDE_DEFAULT, ...list.map((m) => ({ id: m.id, name: m.name, tip: RU[m.tip] ?? m.tip ?? "", efforts: m.efforts }))];
    if (id != null) this.model = Math.max(0, this.claudeModels.findIndex((m) => m.id === id));
  }
  spaces() { return this.sel ?? this.ids.map((id) => spaces().find((s) => s.id === id)).filter(Boolean); }
  machine() { return this.targetMachine === undefined ? this.spaces()[0]?.machine ?? null : this.targetMachine; }
  // Пространство проекта на выбранной машине, с папкой проекта (projectDir), а не той, с которой его когда-то открыли.
  selectedSpace() {
    const sp = this.spaces().find((s) => (s.machine ?? null) === this.machine());
    const dir = sp && this.dirs?.[`${sp.machine ?? ""}|${sp.folder}`];
    return dir && dir !== sp.folder ? { ...sp, folder: dir } : sp;
  }
  // Папка проекта: пространство могли открыть из worktree задачи, и все новые сессии вставали туда, а после удаления
  // worktree не открывались вовсе (avia → avia-worktrees/AVIA-14123, пользователь, 17.12.2026). Первая существующая:
  // основной чекаут (X-worktrees/… → X), папка проекта из боковой панели (known.json), папка самого пространства.
  // null — ни одной нет; проверить не удалось (сервер не отвечает) — папка пространства, как есть.
  async projectDir(sp) {
    const known = this.known[sp.name];
    const list = [sp.folder.replace(/-worktrees\/.*$/, ""), (known?.machine ?? null) === (sp.machine ?? null) ? known?.folder : null, sp.folder].filter(Boolean);
    const r = await exec("sh", ["-c", 'for d; do [ -d "$d" ] && { printf %s "$d"; exit 0; }; done; exit 3', "sh", ...new Set(list)], { on: sp.machine ?? null, timeout: 15000 }).catch(() => null);
    return r?.code === 0 ? r.stdout.trim() : r?.code === 3 ? null : sp.folder;
  }
  checkDir(cx) {
    const sp = this.spaces().find((s) => (s.machine ?? null) === this.machine());
    const key = `${sp?.machine ?? ""}|${sp?.folder}`;
    if (!sp?.folder || !this.loaded || key in (this.dirs ??= {})) return;
    this.dirs[key] = null;
    cx.spawn(async (cx) => { this.dirs[key] = await this.projectDir(sp); cx.notify(); });
  }
  // false — точно не репозиторий; пока проверка идёт или упала — считаем, что можно.
  isGit(sp) { return this.git[`${sp?.machine ?? ""}|${sp?.folder}`] !== false; }
  checkGit(sp, cx) {
    const key = `${sp?.machine ?? ""}|${sp?.folder}`;
    if (!sp?.folder || key in this.git) return;
    this.git[key] = null;
    cx.spawn(async (cx) => {
      const r = await exec("git", ["-C", sp.folder, "rev-parse", "--is-inside-work-tree"], { on: sp.machine ?? null, timeout: 15000 }).catch(() => null);
      this.git[key] = r ? r.code === 0 : null;
      cx.notify();
    });
  }

  selectProject(project, preferred = null) {
    this.sel = preferred
      ? [preferred, ...project.ss.filter((s) => s.name !== preferred.name || (s.machine ?? null) !== this.machine())]
      : project.ss;
    this.cur = { title: project.title, icon: project.icon, color: project.color };
    this.error = null;
    this.applyAccount();
  }

  newProject(machine) {
    this.projectRequest = randomBytes(12).toString("hex");
    openOverlay({ mod: "ygg-sidebar", kind: "dialog", width: 530, height: 520,
      props: { newProject: true, machine, projectReply: this.projectRequest } });
  }

  acceptNewProject() {
    if (!this.projectRequest) return;
    const result = shared("ygg.newProjectResult");
    if (result?.request !== this.projectRequest) return;
    this.projectRequest = null;
    const p = result.project;
    if (p.absent) this.known[p.name] = { folder: p.folder, machine: p.machine };
    this.targetMachine = p.machine ?? null;
    const match = this.projects().find((group) => group.ss.some((s) => s.name === p.name
      && (s.machine ?? null) === this.targetMachine && s.folder === p.folder));
    this.selectProject(match ?? { title: p.codexTitle ?? p.name, ss: [p] }, p);
    this.worktree = false;
  }

  // Проекты для списка: пространства с одним видимым именем (алиас) — один проект, как в ygg-sidebar.
  projects() {
    const conf = this.cfg.projects ?? {};
    const live = spaces();
    const existing = [...live, ...Object.entries(this.known).filter(([name]) => !live.some((x) => x.name === name))
      .map(([name, k]) => ({ id: null, name, folder: k.folder, machine: k.machine ?? null, absent: true }))];
    const all = [...existing, ...(shared("ygg.projectCatalog") ?? []).filter((p) =>
      !existing.some((s) => (s.machine ?? null) === (p.machine ?? null) && s.folder?.replace(/\/$/, "") === p.folder?.replace(/\/$/, "")))];
    const by = new Map();
    for (const s of all) { const title = conf[s.name]?.alias ?? s.codexTitle ?? s.name; by.set(title, [...(by.get(title) ?? []), s]); }
    return [...by].map(([title, ss]) => {
      ss.sort((a, b) => Number(Boolean(a.machine)) - Number(Boolean(b.machine))); // этот Mac первым
      const c = { ...ss.reduce((acc, x) => ({ ...conf[x.name], ...acc }), {}), ...conf[ss[0].name] };
      return { title, ss, icon: c.icon, color: c.color };
    }).sort((a, b) => a.title.localeCompare(b.title));
  }

  modes() { return MODES.filter((m) => m[this.agent]); }
  modeOf() { return this.modes().find((m) => m.key === this.mode) ?? MODES.find((m) => m.key === "auto"); } // режимов нет (DeepSeek) — чипа нет
  setAgent(id) {
    this.agent = id;
    this.model = Math.max(0, this.models().findIndex((m) => m.id === this.lastModels?.[id]));
    this.effort = this.efforts().includes(this.lastEfforts?.[id]) ? this.lastEfforts[id] : "";
    if (!MODES.find((m) => m.key === this.mode)?.[id]) this.mode = "auto";
  }

  // Чип в нижней строке: значок, подпись, клик — следующее значение.
  chip(id, icon, text, tip, onClick, t, on = false) {
    return h_flex().id(id).h(30).px(10).gap(6).items_center().rounded(8).cursor_pointer()
      .text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .when(Boolean(icon), (el) => el.child(icon)).child(text);
  }

  // Чип со списком: клик открывает список, строка — значок, название, пояснение, галка у текущего.
  picker(id, icon, text, title, items, current, pick, t, { on = false, color = null, anchor = "bottom_left", width = 460, search = null, footer = null } = {}) {
    const trigger = h_flex().id(id).h(30).px(10).gap(6).items_center().rounded(8).cursor_pointer()
      .text_color(color ?? (on ? t.foreground : t.muted)).hover((s) => s.bg(t.hover).text_color(color ?? t.foreground))
      .when(this.open === id, (el) => el.bg(t.hover))
      .when(Boolean(icon), (el) => el.child(icon)).child(text)
      .child(svg(`${ICONS}/chevron-down.svg`).size(12).text_color(t.dim));
    const rows = items.map((it, i) => h_flex().id(`${id}-${i}`).px(10).py(7).gap(10).items_start().rounded(8).cursor_pointer()
      .when(it.key === current, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { pick(it); this.open = null; cx.notify(); })
      .when(Boolean(it.icon), (el) => el.child(div().pt(1).child(it.icon)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(13).text_color(it.color ?? t.foreground).child(it.name))
        .when(Boolean(it.tip), (el) => el.child(div().text_size(10.5).line_height("14px").text_color(it.color ?? t.dim).opacity(it.color ? 0.85 : 1).child(it.tip))))
      .when(it.key === current, (el) => el.child(svg(`${ICONS}/check.svg`).size(14).mt(2).text_color(it.color ?? BLUE))));
    return Popover.new(id).anchor(anchor).open(this.open === id)
      .on_open_change((open, cx) => {
        this.open = open ? id : this.open === id ? null : this.open;
        if (open && search) search.set_value("");
        cx.notify();
      })
      .trigger(trigger)
      .content(v_flex().w(width).p(6).gap(3).rounded(12).border_1().border_color(t.border)
        .bg(t.popover ?? t.chrome).shadow_lg().text_color(t.foreground)
        .child(search ? Input.new(search).w_full() : div().px(10).pt(4).pb(4).text_size(12).text_color(t.dim).child(title))
        .child(v_flex().id(`${id}-list`).max_h(search ? 244 : 288).overflow_y_scroll().gap(1).children(rows))
        .when(Boolean(footer), (el) => el.child(footer)));
  }

  // Диктовка с текстом по ходу речи: dictate.mjs (ffmpeg + whisper-server) пишет растущий текст в <base>.txt,
  // мод раз в четверть секунды ставит его в поле после того, что было набрано до записи. Второй клик — стоп.
  dictate(cx) {
    const base = `${appHome()}/data/dictate/new-${(this.dictId ??= Math.random().toString(36).slice(2, 8))}`;
    if (this.dict === "rec") {
      this.dict = "busy";
      fs.writeFile(`${base}.stop`, "1").catch(() => {});
      cx.notify();
      return;
    }
    if (this.dict) return;
    const pre = this.input.value();
    const glue = (text) => (pre && text && !/\s$/.test(pre) ? `${pre} ${text}` : `${pre}${text}`);
    let shown = "";
    const show = async (cx) => {
      const text = await fs.readFile(`${base}.txt`, "utf8").catch(() => "");
      if (text !== shown) { shown = text; const v = glue(text); this.input.set_value(v); this.input.set_selected_range({ start: v.length, end: v.length }); cx.notify(); }
      if (!this.dictLive && (await fs.readFile(`${base}.live`, "utf8").catch(() => ""))) { this.dictLive = true; cx.notify(); }
    };
    this.dict = "rec"; this.dictErr = null; this.dictLive = false;
    cx.notify();
    const tick = cx.timer.every(100, (cx) => { cx.spawn(show); });
    const beat = cx.timer.every(1000, () => { fs.writeFile(`${base}.beat`, "").catch(() => {}); }); // dictate.mjs: окно живо
    cx.spawn(async (cx) => {
      await exec("sh", ["-c", RUN, `${appHome()}/mods/ygg-new/dictate.mjs`, base], { timeout: 16 * 60000 }).catch(() => {});
      beat.cancel();
      tick.cancel();
      await show(cx);
      this.dictErr = await fs.readFile(`${base}.err`, "utf8").catch(() => null);
      this.dict = null;
      this.input.focus();
      cx.notify();
      if (this.afterDict) { this.afterDict = false; this.start(cx); }
    });
  }

  // Контекст клика или Enter живёт до первого await: работа идёт в cx.spawn, иначе notify после await падает
  // и окно молча висит в «запускаю» без текста ошибки.
  // Запуск во время диктовки: сначала дораспознать хвост, потом запуск (иначе окно закрывалось, а запись шла дальше).
  start(cx) {
    if (this.dict) { this.afterDict = true; if (this.dict === "rec") this.dictate(cx); return; }
    cx.spawn((cx) => this.launch(cx));
  }

  // Копии картинок — в папке Herdr: image() показывает только файлы под ней, а исходник могут удалить до отправки.
  imageFile(ext) { return `${appHome()}/data/ygg-new/images/${Date.now().toString(36)}-${randomBytes(3).toString("hex")}.${ext}`; }

  // Картинка из буфера — как в чате (overrides/chat/main.js PASTE_JXA): PNG, иначе TIFF → PNG, иначе скопированный файл
  // картинки (Finder). Старый AppleScript «the clipboard as «class PNGf»» отвечал «нет картинки», когда она была
  // (пользователь, 08.12.2026).
  pasteImage(cx) {
    cx.spawn(async (cx) => {
      const dst = this.imageFile("png");
      const r = await exec("sh", ["-c", 'mkdir -p "$(dirname "$1")" && exec osascript -l JavaScript -e "$0" "$1"', PASTE_JXA, dst], { timeout: 15000 }).catch(() => null);
      const out = r?.stdout?.trim() ?? "";
      if (out === "ok") { this.images.push(dst); this.error = null; }
      else if (out.startsWith("file:")) { this.error = null; return this.dropFiles([out.slice(5)], cx); }
      else this.error = out === "none" ? "В буфере нет картинки" : `Не вставилась картинка: ${(r?.stderr || out || "нет ответа").trim().slice(0, 80)}`;
      cx.notify();
    });
  }

  dropFiles(paths, cx) {
    cx.spawn(async (cx) => {
      for (const p of paths) {
        const ext = p.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? "";
        // HEIC с iPhone и прочие, которые модель не берёт, — в JPEG, как в чате.
        const plain = ["png", "jpg", "jpeg", "gif", "webp"].includes(ext), convert = ["heic", "heif", "tif", "tiff", "bmp"].includes(ext);
        if (!plain && !convert) { this.error = `Не картинка: ${p.split("/").pop()}`; continue; }
        const dst = this.imageFile(plain ? ext : "jpg");
        const r = await exec("sh", ["-c", plain ? 'mkdir -p "$(dirname "$1")" && cp "$0" "$1"'
          : 'mkdir -p "$(dirname "$1")" && sips -s format jpeg -s formatOptions 85 -Z 2400 "$0" --out "$1" >/dev/null', p, dst], { timeout: 60000 }).catch(() => ({ code: 1 }));
        if (r.code === 0) this.images.push(dst); else this.error = `Не открыл ${p.split("/").pop()}`;
      }
      this.input.focus();
      cx.notify();
    });
  }

  async launch(cx) {
    const text = this.input.value().trim();
    let sp = this.selectedSpace();
    const images = [...this.images];
    if ((!text && !images.length) || !sp || this.busy) return;
    this.busy = true; this.error = null; cx.notify();
    const model = this.models()[this.model]?.id ?? "";
    const mode = this.modeOf();
    const name = text.split("\n")[0].slice(0, 60) || "Картинка";
    const on = sp.machine ?? null;
    try {
      if (on && this.agent === "deepseek") throw new Error("DeepSeek запускается только на этом Mac");
      if (on && this.agent === "claude" && images.length) throw new Error("Claude на сервере идёт терминалом: картинки туда не передать");
      // Enter мог успеть раньше проверки в окне (checkDir): папку проекта находим и здесь.
      const dir = await this.projectDir(sp);
      if (!dir) throw new Error(`Папки ${sp.folder} нет, и основной папки проекта тоже. Выбери другой проект`);
      if (dir !== sp.folder) sp = { ...sp, folder: dir };
      // Worktree до пространства: новое пространство приходит с пустой вкладкой «1», и она стояла, пока шёл git worktree add.
      let cwd = sp.folder;
      if (this.worktree && this.isGit(sp)) {
        const slug = `session-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomBytes(2).toString("hex")}`;
        const dir = `${cwd.replace(/\/$/, "")}-worktrees/${slug}`;
        const r = await exec("git", ["-C", cwd, "worktree", "add", "-b", slug, dir], { on, timeout: 30000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop());
        cwd = dir;
      }
      // Проект без открытого пространства: заводим его в той же папке и на той же машине, как боковая панель.
      if (sp.absent) {
        run("space.new", { name: sp.name, folder: sp.folder, machine: sp.machine ?? "", focus: false });
        const opened = () => spaces().find((y) => y.name === sp.name && (y.machine ?? null) === on
          && y.folder?.replace(/\/$/, "") === sp.folder?.replace(/\/$/, ""));
        for (let i = 0; i < 20 && !opened(); i++) await exec("sleep", ["0.15"]).catch(() => {}); // в модах Herdr нет setTimeout
        const id = opened()?.id;
        if (!id) throw new Error("Не удалось открыть пространство проекта");
        Object.assign(sp, { id, absent: false });
      }
      await fs.mkdir(`${appHome()}/data/ygg-new`, { recursive: true });
      const effort = this.efforts().includes(this.effort) ? this.effort : "";
      await fs.writeFile(PREF(), JSON.stringify({ agent: this.agent, mode: this.mode, worktree: this.worktree, models: { ...this.lastModels, [this.agent]: model },
        efforts: { ...this.lastEfforts, [this.agent]: effort } }));
      // Codex на сервере тоже чатом: хост чата здесь, ход идёт в демоне Codex на сервере и доживает, пока Mac спит.
      if (!on || this.agent === "codex") {
        const chat = `c-${randomBytes(4).toString("hex")}`;
        const remote = on ? await sshTarget(on) : null;
        // Вкладка чата только на этом Mac (herdr-chat ищет её в здешней раскладке): здешнее пространство проекта.
        const here = on ? (this.spaces().find((x) => !x.machine) ?? spaces().find((x) => !x.machine) ?? sp).id : sp.id;
        const cp = { chat, provider: this.agent, cwd, ...(remote ? { remote } : {}),
          ...(!on && this.agent === "claude" && this.claudeProfile ? { claudeProfile: this.claudeProfile } : {}) };
        // Из кнопки разделения в заголовке панели: чат рядом, в той же вкладке.
        if (props()?.split) run("pane.split", { ...props().split, mod: "chat", props: cp });
        else run("tab.new", { space: here, name, mod: "chat", props: cp });
        await dropBlankTabs(here);
        exec("sh", ["-c", RUN, `${appHome()}/mods/ygg-new/start.mjs`, chat, model, mode[this.agent] ?? "", text, JSON.stringify(images), effort], { timeout: 90000 }).catch(() => {});
      } else {
        // Сюда доходит только Claude: Codex и на сервере открывается чатом.
        const argv = ["claude", ...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : []), "--permission-mode", mode.claude, text];
        const av = ["sh", "-c", 'cd "$0" && exec "$@"', cwd, ...argv];
        if (props()?.split) run("pane.split", { ...props().split, argv: av });
        else run("tab.new", { space: sp.id, name, argv: av });
        await dropBlankTabs(sp.id);
      }
      closeOverlay(props().overlay);
    } catch (e) {
      this.error = e?.message ?? String(e);
      this.busy = false; cx.notify();
    }
  }

  render(cx) {
    this.acceptNewProject();
    const t = theme();
    const p = this.cur;
    const sp = this.selectedSpace();
    this.checkDir(cx);
    this.checkGit(sp, cx);
    const machine = this.machine();
    const hosts = machines().filter((m) => m.name);
    const state = machine ? hosts.find((m) => m.name === machine)?.layout ?? "loading" : "ready";
    const srvColor = state === "ready" ? GREEN : state === "unavailable" ? RED : GREY;
    const models = this.models();
    const mode = this.modeOf();
    const ico = (name, color) => svg(`${ICONS}/${name}.svg`).size(15).text_color(color ?? t.muted);
    const can = Boolean(sp && (this.input.value().trim() || this.images.length)) && !this.busy && state !== "unavailable";
    const query = this.projectSearch?.value().trim().toLocaleLowerCase() ?? "";
    const projects = this.projects().flatMap((x) => {
      const available = x.ss.filter((s) => (s.machine ?? null) === machine);
      if (!available.length) return [];
      const tip = available.map((s) => (s.folder ?? "").replace(/^\/(Users|home)\/[^/]+/, "~")).join(" · ");
      if (query && !`${x.title} ${tip}`.toLocaleLowerCase().includes(query)) return [];
      return [{ key: x.title, name: x.title, tip, project: x,
        icon: svg(`${SIDEBAR}/${x.icon ?? "folder"}.svg`).size(16).text_color(x.color ?? t.muted) }];
    });
    const newProject = h_flex().id("add-project-from-session").h(36).px(10).gap(8).items_center().rounded(7)
      .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.open = null; this.newProject(machine); cx.notify(); })
      .child(ico("plus")).child(machine ? "Новый проект на сервере…" : "Новый проект из папки…");
    const home = appHome().replace(/\/$/, "") + "/";
    // Миниатюры в строке под полем: окно фиксированной высоты, отдельный ряд в него не влезает. ✕ — убрать.
    const thumbs = this.images.map((path, i) => div().id(`img-${i}`).relative().size(28).flex_none().rounded(6).overflow_hidden()
      .border_1().border_color(t.border).cursor_pointer().tooltip("Картинка уйдёт в первом сообщении. Клик — убрать")
      .on_click((_e, cx) => { this.images.splice(i, 1); cx.notify(); })
      .child(image(path.startsWith(home) ? path.slice(home.length) : path).size(28))
      .child(div().absolute().top(0).right(0).size(11).rounded_bl(4).bg(t.background ?? "#111").text_size(9).text_color(t.muted)
        .flex().items_center().justify_center().child("✕")));
    // Окно без рамки Herdr (frame: "none" у всех, кто его открывает): карточка по содержимому, ниже — прозрачно.
    // Высота окна (430) — запас под рост поля до 12 строк; с рамкой Herdr она была пустой серой (пользователь, 09.12.2026).
    return div().size_full().child(v_flex().w_full().bg(t.popover ?? t.chrome).rounded(12).border_1().border_color(t.border).shadow_lg().p(18).gap(12).text_size(13).text_color(t.foreground)
      .on_drop((e, cx) => this.dropFiles(e.paths ?? [], cx))
      .child(div().text_size(20).font_medium().child("Над чем поработаем?"))
      .child(v_flex().rounded(14).border_1().border_color(t.border).bg(t.background ?? t.chrome)
        .child(div().id("prompt").px(6).pt(4).key_context("YggNewPrompt").on_action("yggnew_go", (_e, cx) => this.start(cx))
          .child(Textarea.new(this.input).w_full().px(6).pt(6).pb(4).text_size(13).text_color(t.foreground).bg("#00000000")))
        .child(h_flex().px(6).pb(6).gap(2).items_center()
          .when(this.modes().length > 0, (el) => el.child(this.picker("mode", ico(mode.icon, mode.color), mode.name, `Как подтверждать действия ${AGENTS.find((a) => a.id === this.agent)?.name}?`,
            this.modes().map((m) => ({ key: m.key, icon: ico(m.icon, m.color), name: m.name, tip: m.tip, color: m.color })), mode.key,
            (it) => { this.mode = it.key; }, t, { color: mode.color })))
          .when(thumbs.length > 0, (el) => el.child(h_flex().ml(4).gap(4).items_center().children(thumbs)))
          .child(div().flex_1())
          .child(this.picker("agent", image(`${SIDEBAR}/${this.agent === "deepseek" ? "deepseek-badge" : this.agent}.svg`).size(14), AGENTS.find((a) => a.id === this.agent)?.name ?? this.agent, "Агент",
            AGENTS.map((a) => ({ key: a.id, icon: image(`${SIDEBAR}/${a.id === "deepseek" ? "deepseek-badge" : a.id}.svg`).size(16), name: a.name, tip: a.tip })), this.agent,
            (it) => this.setAgent(it.key), t, { on: true, anchor: "bottom_right", width: 260 }))
          .child(this.picker("model", null, models[this.model]?.name ?? "По умолчанию", "Модель",
            models.map((m, i) => ({ key: i, name: m.name, tip: m.tip })), this.model,
            (it) => { this.model = it.key; if (!this.efforts().includes(this.effort)) this.effort = ""; }, t, { on: true, anchor: "bottom_right", width: 340 }))
          .when(this.efforts().length > 0, (el) => el.child(this.picker("effort", null, this.effort ? EFFORT_NAMES[this.effort] ?? this.effort : "Рассуждения", "Уровень рассуждений",
            [{ key: "", name: "По умолчанию", tip: "Как в настройках агента" }, ...this.efforts().map((e) => ({ key: e, name: EFFORT_NAMES[e] ?? e, tip: EFFORT_TIPS[e] ?? e }))], this.effort,
            (it) => { this.effort = it.key; }, t, { on: Boolean(this.effort), anchor: "bottom_right", width: 300 })))
          .child(h_flex().id("dictate").size(32).rounded_full().items_center().justify_center().cursor_pointer()
            .when(this.dict === "rec", (e) => e.bg(t.hover).text_color(RED).loop("opacity", { from: 0.55, to: 1, period: 1100 }))
            .when(this.dict !== "rec", (e) => e.text_color(this.dictErr ? RED : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .tooltip(this.dict === "rec" && !this.dictLive ? "Включаю микрофон: говори после звука" : this.dict === "rec" ? "Идёт запись. Клик — остановить и вставить текст" : this.dict === "busy" ? "Распознаю речь" : this.dictErr ?? "Надиктовать. Клик — начать запись")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.dictate(cx))
            .child(this.dict === "busy" || (this.dict === "rec" && !this.dictLive) ? svg("mods/workspace-chrome/spinner.svg").size(14).text_color(BLUE).spin(900)
              : svg(`${ICONS}/${this.dict === "rec" ? "square" : "mic"}.svg`).size(this.dict === "rec" ? 11 : 15)))
          .child(div().id("go").size(32).ml(4).rounded_full().flex().items_center().justify_center()
            .bg(can ? t.foreground : t.hover).cursor_pointer().tooltip(this.busy ? "Запускаю сессию" : "Клик — запустить сессию (Enter)")
            .on_click((_e, cx) => this.start(cx))
            .child(this.busy ? svg("mods/workspace-chrome/spinner.svg").size(15).text_color(BLUE).spin(900)
              : svg(`${ICONS}/arrow-up.svg`).size(16).text_color(can ? (t.background ?? "#111") : t.dim)))))
      .child(h_flex().px(4).gap(2).items_center()
        .child(this.picker("where", machine ? ico("server", srvColor) : ico("laptop"), machine ?? "Этот Mac", "Место запуска",
          [{ key: null, name: "Этот Mac", icon: ico("laptop") }, ...hosts.map((host) => ({
            key: host.name, name: `SSH · ${host.name}`, icon: ico("server", host.layout === "ready" ? GREEN : host.layout === "unavailable" ? RED : GREY),
          }))], machine, (it) => { this.targetMachine = it.key; this.error = null; }, t, { width: 265 }))
        .child(this.picker("project", svg(`${SIDEBAR}/${(sp ? p.icon : null) ?? "folder"}.svg`).size(14).text_color((sp ? p.color : null) ?? t.muted),
          sp ? p.title ?? sp.name : "Выбрать проект", "Проект", projects, sp ? p.title ?? sp.name : null,
          (it) => this.selectProject(it.project), t, { on: true, width: 420, search: this.projectSearch, footer: newProject }))
        .when(!machine && this.agent === "claude", (el) => el.child(this.picker("claude-profile", null,
          this.claudeProfiles.find((p) => p.id === this.claudeProfile)?.name ?? PRIMARY.name, "Подписка Claude Code",
          this.claudeProfiles.map((p) => ({ key: p.id, name: p.name })), this.claudeProfile,
          (it) => { this.claudeProfile = it.key; this.profileTouched = true; }, t, { width: 240 })))
        .child(!this.isGit(sp)
          ? h_flex().id("worktree").h(30).px(10).gap(6).items_center().text_color(t.dim ?? t.muted)
            .tooltip("Папка проекта не git-репозиторий: worktree тут не завести, сессия идёт в папке проекта")
            .child(svg(`${ICONS}/folder.svg`).size(14).text_color(t.dim ?? t.muted)).child("Папка проекта")
          : this.chip("worktree", svg(`${ICONS}/${this.worktree ? "branch" : "folder"}.svg`).size(14).text_color(this.worktree ? BLUE : t.muted), this.worktree ? "Новый worktree" : "Папка проекта",
          this.worktree ? "Сессия в своём worktree с новой веткой. Клик — работать в папке проекта" : "Сессия в папке проекта. Клик — завести отдельный worktree", () => { this.worktree = !this.worktree; }, t, this.worktree))
        .child(div().flex_1())
        .when(Boolean(this.error), (el) => el.child(div().max_w(260).truncate().text_color(RED).tooltip(this.error).child(this.error)))));
  }
}
