// Ygg для bb: то, что в Herdr делали моды ygg-*.
// - группы, иконки и цвета проектов для своего списка тредов (app.tsx);
// - аккаунт Claude по проекту или группе: CLAUDE_CONFIG_DIR профиля Herdr;
// - диктовка локальным whisper-server вместо облака;
// - PR из Bitbucket, бюджет LiteLLM, сессии вне bb (см. ниже).
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { collectBitbucketPrs, prSchema } from "./bitbucket";
import { externalSessionSchema, listExternalSessions } from "./external";
import { budgetSchema, readLitellmBudget } from "./litellm";

const HOME = os.homedir();
const HERDR = process.env.HERDR_APP_HOME ?? path.join(HOME, ".config/herdr-app");
const PRIMARY = "@primary";
const ACCOUNT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const projectCfgSchema = z.object({
  group: z.string().max(40).optional(),
  icon: z.string().max(40).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  claudeAccount: z.string().max(40).optional(),
});
const configSchema = z.object({
  groups: z.array(z.string().max(40)).max(20),
  projects: z.record(z.string(), projectCfgSchema),
  claudeDefault: z.string().max(40),
  groupAccounts: z.record(z.string(), z.string().max(40)),
});
export type YggConfig = z.infer<typeof configSchema>;
export type ProjectCfg = z.infer<typeof projectCfgSchema>;
const accountSchema = z.object({ id: z.string(), name: z.string() });

export const rpcContract = defineRpcContract({
  config_get: { input: z.null(), output: z.object({ config: configSchema, accounts: z.array(accountSchema) }) },
  project_set: {
    // Пустая строка в patch убирает ключ (сбросить цвет, аккаунт как у группы).
    input: z.object({ projectId: z.string().min(1).max(64), patch: projectCfgSchema.extend({ color: z.union([z.literal(""), projectCfgSchema.shape.color.unwrap()]).optional() }) }),
    output: z.object({ config: configSchema }),
  },
  prs_list: { input: z.null(), output: z.object({ prs: z.array(prSchema), error: z.string().nullable() }) },
  external_list: { input: z.null(), output: z.object({ sessions: z.array(externalSessionSchema) }) },
  budget_get: { input: z.null(), output: z.object({ budget: budgetSchema.nullable() }) },
  resume_command: {
    input: z.object({ threadId: z.string().min(1).max(64) }),
    output: z.object({ command: z.string().nullable() }),
  },
});
export const CONFIG_CHANGED = "config-changed";

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Профили Claude из Herdr: «Основной» = обычный ~/.claude, остальные — свой CLAUDE_CONFIG_DIR. */
function claudeAccounts(): { id: string; name: string }[] {
  const raw = readJson(path.join(HERDR, "data/ygg-settings/claude.json"));
  const list = Array.isArray(raw) ? raw : [];
  const primary = list.find((p) => p?.id === "");
  return [
    { id: PRIMARY, name: typeof primary?.name === "string" ? primary.name : "Основной" },
    ...list
      .filter((p) => typeof p?.id === "string" && ACCOUNT_ID.test(p.id) && typeof p.name === "string")
      .map((p) => ({ id: p.id as string, name: p.name as string })),
  ];
}
const profileDir = (id: string) => path.join(HERDR, "data/ygg-settings/claude", id);

/** Первый запуск: перенести группы, иконки, цвета и аккаунты из ygg-sidebar по имени или папке проекта. */
async function seedFromHerdr(bb: BbPluginApi): Promise<YggConfig> {
  const sidebar = (readJson(path.join(HERDR, "data/ygg-sidebar/projects.json")) ?? {}) as Record<string, any>;
  const known = (readJson(path.join(HERDR, "data/ygg-sidebar/known.json")) ?? {}) as Record<string, any>;
  const herdrProjects = (sidebar.projects ?? {}) as Record<string, any>;
  const cfg: YggConfig = {
    groups: Array.isArray(sidebar.groups) ? sidebar.groups.filter((g: unknown) => typeof g === "string") : ["Работа", "Личное"],
    projects: {},
    claudeDefault: typeof sidebar.claudeDefault === "string" ? sidebar.claudeDefault : PRIMARY,
    groupAccounts: typeof sidebar.groupAccounts === "object" && sidebar.groupAccounts ? sidebar.groupAccounts : {},
  };
  const projects = await bb.sdk.projects.list();
  for (const p of projects) {
    const paths = new Set(("sources" in p ? p.sources : []).map((s) => s.path));
    const entry = Object.entries(herdrProjects).find(
      ([key, v]) =>
        (v?.alias ?? key) === p.name || key === p.name || (known[key]?.machine == null && paths.has(known[key]?.folder)),
    );
    if (!entry) continue;
    const parsed = projectCfgSchema.safeParse({
      group: entry[1].group,
      icon: entry[1].icon,
      color: entry[1].color,
      claudeAccount: entry[1].claudeAccount,
    });
    if (parsed.success) cfg.projects[p.id] = parsed.data;
  }
  return cfg;
}

