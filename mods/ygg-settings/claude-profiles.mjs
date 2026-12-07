export const PRIMARY = { id: "", name: "Основной" };

export function profilePath(app, id) {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new Error("Некорректный идентификатор аккаунта Claude");
  return `${app}/data/ygg-settings/claude/${id}`;
}

export const profilesFile = (app) => `${app}/data/ygg-settings/claude.json`;

export function parseProfiles(raw) {
  const entries = JSON.parse(raw ?? "[]");
  return [PRIMARY, ...entries.filter((p) => /^[a-z0-9][a-z0-9-]{0,39}$/.test(p?.id ?? "") && typeof p.name === "string" && p.name.trim())];
}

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
