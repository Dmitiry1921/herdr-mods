// Сессии агентов вне bb: CLI Claude (в том числе начатые в Herdr и под другим аккаунтом), приложение Claude,
// приложение и CLI Codex. bb не умеет взять чужую сессию тредом, поэтому список открывает её в терминале bb
// командой продолжения (`claude --resume`, `codex resume`) в папке сессии.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const externalSessionSchema = z.object({
  kind: z.enum(["claude", "codex"]),
  id: z.string(),
  title: z.string(),
  cwd: z.string(),
  at: z.number(),
  busy: z.boolean(),
  /** Папка профиля Claude (CLAUDE_CONFIG_DIR), null — обычный ~/.claude. */
  configDir: z.string().nullable(),
  /** Проект bb, в папке которого сессия; null — вне проектов. */
  projectId: z.string().nullable(),
  /** Машина bb, где открывать терминал продолжения. */
  hostId: z.string().nullable(),
  /** Готовая команда для терминала. */
  command: z.string(),
});
export type ExternalSession = z.infer<typeof externalSessionSchema>;
type Raw = Omit<ExternalSession, "projectId" | "hostId">;

const HOME = os.homedir();
const HERDR = process.env.HERDR_APP_HOME ?? path.join(HOME, ".config/herdr-app");
const CODEX = process.env.CODEX_HOME ?? path.join(HOME, ".codex");
const DAYS = 14;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const clean = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || "Без названия";

function running(): Set<string> {
  try {
    const ps = execFileSync("ps", ["-axo", "command"], { maxBuffer: 1 << 24 }).toString();
    return new Set([...ps.matchAll(/--(?:resume|session-id)[= ]([0-9a-f-]{36})/g)].map((m) => m[1]));
  } catch {
    return new Set();
  }
}

/** Первые 256 КБ jsonl: папка, первая реплика пользователя, заголовок от Claude. */
function claudeHead(file: string): { cwd?: string; title?: string; sidechain?: boolean; entry?: string } {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    let cwd: string | undefined;
    let title: string | undefined;
    let first: string | undefined;
    let entry: string | undefined;
    for (const line of buf.subarray(0, n).toString("utf8").split("\n")) {
      let r: any;
      try {
        r = JSON.parse(line);
      } catch {
        continue;
      }
      if (r.isSidechain) return { sidechain: true };
      cwd ??= r.cwd;
      entry ??= r.entrypoint;
      if (r.type === "summary" && r.summary) title ??= r.summary;
      if (r.type === "custom-title" && r.customTitle) title = r.customTitle;
      if (!first && r.type === "user" && !r.isMeta) {
        const c = r.message?.content;
        const text = typeof c === "string" ? c : Array.isArray(c) ? c.find((x: any) => x?.type === "text")?.text : "";
        if (text && !/^<(command|local-command|system)/.test(text)) first = text;
      }
    }
    return { cwd, title: title ?? first, entry };
  } finally {
    fs.closeSync(fd);
  }
}

function claudeCli(busy: Set<string>, since: number, herdr: Set<string>): Raw[] {
  const roots: [string, string | null][] = [[path.join(HOME, ".claude"), null]];
  const profiles = path.join(HERDR, "data/ygg-settings/claude");
  try {
    for (const id of fs.readdirSync(profiles)) roots.push([path.join(profiles, id), path.join(profiles, id)]);
  } catch {}
  const out: Raw[] = [];
  for (const [root, configDir] of roots) {
    const projects = path.join(root, "projects");
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(projects);
    } catch {
      continue;
    }
    for (const d of dirs) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(path.join(projects, d)).filter((f) => f.endsWith(".jsonl") && UUID.test(f.slice(0, -6)));
      } catch {
        continue;
      }
      for (const f of files) {
        const file = path.join(projects, d, f);
        const at = fs.statSync(file).mtimeMs;
        if (at < since) continue;
        const head = claudeHead(file);
        const id = f.slice(0, -6);
        // Автоматические запуски (claude -p, SDK) не показываем; чаты Herdr тоже идут через SDK, их берём по списку Herdr.
        if (head.sidechain || !head.cwd || !head.title) continue;
        if (head.entry !== "cli" && head.entry !== "claude-desktop" && !herdr.has(id)) continue;
        const env = configDir ? `CLAUDE_CONFIG_DIR=${q(configDir)} ` : "";
        out.push({
          kind: "claude",
          id,
          title: clean(head.title),
          cwd: head.cwd,
          at,
          busy: busy.has(id),
          configDir,
          command: `${env}claude --resume ${id}`,
        });
      }
    }
  }
  return out;
}

/** Приложение Claude: свои заголовки сессий, id CLI-сессии в cliSessionId. */
function claudeDesktopTitles(): Map<string, string> {
  const root = path.join(HOME, "Library/Application Support/Claude/claude-code-sessions");
  const titles = new Map<string, string>();
  try {
    for (const a of fs.readdirSync(root))
      for (const b of fs.readdirSync(path.join(root, a))) {
        const dir = path.join(root, a, b);
        if (!fs.statSync(dir).isDirectory()) continue;
        for (const f of fs.readdirSync(dir).filter((x) => /^local_.*\.json$/.test(x))) {
          try {
            const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
            if (s.cliSessionId && s.title && !s.isArchived) titles.set(s.cliSessionId, s.title);
            if (s.cliSessionId && s.isArchived) titles.set(s.cliSessionId, "");
          } catch {}
        }
      }
  } catch {}
  return titles;
}

