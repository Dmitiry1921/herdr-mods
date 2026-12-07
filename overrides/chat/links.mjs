// Связи сессии чата с задачами и PR: рабочие у Yggdrasil, личные у Ariadne. Оба моста локальные, секрет Yggdrasil
// читается здесь, из его config.json, и наружу не выходит.
//   node links.mjs get <id сессии>              → {"work": {...}|null, "personal": {...}|null}
//   node links.mjs open <url>                  → открыть ссылку через Yggdrasil (Loop в открытом Loop), иначе системой
//   node links.mjs wait <postId> pause|resume|stop
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const YGG = (() => {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/jira-claude-board/config.json"), "utf8"));
    return c.secret ? { base: `http://127.0.0.1:${c.port ?? 47321}`, headers: { "x-board-secret": c.secret } } : null;
  } catch { return null; }
})();
const ARIADNE = "http://127.0.0.1:47400";

const get = async (url, headers = {}) => {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(4000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
};
const post = async (url) => {
  try {
    const r = await fetch(url, { method: "POST", headers: YGG?.headers ?? {}, signal: AbortSignal.timeout(4000) });
    return r.ok ? await r.json().catch(() => ({})) : null;
  } catch { return null; }
};

const TYPES = [
  [/bug|баг/i, "#e5493a", '<circle cx="12" cy="12" r="4" fill="#fff"/>'],
  [/epic/i, "#904ee2", '<path d="M13 5l-5 8h4l-1 6 5-8h-4z" fill="#fff"/>'],
  [/sub-?task|подзадач/i, "#4bade8", '<rect x="7" y="7" width="5" height="5" fill="none" stroke="#fff" stroke-width="2"/><rect x="12" y="12" width="5" height="5" fill="#fff"/>'],
  [/research|sa\b/i, "#6554c0", '<circle cx="11" cy="11" r="3.5" fill="none" stroke="#fff" stroke-width="2"/><path d="M14 14l3 3" stroke="#fff" stroke-width="2"/>'],
  [/automation/i, "#ff8b00", '<path d="M8 9h8v7H8z" fill="none" stroke="#fff" stroke-width="2"/><circle cx="12" cy="6.5" r="1.3" fill="#fff"/>'],
  [/story/i, "#63ba3c", '<path d="M8 6h8v12l-4-3-4 3z" fill="#fff"/>'],
  [/task|задач/i, "#4bade8", '<path d="M7.5 12.5l3 3 6-7" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'],
];
function typeIcon(issueType) {
  const [, bg, mark] = TYPES.find(([re]) => re.test(issueType)) ?? [null, "#8590a2", '<circle cx="12" cy="12" r="3" fill="#fff"/>'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="4" fill="${bg}"/>${mark}</svg>`;
}
function avatar(t) {
  const name = t.author || String(t.where ?? "").replace(/^.*@/, "") || "?";
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const letter = name[0]?.toUpperCase().replace(/[<>&"]/g, "") || "?";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="hsl(${hue},45%,42%)"/><text x="8" y="11.2" text-anchor="middle" font-family="sans-serif" font-size="9" font-weight="700" fill="#fff">${letter}</text></svg>`;
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "get" && a) {
  const id = encodeURIComponent(a);
  const [work, personal] = await Promise.all([
    YGG ? get(`${YGG.base}/session-links/${id}`, YGG.headers) : null,
    get(`${ARIADNE}/session-links?id=${id}`),
  ]);
  // Иконки Jira и аватарки Loop приходят строкой SVG (часто с картинкой внутри): плашке нужен файл под
  // ~/.config/herdr-app, поэтому каждая пишется один раз в data/chat-links по хэшу содержимого.
  const dir = path.join(os.homedir(), ".config/herdr-app/data/chat-links");
  const asset = (svg) => {
    if (!svg) return null;
    const m = svg.match(/href="data:image\/(png|svg\+xml);base64,([^"]+)"/);
    const ext = m ? (m[1] === "png" ? "png" : "svg") : "svg";
    const name = `${createHash("sha1").update(svg).digest("hex").slice(0, 16)}.${ext}`;
    const file = path.join(dir, name);
    try {
      if (!fs.existsSync(file)) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, m ? Buffer.from(m[2], "base64") : svg); }
      return `data/chat-links/${name}`;
    } catch { return null; }
  };
  // Нет своей иконки Jira (ей нужен вход в Jira) — квадратик типа, как рисует мод Yggdrasil в Claude (look.ts typeIcon);
  // нет аватарки Loop — буква на своём цвете (look.ts avatar).
  for (const t of [...(work?.tasks ?? []), ...(work?.linked ?? [])]) { t.typeImg = asset(t.typeSvg || typeIcon(t.issueType ?? "")); t.priorityImg = asset(t.prioritySvg); delete t.typeSvg; delete t.prioritySvg; }
  for (const t of [...(work?.threads ?? []), ...(work?.waits ?? [])]) { t.avatarImg = asset(t.avatarSvg || avatar(t)); delete t.avatarSvg; }
  process.stdout.write(JSON.stringify({ work, personal }));
} else if (cmd === "open" && a) {
  const r = YGG ? await post(`${YGG.base}/go/open?u=${encodeURIComponent(a)}`) : null;
  if (!r?.ok) execFileSync("open", [a]);
} else if (cmd === "wait" && a && ["pause", "resume", "stop"].includes(b)) {
  if (YGG) await post(`${YGG.base}/loop/waits/${encodeURIComponent(a)}/${b}`);
}
