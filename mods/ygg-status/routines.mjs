// Повторяющиеся задачи агентов: «Запланированные задачи» Claude (приложение) и автоматизации Codex. Итог — JSON в stdout:
//   [{src, id, name, enabled, schedule, next, last, result, cwd}] — next и last в мс, result: {status, detail, at} | null.
// Claude: расписания в …/Claude/claude-code-sessions/<орг>/<аккаунт>/scheduled-tasks.json (cronExpression или разовое
// fireAt, enabled, lastRunAt), каждый прогон — сессия local_*.json с scheduledTaskId и итогом хода (postTurnSummary).
// Codex: ~/.codex/automations/<id>/automation.toml (rrule, status ACTIVE|PAUSED). Время — местное, как считают сами агенты.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const H = os.homedir();
const CLAUDE = path.join(H, "Library/Application Support/Claude/claude-code-sessions");
const CODEX = path.join(H, ".codex/automations");
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const pad = (n) => String(n).padStart(2, "0");
const hm = (h, m) => `${pad(h)}:${pad(m)}`;
const DAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const days = (set) => {
  const s = [...set].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (s.length === 7) return "ежедневно";
  if (s.join() === "1,2,3,4,5") return "по будням";
  if (s.join() === "6,0") return "по выходным";
  return s.map((d) => DAYS[d]).join(", ");
};

// ---- cron: минута час день месяц день-недели, местное время ----
function field(spec, lo, hi) {
  const out = new Set();
  for (const part of spec.split(",")) {
    const [range, stepS] = part.split("/");
    const step = Number(stepS ?? 1);
    let [a, b] = range === "*" ? [lo, hi] : range.split("-").map(Number);
    if (b === undefined) b = stepS ? hi : a;
    for (let v = a; v <= b; v += step) out.add(v === 7 && hi === 7 ? 0 : v);
  }
  return out;
}
function cron(expr) {
  const [mi, ho, dom, mon, dow] = expr.trim().split(/\s+/);
  const c = { mi: field(mi, 0, 59), ho: field(ho, 0, 23), dom: field(dom, 1, 31), mon: field(mon, 1, 12), dow: field(dow, 0, 7), anyDom: dom === "*", anyDow: dow === "*" };
  const dayOk = (d) => c.mon.has(d.getMonth() + 1) && (c.anyDom && c.anyDow ? true : c.anyDom ? c.dow.has(d.getDay()) : c.anyDow ? c.dom.has(d.getDate()) : c.dom.has(d.getDate()) || c.dow.has(d.getDay()));
  const next = (from) => {
    const d = new Date(from); d.setSeconds(0, 0); d.setMinutes(d.getMinutes() + 1);
    for (let i = 0; i < 400; i++) {
      if (dayOk(d)) for (let h = d.getHours(); h < 24; h++) {
        if (!c.ho.has(h)) continue;
        for (let m = h === d.getHours() ? d.getMinutes() : 0; m < 60; m++) if (c.mi.has(m)) { const r = new Date(d); r.setHours(h, m, 0, 0); return r.getTime(); }
      }
      d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0);
    }
    return null;
  };
  const times = c.mi.size <= 2 && c.ho.size <= 3 ? [...c.ho].flatMap((h) => [...c.mi].map((m) => hm(h, m))).join(", ") : null;
  const text = times && c.anyDom ? `${c.anyDow ? "ежедневно" : days(c.dow)} в ${times}` : expr;
  return { next, text };
}

// ---- RRULE (Codex): FREQ MINUTELY|HOURLY|DAILY|WEEKLY, INTERVAL, BYDAY, BYHOUR, BYMINUTE, COUNT ----
const BYDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
function rrule(rule, anchor) {
  const r = Object.fromEntries(rule.replace(/^RRULE:/, "").split(";").map((x) => x.split("=")));
  const every = Number(r.INTERVAL ?? 1);
  const a = new Date(anchor);
  const hours = r.BYHOUR ? r.BYHOUR.split(",").map(Number) : [a.getHours()];
  const mins = r.BYMINUTE ? r.BYMINUTE.split(",").map(Number) : [a.getMinutes()];
  const wd = r.BYDAY ? new Set(r.BYDAY.split(",").map((d) => BYDAY[d.slice(-2)])) : null;
  const once = r.COUNT === "1";
  if (r.FREQ === "MINUTELY" || r.FREQ === "HOURLY") {
    const ms = every * (r.FREQ === "MINUTELY" ? 60000 : 3600000);
    return { next: (from) => anchor + Math.ceil((from - anchor + 1) / ms) * ms, text: r.FREQ === "MINUTELY" ? `каждые ${every} мин` : every === 1 ? "каждый час" : `каждые ${every} ч` };
  }
  const time = hours.flatMap((h) => mins.map((m) => hm(h, m))).join(", ");
  const day0 = new Date(a); day0.setHours(0, 0, 0, 0);
  const next = (from) => {
    if (once) { const t = new Date(a); t.setHours(hours[0], mins[0], 0, 0); if (t.getTime() < anchor) t.setDate(t.getDate() + 1); return t.getTime() > from ? t.getTime() : null; }
    const d = new Date(Math.max(from, anchor)); d.setHours(0, 0, 0, 0);
    for (let i = 0; i < 800; i++) {
      const n = Math.round((d - day0) / 864e5);
      const ok = r.FREQ === "WEEKLY" ? (wd ?? new Set([a.getDay()])).has(d.getDay()) && Math.floor(n / 7) % every === 0 : n % every === 0;
      if (ok) for (const h of hours) for (const m of mins) { const t = new Date(d); t.setHours(h, m, 0, 0); if (t.getTime() > from) return t.getTime(); }
      d.setDate(d.getDate() + 1);
    }
    return null;
  };
  const text = once ? `разово в ${time}` : r.FREQ === "WEEKLY" ? `${wd ? days(wd) : "еженедельно"} в ${time}` : every === 1 ? `ежедневно в ${time}` : `раз в ${every} дн. в ${time}`;
  return { next, text };
}