function accountFor(cfg: YggConfig, projectId: string | null): string {
  const p = projectId ? cfg.projects[projectId] : undefined;
  return p?.claudeAccount ?? (p?.group ? cfg.groupAccounts[p.group] : undefined) ?? cfg.claudeDefault ?? PRIMARY;
}

export default async function plugin(bb: BbPluginApi) {
  // bb.sdk доступен только после привязки сервера, поэтому перенос из Herdr — при первом обращении.
  let config: YggConfig = configSchema.safeParse(await bb.storage.kv.get("config")).data ?? {
    groups: [],
    projects: {},
    claudeDefault: PRIMARY,
    groupAccounts: {},
  };
  let seeded: Promise<void> | null = (await bb.storage.kv.get("config")) ? Promise.resolve() : null;
  const ensure = () =>
    (seeded ??= seedFromHerdr(bb).then((c) => saveConfig(c)).catch((e) => {
      seeded = null;
      bb.log.warn(`seed failed: ${String(e)}`);
    }));

  async function saveConfig(next: YggConfig) {
    config = configSchema.parse(next);
    await bb.storage.kv.set("config", config);
    bb.realtime.publish(CONFIG_CHANGED, { at: Date.now() });
  }

  // Аккаунт Claude: профиль Herdr через CLAUDE_CONFIG_DIR; «Основной» ничего не меняет.
  bb.providers.experimental_contributeEnv("claude-code", async ({ projectId }) => {
    await ensure();
    const id = accountFor(config, projectId);
    if (id === PRIMARY || id === "" || !ACCOUNT_ID.test(id) || !fs.existsSync(profileDir(id))) return [];
    return [
      {
        name: "CLAUDE_CONFIG_DIR",
        value: profileDir(id),
        reason: `Аккаунт Claude «${claudeAccounts().find((a) => a.id === id)?.name ?? id}» для проекта`,
        recordValue: true,
      },
    ];
  });

  registerWhisper(bb);

  bb.rpc.register(rpcContract, {
    config_get: async () => (await ensure(), { config, accounts: claudeAccounts() }),
    project_set: async ({ projectId, patch }) => {
      await ensure();
      const merged = { ...config.projects[projectId], ...patch };
      for (const k of Object.keys(merged) as (keyof ProjectCfg)[]) if (!merged[k]) delete merged[k];
      await saveConfig({ ...config, projects: { ...config.projects, [projectId]: merged } });
      return { config };
    },
    prs_list: async () => collectBitbucketPrs(bb),
    external_list: async () => ({ sessions: await listExternalSessions(bb) }),
    budget_get: async () => ({ budget: await readLitellmBudget(HERDR) }),
    // Команда, которой тред bb продолжается в обычном терминале: папка, аккаунт Claude и id сессии агента.
    resume_command: async ({ threadId }) => {
      await ensure();
      type T = { providerId?: string; projectId?: string; environment?: { path?: string | null } | null };
      const raw = (await bb.sdk.threads.get({ threadId })) as T & { thread?: T };
      const t: T = { ...(raw.thread ?? raw), environment: raw.environment ?? raw.thread?.environment ?? null };
      const ev = await bb.sdk.threads.events.list({ threadId, types: ["provider.env-resolved"], limit: 1 });
      const events = (Array.isArray(ev) ? ev : ((ev as { events?: unknown[] }).events ?? [])) as {
        data?: { providerThreadId?: string };
      }[];
      const sid = events[0]?.data?.providerThreadId;
      if (!sid) return { command: null };
      const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
      const cd = t.environment?.path ? `cd ${q(t.environment.path)} && ` : "";
      if (t.providerId === "codex") return { command: `${cd}codex resume ${sid}` };
      const id = accountFor(config, t.projectId ?? null);
      const env = id !== PRIMARY && ACCOUNT_ID.test(id) ? `CLAUDE_CONFIG_DIR=${q(profileDir(id))} ` : "";
      return { command: `${cd}${env}claude --resume ${sid}` };
    },
  });

  bb.cli.register({
    name: "ygg",
    summary: "Группы, иконки, цвета и аккаунты Claude проектов (как в Herdr)",
    commands: [
      { name: "config", summary: "Показать настройки", usage: "bb ygg config" },
      { name: "accounts", summary: "Аккаунты Claude", usage: "bb ygg accounts" },
      { name: "external", summary: "Сессии Claude и Codex вне bb", usage: "bb ygg external [N]" },
      { name: "prs", summary: "Мои открытые PR в Bitbucket", usage: "bb ygg prs" },
      { name: "budget", summary: "Бюджет LiteLLM", usage: "bb ygg budget" },
      {
        name: "project",
        summary: "Изменить проект",
        usage: "bb ygg project <id|имя> [group=…] [icon=…] [color=#rrggbb] [account=…]",
      },
      { name: "group-account", summary: "Аккаунт Claude группы", usage: "bb ygg group-account <группа> <аккаунт>" },
    ],
    async run(argv) {
      await ensure();
      const [cmd, ...rest] = argv;
      const out = (v: unknown) => ({ exitCode: 0, stdout: `${JSON.stringify(v, null, 2)}\n` });
      const fail = (m: string) => ({ exitCode: 1, stderr: `${m}\n` });
      if (cmd === "config") return out(config);
      if (cmd === "accounts") return out(claudeAccounts());
      if (cmd === "external") return out((await listExternalSessions(bb)).slice(0, Number(rest[0]) || 20));
      if (cmd === "prs") return out(await collectBitbucketPrs(bb));
      if (cmd === "budget") return out(await readLitellmBudget(HERDR));
      if (cmd === "group-account") {
        const [group, account] = rest;
        if (!group || !account) return fail("usage: bb ygg group-account <группа> <аккаунт>");
        if (!claudeAccounts().some((a) => a.id === account)) return fail(`Нет аккаунта ${account}`);
        await saveConfig({ ...config, groupAccounts: { ...config.groupAccounts, [group]: account } });
        return out(config.groupAccounts);
      }
      if (cmd === "project") {
        const [ref, ...pairs] = rest;
        const projects = await bb.sdk.projects.list();
        const p = projects.find((x) => x.id === ref || x.name === ref);
        if (!p) return fail(`Нет проекта ${ref}`);
        const patch: Record<string, string> = {};
        for (const pair of pairs) {
          const [k, v = ""] = pair.split("=");
          const key = k === "account" ? "claudeAccount" : k;
          if (!["group", "icon", "color", "claudeAccount"].includes(key)) return fail(`Неизвестный ключ ${k}`);
          patch[key] = v;
        }
        const merged: Record<string, string | undefined> = { ...config.projects[p.id], ...patch };
        for (const k of Object.keys(merged)) if (!merged[k]) delete merged[k];
        const parsed = projectCfgSchema.safeParse(merged);
        if (!parsed.success) return fail(parsed.error.message);
        if (parsed.data.group && !config.groups.includes(parsed.data.group))
          config = { ...config, groups: [...config.groups, parsed.data.group] };
        await saveConfig({ ...config, projects: { ...config.projects, [p.id]: parsed.data } });
        return out({ [p.name]: parsed.data });
      }
      return fail("usage: bb ygg <config|accounts|external|prs|budget|project|group-account>");
    },
  });
}

