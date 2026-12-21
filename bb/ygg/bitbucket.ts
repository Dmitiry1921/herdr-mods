// Мои PR в Bitbucket Server (автор и ревьюер, открытые): GitHub bb показывает сам, Bitbucket — нет.
// Хост берётся из git remote проектов bb, токен — BITBUCKET_TOKEN, ~/.config/ott/.env или Keychain
// (служба tokens/bitbucket, учётка bitbucket), только в заголовок запроса.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const prSchema = z.object({
  id: z.number(),
  host: z.string(),
  repo: z.string(),
  title: z.string(),
  state: z.string(),
  role: z.enum(["author", "reviewer"]),
  branch: z.string(),
  url: z.string(),
  updatedAt: z.number(),
});
export type BitbucketPr = z.infer<typeof prSchema>;

const REMOTE = /^(?:ssh:\/\/git@|https:\/\/(?:[^@/]+@)?)([^/:]+)(?::\d+)?\/(?:scm\/)?([^/]+)\/([^/]+?)(?:\.git)?$/;

function token(): string {
  if (process.env.BITBUCKET_TOKEN) return process.env.BITBUCKET_TOKEN;
  // bb запущен из Dock и не видит переменных оболочки: токен ищем и в файлах, где его обычно экспортируют.
  for (const f of [".config/ott/.env", ".zshenv", ".zshrc"]) {
    try {
      const env = fs.readFileSync(path.join(os.homedir(), f), "utf8");
      const m = env.match(/^\s*(?:export\s+)?BITBUCKET_TOKEN=["']?([^"'\s]+)/m)?.[1];
      if (m) return m;
    } catch {}
  }
  try {
    return execFileSync("security", ["find-generic-password", "-a", "bitbucket", "-s", "tokens/bitbucket", "-w"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
  } catch {
    return "";
  }
}

let cache: { at: number; value: { prs: BitbucketPr[]; error: string | null } } | null = null;

export async function collectBitbucketPrs(bb: BbPluginApi): Promise<{ prs: BitbucketPr[]; error: string | null }> {
  if (cache && Date.now() - cache.at < 60_000) return cache.value;
  const repos = new Map<string, { host: string; project: string; slug: string }>();
  for (const p of await bb.sdk.projects.list()) {
    const m = ("gitRemoteUrl" in p ? p.gitRemoteUrl : null)?.match(REMOTE);
    if (m && !/github\.com$/.test(m[1])) repos.set(`${m[1]}/${m[2]}/${m[3]}`, { host: m[1], project: m[2].toUpperCase(), slug: m[3] });
  }
  if (!repos.size) return { prs: [], error: null };
  const t = token();
  if (!t) return { prs: [], error: "Нет токена Bitbucket: BITBUCKET_TOKEN или Keychain tokens/bitbucket" };
  const H = { headers: { Authorization: `Bearer ${t}` } };
  const prs: BitbucketPr[] = [];
  let error: string | null = null;
  // Имя владельца токена Bitbucket отдаёт заголовком X-AUSERNAME в любом ответе, даже в отказе.
  const me = new Map<string, string>();
  for (const { host, project, slug } of repos.values()) {
    try {
      if (!me.has(host)) {
        const r = await fetch(`https://${host}/rest/api/1.0/dashboard/pull-requests?limit=1`, { ...H, signal: AbortSignal.timeout(15_000) });
        const user = decodeURIComponent(r.headers.get("x-ausername") ?? "");
        if (!user) throw new Error(`${host} отвечает ${r.status} без имени пользователя: нужен VPN или новый токен`);
        me.set(host, user);
      }
      const user = me.get(host)!;
      for (const role of ["author", "reviewer"] as const) {
        const r = await fetch(
          `https://${host}/rest/api/1.0/projects/${project}/repos/${slug}/pull-requests?state=OPEN&role.1=${role.toUpperCase()}&username.1=${encodeURIComponent(user)}&limit=25`,
          { ...H, signal: AbortSignal.timeout(15_000) },
        );
        if (!r.ok) throw new Error(`${project}/${slug}: ${r.status}`);
        const j = (await r.json()) as { values?: any[] };
        for (const p of j.values ?? [])
          prs.push({
            id: p.id,
            host,
            repo: `${project}/${slug}`,
            title: String(p.title ?? ""),
            state: p.draft ? "DRAFT" : String(p.state ?? "OPEN"),
            role,
            branch: String(p.fromRef?.displayId ?? ""),
            url: String(p.links?.self?.[0]?.href ?? ""),
            updatedAt: Number(p.updatedDate ?? 0),
          });
      }
    } catch (e) {
      error = `Bitbucket ${String(e instanceof Error ? e.message : e)}`;
    }
  }
  prs.sort((a, b) => b.updatedAt - a.updatedAt);
  cache = { at: Date.now(), value: { prs, error } };
  return cache.value;
}