const now = Date.now();
const out = [];

// ---- Claude ----
for (const org of ls(CLAUDE)) for (const acc of ls(path.join(CLAUDE, org))) {
  const dir = path.join(CLAUDE, org, acc);
  const st = readJSON(path.join(dir, "scheduled-tasks.json"));
  if (!st?.scheduledTasks?.length) continue;
  // итоги прогонов: сессии, менявшиеся за последние 8 дней (весь архив разбирать долго)
  const runs = new Map();
  for (const f of ls(dir)) {
    if (!/^local_.*\.json$/.test(f)) continue;
    let mt = 0;
    try { mt = fs.statSync(path.join(dir, f)).mtimeMs; } catch { continue; }
    if (now - mt > 8 * 864e5) continue;
    const s = readJSON(path.join(dir, f));
    if (!s?.scheduledTaskId) continue;
    const at = Number(s.lastActivityAt ?? s.createdAt ?? mt);
    const prev = runs.get(s.scheduledTaskId);
    if (prev && prev.at >= at) continue;
    const sum = s.postTurnSummary ?? {};
    runs.set(s.scheduledTaskId, { at, status: sum.status_category ?? null, detail: sum.status_detail || s.turnWrapUp?.description || null, needs: sum.needs_action || null, title: s.title ?? null, running: !s.postTurnSummary && now - at < 30 * 60000,
      session: s.cliSessionId ?? null, cwd: s.cwd ?? null });
  }
  // Файл переписки последнего прогона: по нему панель открывает его чатом (пользователь, 08.12.2026: «как мне здесь
  // открыть сессию, чтобы ей управлять»). Прогоны идут под основным аккаунтом — ~/.claude/projects/*/<id>.jsonl.
  const projects = path.join(H, ".claude/projects");
  for (const r of runs.values()) {
    if (!r.session) continue;
    r.file = ls(projects).map((d) => path.join(projects, d, `${r.session}.jsonl`)).find((f) => fs.existsSync(f)) ?? null;
  }
  for (const t of st.scheduledTasks) {
    let next = null, text = "";
    if (t.cronExpression) { const c = cron(t.cronExpression); text = c.text; next = t.enabled ? c.next(now) : null; }
    else if (t.fireAt) { const d = new Date(t.fireAt); text = `разово ${pad(d.getDate())}.${pad(d.getMonth() + 1)} в ${hm(d.getHours(), d.getMinutes())}`; next = t.enabled && t.fireAt > now ? t.fireAt : null; }
    const run = runs.get(t.id);
    const last = t.lastRunAt ? Date.parse(t.lastRunAt) : null;
    out.push({ src: "claude", id: t.id, name: t.displayName || t.id, enabled: Boolean(t.enabled) && (next !== null || Boolean(t.cronExpression)), schedule: text, next, last: run?.at ?? last, result: run ?? null, cwd: t.cwd ?? null });
  }
}

// ---- Codex ----
for (const id of ls(CODEX)) {
  let toml = "";
  try { toml = fs.readFileSync(path.join(CODEX, id, "automation.toml"), "utf8"); } catch { continue; }
  const get = (k) => toml.match(new RegExp(`^${k}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`, "m"))?.[1] ?? toml.match(new RegExp(`^${k}\\s*=\\s*(\\d+)`, "m"))?.[1] ?? null;
  const rule = get("rrule");
  if (!rule) continue;
  const anchor = Number(get("created_at") ?? now);
  const r = rrule(rule, anchor);
  const active = get("status") === "ACTIVE";
  const next = active ? r.next(now) : null;
  let last = null;
  for (const f of ls(path.join(CODEX, id))) if (/^last-report/.test(f)) { try { last = Math.max(last ?? 0, fs.statSync(path.join(CODEX, id, f)).mtimeMs); } catch {} }
  out.push({ src: "codex", id, name: get("name") || id, enabled: active && next !== null, schedule: r.text, next, last, result: null, cwd: null });
}

out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.next ?? Infinity) - (b.next ?? Infinity) || (b.last ?? 0) - (a.last ?? 0));
process.stdout.write(JSON.stringify(out));