// Диктовка: whisper-server с моделью из Herdr держит модель в памяти; поднимается при первом
// запросе статуса (микрофон на экране) и гаснет после 15 минут без записи.
const WHISPER_MODEL = path.join(HOME, ".cache/whisper-cpp/ggml-large-v3-turbo.bin");
const WHISPER_VAD = path.join(HOME, ".cache/whisper-cpp/ggml-silero-v5.1.2.bin");
const WHISPER_PORT = 47599;

function registerWhisper(bb: BbPluginApi) {
  let proc: ChildProcess | null = null;
  let ready: Promise<boolean> | null = null;
  let idle: NodeJS.Timeout | null = null;
  const bin = ["/opt/homebrew/bin/whisper-server", "/usr/local/bin/whisper-server"].find((p) => fs.existsSync(p));
  const url = `http://127.0.0.1:${WHISPER_PORT}`;

  const stop = () => {
    proc?.kill();
    proc = null;
    ready = null;
  };
  const touch = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(stop, 15 * 60_000);
    idle.unref();
  };
  const start = () => {
    if (ready) return ready;
    const args = ["-m", WHISPER_MODEL, "-l", "ru", "--host", "127.0.0.1", "--port", String(WHISPER_PORT), "--convert"];
    if (fs.existsSync(WHISPER_VAD)) args.push("--vad", "-vm", WHISPER_VAD);
    args.push("--tmp-dir", os.tmpdir());
    const env = { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}` };
    proc = spawn(bin!, args, { stdio: "ignore", env });
    proc.on("exit", () => {
      proc = null;
      ready = null;
    });
    touch();
    ready = (async () => {
      for (let i = 0; i < 300; i++) {
        try {
          await fetch(`${url}/`);
          return true;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      return false;
    })();
    return ready;
  };

  bb.experimental_aiServices.register({
    id: "whisper",
    displayName: "Whisper на этом Mac",
    status: async () => {
      if (!bin || !fs.existsSync(WHISPER_MODEL))
        return { ready: false, message: "Нужны whisper-server (brew install whisper-cpp) и модель ggml-large-v3-turbo" };
      void start();
      return { ready: true };
    },
    transcribe: async (audio, { signal, hint }) => {
      if (!(await start())) throw new Error("whisper-server не поднялся");
      touch();
      const form = new FormData();
      form.append("file", audio, audio.name || "voice.webm");
      form.append("response_format", "text");
      if (hint) form.append("prompt", hint.slice(-200));
      const r = await fetch(`${url}/inference`, { method: "POST", body: form, signal });
      if (!r.ok) throw new Error(`whisper-server: ${r.status}`);
      return (await r.text()).replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
    },
  });
  bb.onDispose(stop);
}
