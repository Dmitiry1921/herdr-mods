// Бюджет ключа LiteLLM (через шлюз ходит DeepSeek). Служебные ручки обычному ключу закрыты, расход приходит
// только заголовком x-litellm-key-spend в ответе на вызов модели, поэтому раз в 15 минут — вызов с max_tokens: 1.
// Настройки как в Herdr: <HERDR>/data/ygg-panel/litellm.json { base_url, budget, period, keychain, model }.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const budgetSchema = z.object({ spend: z.number(), budget: z.number(), period: z.string().nullable(), at: z.number() });
export type Budget = z.infer<typeof budgetSchema>;

let cache: { at: number; value: Budget | null } | null = null;

export async function readLitellmBudget(herdr: string): Promise<Budget | null> {
  if (cache && Date.now() - cache.at < 15 * 60_000) return cache.value;
  let conf: { base_url?: string; budget?: number; period?: string; keychain?: string; model?: string } | null = null;
  try {
    conf = JSON.parse(fs.readFileSync(path.join(herdr, "data/ygg-panel/litellm.json"), "utf8"));
  } catch {}
  if (!conf?.base_url || !conf.model || !(Number(conf.budget) > 0)) return (cache = { at: Date.now(), value: null }).value;
  let key = process.env.LITELLM_API_KEY ?? "";
  if (!key && conf.keychain) {
    try {
      key = execFileSync("security", ["find-generic-password", "-s", conf.keychain, "-w"], { encoding: "utf8", timeout: 5000 }).trim();
    } catch {}
  }
  let value: Budget | null = null;
  if (key) {
    try {
      const r = await fetch(`${conf.base_url.replace(/\/(v1\/?)?$/, "")}/v1/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: conf.model, messages: [{ role: "user", content: "ok" }], max_tokens: 1 }),
      });
      const spend = Number(r.headers.get("x-litellm-key-spend"));
      if (r.ok && Number.isFinite(spend)) value = { spend, budget: Number(conf.budget), period: conf.period ?? null, at: Date.now() };
    } catch {}
  }
  cache = { at: Date.now(), value };
  return value;
}
