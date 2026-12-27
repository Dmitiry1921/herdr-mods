// ygg-settings: окно настроек левой панели вместо правки projects.json руками.
// Проекты: имя в панели (одинаковое имя у двух проектов = один проект), группа, иконка, цвет, сколько сессий видно.
// Группы: добавить, убрать. Пишет в тот же projects.json, панель подхватывает его сама за пару секунд.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { spaces, theme, home, appHome, readTextFile, writeTextFile, props, closeOverlay, run, updates, hc, terminals, setShared, exec, checking } from "herdr";
import { randomBytes } from "crypto";
import * as fs from "fs/promises";
import { CLAUDE_AUTH_ENV, PRIMARY, PROFILES_KEY, accountFor, accountId, accountKey, claudeEnvArgs, claudeSubscriptionActive, parseProfiles, profilePath, profilesFile } from "./claude-profiles.mjs";

// Прокрутка с тонким полупрозрачным ползунком (2 px). Ширину встроенной полосы gpui задать не даёт, а смещение не отдаёт,
// поэтому прокрутка своя, как в ленте чата: колесо и трекпад двигают содержимое, ползунок рисуется по тем же числам.
// fill: true растягивается (flex_1), "full" во весь родитель, число — высота в пикселях.
const SCROLL = new Map();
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
const KNOWN = () => `${appHome()}/data/ygg-sidebar/known.json`;
const PICK_ICONS = [
  "folder", "code", "terminal", "command", "git-branch", "bug", "database", "server", "cloud", "cpu", "bot", "brain", "sparkles", "wrench",
  "box", "boxes", "gamepad-2", "joystick", "dices", "puzzle", "rocket", "palette", "pen-tool", "image", "camera", "clapper", "music", "headphones",
  "plane", "train", "car", "bike", "globe", "map-pin", "home", "briefcase", "chart-line", "wallet", "piggy", "shopping-cart", "mail", "calendar", "chat", "users",
  "book", "graduation-cap", "flask-conical", "heart", "star", "zap", "shield", "leaf", "paw", "coffee", "utensils", "dumbbell", "smartphone", "monitor",
];
const COLORS = [
  "#579dff", "#388bff", "#7a9dff", "#6cc3e0", "#60c6d2", "#9f8fef", "#8f7ee7", "#e774bb", "#f87fb0", "#f87168", "#ef5c48", "#d97757",
  "#fea362", "#f5cd47", "#e2b203", "#b3df72", "#94c748", "#4bce97", "#2abb7f", "#1f845a", "#8590a2", "#9fadbc", "#c7d1db", "#ae8e6a",
];
const NO_GROUP = "Без группы";
// Модель новой сессии по агенту: настройки чата (herdr-chat), список моделей — тот, что агенты отдали чатам.
const CHAT = () => `${appHome()}/data/herdr-chat/settings.json`;
const MODELS = (a) => `${appHome()}/data/herdr-chat/models-${a}.json`; // пишет каждый чат (overrides/chat/defaults.js)
const AGENTS = { claude: "Claude", codex: "Codex", deepseek: "DeepSeek", pi: "Pi" };
const CLAUDE_PATH = 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH";';
const claudeCommand = async (app) => JSON.parse((await readTextFile(`${app}/mods/chat/config.json`).catch(() => null)) ?? "{}")?.claude || "claude";

