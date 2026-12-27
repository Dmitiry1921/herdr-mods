export const PRIMARY = { id: "", name: "Основной" };
export const PROFILES_KEY = "ygg.claudeProfiles";
export const ACCOUNT_ROUTES_KEY = "ygg.claudeAccountRoutes";
export const ACCOUNT_PICKER_KEY = "ygg.claudeAccountPicker";
export const accountRouteFile = (app, chat) => `${app}/data/herdr-chat/claude-accounts/${chat}.json`;

export function profilePath(app, id) {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new Error("Некорректный идентификатор аккаунта Claude");
  return `${app}/data/ygg-settings/claude/${id}`;
}

export const profilesFile = (app) => `${app}/data/ygg-settings/claude.json`;

export function parseProfiles(raw) {
  const entries = JSON.parse(raw ?? "[]").filter((p) => typeof p?.name === "string" && p.name.trim());
  return [entries.find((p) => p.id === "") ?? PRIMARY,
    ...entries.filter((p) => /^[a-z0-9][a-z0-9-]{0,39}$/.test(p.id ?? ""))];
}

export const SESSION_NODE = 'n=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1); exec "${n:-node}" "$0" "$@"';
export const sessionOpsArgs = (app, ...args) =>
  [`HERDR_APP_HOME=${app}`, "sh", "-c", SESSION_NODE, `${app}/mods/ygg-sidebar/session-ops.mjs`, ...args];
export const SESSION_OP_TIMEOUT = 120000;

export function profileForSession(app, file) {
  const base = `${app}/data/ygg-settings/claude/`;
  if (!file?.startsWith(base)) return "";
  const [id, subdir] = file.slice(base.length).split("/");
  return subdir === "projects" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id) ? id : "";
}

export const CLAUDE_AUTH_ENV = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_GATEWAY",
];

export function claudeEnvArgs(app, id) {
  return CLAUDE_AUTH_ENV.flatMap((key) => ["-u", key]).concat(`CLAUDE_CONFIG_DIR=${profilePath(app, id)}`);
}

// Вход Claude Code в аккаунт (браузерный OAuth) в терминале Herdr: argv для `hc run … --`.
// Основной аккаунт — ~/.claude, без CLAUDE_CONFIG_DIR; кэш лимитов удаляется, чтобы панель обновилась после входа.
export const CLAUDE_PATH = 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH";';
export const claudeCommand = async (app, read) => JSON.parse((await read(`${app}/mods/chat/config.json`).catch(() => null)) ?? "{}")?.claude || "claude";
export function claudeLoginArgv(app, id, command) {
  const env = id ? claudeEnvArgs(app, id) : [...CLAUDE_AUTH_ENV, "CLAUDE_CONFIG_DIR"].flatMap((k) => ["-u", k]);
  const cache = `${app}/data/ygg-panel/claude-status${id ? `-${id}` : ""}.json`;
  return ["/usr/bin/env", ...env, "sh", "-c",
    `${CLAUDE_PATH} (umask 077; mkdir -p "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}") && "$@" && rm -f "$0" "$0.miss" "$0.lock"`,
    cache, command, "auth", "login", "--claudeai"];
}

// Ошибка Claude Code «вход протух / не авторизован» — чат предлагает войти заново.
export const CLAUDE_AUTH_ERROR = /claude auth login|Failed to authenticate|OAuth token has expired|Invalid API key|Please run \/login|not logged in/i;

export function claudeSubscriptionActive(auth) {
  return auth?.loggedIn === true && auth.authMethod === "claude.ai" && auth.apiProvider === "firstParty";
}

// Аккаунт новой сессии Claude: свой у проекта → у его группы → общий по умолчанию → основной (пользователь, 07.12.2026:
// «кончились лимиты на рабочей подписке, а сессия поднимается на OTT»). Хранится в projects.json боковой панели:
// projects[имя].claudeAccount, groupAccounts[группа], claudeDefault. Основной аккаунт (id "") пишется как "@primary":
// пустая строка там значит «не задано».
const PRIMARY_KEY = "@primary";
export const accountKey = (id) => (id === "" ? PRIMARY_KEY : id);
export const accountId = (key) => (key === PRIMARY_KEY ? "" : key);
export function accountFor(cfg, profiles, names = [], group = null) {
  const valid = (k) => typeof k === "string" && k !== "" && profiles.some((p) => p.id === accountId(k));
  for (const n of names) { const k = cfg?.projects?.[n]?.claudeAccount; if (valid(k)) return { id: accountId(k), from: "project" }; }
  const g = group ?? names.map((n) => cfg?.projects?.[n]?.group).find(Boolean) ?? null;
  if (g && valid(cfg?.groupAccounts?.[g])) return { id: accountId(cfg.groupAccounts[g]), from: "group", group: g };
  if (valid(cfg?.claudeDefault)) return { id: accountId(cfg.claudeDefault), from: "default" };
  return { id: "", from: "primary" };
}
