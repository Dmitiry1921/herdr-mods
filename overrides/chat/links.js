// Плашка над полем ввода: с чем связана сессия чата. Рабочее (задачи Jira, PR, тесты, Jenkins, стейдж, контекст, Loop,
// Kibana) у Yggdrasil, личное (PR и задачи GitHub) у Ariadne. Перенос плашки мода Yggdrasil в Claude
// (jira-claude-board/mod/yggdrasil/hooks/register.tsx «AbovePrompt» и look.ts): та же строка-шапка, те же значки, тона
// и подсказки, «⌄» раскрывает список по три строки на группу (пользователь, 07.12.2026: «мне нужен абсолютно весь этот
// дизайн»). Данные берёт links.mjs раз в 30 с.
import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, exec } from "herdr";
import { MOD, alpha, icon } from "./util.js";

const RUN = 'n=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1); exec "${n:-node}" "$0" "$@"';
const script = (...args) => exec("sh", ["-c", RUN, `${appHome()}/mods/${MOD}/links.mjs`, ...args], { timeout: 10000 });
// Тона значков мода Yggdrasil (look.ts TONE): средние, читаются и на светлой, и на тёмной теме
const TONE = { ok: "#1a9463", warn: "#a87a06", bad: "#dc4136", plain: "#7d8798", link: "#3a7aea" };
// Текст ссылок и статуса «в работе» — светлее значков: так их рисует Claude на тёмной теме (подчёркнутые, #7aa7ef)
const LINK = "#7aa7ef";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EVERY = 30000;
const MAX = 3;

// id сессии из файла транскрипта: <uuid>.jsonl у Claude, rollout-<время>-<uuid>.jsonl у Codex
export function sessionIdOf(file) {
  const base = String(file ?? "").split("/").pop() ?? "";
  return base.match(UUID)?.at(-1) ?? null;
}

export const openUrl = (url) => { script("open", url).catch(() => {}); };

// ---- то же, что look.ts ----

// Jira: статус заглавными, цвет по категории (серый не начата, синий в работе, зелёный готова), без плашки
function lozenge(task, t) {
  const text = (task.status || "—").toUpperCase();
  const color = task.done || task.statusColor === "done" ? TONE.ok
    : task.statusColor === "new" || (task.statusColor !== "indeterminate" && /^(open|to do|backlog|new|reopened|wait for)/i.test(task.status ?? "")) ? t.muted
      : LINK;
  return div().flex_none().text_size(12).font_bold().text_color(color).child(text);
}

// сигналы PR (бот, ветка от целевой, сборка): значок, тон, подсказка, короткая подпись только для того, что надо делать
function prSignals(p) {
  const out = [];
  const ob = p.openBlocker ?? 0, om = p.openMajor ?? 0;
  const was = p.blocker || p.major ? `: было ${p.blocker} blocker, ${p.major} major, все закрыты` : "";
  if (p.bot === "NOT_A_REVIEWER") out.push({ icon: "bot", tone: "plain", text: "Бота нет в ревьюерах, ревью не было\nПридёт при переводе в Code Review" });
  else if (ob + om > 0) out.push({ icon: "bot", tone: "bad", text: `Незакрытые замечания бота: ${ob} blocker, ${om} major${p.stale ? " (ревью прошлого коммита)" : ""}`, label: `${ob} blocker · ${om} major` });
  else if (!p.reviewed) out.push({ icon: "bot", tone: "plain", text: "Бот ещё не ревьюил" });
  else if (p.stale) out.push({ icon: "bot", tone: "warn", text: `Бот не смотрел последний коммит${was}\nНовое ревью придёт при переводе в Code Review` });
  else if (p.bot === "NEEDS_WORK") out.push({ icon: "bot", tone: "bad", text: "Бот просит доработать" });
  else out.push({ icon: "bot", tone: "ok", text: `Бот: замечаний нет${was}` });
  if (p.conflicted) out.push({ icon: "git-branch", tone: "bad", text: `Конфликт с ${p.target}` });
  else if (p.behind) out.push({ icon: "git-branch", tone: "warn", text: `Ветка отстаёт: ${p.behind >= 100 ? "100+" : p.behind} коммит. за ${p.target}` });
  else out.push({ icon: "git-branch", tone: "ok", text: `Ветка свежая от ${p.target || "master"}` });
  const builds = p.builds ?? [];
  if (builds.includes("FAILED")) out.push({ icon: "build", tone: "bad", text: "Сборка упала" });
  else if (builds.includes("INPROGRESS")) out.push({ icon: "build", tone: "warn", text: "Сборка идёт", spin: 1400 });
  else if (builds.length) out.push({ icon: "build", tone: "ok", text: "Сборка прошла" });
  return out;
}
const worstOf = (p) => { const tones = prSignals(p).map((x) => x.tone); return tones.includes("bad") ? "bad" : tones.includes("warn") ? "warn" : "ok"; };