export default class Settings extends View {
  init(_p, cx) {
    this.cfg = { groups: [], projects: {} };
    this.known = {};
    this.open = null;      // { title, what: "icon" | "color" | "group" }: раскрытый выбор под строкой
    this.editing = null;   // имя проекта, которое правится, или "+group"
    this.newGroupFor = props()?.newGroupFor ?? null; // из меню проекта «Группа › Новая группа»
    this.input = InputState.new({ placeholder: "Название" });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("blur", (_e, cx) => this.commit(cx));
    this.claudeProfiles = [PRIMARY];
    this.claudeAuth = new Map();
    this.claudeExpires = new Map();
    this.claudeName = InputState.new({ placeholder: "Название аккаунта, например «Личный»" });
    this.claudeName.on("submit", (_e, cx) => this.addClaude(cx));
    this.claudeName.on("change", (_e, cx) => cx.notify());
    this.claudeRename = InputState.new({ placeholder: "Название аккаунта" });
    this.claudeRename.on("submit", (_e, cx) => this.renameClaude(cx));
    cx.spawn(async (cx) => {
      try { this.claudeProfiles = parseProfiles(await readTextFile(profilesFile(appHome()))); } catch {}
      if (!checking()) this.checkClaudeAuth(cx);
      try { this.cfg = { groups: [], projects: {}, ...JSON.parse((await readTextFile(CONFIG())) ?? "{}") }; } catch {}
      try { this.known = JSON.parse((await readTextFile(KNOWN())) ?? "{}") ?? {}; } catch {}
      try { this.chat = JSON.parse((await readTextFile(CHAT())) ?? "{}") ?? {}; } catch {}
      // Своя модель агента, если он её где-то задал: её и возьмёт новый чат, когда здесь ничего не выбрано.
      this.own = {};
      try { this.own.codex = (await readTextFile(`${home()}/.codex/config.toml`))?.match(/^model\s*=\s*"([^"]+)"/m)?.[1] ?? null; } catch {}
      try { this.own.claude = JSON.parse((await readTextFile(`${home()}/.claude/settings.json`)) ?? "{}")?.model ?? null; } catch {}
      this.models = {};
      for (const a of Object.keys(AGENTS)) { try { this.models[a] = JSON.parse((await readTextFile(MODELS(a))) ?? "[]") ?? []; } catch {} }
      if (this.newGroupFor) this.edit("+group", "", cx);
      cx.notify();
    });
  }

  // Окно автосжатия Claude — одно на все аккаунты (пользователь, 08.12.2026: «400к максимум, глобально на все аккаунты»).
  // Claude хранит autoCompactWindow в settings.json своей папки, у каждого аккаунта Herdr она своя, и аккаунт без него
  // работал с окном 1M. Всем аккаунтам Herdr — значение основного (~/.claude/settings.json), без него — 400 000.
  async syncAutoCompact() {
    let want = 400000;
    try { want = JSON.parse((await readTextFile(`${home()}/.claude/settings.json`)) ?? "{}")?.autoCompactWindow ?? want; } catch {}
    for (const { id } of this.claudeProfiles) {
      if (!id) continue;
      const file = `${profilePath(appHome(), id)}/settings.json`;
      try {
        const raw = await readTextFile(file).catch(() => null);
        const cfg = raw ? JSON.parse(raw) : {};
        if (cfg.autoCompactWindow === want) continue;
        cfg.autoCompactWindow = want;
        await fs.mkdir(profilePath(appHome(), id), { recursive: true });
        await writeTextFile(file, `${JSON.stringify(cfg, null, 2)}\n`, raw ?? null);
      } catch {}
    }
  }

  checkClaudeAuth(cx) {
    this.syncAutoCompact().catch(() => {});
    cx.spawn(async (cx) => {
      const app = appHome();
      const command = await claudeCommand(app).catch(() => "claude");
      await Promise.all(this.claudeProfiles.map(async ({ id }) => {
        let signedIn = null;
        try {
          const env = id ? claudeEnvArgs(app, id) : [];
          const r = await exec("/usr/bin/env", [...env, "sh", "-c", `${CLAUDE_PATH} exec "$@"`, "claude-auth",
            command, "auth", "status"], { cwd: home(), timeout: 6000 });
          const auth = JSON.parse(r.stdout);
          if (typeof auth?.loggedIn === "boolean") signedIn = id ? claudeSubscriptionActive(auth) : auth.loggedIn;
          // ygg: вход Claude живёт ограниченный срок и не продлевается (loginExpiresAt) — показываем срок и зовём войти заранее.
          const exp = Date.parse(auth?.loginExpiresAt ?? "");
          if (signedIn && exp) this.claudeExpires.set(id, exp); else this.claudeExpires.delete(id);
        } catch {}
        this.claudeAuth.set(id, signedIn);
        cx.notify();
      }));
    });
  }