async function codex(since: number): Promise<Raw[]> {
  let dbs: string[] = [];
  try {
    dbs = fs
      .readdirSync(CODEX)
      .filter((f) => /^state_\d+\.sqlite$/.test(f))
      .sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]));
  } catch {}
  if (!dbs.length) return [];
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(path.join(CODEX, dbs[0]), { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare(
        `select id, name, title, cwd, updated_at from threads
         where archived = 0 and (first_user_message <> '' or title <> '') and source not like '{%' and source <> 'exec'
         and coalesce(originator, '') <> 'codex_exec' and updated_at >= ? order by updated_at desc limit 200`,
      )
      .all(Math.floor(since / 1000)) as { id: string; name: string | null; title: string | null; cwd: string; updated_at: number }[];
    return rows.map((r) => ({
      kind: "codex" as const,
      id: r.id,
      title: clean(r.name || String(r.title ?? "").split("## My request:").pop()),
      cwd: r.cwd,
      at: r.updated_at * 1000,
      busy: false,
      configDir: null,
      command: `codex resume ${r.id}`,
    }));
  } finally {
    db.close();
  }
}

/** id сессий Claude и Codex, которые ведёт сам bb: их файлы лежат там же, но это уже треды bb. */
const bbSessions = new Map<string, string | null>();
async function bbSessionIds(bb: BbPluginApi): Promise<Set<string>> {
  for (const archived of [false, true]) {
    const page = await bb.sdk.threads.list({ limit: 500, archived, includeHidden: true });
    const threads = Array.isArray(page) ? page : ((page as { threads?: unknown[] }).threads ?? []);
    for (const t of threads as { id: string; providerId?: string }[]) {
      if (bbSessions.get(t.id) || (t.providerId !== "claude-code" && t.providerId !== "codex")) continue;
      try {
        const ev = await bb.sdk.threads.events.list({ threadId: t.id, types: ["provider.env-resolved"], limit: 1 });
        const events = Array.isArray(ev) ? ev : ((ev as { events?: unknown[] }).events ?? []);
        const first = events[0] as { data?: { providerThreadId?: string } } | undefined;
        bbSessions.set(t.id, first?.data?.providerThreadId ?? null);
      } catch {}
    }
  }
  return new Set([...bbSessions.values()].filter((v): v is string => !!v));
}

/** Проект bb по папке сессии: самый длинный корень проекта, в том числе соседняя папка `<корень>-worktrees`. */
async function projectRoots(bb: BbPluginApi): Promise<{ id: string; root: string; hostId: string }[]> {
  const roots: { id: string; root: string; hostId: string }[] = [];
  for (const p of await bb.sdk.projects.list())
    for (const s of "sources" in p ? p.sources : []) if (s.path) roots.push({ id: p.id, root: s.path.replace(/\/$/, ""), hostId: s.hostId });
  return roots.sort((a, b) => b.root.length - a.root.length);
}
const under = (cwd: string, root: string) =>
  cwd === root || cwd.startsWith(`${root}/`) || cwd.startsWith(`${root}-worktrees/`);

let cache: { at: number; value: ExternalSession[] } | null = null;

export async function listExternalSessions(bb: BbPluginApi): Promise<ExternalSession[]> {
  if (cache && Date.now() - cache.at < 30_000) return cache.value;
  const since = Date.now() - DAYS * 864e5;
  const busy = running();
  const desktop = claudeDesktopTitles();
  const own = await bbSessionIds(bb);
  const roots = await projectRoots(bb);
  const list: Raw[] = [];
  // Свои сессии bb и сессии Herdr делят одни файлы: отличаем по id из событий тредов bb.
  for (const s of claudeCli(busy, since, herdrChats())) {
    const t = desktop.get(s.id);
    if (t === "") continue; // заархивирована в приложении Claude
    list.push(t ? { ...s, title: clean(t) } : s);
  }
  try {
    list.push(...(await codex(since)));
  } catch (e) {
    bb.log.warn(`codex sessions: ${String(e)}`);
  }
  const out = list
    .filter((s) => !own.has(s.id))
    .map((s) => {
      const r = roots.find((x) => under(s.cwd, x.root));
      return { ...s, projectId: r?.id ?? null, hostId: r?.hostId ?? roots[0]?.hostId ?? null };
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, 300);
  cache = { at: Date.now(), value: out };
  return out;
}

/** Сессии чатов Herdr (herdr-chat хранит путь к файлу сессии): их тоже можно продолжить из bb. */
function herdrChats(): Set<string> {
  const ids = new Set<string>();
  const dir = path.join(HERDR, "data/herdr-chat/chats");
  try {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        const id = path.basename(String(s.sessionFile ?? ""), ".jsonl");
        if (UUID.test(id)) ids.add(id);
      } catch {}
    }
  } catch {}
  return ids;
}