// тред Loop: откуда (канал, закрытый канал, личка, группа) и есть ли ответы
const KIND = { channel: ["hash", "канал"], private: ["lock", "закрытый канал"], dm: ["user", "DM"], group: ["users", "группа"] };
const threadKind = (x) => KIND[x.kind ?? "channel"] ?? KIND.channel;
const threadLabel = (x) => `${x.where}${x.author ? ` · @${x.author}` : ""}`;
function threadReplies(x) {
  const n = x.replies ?? 0;
  if (!n) return "сообщение";
  const m10 = n % 10, m100 = n % 100;
  return `тред · ${n} ${m10 === 1 && m100 !== 11 ? "ответ" : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "ответа" : "ответов"}`;
}

// автотесты в sandbox
const DEV_STATUS = /in progress|reopen|code review|в работе|ревью/i;
const STALE_RUN = "Прогон был до последнего коммита: новый код автотестами не проверен";
const NOT_RUN = "Автотесты в sandbox не запускались\nPR есть, прогона в QA-консоли за две недели нет";
const RUN_STATE = { queued: "в очереди", provisioning: "готовится стенд", running: "идёт", done: "прошёл", failed: "упал", aborted: "остановлен" };
const launchTone = (l) => (l.state === "failed" ? "bad" : l.state === "done" ? "ok" : l.state === "aborted" ? "plain" : "warn");
function staleRun(l, prs, key = "") {
  const own = key ? prs.filter((p) => p.branch?.toUpperCase().startsWith(key.toUpperCase())) : [];
  return ["done", "failed", "aborted"].includes(l.state) && Date.parse(l.createdAt) < Math.max(0, ...(own.length ? own : prs).map((p) => p.pushedAt ?? 0));
}
function launchLine(l, now = Date.now()) {
  const r = l.results;
  const counts = r ? ` · ✓ ${r.passed}${r.failed ? ` ✕ ${r.failed}` : ""}${r.broken ? ` ⚠ ${r.broken}` : ""} из ${r.total}` : "";
  const ms = (l.endedAt ? Date.parse(l.endedAt) : now) - Date.parse(l.startedAt ?? l.createdAt);
  const m = Math.max(1, Math.round(ms / 60000));
  const took = l.state === "queued" || !Number.isFinite(ms) ? "" : ` · ${m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ""}`}`;
  return `${RUN_STATE[l.state] ?? l.state}${counts}${took} · ${l.env} · ${l.branch} · ${String(l.actor ?? "").split("@")[0]}`;
}

// стейдж: сервер; создаётся или удаляется — дышит жёлтым, готов — зелёный (жёлтый в последние полчаса)
const hrs = (ms) => (ms < 3600000 ? `${Math.max(1, Math.round(ms / 60000))} мин` : `${(ms / 3600000).toFixed(1).replace(".0", "")} ч`);
function stageState(s, now = Date.now()) {
  if (s.status === "gone") return { tone: "plain", moving: false, word: "удалён" };
  if (s.run && (s.status === "creating" || s.status === "destroying")) return { tone: "warn", moving: true, word: s.status === "creating" ? "создаётся" : "удаляется" };
  if (s.status === "creating") return s.lastRun?.status === "failed" ? { tone: "bad", moving: false, word: "создание упало" } : { tone: "warn", moving: false, word: "не достроен" };
  if (s.status === "ready") return s.expiresAt && s.expiresAt - now < 1800000 ? { tone: "warn", moving: false, word: `готов, истекает через ${hrs(s.expiresAt - now)}` } : { tone: "ok", moving: false, word: "готов" };
  return { tone: "plain", moving: false, word: s.status };
}
const stageLine = (s, now = Date.now()) => `${s.id} · ${stageState(s, now).word}${s.status !== "gone" && s.expiresAt ? ` · ещё ${hrs(Math.max(0, s.expiresAt - now))}` : ""} · ${s.branch} · ${String(s.createdBy ?? s.owners?.[0] ?? "").split("@")[0]}`;
const RANK = { bad: 0, warn: 1, ok: 2, plain: 3 };
const mainStage = (list) => [...(list ?? [])].sort((a, b) => RANK[stageState(a).tone] - RANK[stageState(b).tone])[0];

// джобы Jenkins: колокольчик дворецкого
const JK_WORD = { running: "идёт", ok: "прошла", bad: "упала", aborted: "остановлена", unknown: "состояние неизвестно" };
const JK_TONE = { running: "warn", ok: "ok", bad: "bad", aborted: "plain", unknown: "plain" };
const jenkinsLine = (j) => `${j.name}${j.number ? ` #${j.number}` : ""} · ${JK_WORD[j.state] ?? j.state}${j.params ? ` · ${j.params}` : ""}`;
const mainJob = (list) => [...(list ?? [])].sort((a, b) => RANK[JK_TONE[a.state] ?? "plain"] - RANK[JK_TONE[b.state] ?? "plain"] || b.at - a.at)[0];

// сохранённый контекст основной задачи: мозг, цвет — состояние
function contextMark(c) {
  if (!c || (!c.savedAt && !c.askedAt)) return null;
  const when = c.savedAt ? new Date(c.savedAt).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  const saved = c.savedAt ? `сохранён ${when}${c.why ? `, ${c.why}` : ""} · решений: ${c.decisions}` : "ещё не сохранялся";
  const notes = c.notes?.length ? `\nзамечания:\n${c.notes.join("\n")}` : "";
  if (c.askedAt) return { tone: "warn", tip: `Сессию попросили сохранить контекст задачи${c.askedWhy ? ` (${c.askedWhy})` : ""}\nКонтекст задачи ${saved}${notes}` };
  if (c.problems?.length) return { tone: "bad", tip: `Сохранение контекста сломано\n${c.problems.join("\n")}\nКонтекст задачи ${saved}${notes}` };
  return { tone: "ok", tip: `Контекст задачи ${saved}${notes}` };
}

// Kibana: доступ агента к логам по каждому окружению
const KIBANA_TONE = { ok: "ok", dead: "bad", unknown: "plain" };
function kibanaTip(e) {
  const where = `Kibana ${e.env} (${String(e.host).replace(/^https:\/\//, "")})`;
  if (e.state === "ok") return `${where}: агент читает логи\nКлик по имени: открыть Kibana`;
  if (e.state === "unknown") return `${where}: не ответила (нет VPN?), проверка раз в 5 минут\nКлик по имени: открыть Kibana`;
  return `${where}: ${e.why}, агент не прочитает логи\nОбнови куку ${e.auth} в Keychain (tokens/kibana) или в ~/.config/ott/.env\nКлик по имени: открыть Kibana, взять новую куку`;
}

// ожидание ответа в Loop
const clock = (at, now) => {
  const d = new Date(at), hm = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  return new Date(now).toDateString() === d.toDateString() ? hm : `${d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} ${hm}`;
};
function waitNext(w, now = Date.now()) {
  if (w.state === "paused") return "";
  if (w.next <= now) return "сейчас";
  const m = Math.max(1, Math.round((w.next - now) / 60000));
  return m < 60 ? `${m} мин` : `${Math.round(m / 60)} ч`;
}
function waitTip(w, now = Date.now()) {
  const when = `написано ${clock(w.at, now)}${w.news ? ` · последний ответ ${clock(w.news, now)}` : ""}`;
  return w.state === "paused"
    ? `Ответ в Loop: слежение на паузе\n${w.where} · ${when}`
    : `Жду ответа в Loop — Yggdrasil следит и разбудит сессию\n${w.where} · ${when}\nследующая проверка ${waitNext(w, now) === "сейчас" ? "сейчас" : `через ${waitNext(w, now)}`}`;
}

const GH_STATE = { open: ["ok", "открыт"], draft: ["plain", "черновик"], merged: ["link", "влит"], closed: ["bad", "закрыт"] };

export class Links {
  constructor() { this.id = null; this.data = null; this.at = 0; this.busy = 0; this.open = false; this.beat = 0; }

  // из render: новый id или устаревшие данные — запрос в фоне; раз в 30 с сам будит себя. Флаги — время, а не да/нет:
  // перезагрузка мода обрывает фоновые задачи, и булев флаг остался бы поднятым навсегда.
  tick(file, cx) {
    const id = sessionIdOf(file), now = Date.now();
    if (id !== this.id) { this.id = id; this.data = null; this.at = 0; }
    if (now - this.beat > EVERY * 2) {
      this.beat = now;
      cx.spawn(async (cx) => { for (;;) { await cx.sleep(EVERY); this.beat = Date.now(); if (this.id) this.load(cx, true); } });
    }
    if (id && now - this.at > EVERY) this.load(cx);
  }

  load(cx, quiet = false) {
    if (!this.id || Date.now() - this.busy < 15000) return;
    this.busy = Date.now();
    const id = this.id;
    cx.spawn(async (cx) => {
      try {
        const r = await script("get", id);
        const d = JSON.parse(r.stdout || "null");
        if (d && id === this.id && JSON.stringify(d) !== JSON.stringify(this.data)) { this.data = d; cx.notify(); }
      } catch {}
      this.at = Date.now();
      this.busy = 0;
      if (!quiet) cx.notify();
    });
  }

  wait(postId, action, cx) {
    cx.spawn(async (cx) => { try { await script("wait", postId, action); } catch {} this.at = 0; this.load(cx); });
  }

  view(t) {
    const w = this.data?.work, p = this.data?.personal;
    const tasks = w?.tasks ?? [], prs = w?.prs ?? [], threads = w?.threads ?? [], waits = w?.waits ?? [];
    const gh = p?.prs ?? [], issues = p?.issues ?? [];
    if (!tasks.length && !threads.length && !gh.length && !issues.length) return null;
    const now = Date.now();
    let n = 0; // id элементов с подсказкой: уникальные в пределах плашки
    const dot = () => div().flex_none().px(2).text_color(t.dim).child("·");
    const cap = (text, color = t.dim) => div().flex_none().text_size(12).text_color(color).child(text);
    const capFill = (text) => div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(text);
    // ссылка как в Claude: светло-синяя и подчёркнутая; под мышью ярче
    const link = (url, label, color = LINK) => div().id(`ln-${n++}`).flex_none().text_color(color).underline().cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).on_click((_e, _cx) => openUrl(url)).child(label);
    // значок с подсказкой «что это»; anim: spin — крутится (сборка, 1,4 с), breathe — дышит (идёт, создаётся, 1,6 с),
    // flask — колба идущего прогона, как на карточке доски: жидкость пульсирует, вся колба дышит. Анимации — свои у GPUI
    // (Herdr рисует нативно, SVG-анимацию <animate> из мода Claude он не исполняет): вращение, прозрачность, размер, место.
    const mark = (name, tone, tip, size = 15, anim = null) => {
      const color = TONE[tone] ?? tone;
      let el = svg(`mods/${MOD}/icons/${name}.svg`).size(size).flex_none().text_color(color);
      if (anim === "spin") el = el.spin(1400);
      const box = div().id(`mk-${n++}`).relative().flex_none().flex().items_center().child(el).when(Boolean(tip), (e) => e.tooltip(tip));
      if (anim === "flask") {
        // жидкость в нижней трети колбы (look.ts launchIcon: M7 15h10l2.5 4.6… в поле 24×24)
        const k = size / 24;
        box.child(div().absolute().left(Math.round(5 * k)).top(Math.round(15 * k)).w(Math.round(14 * k)).h(Math.max(2, Math.round(5.5 * k))).rounded(1)
          .bg(color).loop("opacity", { from: 0.25, to: 0.7, period: 1600 }));
      }
      return anim === "breathe" || anim === "flask" ? box.loop("opacity", { from: 0.3, to: 1, period: 1600 }) : box;
    };
    const img = (path, tip, size = 14, round = false) => (path
      ? div().id(`im-${n++}`).flex_none().when(Boolean(tip), (e) => e.tooltip(tip)).child(image(path).size(size).when(round, (e) => e.rounded(size / 2)))
      : null);
    const loopMark = () => div().id(`loop-${n++}`).flex_none().tooltip("Loop").child(image(`mods/${MOD}/icons/loop.png`).size(15));
    const group = () => h_flex().flex_none().gap(6).items_center();
    const row = () => h_flex().w_full().min_w(0).gap(8).items_center();
    const taskMarks = (x) => [img(x.typeImg, x.issueType || "задача", 16), x.priorityImg ? img(x.priorityImg, `приоритет ${x.priority ?? ""}`, 16) : null].filter(Boolean);

    const main = tasks.find((x) => x.primary) ?? tasks[0];
    const others = [...tasks.filter((x) => x !== main), ...(w?.linked ?? [])];
    const lead = main ? undefined : threads[0];
    const rest = threads.filter((x) => x !== lead);
    const prTone = prs.some((x) => worstOf(x) === "bad") ? "bad" : prs.some((x) => worstOf(x) === "warn") ? "warn" : "ok";
    const worstSig = prs.flatMap(prSignals).find((x) => x.tone === prTone && prTone !== "ok");
    const runs = w?.sandbox ?? [];
    const stage = mainStage(w?.stages);
    const job = mainJob(w?.jenkins);
    const ctx = contextMark(w?.context);
    const stands = w?.stands ?? [];
    const standsLine = stands.length ? `\nстенды Jenkins: ${stands.join(", ")} (закреплены за тестировщиками)` : "";
    const shared = w?.shared ?? [];
    const devRun = Boolean(main?.devTesting) && Boolean(w?.sandbox) && prs.length > 0 && DEV_STATUS.test(main?.status ?? "");
    const kib = w?.kibana?.envs ?? [];
    const kibDead = kib.filter((e) => e.state === "dead");
    const loose = waits.filter((x) => !lead || x.threadKey !== lead.key);
    const hasMore = others.length + prs.length + rest.length + runs.length + waits.length + kib.length + (lead?.text ? 1 : 0) + gh.length + issues.length > 0;

    const waitMark = (x, size = 13) => mark(x.state === "paused" ? "pause" : "eye", x.state === "paused" ? "plain" : "link", `${waitTip(x, now)}\n⏸ — пауза, ▶ — продолжить, ✕ — не ждать`, size);
    const threadHead = (x, withLoop = false) => {
      const [kIcon, kWord] = threadKind(x);
      const wt = waits.find((y) => y.threadKey === x.key);
      return h_flex().flex_1().min_w(0).gap(4).items_center()
        .when(withLoop, (e) => e.child(loopMark()))
        .child(img(x.avatarImg, x.author ? `@${x.author}` : x.where, 16, true))
        .child(link(x.url, threadLabel(x)))
        .child(mark(kIcon, "plain", kWord, 12))
        .child(capFill(`${x.kind === "dm" || x.kind === "group" ? "" : `${kWord} · `}${threadReplies(x)}`))
        .when(Boolean(wt), (e) => e.child(waitMark(wt)));
    };

    // шапка: основная задача, затем значки состояния через «·», стрелка раскрытия всегда у правого края
    const head = h_flex().w_full().min_w(0).gap(10).items_center()
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .when(Boolean(main), (e) => e.child(h_flex().flex_1().min_w(0).gap(8).items_center()
          .children(main ? taskMarks(main) : [])
          .child(main ? link(main.url, main.key) : div())
          .child(main ? lozenge(main, t) : div())
          .when(Boolean(main?.summary), (e) => e.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(main.summary)))
          .when(tasks.length > 1, (e) => e.child(cap(`+${tasks.length - 1}`)))
          .when(Boolean(w?.closed), (e) => e.child(cap(`· ${w.closed} закрыт.`)))))
        .when(prs.length > 0, (e) => e.child(group().when(Boolean(main), (g) => g.child(dot()))
          .child(mark("bitbucket", "link", `Pull requests: ${prs.length}`))
          .when(prs.length > 1, (g) => g.child(cap(String(prs.length), TONE[prTone])))
          .when(Boolean(worstSig), (g) => g.child(mark(worstSig.icon, worstSig.tone, worstSig.text, 15, worstSig.spin ? "spin" : null)))))
        .when(Boolean(runs[0]) || devRun, (e) => e.child(group().child(dot())
          .child(!runs[0] ? mark("flask-off", "warn", NOT_RUN)
            : devRun && staleRun(runs[0], prs, main?.key) ? mark("flask-off", "warn", `${STALE_RUN}\nпоследний: ${launchLine(runs[0], now)}`)
              : mark("flask", launchTone(runs[0]), `Sandbox · автотесты ${launchLine(runs[0], now)}`, 15, launchTone(runs[0]) === "warn" ? "flask" : null))))
        .when(shared.length > 0, (e) => e.child(group().child(dot())
          .child(mark("users", "warn", `Стенд Jenkins нужен не только этой сессии\n${shared.map((x) => `${x.sandbox}: ещё «${x.title || x.sessionId}»`).join("\n")}`))
          .child(link(shared[0]?.openUrl, shared[0]?.sandbox ?? ""))))
        .when(!job && stands.length > 0, (e) => e.child(group().child(dot()).child(mark("bell", "plain", `Jenkins: сессия работала со стендами${standsLine}`))))
        .when(Boolean(job), (e) => e.child(group().child(dot())
          .child(mark("bell", JK_TONE[job.state] ?? "plain", `Jenkins: джобы сессии\n${(w?.jenkins ?? []).map(jenkinsLine).join("\n")}${standsLine}`, 15, job.state === "running" ? "breathe" : null))
          .child(link(job.url, job.number ? `#${job.number}` : job.name))))
        .when(Boolean(ctx), (e) => e.child(group().child(dot()).child(mark("brain", ctx.tone, ctx.tip))))
        .when(Boolean(stage), (e) => {
          const st = stageState(stage);
          return e.child(group().child(dot())
            .child(mark("server", st.tone, `Стейдж ${(w?.stages ?? []).map((s) => stageLine(s)).join("\n")}`, 15, st.moving ? "breathe" : null))
            .child(stage.status !== "gone" ? link(stage.url, stage.id) : cap(stage.id)));
        })
        .when(kibDead.length > 0, (e) => e.child(group().child(dot())
          .child(mark("scroll-text", "bad", `Kibana: агент не прочитает логи\n${kibDead.map(kibanaTip).join("\n\n")}`))))
        .when(Boolean(lead), (e) => e.child(threadHead(lead, true)).when(threads.length > 1, (g) => g.child(cap(`+${threads.length - 1}`))))
        .when(Boolean(main) && threads.length > 0, (e) => e.child(group().child(dot()).child(loopMark())
          .children(threads.slice(0, 3).map((x) => img(x.avatarImg, x.author ? `@${x.author}` : x.where, 16, true)).filter(Boolean))
          .child(cap(String(threads.length)))))
        .when(gh.length > 0 || issues.length > 0, (e) => e.child(group().when(Boolean(main) || prs.length > 0, (g) => g.child(dot()))
          .child(mark("github", t.muted, `GitHub (Ariadne): PR ${gh.length}, задач ${issues.length}`))
          .when(!main && Boolean(gh[0]), (g) => g.child(link(gh[0].url, `#${gh[0].n}`)).child(capFill(gh[0].title || gh[0].repo)))
          .when(Boolean(main) || !gh[0], (g) => g.child(cap(String(gh.length + issues.length)))))))
      // стрелка — кнопка у правого края, как в Claude: рамка под мышью, нажатая — подсвечена
      .when(hasMore, (e) => e.child(div().id("links-toggle").flex_none().w(34).h(28).flex().items_center().justify_center().rounded(8)
        .border_1().border_color(this.open ? alpha(LINK, 0.55) : "transparent").text_color(this.open ? t.foreground : t.muted).cursor_pointer()
        .hover((s) => s.border_color(alpha(t.foreground, 0.25)).text_color(t.foreground))
        .tooltip(this.open ? "Свернуть" : "Подробнее: задачи, PR, тесты, Loop, Kibana")
        .on_click((_e, cx) => { this.open = !this.open; cx.notify(); })
        .child(icon(this.open ? "chevron-up" : "chevron-down", 14))));

    // кнопки ожидания: знаки, подсвеченные при наведении, без рамок
    const btn = (label, color, onClick) => div().id(`wb-${n++}`).flex_none().px(4).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(color)).on_click(onClick).child(label);
    const waitRow = (x, isLead) => row()
      .child(waitMark(x))
      .when(isLead, (e) => e.child(cap(x.state === "paused" ? "Ответ на паузе" : "Жду ответа", TONE.link)))
      .child(link(x.url, x.where))
      .when(Boolean(x.text), (e) => e.child(capFill(`«${x.text}»`)))
      .when(!x.text, (e) => e.child(div().flex_1()))
      .when(x.state === "on", (e) => e.child(mark("timer", "plain", waitTip(x, now), 12)).child(cap(waitNext(x, now))))
      .child(btn(x.state === "paused" ? "▶︎" : "⏸︎", TONE.link, (_e, cx) => this.wait(x.postId, x.state === "paused" ? "resume" : "pause", cx)))
      .child(btn("✕", TONE.bad, (_e, cx) => this.wait(x.postId, "stop", cx)));
    const pending = loose.find((x) => x.state === "on") ?? loose[0];

    const rows = [head];
    // чего ждём — своей строкой под шапкой: длинное название задачи выталкивало это из виду
    if (pending) rows.push(waitRow(pending, true).when(loose.length > 1, (e) => e.child(cap(`+${loose.length - 1}`))));
    if (this.open && hasMore) {
      const more = (k) => (k > MAX ? [cap(`ещё ${k - MAX}`)] : []);
      for (const x of others.slice(0, MAX)) rows.push(row()
        .children(taskMarks(x))
        .child(link(x.url, x.key)).child(lozenge(x, t))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(x.via ? `общий PR ${x.via} · ${x.summary}` : x.summary)));
      rows.push(...more(others.length));
      for (const x of prs.slice(0, MAX)) rows.push(row()
        .child(mark("git-pull-request", "link", "pull request"))
        .child(link(x.url, `${x.repo} #${x.id}`))
        .children(prSignals(x).map((sig) => group().child(mark(sig.icon, sig.tone, sig.text, 15, sig.spin ? "spin" : null))
          .when(Boolean(sig.label), (g) => g.child(cap(sig.label, TONE[sig.tone])))))
        .child(div().flex_1()));
      rows.push(...more(prs.length));
      for (const r of runs.slice(0, MAX)) rows.push(row()
        .child(mark("flask", launchTone(r), `Sandbox · автотесты ${launchLine(r, now)}`, 15, launchTone(r) === "warn" ? "flask" : null))
        .child(link(r.url, r.env))
        .when(Boolean(r.results), (e) => e.child(group()
          .child(cap(`✓ ${r.results.passed}`, TONE.ok))
          .when(Boolean(r.results.failed), (g) => g.child(cap(`✕ ${r.results.failed}`, TONE.bad)))
          .when(Boolean(r.results.broken), (g) => g.child(cap(`⚠ ${r.results.broken}`, TONE.warn)))
          .child(cap(`из ${r.results.total}`))))
        .child(capFill(`${r.branch} · ${String(r.actor ?? "").split("@")[0]}`))
        .when(Boolean(r.allure), (e) => e.child(link(r.allure, "Allure")))
        .when(Boolean(r.testopsUrl), (e) => e.child(link(r.testopsUrl, "TestOps"))));
      rows.push(...more(runs.length));
      if (lead?.text) rows.push(div().w_full().truncate().text_color(t.dim).child(lead.text));
      for (const x of waits.filter((x) => x !== pending).slice(0, MAX)) rows.push(waitRow(x, false));
      for (const x of rest.slice(0, MAX)) rows.push(v_flex().w_full().min_w(0)
        .child(threadHead(x))
        .when(Boolean(x.text), (e) => e.child(div().w_full().truncate().text_color(t.dim).child(x.text))));
      rows.push(...more(rest.length));
      if (kib.length) rows.push(row()
        .child(mark("scroll-text", kibDead.length ? "bad" : "plain", "Kibana: доступ агента к логам\nПроверка раз в 5 минут, при красном раз в минуту и сразу, когда сменилась кука"))
        .children(kib.map((e) => group().child(mark("circle", KIBANA_TONE[e.state] ?? "plain", kibanaTip(e), 12)).child(link(e.host, e.env))))
        .child(div().flex_1()));
      for (const x of gh.slice(0, MAX)) {
        const [tn, word] = GH_STATE[x.state] ?? ["plain", x.state ?? ""];
        rows.push(row()
          .child(mark("git-pull-request", tn, `PR ${word}${x.role === "author" ? " · сессия автор" : " · сессия смотрела"}`))
          .child(link(x.url, `${x.repo.split("/").pop()} #${x.n}`))
          .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(x.title)));
      }
      rows.push(...more(gh.length));
      for (const x of issues.slice(0, MAX)) rows.push(row()
        .child(mark("circle", "plain", `Задача ${x.state ?? ""}`))
        .child(link(x.url, `${x.repo.split("/").pop()} #${x.n}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(x.title)));
      rows.push(...more(issues.length));
    }
    // карточкой в цвет поля ввода, как плашка Claude: свой фон, скругление, воздух между строками
    return v_flex().id("chat-links").w_full().gap(10).pl(16).pr(10).py(10).rounded(14).bg(t.input ?? t.raised)
      .border_1().border_color(alpha(t.foreground, 0.05)).text_size(13.5).children(rows);
  }
}