  async saveClaudeName(id, name, add = false) {
    const file = profilesFile(appHome());
    await fs.mkdir(`${appHome()}/data/ygg-settings`, { recursive: true });
    const raw = await readTextFile(file);
    const profiles = parseProfiles(raw);
    if (profiles.some((p) => p.id !== id && p.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new Error("Аккаунт с таким названием уже есть");
    }
    const profile = { id, name };
    if (add) profiles.push(profile);
    else {
      const i = profiles.findIndex((p) => p.id === id);
      if (i < 0) throw new Error("Аккаунт Claude Code не найден");
      profiles[i] = profile;
    }
    await writeTextFile(file, `${JSON.stringify(profiles, null, 2)}\n`, raw);
    this.claudeProfiles = profiles;
    setShared(PROFILES_KEY, profiles);
    if (add) this.syncAutoCompact().catch(() => {}); // новый аккаунт — сразу с тем же окном автосжатия
    return profile;
  }

  editClaude(profile, cx) {
    if (this.claudeBusy) return;
    this.claudeEditing = profile?.id ?? null;
    this.claudeError = null;
    if (profile) {
      this.claudeRename.set_value(profile.name);
      this.claudeRename.focus();
    }
    cx.notify();
  }

  renameClaude(cx) {
    const id = this.claudeEditing;
    const name = this.claudeRename.value().trim().slice(0, 40);
    if (id == null || this.claudeBusy) return;
    if (!name) {
      this.claudeError = "Введи название аккаунта";
      cx.notify();
      return;
    }
    this.claudeBusy = true;
    this.claudeError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.saveClaudeName(id, name);
        this.claudeEditing = null;
      } catch (e) {
        this.claudeError = e.message;
      } finally {
        this.claudeBusy = false;
        cx.notify();
      }
    });
  }

  addClaude(cx, existing = null) {
    const name = this.claudeName.value().trim().slice(0, 40);
    if (this.claudeBusy || (!existing && !name)) return;
    this.claudeBusy = true;
    this.claudeOpening = existing?.id ?? "+";
    this.claudeError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const app = appHome();
        let profile = existing;
        if (!profile) {
          profile = await this.saveClaudeName(randomBytes(8).toString("hex"), name, true);
          this.claudeName.set_value("");
          this.claudeAuth.set(profile.id, false);
          cx.notify();
        }
        const cache = `${app}/data/ygg-panel/claude-status${profile.id ? `-${profile.id}` : ""}.json`;
        // Основной аккаунт — ~/.claude: без CLAUDE_CONFIG_DIR и без чужих токенов из окружения.
        const env = profile.id ? claudeEnvArgs(app, profile.id) : [...CLAUDE_AUTH_ENV, "CLAUDE_CONFIG_DIR"].flatMap((k) => ["-u", k]);
        const result = await hc(["run", "--bg", "--json", "--no-parent", "--cwd", home(), "--name", `claude-login-${profile.id || "primary"}`, "--",
          "/usr/bin/env", ...env, "sh", "-c",
          `${CLAUDE_PATH} (umask 077; mkdir -p "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}") && "$@" && rm -f "$0" "$0.miss" "$0.lock"`,
          cache, await claudeCommand(app), "auth", "login", "--claudeai"]);
        if (result.code !== 0) throw new Error(result.stderr.trim() || "Не удалось открыть терминал Claude Code");
        const { address } = JSON.parse(result.stdout);
        // hc уже вернул адрес, но окно узнаёт о новом терминале после следующего снимка от core.
        for (let i = 0; i < 30; i++) {
          if (terminals().some((term) => term.address === address && term.state === "live")) {
            closeOverlay(props().overlay);
            run("terminal.peek", { terminal: address });
            return;
          }
          await cx.sleep(100);
        }
        throw new Error("Терминал входа не появился в Herdr. Проверь браузер или нажми «Войти» ещё раз");
      } catch (e) {
        this.claudeError = e.message;
      } finally {
        this.claudeOpening = null;
        this.claudeBusy = false;
        cx.notify();
      }
    });
  }

  // Перечитать, поменять, записать с expected: не затереть запись панели между чтением и записью.
  // Сразу показываем правку (fn по копии в памяти), файл пишем следом: cx события после await уже не годится.
  save(fn, cx) {
    const mine = JSON.parse(JSON.stringify(this.cfg));
    fn(mine);
    this.cfg = mine;
    cx.notify();
    cx.spawn(async (cx) => {
      const raw = await readTextFile(CONFIG()).catch(() => null);
      const cfg = { groups: [], projects: {}, ...JSON.parse(raw ?? "{}") };
      fn(cfg);
      await writeTextFile(CONFIG(), `${JSON.stringify(cfg, null, 2)}\n`, raw);
      this.cfg = cfg;
      cx.notify();
    });
  }

  // Модель новой сессии агента: null — как решит сам агент. Остальные настройки чата не трогаем.
  setModel(agent, value, cx) {
    const apply = (c) => {
      const a = { ...(c[agent] ?? {}) };
      if (value) a.model = value; else delete a.model;
      if (Object.keys(a).length) c[agent] = a; else delete c[agent];
    };
    const mine = JSON.parse(JSON.stringify(this.chat ?? {}));
    apply(mine);
    this.chat = mine;
    cx.notify();
    cx.spawn(async (cx) => {
      const raw = await readTextFile(CHAT()).catch(() => null);
      const c = JSON.parse(raw ?? "{}") ?? {};
      apply(c);
      await writeTextFile(CHAT(), `${JSON.stringify(c, null, 2)}\n`, raw);
      this.chat = c;
      cx.notify();
    });
  }

  // Правка сразу всех мест проекта (Mac и сервер под одним именем).
  setProject(keys, patch, cx) {
    return this.save((c) => {
      for (const key of keys) {
        const p = { ...c.projects[key], ...patch };
        for (const k of Object.keys(p)) if (p[k] === null || p[k] === "") delete p[k];
        c.projects[key] = p;
      }
    }, cx);
  }

  edit(what, value, cx) {
    this.editing = what;
    this.input.set_value(value);
    this.input.focus();
    cx.notify();
  }

  commit(cx) {
    const what = this.editing;
    if (!what) return;
    this.editing = null;
    const v = this.input.value().trim();
    // переименование группы: в списке групп, у её проектов и в аккаунте Claude группы
    if (what.startsWith("group:")) {
      const old = what.slice(6);
      if (!v || v === old) { cx.notify(); return; }
      this.save((c) => {
        c.groups = c.groups.includes(v) ? c.groups.filter((x) => x !== old) : c.groups.map((x) => (x === old ? v : x));
        for (const pr of Object.values(c.projects)) if (pr.group === old) pr.group = v;
        if (c.groupAccounts?.[old]) { c.groupAccounts[v] = c.groupAccounts[old]; delete c.groupAccounts[old]; }
      }, cx);
      return;
    }
    if (what === "+group") {
      const keys = this.newGroupFor;
      this.newGroupFor = null;
      if (!v) { cx.notify(); return; }
      this.save((c) => {
        if (!c.groups.includes(v)) c.groups.push(v);
        for (const k of keys ?? []) c.projects[k] = { ...c.projects[k], group: v };
      }, cx);
      return;
    }
    const keys = this.projects().find((p) => p.title === what)?.keys ?? [];
    if (!v || v === what) { cx.notify(); return; }
    this.save((c) => { for (const k of keys) { c.projects[k] = { ...c.projects[k], alias: v }; if (v === k) delete c.projects[k].alias; } }, cx);
  }

  // Проекты как в панели: одно имя = один проект, сколько бы мест под ним ни было.
  projects() {
    const pr = this.cfg.projects ?? {};
    const all = new Set([...Object.keys(pr), ...Object.keys(this.known), ...spaces().map((s) => s.name)]);
    const by = new Map();
    for (const k of all) { const title = pr[k]?.alias ?? k; by.set(title, [...(by.get(title) ?? []), k]); }
    return [...by].map(([title, keys]) => {
      const main = keys.find((k) => !k.includes(" · ")) ?? keys[0];
      const conf = { ...keys.reduce((c, k) => ({ ...pr[k], ...c }), {}), ...pr[main] };
      return { title, keys, conf, remote: keys.some((k) => k.includes(" · ")) };
    }).sort((a, b) => a.title.localeCompare(b.title, "ru"));
  }

  render() {
    const t = theme();
    const close = () => closeOverlay(props().overlay);
    const icon = (name, size = 14, color = t.muted) => svg(`${ICONS}/${name}.svg`).size(size).flex_none().text_color(color);
    const btn = (id, child, tip, act, on = false, size = 26) => h_flex().id(id).size(size).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).when(Boolean(tip), (el) => el.tooltip(tip)).on_click((_e, cx) => act(cx)).child(child);
    const chip = (id, text, tip, act, on = false) => h_flex().id(id).flex_none().h(24).px(10).items_center().rounded(12).border(1).cursor_pointer()
      .border_color(on ? t.foreground : t.border).text_size(12).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).when(Boolean(tip), (el) => el.tooltip(tip)).on_click((_e, cx) => act(cx)).child(text);
    const accountInput = (state) => Input.new(state).w_full().h(30).px(8).rounded(6).border_1().border_color(t.input ?? t.border).bg(t.background);
    // Аккаунт Claude новой сессии: по умолчанию (звезда у аккаунта), у группы (чип в заголовке), у проекта (чип в строке).
    // Клик по чипу — следующий аккаунт по кругу, после последнего — «как выше» (снять своё).
    const many = this.claudeProfiles.length > 1;
    const nameOf = (id) => this.claudeProfiles.find((x) => x.id === id)?.name ?? "?";
    const nextKey = (key) => {
      const order = [undefined, ...this.claudeProfiles.map((x) => accountKey(x.id))];
      return order[(order.indexOf(key) + 1) % order.length];
    };
    const FROM = { project: "свой у проекта", group: "от группы", default: "по умолчанию", primary: "основной" };
    const defKey = this.cfg.claudeDefault ?? accountKey("");
    const accountRow = (p) => {
      const auth = this.claudeAuth.get(p.id);
      const isDef = defKey === accountKey(p.id);
      const exp = this.claudeExpires.get(p.id);
      const left = exp ? exp - Date.now() : Infinity;
      const relogin = auth === false || left < 2 * 86400000;
      const until = exp ? `${new Date(exp).getDate()} ${["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"][new Date(exp).getMonth()]}` : null;
      const status = auth === true ? (until ? `Вход до ${until}` : "Вход выполнен") : auth === false ? "Требуется вход" : auth === null ? "Статус недоступен" : "Проверяю вход…";
      const editing = this.claudeEditing === p.id;
      return h_flex().id(`claude-profile-${p.id}`).h(38).px(8).gap(8).items_center()
        .child(image(`${ICONS}/claude.svg`).size(14).flex_none())
        .when(many, (el) => el.child(btn(`claude-def-${p.id}`, div().text_color(isDef ? "#f5cd47" : t.dim).child(isDef ? "★" : "☆"),
          isDef ? "Аккаунт по умолчанию: с ним стартуют сессии проектов без своего аккаунта" : "Клик — сделать аккаунтом по умолчанию для новых сессий",
          (cx) => this.save((c) => { c.claudeDefault = accountKey(p.id); }, cx), false, 22)))
        .child(div().flex_1().min_w(0).child(editing ? accountInput(this.claudeRename) : div().truncate().tooltip(p.name).child(p.name)))
        .child(h_flex().w(120).flex_none().justify_end().items_center()
          .child(relogin
            ? chip(`login-${p.id || "primary"}`, this.claudeOpening === p.id ? "Открываю…" : auth === false ? "Войти" : `Войти до ${until}`,
              auth === false ? "Вход истёк или не выполнен: открыть вход в Claude Code" : "Вход скоро истечёт и не продлевается сам: войти заново", (cx) => this.addClaude(cx, p))
            : auth === true
              ? h_flex().id(`relogin-${p.id || "primary"}`).h(24).px(6).rounded(6).items_center().cursor_pointer().text_size(12).text_color(t.muted)
                .hover((st) => st.bg(t.hover)).tooltip("Вход Claude живёт ограниченный срок. Клик — войти заново (например, если чат пишет «login reached its time limit»)")
                .on_click((_e, cx) => this.addClaude(cx, p)).child(this.claudeOpening === p.id ? "Открываю…" : status)
              : div().text_size(12).text_color(t.muted).child(status)))
        .children(editing ? [
          btn(`claude-save-${p.id}`, icon("check"), "Сохранить название", (cx) => this.renameClaude(cx)),
          btn(`claude-cancel-${p.id}`, icon("x"), "Отменить переименование", (cx) => this.editClaude(null, cx)),
        ] : [btn(`claude-rename-${p.id}`, icon("pencil"), "Переименовать аккаунт", (cx) => this.editClaude(p, cx))]);
    };
    const groups = this.cfg.groups ?? [];
    const stepper = (id, value, fallback, tip, set) => h_flex().flex_none().items_center().gap(2)
      .child(btn(`${id}-minus`, div().text_color(t.muted).child("−"), null, (cx) => set(Math.max(1, value - 1), cx)))
      .child(div().w(22).text_center().text_color(value === fallback ? t.dim : t.foreground).child(String(value)))
      .child(btn(`${id}-plus`, div().text_color(t.muted).child("+"), null, (cx) => set(value + 1, cx)));
    const defVisible = this.cfg.visible ?? 5;

    const row = ({ title, keys, conf: c, remote }) => {
      const color = c.color ?? t.muted;
      const group = c.group ?? NO_GROUP;
      const vis = c.visible ?? defVisible;
      const open = this.open?.title === title ? this.open.what : null;
      const toggle = (what) => (cx) => { this.open = open === what ? null : { title, what }; cx.notify(); };
      const set = (patch) => (cx) => { this.open = null; this.setProject(keys, patch, cx); };
      const line = h_flex().id(`p-${title}`).h(36).px(8).gap(6).items_center().rounded(6).hover((s) => s.bg(t.hover))
        // проект и на другой машине: зелёная планетка в углу значка, как в панели
        .child(btn(`i-${title}`, div().relative().child(icon(c.icon ?? "folder", 15, color))
          .when(remote, (el) => el.child(div().absolute().right(-3).bottom(-3).size(10).rounded(5).bg(t.popover ?? t.chrome).flex().items_center().justify_center()
            .child(icon("globe", 8, "#2abb7f")))), remote ? "Иконка · проект живёт и на сервере" : "Иконка", toggle("icon"), open === "icon"))
        .child(btn(`c-${title}`, div().size(12).rounded(6).bg(color), "Цвет", toggle("color"), open === "color"))
        .child(this.editing === title
          ? div().flex_1().min_w(0).child(Input.new(this.input).w_full())
          : h_flex().id(`n-${title}`).flex_1().min_w(0).gap(6).items_center().cursor_pointer()
            .on_click((_e, cx) => this.edit(title, title, cx))
            .child(div().min_w(0).truncate().text_color(t.foreground).child(title)))
        .when(many, (el) => {
          const key = keys.map((k) => this.cfg.projects?.[k]?.claudeAccount).find(Boolean);
          const eff = accountFor(this.cfg, this.claudeProfiles, keys);
          return el.child(chip(`ca-${title}`, key ? nameOf(accountId(key)) : nameOf(eff.id),
            `Аккаунт Claude новых сессий проекта: ${nameOf(eff.id)} (${FROM[eff.from]}${eff.group ? ` «${eff.group}»` : ""}). Клик — свой для проекта, по кругу; после последнего — снова как выше`,
            (cx) => this.setProject(keys, { claudeAccount: nextKey(key) ?? null }, cx), Boolean(key)));
        })
        .child(btn(`g-${title}`, icon("folder-input", 14, open === "group" ? t.foreground : t.muted), "Группа", toggle("group"), open === "group"))
        .child(stepper(`v-${title}`, vis, defVisible, "Сколько сессий видно в свёрнутом проекте",
          (n, cx) => this.setProject(keys, { visible: n === defVisible ? null : n }, cx)));
      if (!open) return line;
      const cur = c.icon ?? "folder";
      const pick = open === "icon"
        ? PICK_ICONS.map((n) => btn(`pi-${title}-${n}`, icon(n, 15, n === cur ? color : t.muted), null, set({ icon: n }), n === cur))
        : open === "color"
          ? COLORS.map((col) => btn(`pc-${title}-${col}`, div().size(14).rounded(7).bg(col), null, set({ color: col }), col === c.color))
          : [...groups, NO_GROUP].map((g) => chip(`pg-${title}-${g}`, g, null,
            set({ group: g === NO_GROUP ? null : g }), g === group))
            .concat([btn(`pg-${title}-new`, icon("plus", 13), "Новая группа",
              (cx) => { this.open = null; this.newGroupFor = keys; this.edit("+group", "", cx); })]);
      return v_flex().child(line).child(h_flex().pl(76).pb(8).gap(4).flex_wrap().items_center().children(pick));
    };

    const list = this.projects();
    const sections = [...groups, NO_GROUP].map((g) => ({ g, items: list.filter((p) => (p.conf.group ?? NO_GROUP) === g || (g === NO_GROUP && !groups.includes(p.conf.group ?? NO_GROUP))) }));
    const header = (g, n) => h_flex().id(`h-${g}`).h(28).px(8).pt(8).gap(4).items_center()
      .child(this.editing === `group:${g}` ? div().w(200).child(Input.new(this.input).w_full())
        : g === NO_GROUP ? div().text_size(11).text_color(t.dim).child(g.toUpperCase())
          : div().id(`h-name-${g}`).text_size(11).text_color(t.dim).cursor_pointer().hover((st) => st.text_color(t.foreground))
            .tooltip("Клик — переименовать группу").on_click((_e, cx) => this.edit(`group:${g}`, g, cx)).child(g.toUpperCase()))
      .child(div().flex_1())
      .when(many && g !== NO_GROUP, (el) => {
        const key = this.cfg.groupAccounts?.[g];
        return el.child(chip(`ga-${g}`, key ? `Claude: ${nameOf(accountId(key))}` : "Claude: по умолчанию",
          `Аккаунт Claude новых сессий проектов группы «${g}», если у проекта нет своего. Клик — следующий`,
          (cx) => this.save((c) => { const k = nextKey(key); c.groupAccounts = { ...(c.groupAccounts ?? {}) }; if (k) c.groupAccounts[g] = k; else delete c.groupAccounts[g]; }, cx), Boolean(key)));
      })
      .when(g !== NO_GROUP, (el) => el.child(btn(`grp-x-${g}`, svg("mods/pane/close.svg").size(10).text_color(t.dim),
        "Убрать группу", (cx) => this.save((c) => {
          c.groups = c.groups.filter((x) => x !== g);
          for (const p of Object.values(c.projects)) if (p.group === g) delete p.group;
        }, cx), false, 20)));

    // Модель новой сессии: строка на агента — логотип, имя и выпадающий выбор справа, как настройка в Claude и Codex.
    // Список — то, что агент сам отдал в чате; пока чата с агентом не было, выбирать не из чего, строка это и говорит.
    const LOGO = { claude: "claude", codex: "codex", deepseek: "deepseek-badge" };
    const agents = Object.keys(AGENTS);
    const modelRow = (a) => {
      const list = this.models?.[a] ?? [];
      const cur = this.chat?.[a]?.model ?? null;
      const own = this.own?.[a] ?? null;
      const ownLabel = own ? list.find((m) => m.value.endsWith(`/${own}`))?.label ?? own : null;
      // Ничего не выбрано: модель из настроек самого агента (её имя, если агент задал), иначе его встроенная.
      const auto = ownLabel ? `Как у агента: ${ownLabel}` : "Как у агента";
      const autoHint = own ? (a === "codex" ? "~/.codex/config.toml" : "~/.claude/settings.json") : "встроенная модель агента";
      const label = cur ? list.find((m) => m.value === cur)?.label ?? cur : auto;
      const open = this.modelOpen === a;
      const logo = LOGO[a] ? image(`${ICONS}/${LOGO[a]}.svg`).size(16).flex_none() : icon("bot", 16);
      const pick = (value) => (cx) => { this.modelOpen = null; this.setModel(a, value, cx); };
      const option = (id, text, hint, value) => h_flex().id(`mdl-${a}-${id}`).h(30).px(10).gap(8).items_center().rounded(6).cursor_pointer()
        .hover((st) => st.bg(t.hover)).on_click((_e, cx) => pick(value)(cx))
        .child(div().w(14).flex_none().child(value === cur ? icon("check", 13, t.foreground) : div()))
        .child(div().flex_1().min_w(0).truncate().text_color(value === cur ? t.foreground : t.muted).child(text))
        .when(Boolean(hint), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(hint)));
      const line = h_flex().id(`mdl-${a}`).h(44).px(8).gap(10).items_center()
        .child(logo)
        .child(div().flex_1().text_color(list.length ? t.foreground : t.muted).child(AGENTS[a] ?? a))
        .child(list.length
          ? h_flex().id(`mdl-${a}-sel`).h(30).min_w(180).px(10).gap(8).items_center().rounded(8).border(1).cursor_pointer()
            .border_color(open ? t.foreground : t.border).bg(t.input ?? t.chrome).hover((st) => st.bg(t.hover))
            .tooltip("Модель, с которой стартует новый чат. Клик — выбрать")
            .on_click((_e, cx) => { this.modelOpen = open ? null : a; cx.notify(); })
            .child(div().flex_1().text_color(cur ? t.foreground : t.muted).child(label))
            .child(icon(open ? "chevron-up" : "chevron-down", 12))
          : div().text_size(12).text_color(t.dim).child("Список появится после первого чата"));
      if (!open) return line;
      return v_flex().child(line).child(v_flex().ml(34).mr(8).mb(8).p(4).rounded(8).border(1).border_color(t.border).bg(t.chrome)
        .child(option("none", auto, autoHint, null))
        .child(div().h(1).mx(6).my(4).bg(t.border))
        .children(list.map((m) => option(m.value, m.label, m.value.replace(/^[^/]*\//, ""), m.value))));
    };
    const models = [v_flex().px(8).pt(12).pb(4).gap(2)
        .child(div().text_size(11).text_color(t.dim).child("МОДЕЛЬ НОВОЙ СЕССИИ"))
        .child(div().text_size(12).text_color(t.dim).child("С какой моделью открывается новый чат с агентом. Сменить её в чате можно всегда.")),
      ...agents.map(modelRow), div().h(1).mx(8).my(6).bg(t.border)];
    return v_flex().size_full().bg(t.popover ?? t.chrome).text_size(13).text_color(t.foreground)
      .child(h_flex().h(44).px(16).items_center().border_b(1).border_color(t.border)
        .child(icon("settings", 15))
        .child(div().flex_1().pl(8).font_medium().child("Настройки"))
        .child(h_flex().id("machine-add").h(26).px(8).gap(6).items_center().rounded(6).cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover)).tooltip("Подключить сервер по SSH. Клик — добавить машину")
          .on_click(() => { close(); run("mod.open", { name: "machine-add" }); })
          .child(icon("server", 13)).child("Машина"))
        .child(h_flex().id("herdr-settings").relative().h(26).px(8).gap(6).items_center().rounded(6).cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover)).tooltip("Настройки самого Herdr: тема, клавиши, обновления. Клик — открыть")
          .on_click(() => { close(); run("app.settings"); })
          .child(icon("sliders-horizontal", 13)).child("Herdr")
          .when(Boolean(updates()?.app?.ready), (el) => el.child(div().size(6).rounded_full().bg(t.accent))))
        .child(btn("close", svg("mods/pane/close.svg").size(13).text_color(t.muted), "Закрыть", () => close())))
      .child(thin("projects", v_flex().id("projects").w_full().px(8).pb(8)
        .child(v_flex().px(8).pt(12).pb(8).gap(6)
          .child(div().text_size(11).text_color(t.dim).child("АККАУНТЫ CLAUDE CODE"))
          .child(v_flex().border_1().border_color(t.border).rounded(8).children(this.claudeProfiles.map(accountRow)))
          .child(h_flex().gap(8).items_center().mt(2)
            .child(div().flex_1().min_w(0).child(accountInput(this.claudeName)))
            .child(chip("add-claude", this.claudeOpening === "+" ? "Открываю…" : "Добавить и войти", "Открыть штатный вход Claude Code", (cx) => this.addClaude(cx))))
          .when(Boolean(this.claudeError), (el) => el.child(div().text_color(t.ansi1 ?? t.muted).child(this.claudeError))))
        .children(models)
        .children(sections.filter((x) => x.items.length || x.g !== NO_GROUP).flatMap(({ g, items }) => [header(g, items.length), ...items.map(row)])), true))
      .child(h_flex().px(16).py(10).gap(10).items_center().border_t(1).border_color(t.border)
        .child(this.editing === "+group"
          ? div().w(200).child(Input.new(this.input).w_full())
          : h_flex().id("grp-add").h(26).px(8).gap(6).items_center().rounded(6).cursor_pointer().text_color(t.muted)
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.edit("+group", "", cx))
            .child(icon("plus", 13)).child("Группа"))
        .child(div().flex_1())
        .child(div().text_color(t.muted).child("Сессий в свёрнутом проекте"))
        .child(stepper("vis-def", defVisible, -1, "Сколько сессий видно в свёрнутом проекте по умолчанию",
          (n, cx) => this.save((c) => { c.visible = n; }, cx))));
  }
}
