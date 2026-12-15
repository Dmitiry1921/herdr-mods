import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, terminals, run, openOverlay, theme, window, shared, layout, settings, exec, appHome } from "herdr";
import { randomBytes } from "crypto";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_p, cx) {
    this.pressed = null;
    // Ждём конца хода (кнопка «Откроется после хода…»): проверять и без событий окна — конец хода виден по файлу.
    cx.timer.every(2000, (cx) => { if (this.after || this.ended) cx.notify(); });
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // Сессия агента в терминале вкладки: вид, id и файл истории (ищется один раз на id).
  chatTarget(cur, kind) {
    const term = terminals().find((x) => x.labels?.["herdr.tab"] === cur.id && x.state === "live" && x.labels?.["herdr-chat.role"] !== "host");
    if (!term || !kind) return null;
    const argv = (term.argv ?? []).join(" "), UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
    const id = term.labels?.["ygg.parked"] ?? argv.match(new RegExp(kind === "claude" ? `--(?:session-id|resume)[ =]${UUID}` : `\\bresume\\b.*?${UUID}`))?.[1];
    if (!id) return null;
    // История: у Claude — в папке любого аккаунта (основной ~/.claude и аккаунты Herdr data/ygg-settings/claude/<id>):
    // искали только в основном, и сессия другого аккаунта «не сохраняла историю». Не нашлась — ещё раз через 5 с:
    // у только что начатой сессии файла ещё нет, а «нет» запоминалось навсегда (пользователь, 07.12.2026).
    this.hist ??= {};
    this.histAt ??= {};
    if (!(id in this.hist) || (this.hist[id] === null && Date.now() - (this.histAt[id] ?? 0) > 5000)) {
      if (!(id in this.hist)) this.hist[id] = undefined;
      this.histAt[id] = Date.now();
      const find = kind === "claude" ? 'ls "$HOME"/.claude/projects/*/"$0".jsonl "$1"/data/ygg-settings/claude/*/projects/*/"$0".jsonl 2>/dev/null | head -1'
        : 'ls "$HOME"/.codex/sessions/*/*/*/rollout-*-"$0".jsonl 2>/dev/null | head -1';
      exec("sh", ["-c", find, id, appHome()]).then((r) => { this.hist[id] = r.stdout.trim() || null; }).catch(() => { this.hist[id] = null; });
    }
    // Занят — только пока агент работает (ход идёт). Ждёт тебя (диалог Claude, вопрос) или упал с ошибкой (кончился
    // лимит) — можно: чат продолжит ту же сессию, открытый в терминале диалог пропадёт (пользователь, 07.12.2026:
    // кнопка гасла на диалоге «Autocompact» и на «weekly limit»). Состояние — у самого терминала (terminals(): слово).
    const st = (typeof term.status === "string" ? term.status : term.status?.state) ?? cur.status;
    const busy = st === "working" && !(kind === "claude" && this.turnEnded(this.hist[id]));
    return { kind, id, cwd: term.cwd, file: this.hist[id], busy, asking: st === "blocked", address: term.address };
  }

  // Herdr держит «работает», пока у Claude Code жива фоновая команда («1 shell still running»), хотя ход кончился:
  // кнопка «Откроется после хода…» так и не открывала чат (пользователь, 15.12.2026). Конец хода — по файлу сессии:
  // последняя запись хода `system turn_duration` или ответ со stop_reason end_turn. Перечитывается раз в 3 с.
  turnEnded(file) {
    if (!file) return false;
    const e = (this.ended ??= {})[file];
    if (!e || Date.now() - e.at > 3000) {
      this.ended[file] = { at: Date.now(), v: e?.v ?? false };
      exec("sh", ["-c", `tail -c 262144 "$0" | grep -E '"type":"(user|assistant|system)"' | tail -1`, file]).then((r) => {
        let v = false;
        try { const x = JSON.parse(r.stdout); v = (x.type === "system" && x.subtype === "turn_duration") || (x.type === "assistant" && x.message?.stop_reason === "end_turn"); } catch {}
        this.ended[file] = { at: Date.now(), v };
      }).catch(() => {});
    }
    return e?.v ?? false;
  }

  toChat(p) {
    run("tab.new", { space: p.space, name: p.name, mod: "chat", props: { chat: `c-${randomBytes(4).toString("hex")}`, provider: p.kind, cwd: p.cwd, session: p.file } });
    run("tab.close", { id: p.tab, confirmed: true });
  }

  // Отложенный переход: ход кончился — открыть чатом. Сессии от Yggdrasil работают почти без пауз, и кнопка была
  // серой всегда (пользователь, 08.12.2026: «сколько можно»). Теперь клик во время хода ждёт его конца.
  pendingChat() {
    const p = this.after;
    if (!p) return;
    const term = terminals().find((x) => x.labels?.["herdr.tab"] === p.tab && x.state === "live" && x.labels?.["herdr-chat.role"] !== "host");
    if (!term) { this.after = null; return; }
    const st = typeof term.status === "string" ? term.status : term.status?.state;
    if (st === "working" && !(p.kind === "claude" && this.turnEnded(p.file))) return;
    this.after = null;
    Promise.resolve().then(() => this.toChat(p));
  }

  chatButton(x, cur, space, t) {
    const ok = Boolean(x.file);
    const waiting = this.after?.tab === cur.id;
    const tip = x.file === undefined ? "Ищу историю сессии"
      : !x.file ? "Чатом не открыть: история этой сессии не сохраняется"
      : waiting ? "Откроется чатом, как только агент закончит ход. Клик ещё раз — прервать ход и открыть сейчас"
      : x.busy ? "Агент работает. Клик — открыть чатом, как только закончит ход (дважды — прервать и открыть сейчас)"
      : x.asking ? "Открыть чатом. Клик — закрыть терминал и продолжить сессию в чате (открытый в терминале вопрос пропадёт)"
      : "Открыть чатом. Клик — закрыть терминал и продолжить эту сессию в чате";
    // Заметная кнопка с подписью: один значок в заголовке терялся.
    return h_flex().id("to-chat").h(24).px(8).gap(5).flex_none().items_center().rounded(6).tooltip(tip).text_size(12.5)
      .border_1().border_color(waiting ? "#d9a53f" : t.border).text_color(waiting ? "#d9a53f" : ok ? t.foreground : t.dim).opacity(ok ? 1 : 0.6)
      .when(ok, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!ok) return;
        const p = { tab: cur.id, space: space.id, name: cur.name, kind: x.kind, cwd: x.cwd, file: x.file };
        if (!x.busy) { this.after = null; return this.toChat(p); }
        // второй клик во время ожидания — прервать ход (Esc агенту), переход случится, как только он остановится
        if (waiting && x.address) exec("sh", ["-c", 'exec "${HC:-$HOME/.local/bin/hc}" interrupt "$0"', x.address]).catch(() => {});
        this.after = p;
        cx.notify();
      })
      .child(svg("mods/ygg-sidebar/icons/chat.svg").size(13)).child(waiting ? "Откроется после хода…" : "Открыть чатом");
  }

  render() {
    this.pendingChat();
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = ["summary", ...(shared("workspace.panels") ?? ["files", "changes"])];
    this.syncPanel(space, panel, body, enabled);
    // ygg: колонка закреплённых разделов сводки рядом с чатом, когда правая панель скрыта.
    const pins = find(root, "pins"), wantPins = Boolean(shared("ygg-panel.prefs")?.pinned?.length) && Boolean(panel?.hidden);
    if (pins && Boolean(pins.hidden) === wantPins && Date.now() - (this.pinsAt ?? 0) > 400) { this.pinsAt = Date.now(); run(wantPins ? "layout.show" : "layout.hide", { id: "pins" }); }
    // ygg: значки без подписей, как в Codex; подсказка «что это» и «Клик — …».
    const TIPS = { summary: "Сводка: контекст, лимиты, коннекторы", files: "Файлы проекта", changes: "Изменения в git" };
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).size(28).flex_none().items_center().justify_center().rounded(6)
        .tooltip(`${TIPS[id] ?? label}. Клик — ${on ? "скрыть панель" : "показать справа"}`)
        .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(15));
    };
    // ygg: вместо ряда вкладок — заголовок текущей сессии (переключение в левой панели).
    const cur = shown[active];
    const lead = cur && (panes().find(p => p.tab === cur.id && p.program?.agent) ?? panes().find(p => p.tab === cur.id));
    const term = cur && terminals().find(x => x.labels?.["herdr.tab"] === cur.id);
    const sig = `${term?.labels?.["herdr-chat.provider"] ?? ""} ${term?.labels?.["ygg.kind"] ?? ""} ${term?.report?.app ?? ""} ${lead?.program?.key ?? ""} ${(term?.argv ?? []).join(" ")}`;
    const kind = /codex/.test(sig) ? "codex" : /claude/.test(sig) ? "claude" : /deepseek|\bdsh/.test(sig) ? "deepseek" : null;
    // ygg: агент, запущенный в терминале, можно перевести в чат: терминал закрывается, та же сессия продолжается чатом.
    const toChat = cur && !space?.machine && !panes().some((p) => p.tab === cur.id && p.mod === "chat") ? this.chatTarget(cur, kind) : null;
    const title = cur ? h_flex().id("ygg-title").min_w(0).gap(8).items_center().text_size(13.5).text_color(t.foreground)
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); if (e.click_count === 2) run("tab.rename", { id: cur.id }); })
      .tooltip("Текущая сессия. Двойной клик — переименовать")
      .child(kind ? image(`mods/ygg-sidebar/icons/${kind === "deepseek" ? "deepseek-badge" : kind}.svg`).size(16) : svg("icons/shell.svg").size(15).text_color(t.muted))
      .child(div().min_w(0).truncate().font_medium().child(label(cur, lead)))
      .child(div().flex_none().text_color(t.dim).child(space?.name ?? ""))
      .when(Boolean(toChat), (el) => el.child(this.chatButton(toChat, cur, space, t))) : div();
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().flex_1().min_w(0).h_full().items_center().px(6).child(title))
      .child(button("tab-new", svg("mods/ygg-new/icons/plus.svg").size(15), () => openOverlay({ mod: "ygg-new", kind: "dialog", frame: "none", width: 720, height: 430, props: { spaces: space ? [space.id] : [] } }))
        .id("tab-new").tooltip("Новая сессия. Клик — выбрать агента, модель и где запускать"))
      .child(panelButton("summary", "Сводка", "mods/ygg-panel/icons/panel.svg"))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
