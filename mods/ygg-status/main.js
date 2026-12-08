// Нижняя строка Herdr: лимиты Claude и Codex всегда на виду, подробности в правой панели («Лимиты»).
// Вместо встроенного workspace-status: «This computer · N agents» убраны, подсказка палитры осталась.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, window, keys, appHome, exec, openOverlay, closeOverlay, updates, checking, spaces, panes, terminals, layout, props, notify } from "herdr";
import { randomBytes } from "crypto";

const YELLOW = "#f5cd47";
const alpha = (c, a) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c + Math.round(a * 255).toString(16).padStart(2, "0") : c);
const NAME = { claude: "Claude", codex: "Codex", deepseek: "DeepSeek (LiteLLM)" };
const RUN = 'n=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1); exec "${n:-node}" "$0" "$@"';
const WD = ["воскресенье", "понедельник", "вторник", "среду", "четверг", "пятницу", "субботу"];

// До сброса: «45м», «2ч30», «4д 23ч».
const left = (sec) => {
  const m = Math.max(0, Math.round((sec * 1000 - Date.now()) / 60000));
  return m < 60 ? `${m}м` : m < 1440 ? `${Math.floor(m / 60)}ч${String(m % 60).padStart(2, "0")}` : `${Math.floor(m / 1440)}д ${Math.floor((m % 1440) / 60)}ч`;
};
const when = (sec) => { const d = new Date(sec * 1000); return `${d - Date.now() < 864e5 ? "сегодня" : `в ${WD[d.getDay()]}`} в ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

// Повторяющиеся задачи агентов (routines.mjs): когда следующий запуск — «через 1 ч 18 мин», дальше суток — дата.
const until = (ms) => {
  const m = Math.max(0, Math.round((ms - Date.now()) / 60000));
  if (m < 1) return "сейчас";
  if (m < 60) return `через ${m} мин`;
  if (m < 1440) return `через ${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ""}`;
  const d = new Date(ms);
  return `${["вс", "пн", "вт", "ср", "чт", "пт", "сб"][d.getDay()]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")} в ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const stamp = (ms) => { const d = new Date(ms); return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const SRC = { claude: "Claude", codex: "Codex" };
const RESULT_TONE = { completed: "#1a9463", needs_action: "#a87a06", blocked: "#a87a06", failed: "#dc4136", error: "#dc4136" };
const PRE = 10 * 60000; // напоминание за 10 минут

export default class YggStatus extends View {
  init(_p, cx) {
    this.routines = [];
    // Копия во всплывающем списке задач: только сам список, без лимитов, обновлений и уведомлений (их шлёт строка).
    if (props()?.routines) { this.loadRoutines(cx); cx.timer.every(30000, (cx) => this.loadRoutines(cx)); return; }
    this.limits = null;
    this.upd = null; // {behind, log} — новые версии модов на GitHub
    this.updating = false;
    if (checking()) return;
    this.fetch(cx);
    cx.timer.every(30000, (cx) => this.fetch(cx));
    this.check(cx);
    cx.timer.every(120000, (cx) => this.check(cx));
    this.loadRoutines(cx);
    cx.timer.every(30000, (cx) => this.loadRoutines(cx));
  }

  // Повторяющиеся задачи Claude и Codex: раз в 30 с; строка же напоминает о них и сообщает итог прогона.
  loadRoutines(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", RUN, `${appHome()}/mods/ygg-status/routines.mjs`], { timeout: 15000 });
        const list = JSON.parse(r.stdout || "null");
        if (!Array.isArray(list)) return;
        const changed = JSON.stringify(list) !== JSON.stringify(this.routines);
        this.routines = list;
        if (!props()?.routines) this.remind(list);
        if (changed) cx.notify();
      } catch {}
    });
  }

  // Уведомления: за 10 минут до запуска, когда прогон пошёл и когда закончился (с итогом). Что уже сказано — в
  // localStorage, чтобы перезагрузка мода не повторяла; при первом запуске старые итоги не объявляются.
  remind(list) {
    let seen = {};
    try { seen = JSON.parse(localStorage.getItem("routines.seen") ?? "{}") ?? {}; } catch {}
    const first = !seen.__init;
    const now = Date.now();
    for (const x of list) {
      const who = `${x.name} (${SRC[x.src] ?? x.src})`;
      if (x.enabled && x.next && x.next - now <= PRE && x.next > now && seen[`${x.src}:${x.id}:pre`] !== x.next) {
        seen[`${x.src}:${x.id}:pre`] = x.next;
        if (!first) notify({ title: `Через ${Math.max(1, Math.round((x.next - now) / 60000))} мин: ${x.name}`, body: `${SRC[x.src] ?? x.src} · ${x.schedule}`, level: "info" });
      }
      const res = x.result;
      if (!res?.at) continue;
      const key = `${x.src}:${x.id}:run`;
      const was = seen[key] ?? null;
      const state = `${res.at}:${res.running ? "run" : res.status ?? "done"}`;
      if (was === state) continue;
      seen[key] = state;
      if (first) continue;
      if (res.running) notify({ title: `Запустилась: ${x.name}`, body: `${SRC[x.src] ?? x.src} · ${x.schedule}`, level: "info" });
      else notify({ title: `${res.status === "completed" ? "Готово" : "Закончилась"}: ${x.name}`, body: [res.detail, res.needs ? `Нужно от тебя: ${res.needs}` : null].filter(Boolean).join("\n") || who,
        level: res.status === "completed" ? "success" : res.status === "failed" || res.status === "error" ? "error" : res.needs ? "warning" : "info" });
    }
    seen.__init = true;
    try { localStorage.setItem("routines.seen", JSON.stringify(seen)); } catch {}
  }

  // Ближайшая задача в строке: значок будильника, имя и сколько до запуска; идёт — «идёт». Клик — весь список.
  routineChip(t) {
    const list = this.routines ?? [];
    if (!list.length) return null;
    const running = list.find((x) => x.result?.running);
    const nextUp = list.filter((x) => x.enabled && x.next).sort((a, b) => a.next - b.next)[0];
    const soon = nextUp && nextUp.next - Date.now() <= PRE;
    const label = running ? `${running.name} · идёт` : nextUp ? `${nextUp.name} · ${until(nextUp.next)}` : `Задачи: ${list.length}`;
    const tip = `Повторяющиеся задачи Claude и Codex: включено ${list.filter((x) => x.enabled).length} из ${list.length}`
      + (nextUp ? `\nСледующая: ${nextUp.name} (${SRC[nextUp.src]}) — ${until(nextUp.next)}, ${nextUp.schedule}` : "")
      + "\nЗа 10 минут до запуска и по итогу прогона придёт уведомление. Клик — все задачи";
    return h_flex().id("routines").h(20).px(6).gap(5).items_center().rounded(6).cursor_pointer().max_w(260)
      .hover((s) => s.bg(t.hover)).tooltip(tip)
      .on_click(() => openOverlay({ mod: "ygg-status", kind: "popup", width: 470, height: Math.min(440, 52 + list.length * 46), at: "pointer", props: { routines: true } }))
      .child(svg("mods/ygg-status/icons/alarm-clock.svg").size(13).text_color(running || soon ? YELLOW : t.muted)
        .when(Boolean(running), (e) => e.loop("opacity", { from: 0.35, to: 1, period: 1400 })))
      .child(div().min_w(0).truncate().text_color(running || soon ? t.foreground : t.muted).child(label));
  }

  // Весь список: включённые по времени запуска, выключенные — тусклые ниже. Под именем — последний прогон и итог.
  // Последний прогон рутины — чатом в Herdr: дописать ему («затрекай время за вчера»; пользователь, 08.12.2026).
  // Уже открыт — показать его. Пространство — проекта, в чьей папке шёл прогон (самое длинное совпадение; у рабочих
  // копий <repo>-worktrees/<имя> — сам <repo>), нет такого — заводится новое, его пустая вкладка закрывается.
  async openRun(x) {
    const r = x.result;
    if (!r?.file) return;
    const open = panes().find((p) => p.mod === "chat" && String(p.props?.session ?? "").includes(r.session));
    if (open) { run("pane.focus", { pane: open.id }); return closeOverlay(props().overlay); }
    const cwd = r.cwd ?? x.cwd ?? "";
    const root = cwd.replace(/-worktrees\/[^/]+\/?$/, "");
    const norm = (f) => String(f ?? "").replace(/\/$/, "");
    const fit = (s) => !s.machine && s.folder && (cwd === norm(s.folder) || cwd.startsWith(`${norm(s.folder)}/`) || root === norm(s.folder));
    let sp = spaces().filter(fit).sort((a, b) => norm(b.folder).length - norm(a.folder).length)[0];
    let fresh = false;
    if (!sp) {
      const name = root.split("/").filter(Boolean).pop() ?? "Рутины";
      run("space.new", { name, folder: root || cwd, focus: false });
      for (let i = 0; i < 20 && !(sp = spaces().find((s) => s.name === name && norm(s.folder) === norm(root || cwd))); i++) await exec("sleep", ["0.15"]).catch(() => {});
      if (!sp) return notify({ title: "Не открыл прогон", body: "Не удалось завести пространство проекта", level: "error" });
      fresh = true;
    }
    run("tab.new", { space: sp.id, name: x.name, mod: "chat", props: { chat: `c-${randomBytes(4).toString("hex")}`, provider: "claude", cwd: cwd || sp.folder, session: r.file } });
    if (fresh) {
      const s2 = spaces().find((s) => s.id === sp.id);
      const terms = terminals();
      for (const tab of s2?.tabs ?? []) {
        if (tab.named || tab.panes !== 1) continue;
        const own = terms.filter((y) => y.labels?.["herdr.tab"] === tab.id);
        if (own.length === 1 && /(^|\/)-?(zsh|bash|fish|sh)$/.test(own[0].argv?.[0] ?? "") && Date.now() - (own[0].created_ms ?? 0) < 60000) run("tab.close", { id: tab.id });
      }
    }
    closeOverlay(props().overlay);
  }

  routinesView(t) {
    const list = this.routines ?? [];
    const row = (x, i) => v_flex().id(`rt-${i}`).w_full().px(8).py(5).gap(2).rounded(7).hover((s) => s.bg(t.hover))
      .opacity(x.enabled ? 1 : 0.5)
      .when(Boolean(x.result?.file), (e) => e.cursor_pointer().on_click(() => { void this.openRun(x); }))
      .tooltip([`${x.name}`, `${SRC[x.src] ?? x.src} · ${x.schedule}${x.enabled ? "" : " · выключена"}`, x.cwd ? `папка: ${x.cwd}` : null,
        x.result?.detail ? `последний итог: ${x.result.detail}` : null, x.result?.needs ? `нужно от тебя: ${x.result.needs}` : null,
        x.result?.file ? "Клик — открыть последний прогон чатом и написать ему" : x.src === "claude" ? "Прогонов за 8 дней нет — открыть нечего" : null].filter(Boolean).join("\n"))
      .child(h_flex().w_full().gap(7).items_center()
        .child(image(`mods/ygg-sidebar/icons/${x.src}.svg`).size(14).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.name))
        .child(div().flex_none().text_color(x.result?.running ? YELLOW : x.enabled ? t.foreground : t.dim)
          .child(x.result?.running ? "идёт" : x.enabled && x.next ? until(x.next) : "выкл")))
      .child(h_flex().w_full().gap(6).items_center().pl(21).text_size(11).text_color(t.dim)
        .child(div().flex_none().child(x.schedule))
        .when(Boolean(x.last), (e) => e.child(div().flex_none().child(`· был ${stamp(x.last)}`)))
        .when(Boolean(x.result?.detail), (e) => e.child(div().flex_1().min_w(0).truncate()
          .text_color(RESULT_TONE[x.result.status] ?? t.dim).child(`· ${x.result.detail}`))));
    return v_flex().size_full().bg(t.popover ?? t.chrome).p(6).gap(2).text_size(12.5).text_color(t.foreground)
      .child(h_flex().px(8).h(26).gap(6).items_center().text_color(t.muted)
        .child(svg("mods/ygg-status/icons/alarm-clock.svg").size(13)).child("Повторяющиеся задачи").child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("Claude · Codex")))
      .child(v_flex().id("routines-list").w_full().flex_1().min_h(0).overflow_y_scroll().children(list.map(row)));
  }

  // Новые версии модов на GitHub: ставятся только кнопкой, пока ты не нажал, ничего не перезагружается.
  check(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", [`${appHome()}/mods/ygg-status/update.sh`, "check"], { timeout: 30000 });
        const u = JSON.parse(r.stdout || "null");
        if (u && JSON.stringify(u) !== JSON.stringify(this.upd)) { this.upd = u; cx.notify(); }
      } catch {}
    });
  }

  update(cx) {
    if (this.updating) return;
    this.updating = true;
    cx.notify();
    cx.spawn(async (cx) => {
      // После установки этот мод перезагрузится сам; если в нём ничего не поменялось — снимаем кнопку здесь.
      await exec("sh", [`${appHome()}/mods/ygg-status/update.sh`, "apply"], { timeout: 120000 }).catch(() => {});
      this.updating = false;
      this.upd = null;
      cx.notify();
    });
  }

  fetch(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("env", [`HERDR_APP_HOME=${appHome()}`, "sh", "-c", RUN, `${appHome()}/mods/ygg-panel/collect.mjs`, "", "", "", "limits"], { timeout: 15000 });
        const l = JSON.parse(r.stdout || "null");
        const key = (x) => JSON.stringify(x, (k, v) => (k === "at" ? undefined : v));
        if (l && key(l) !== key(this.limits)) { this.limits = l; cx.notify(); }
      } catch {}
    });
  }

  hint() {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    return parts ? parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("") : "commands";
  }

  // Полоска: заливка — израсходовано; белая засечка — сколько ушло бы к этому моменту при ровной трате до сброса.
  // Заливка нейтральная (агента различает цветной логотип), жёлтая — правее засечки больше чем на 15 пунктов или от 90%:
  // при таком темпе до сброса не хватит.
  meter(id, name, r, t) {
    const pace = r.resetAt && r.minutes ? Math.min(100, Math.max(0, 100 - ((r.resetAt * 1000 - Date.now()) / 60000 / r.minutes) * 100)) : null;
    const hot = r.pct >= 90 || (pace != null && r.pct - pace > 15);
    const color = hot ? YELLOW : t.muted;
    const W = 40;
    const track = div().relative().w(W).h(4).rounded(2).bg(t.border)
      .child(div().absolute().left(0).top(0).h(4).rounded(2).w((W * Math.min(r.pct, 100)) / 100).bg(color))
      .when(pace != null, (el) => el.child(div().absolute().top(-3).h(10).w(1.5).left(Math.min(W - 1.5, (W * pace) / 100)).bg(t.foreground)));
    const tip = `${name}, ${r.key === "5h" ? "5 часов" : r.key === "W" ? "неделя" : r.label}: израсходовано ${r.pct}%`
      + (pace != null ? `, по ровному темпу было бы ${Math.round(pace)}%` : "")
      + (r.resetAt ? `. Сброс ${when(r.resetAt)}` : "") + (r.note ? `, осталось ${r.note}` : "") + (r.hint ? `. ${r.hint}` : "") + ". Клик — лимиты в панели";
    return h_flex().id(`lim-${id}-${r.key}`).gap(5).items_center().cursor_pointer().tooltip(tip).on_click(() => this.open())
      .child(div().text_size(11).text_color(t.muted).child(r.key))
      .child(track)
      .child(div().text_color(hot ? YELLOW : t.foreground).child(`${r.pct}%`))
      .when(Boolean(r.resetAt), (el) => el.child(div().text_size(11).text_color(t.dim).child(left(r.resetAt))))
      .when(Boolean(r.note), (el) => el.child(div().text_size(11).text_color(t.dim).child(r.note)));
  }

  open() { run("layout.show", { id: "panel" }); run("layout.select", { stack: "panel-body", child: "summary" }); }

  agent(kind, L, t, showName = false) {
    const rows = (L?.rows ?? []).filter((r) => r.main);
    if (!rows.length && L?.credits == null && !showName) return null;
    const id = L?.id ? `${kind}-${L.id}` : kind;
    const name = showName ? [NAME[kind], L?.name, L?.plan].filter(Boolean).join(" · ") : NAME[kind];
    return h_flex().gap(10).items_center()
      .child(image(`mods/ygg-sidebar/icons/${kind === "deepseek" ? "deepseek-badge" : kind}.svg`).size(12))
      .when(showName, (el) => el.child(div().id(`limit-name-${id}`).max_w(82).truncate().tooltip(name).child(L?.name)))
      .when(showName && !rows.length, (el) => el.child(div().id(`limit-miss-${id}`).text_color(t.dim).tooltip(L?.status ?? "Нет данных").child("—")))
      .children(rows.map((r) => this.meter(id, name, r, t)))
      .when(L?.credits != null, (el) => el.child(h_flex().id(`credits-${kind}`).gap(4).items_center().tooltip(`Кредиты ${NAME[kind]}: ${L.credits}`)
        .child(svg("mods/ygg-status/icons/coins.svg").size(13).text_color(YELLOW)).child(div().text_color(t.foreground).child(String(L.credits)))));
  }

  // Сплит: у каждой панели своя шапка (мод pane) с агентом, сессией и проектом, а в шапке последней — «+» и кнопки
  // правой панели. Верхняя полоса (ygg-tabs) тогда лишняя и прячется; одна панель или развёрнутая — полоса снова на месте.
  // Здесь, а не в ygg-tabs: скрытая полоса сама себя не вернёт, а нижняя строка видна всегда.
  syncTopBar() {
    const tab = spaces().find((s) => s.active)?.tabs?.find((x) => x.active);
    // Скрытый терминал хоста чата — панель вкладки, но не видна: это не сплит (иначе у вкладки чата пропадали полоса
    // и её кнопки «+», сводка, файлы, изменения — пользователь, 08.12.2026).
    const hosts = new Set(terminals().filter((x) => x.labels?.["herdr-chat.role"] === "host").map((x) => x.address));
    const ps = tab ? panes().filter((p) => p.tab === tab.id && !hosts.has(p.terminal)) : [];
    const split = ps.length > 1 && !ps.some((p) => p.zoomed);
    const find = (n) => (n?.id === "tabs" ? n : (n?.children ?? []).map(find).find(Boolean) ?? null);
    const bar = find(layout());
    if (bar && Boolean(bar.hidden) !== split && Date.now() - (this.barAt ?? 0) > 400) { this.barAt = Date.now(); run(split ? "layout.hide" : "layout.show", { id: "tabs" }); }
  }

  render() {
    if (props()?.routines) return this.routinesView(theme());
    this.syncTopBar();
    const t = theme(), L = this.limits ?? {};
    const profiles = L.claudeProfiles ?? [];
    const groups = [
      this.agent("claude", L.claude, t, profiles.length > 0),
      ...profiles.map((profile) => this.agent("claude", profile, t, true)),
      ...["codex", "deepseek"].map((k) => this.agent(k, L[k], t)),
    ].filter(Boolean);
    const sep = () => div().w(1).h(14).bg(t.border);
    // Настройки — одна шестерёнка слева: в окне и Herdr, и добавить машину. Точка — готово обновление Herdr.
    const gear = h_flex().id("settings").relative().size(22).items_center().justify_center().rounded(5).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Настройки. Клик — открыть настройки")
      .on_click(() => openOverlay({ mod: "ygg-settings", kind: "dialog", width: 640, height: 560 }))
      .child(svg("mods/ygg-sidebar/icons/settings.svg").size(14).text_color(t.muted))
      .when(Boolean(updates()?.app?.ready), (el) => el.child(div().absolute().top(2).right(2).size(6).rounded_full().bg(t.accent)));
    const n = this.upd?.behind ?? 0;
    const tipUpd = `Обновление интерфейса: ${n} ${n % 10 === 1 && n % 100 !== 11 ? "изменение" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "изменения" : "изменений"}`
      + `${this.upd?.log?.length ? `\n${this.upd.log.map((x) => `• ${x.split(":")[0]}`).join("\n")}` : ""}`
      + "\nКлик — поставить. Панели перезагрузятся: допиши сообщение до клика";
    const upd = n > 0 || this.updating ? h_flex().id("ygg-update").h(20).px(8).gap(5).items_center().rounded(10).cursor_pointer()
      .bg(alpha(t.accent, 0.18)).text_color(t.accent).hover((s) => s.bg(alpha(t.accent, 0.28)))
      .tooltip(this.updating ? "Ставлю обновление" : tipUpd).on_click((_e, cx) => this.update(cx))
      .child(svg("mods/ygg-status/icons/download.svg").size(12)).child(this.updating ? "Обновляю…" : "Обновить") : null;
    const routines = this.routineChip(t);
    return h_flex().size_full().pl(8).pr(14).gap(14).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(gear)
      .when(Boolean(upd), (el) => el.child(upd))
      .when(Boolean(routines), (el) => el.child(routines))
      .child(div().flex_1())
      .children(groups.flatMap((g, i) => (i ? [sep(), g] : [g])))
      .when(groups.length > 0, (el) => el.child(sep()))
      .child(div().id("palette").text_color(t.dim).cursor_pointer().tooltip("Палитра команд. Клик — открыть").on_click(() => run("app.palette")).child(this.hint()));
  }
}
