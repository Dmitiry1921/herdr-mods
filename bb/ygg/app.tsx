// Ygg для bb, фронтенд: левая панель как ygg-sidebar в Herdr (группы, иконки и цвета проектов, статусы
// цветами Yggdrasil, сессии вне bb), страницы «Вне bb» и «Мои PR», бейдж PR Bitbucket на строке,
// «Скопировать команду продолжения» в меню треда, бюджет LiteLLM в подвале.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadRowMetadata as ThreadRowMetadata,
  experimental_THREAD_ACTION_GROUPS as GROUPS,
  experimental_usePluginId as usePluginId,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useRealtime,
  useRpc,
  useSdk,
  type PluginSidebarThread,
  type PluginThreadListProps,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract, YggConfig } from "./server";
import type { ExternalSession } from "./external";
import type { BitbucketPr } from "./bitbucket";
import type { Budget } from "./litellm";

type Rpc = typeof rpcContract;
type RpcClient = ReturnType<typeof useRpc<Rpc>>;
const NO_GROUP = "Без группы";
const PER_PROJECT = 8;

// Состояния сессий как в ygg-sidebar и Yggdrasil: цвет, подсказка «что это. Клик — что будет».
type Ygg = "working" | "blocked" | "done" | "idle";
const COLOR: Record<Ygg, string> = { working: "#579dff", blocked: "#e5b45b", done: "#2abb7f", idle: "#9fadbc" };
const HINT: Record<Ygg, string> = {
  working: "Агент работает",
  blocked: "Агент ждёт тебя",
  done: "Агент закончил, ты ещё не смотрел",
  idle: "Агент простаивает",
};
const RANK: Record<Ygg, number> = { blocked: 3, done: 2, working: 1, idle: 0 };

function yggState(t: PluginSidebarThread): Ygg {
  switch (t.indicator) {
    case "waiting-for-input":
    case "queued-failed":
    case "unread-error":
    case "plan-mode":
      return "blocked";
    case "unread-success":
      return "done";
    case "runtime":
    case "background-agent":
    case "background-command":
    case "workflow":
    case "working-draft":
    case "queued-waiting":
      return "working";
    default:
      return t.hasPendingInteraction ? "blocked" : t.isUnread ? "done" : "idle";
  }
}

const STYLE = `
@keyframes ygg-glow { 0%,100% { box-shadow: 0 0 0 0 rgba(87,157,255,.45) } 50% { box-shadow: 0 0 0 4px rgba(87,157,255,0) } }
@keyframes ygg-ring { from { box-shadow: 0 0 0 0 color-mix(in srgb, #e5b45b 75%, transparent) } to { box-shadow: 0 0 0 8px transparent } }
.ygg-dot { width: 7px; height: 7px; border-radius: 999px; flex: none }
.ygg-dot.working { animation: ygg-glow 2s ease-in-out infinite }
.ygg-dot.blocked { animation: ygg-ring 1.2s ease-out 3 }
@media (prefers-reduced-motion: reduce) { .ygg-dot { animation: none !important } }
.ygg-row { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px; border-radius: 6px; font-size: 13px; color: inherit; text-decoration: none; cursor: pointer; min-width: 0 }
.ygg-row:hover { background: var(--color-accent, rgba(161,189,217,.08)) }
.ygg-row[data-active="true"] { background: var(--color-accent, rgba(161,189,217,.14)) }
.ygg-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.ygg-group { font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; opacity: .55; padding: 12px 10px 4px; cursor: pointer; user-select: none }
.ygg-more { font-size: 12px; opacity: .6; padding: 2px 8px 2px 34px; cursor: pointer }
.ygg-more:hover { opacity: 1 }
.ygg-ext { opacity: .55 }
.ygg-plus { opacity: 0; border: 0; background: transparent; color: inherit; cursor: pointer; padding: 0 2px }
.ygg-row:hover .ygg-plus { opacity: .7 }
`;

function Dot({ state }: { state: Ygg }) {
  return <span className={`ygg-dot ${state}`} style={{ background: COLOR[state] }} title={HINT[state]} aria-label={HINT[state]} />;
}

function useLocal<T>(key: string, initial: T): [T, (v: T) => void] {
  const pluginId = usePluginId();
  const full = `${pluginId}:${key}`;
  const [v, setV] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(full);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T) => {
      setV(next);
      localStorage.setItem(full, JSON.stringify(next));
    },
    [full],
  );
  return [v, set];
}

function useYggConfig() {
  const rpc = useRpc<Rpc>();
  const [state, setState] = useState<{ config: YggConfig; accounts: { id: string; name: string }[] } | null>(null);
  const load = useCallback(() => {
    rpc.call("config_get", null).then(setState, () => {});
  }, [rpc]);
  useEffect(load, [load]);
  useRealtime("config-changed", load);
  return state;
}

function useExternal(intervalMs = 30_000) {
  const rpc = useRpc<Rpc>();
  const [list, setList] = useState<ExternalSession[]>([]);
  useEffect(() => {
    let alive = true;
    const tick = () => rpc.call("external_list", null).then((r) => alive && setList(r.sessions), () => {});
    tick();
    const id = setInterval(tick, intervalMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [rpc, intervalMs]);
  return list;
}

function usePrs() {
  const rpc = useRpc<Rpc>();
  const [state, setState] = useState<{ prs: BitbucketPr[]; error: string | null }>({ prs: [], error: null });
  useEffect(() => {
    let alive = true;
    const tick = () => rpc.call("prs_list", null).then((r) => alive && setState(r), () => {});
    tick();
    const id = setInterval(tick, 120_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [rpc]);
  return state;
}

const ago = (at: number) => {
  const m = Math.round((Date.now() - at) / 60_000);
  return m < 60 ? `${m} мин` : m < 1440 ? `${Math.round(m / 60)} ч` : `${Math.round(m / 1440)} д`;
};

// ── Левая панель ─────────────────────────────────────────────────────────────

function ThreadRow({ t, depth, active, onNavigate }: { t: PluginSidebarThread; depth: number; active: boolean; onNavigate: () => void }) {
  const navigate = useBbNavigate();
  const state = yggState(t);
  return (
    <ThreadActionsContextMenu thread={t}>
      <a
        href={t.href}
        className="ygg-row"
        data-active={active}
        data-sidebar-thread-shortcut-target=""
        data-sidebar-thread-id={t.id}
        style={{ paddingLeft: 30 + depth * 14 }}
        title={`${t.displayTitle}\n${HINT[state]}. Клик — открыть`}
        onClick={(e) => {
          e.preventDefault();
          navigate.toThread(t.id);
          onNavigate();
        }}
      >
        <span className="ygg-title">{t.displayTitle}</span>
        <ThreadRowMetadata thread={t} />
        {t.isPinned && <Icon name="ygg/pin" style={{ width: 12, height: 12, opacity: 0.6 }} aria-label="Закреплён" />}
        <Dot state={state} />
      </a>
    </ThreadActionsContextMenu>
  );
}

function ExternalRow({ s, depth }: { s: ExternalSession; depth: number }) {
  const navigate = useBbNavigate();
  const agent = s.kind === "claude" ? "Claude" : "Codex";
  return (
    <a
      className="ygg-row ygg-ext"
      style={{ paddingLeft: 30 + depth * 14 }}
      title={`${s.title}\n${agent} вне bb, ${ago(s.at)} назад${s.busy ? ", сейчас открыта в другом окне" : ""}. Клик — продолжить в терминале bb`}
      onClick={(e) => {
        e.preventDefault();
        navigate.toPluginPanel("external", { subPath: s.id });
      }}
    >
      <span className="ygg-title">{s.title}</span>
      <span style={{ fontSize: 10, opacity: 0.7 }}>{s.kind === "claude" ? "CC" : "CX"}</span>
      {s.busy && <Icon name="ygg/monitor" style={{ width: 12, height: 12 }} aria-label="Открыта в другом окне" />}
    </a>
  );
}

// Правый клик по проекту: группа, аккаунт Claude, иконка и цвет (как «Настройки панели» в Herdr).
const ICONS = [
  "folder", "code", "terminal", "command", "git-branch", "bug", "database", "server", "cloud", "cpu", "bot", "brain", "sparkles", "wrench",
  "box", "boxes", "gamepad-2", "joystick", "dices", "puzzle", "rocket", "palette", "pen-tool", "image", "camera", "clapper", "music", "headphones",
  "plane", "train", "car", "bike", "globe", "map-pin", "home", "briefcase", "chart-line", "wallet", "piggy", "shopping-cart", "mail", "calendar", "chat", "users",
  "book", "graduation-cap", "flask-conical", "heart", "star", "zap", "shield", "leaf", "paw", "coffee", "utensils", "dumbbell", "smartphone", "monitor",
];
const COLORS = [
  "#579dff", "#388bff", "#7a9dff", "#6cc3e0", "#60c6d2", "#9f8fef", "#8f7ee7", "#e774bb", "#f87fb0", "#f87168", "#ef5c48", "#d97757",
  "#fea362", "#f5cd47", "#e2b203", "#b3df72", "#94c748", "#4bce97", "#2abb7f", "#1f845a", "#8590a2", "#9fadbc", "#c7d1db", "#ae8e6a",
];

function Chip({ on, children, onClick, title }: { on: boolean; children: ReactNode; onClick: () => void; title?: string }) {
  return (
    <button
      title={title}
      onClick={onClick}
      style={{
        border: `1px solid ${on ? "#579dff" : "rgba(161,189,217,.2)"}`,
        background: on ? "rgba(87,157,255,.15)" : "transparent",
        color: "inherit",
        borderRadius: 6,
        padding: "2px 8px",
        fontSize: 12,
        cursor: "pointer",
      }}
    >
      {children}
    </button>
  );
}

function ProjectEditor({ projectId, cfg, config, accounts, onClose }: {
  projectId: string;
  cfg: YggConfig["projects"][string] | undefined;
  config: YggConfig;
  accounts: { id: string; name: string }[];
  onClose: () => void;
}) {
  const rpc = useRpc<Rpc>();
  const set = (patch: Omit<YggConfig["projects"][string], "color"> & { color?: string }) =>
    rpc.call("project_set", { projectId, patch }).catch((e: unknown) => toast.error(String(e instanceof Error ? e.message : e)));
  const groupAccount = cfg?.group ? config.groupAccounts[cfg.group] : undefined;
  const inherited = accounts.find((a) => a.id === (groupAccount ?? config.claudeDefault))?.name ?? "Основной";
  const label = { fontSize: 11, opacity: 0.6, margin: "8px 0 4px" } as const;
  return (
    <div style={{ margin: "2px 8px 8px 30px", padding: 8, borderRadius: 8, border: "1px solid rgba(161,189,217,.15)", fontSize: 12 }}>
      <div style={label}>Группа</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {[...config.groups, NO_GROUP].map((g) => (
          <Chip key={g} on={(cfg?.group ?? NO_GROUP) === g} onClick={() => set({ group: g === NO_GROUP ? "" : g })}>
            {g}
          </Chip>
        ))}
      </div>
      <div style={label}>Аккаунт Claude</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        <Chip on={!cfg?.claudeAccount} onClick={() => set({ claudeAccount: "" })} title="Аккаунт группы или по умолчанию">
          Как у группы ({inherited})
        </Chip>
        {accounts.map((a) => (
          <Chip key={a.id} on={cfg?.claudeAccount === a.id} onClick={() => set({ claudeAccount: a.id })}>
            {a.name}
          </Chip>
        ))}
      </div>
      <div style={label}>Иконка</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 2 }}>
        {ICONS.map((i) => (
          <button
            key={i}
            title={i}
            onClick={() => set({ icon: i })}
            style={{ border: 0, borderRadius: 4, padding: 3, cursor: "pointer", color: cfg?.color ?? "inherit", background: cfg?.icon === i ? "rgba(87,157,255,.25)" : "transparent" }}
          >
            <Icon name={`ygg/${i}`} style={{ width: 14, height: 14, display: "block" }} />
          </button>
        ))}
      </div>
      <div style={label}>Цвет</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        <button title="Без цвета" onClick={() => set({ color: "" })} style={{ width: 16, height: 16, borderRadius: 999, border: "1px dashed rgba(161,189,217,.5)", background: "transparent", cursor: "pointer" }} />
        {COLORS.map((c) => (
          <button
            key={c}
            title={c}
            onClick={() => set({ color: c })}
            style={{ width: 16, height: 16, borderRadius: 999, border: cfg?.color === c ? "2px solid #fff" : 0, background: c, cursor: "pointer" }}
          />
        ))}
      </div>
      <div style={{ textAlign: "right", marginTop: 8 }}>
        <Chip on={false} onClick={onClose}>Готово</Chip>
      </div>
    </div>
  );
}

function ProjectBlock({
  project,
  cfg,
  threads,
  external,
  props,
  config,
  accounts,
}: {
  project: { id: string; name: string };
  cfg: YggConfig["projects"][string] | undefined;
  threads: PluginSidebarThread[];
  external: ExternalSession[];
  props: PluginThreadListProps;
  config?: YggConfig;
  accounts?: { id: string; name: string }[];
}) {
  const [editing, setEditing] = useState(false);
  const navigate = useBbNavigate();
  const [collapsed, setCollapsed] = useLocal<boolean>(`collapsed:${project.id}`, false);
  const [all, setAll] = useState(false);
  const roots = threads.filter((t) => !t.parentThreadId || !threads.some((x) => x.id === t.parentThreadId));
  const children = (id: string) => threads.filter((t) => t.parentThreadId === id);
  const ordered = [...roots].sort(
    (a, b) => Number(b.isPinned) - Number(a.isPinned) || RANK[yggState(b)] - RANK[yggState(a)] || b.updatedAt - a.updatedAt,
  );
  const shown = all ? ordered : ordered.slice(0, PER_PROJECT);
  const extShown = all ? external : external.filter((s) => Date.now() - s.at < 864e5).slice(0, Math.max(0, PER_PROJECT - shown.length));
  const hidden = ordered.length - shown.length + external.length - extShown.length;
  const top = threads.reduce<Ygg>((m, t) => (RANK[yggState(t)] > RANK[m] ? yggState(t) : m), "idle");
  const color = cfg?.color;
  const tree = (t: PluginSidebarThread, depth: number): ReactNode[] => [
    <ThreadRow key={t.id} t={t} depth={depth} active={props.activeThreadId === t.id} onNavigate={props.onNavigate} />,
    ...children(t.id).flatMap((c) => tree(c, depth + 1)),
  ];
  return (
    <div>
      <div
        className="ygg-row"
        onClick={() => setCollapsed(!collapsed)}
        onContextMenu={(e) => {
          if (!config) return;
          e.preventDefault();
          setEditing(!editing);
        }}
        title={`${project.name}. Клик — ${collapsed ? "развернуть" : "свернуть"}, правый клик — группа, аккаунт, иконка, цвет`}
      >
        <Icon name={`ygg/${cfg?.icon ?? "folder"}`} fallback="Folder" style={{ width: 16, height: 16, flex: "none", ...(color ? { color } : {}) }} />
        <span className="ygg-title" style={{ fontWeight: 500 }}>
          {project.name}
        </span>
        <button
          className="ygg-plus"
          title="Новая сессия. Клик — открыть окно новой сессии в этом проекте"
          onClick={(e) => {
            e.stopPropagation();
            navigate.toCompose({ projectId: project.id, focusPrompt: true });
            props.onNavigate();
          }}
        >
          +
        </button>
        {collapsed && top !== "idle" && <Dot state={top} />}
      </div>
      {editing && config && (
        <ProjectEditor projectId={project.id} cfg={cfg} config={config} accounts={accounts ?? []} onClose={() => setEditing(false)} />
      )}
      {!collapsed && (
        <>
          {shown.flatMap((t) => tree(t, 0))}
          {extShown.map((s) => (
            <ExternalRow key={`${s.kind}:${s.id}`} s={s} depth={0} />
          ))}
          {hidden > 0 && (
            <div className="ygg-more" onClick={() => setAll(true)} title="Ещё сессии проекта. Клик — показать все">
              Показать больше ({hidden})
            </div>
          )}
          {all && ordered.length + external.length > PER_PROJECT && (
            <div className="ygg-more" onClick={() => setAll(false)}>
              Свернуть
            </div>
          )}
        </>
      )}
    </div>
  );
}

function YggThreadList(props: PluginThreadListProps) {
  const { status, threads, projects } = useSidebarThreads();
  const yggState_ = useYggConfig();
  const config = yggState_?.config ?? null;
  const accounts = yggState_?.accounts ?? [];
  const external = useExternal();
  const [hiddenGroups, setHiddenGroups] = useLocal<string[]>("hiddenGroups", []);
  const visible = useMemo(() => threads.filter((t) => !t.isHidden && !t.isArchived), [threads]);
  if (status === "loading" || !config) return <div className="ygg-more">Загрузка…</div>;
  const groups = [...config.groups, NO_GROUP];
  const byGroup = new Map<string, typeof projects>();
  for (const p of projects) {
    if (p.isPersonal) continue;
    const g = config.projects[p.id]?.group;
    const key = g && config.groups.includes(g) ? g : NO_GROUP;
    byGroup.set(key, [...(byGroup.get(key) ?? []), p]);
  }
  const personal = projects.find((p) => p.isPersonal);
  const personalThreads = personal ? visible.filter((t) => t.projectId === personal.id) : [];
  return (
    <div style={{ paddingBottom: 12 }}>
      <style>{STYLE}</style>
      {groups.map((g) => {
        const list = byGroup.get(g) ?? [];
        if (!list.length) return null;
        const hidden = hiddenGroups.includes(g);
        return (
          <div key={g}>
            <div
              className="ygg-group"
              onClick={() => setHiddenGroups(hidden ? hiddenGroups.filter((x) => x !== g) : [...hiddenGroups, g])}
              title={`Группа «${g}». Клик — ${hidden ? "показать" : "скрыть"} проекты`}
            >
              {g} {hidden ? "›" : ""}
            </div>
            {!hidden &&
              list.map((p) => (
                <ProjectBlock
                  key={p.id}
                  project={p}
                  cfg={config.projects[p.id]}
                  threads={visible.filter((t) => t.projectId === p.id)}
                  external={external.filter((s) => s.projectId === p.id)}
                  props={props}
                  config={config}
                  accounts={accounts}
                />
              ))}
          </div>
        );
      })}
      {personal && personalThreads.length > 0 && (
        <div>
          <div className="ygg-group">Без проекта</div>
          <ProjectBlock project={{ id: personal.id, name: personal.name }} cfg={{ icon: "chat" }} threads={personalThreads} external={[]} props={props} />
        </div>
      )}
    </div>
  );
}

// ── Страница «Вне bb»: продолжить внешнюю сессию в терминале bb ────────────────

const opening = new Set<string>();

function ExternalPanel({ subPath }: PluginNavPanelProps) {
  const sessions = useExternal(30_000);
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const [opened, setOpened] = useState<string | null>(null);
  const id = subPath ? decodeURIComponent(subPath.split("/")[0]) : null;
  const s = id ? sessions.find((x) => x.id === id) : undefined;
  useEffect(() => {
    if (!s || opened === s.id || !s.hostId || opening.has(s.id)) return;
    setOpened(s.id);
    opening.add(s.id);
    const hostId = s.hostId;
    // Метка id в заголовке: терминал этой сессии уже открыт (другое окно, перезагрузка) — показываем его,
    // а не запускаем второй процесс на ту же сессию.
    const mark = `· ${s.id.slice(0, 8)}`;
    (async () => {
      const { sessions: open } = await sdk.terminals.list({ scope: { kind: "host_path", hostId } });
      const found = open.find((t) => t.status === "running" && t.title.includes(mark));
      const term =
        found ??
        (await sdk.terminals.create({
          cols: 200,
          rows: 50,
          title: `${s.title.slice(0, 50)} ${mark}`,
          scope: { kind: "host_path", hostId, cwd: s.cwd },
          start: { mode: "command", command: s.command },
        }));
      await navigate.experimental_openTerminal({ terminalId: term.id });
    })()
      .catch((e: unknown) => toast.error(`Не открылся терминал: ${String(e instanceof Error ? e.message : e)}`))
      .finally(() => opening.delete(s.id));
  }, [s, opened, sdk, navigate]);
  return (
    <div style={{ padding: 16, maxWidth: 900 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>Сессии вне bb</h2>
      <p style={{ fontSize: 13, opacity: 0.7, marginBottom: 12 }}>
        Claude из терминала, приложения Claude и чатов Herdr, Codex из приложения и CLI за 14 дней. Клик открывает сессию в терминале bb командой продолжения.
        {s ? ` Открыта: ${s.title}` : ""}
      </p>
      {sessions.map((x) => (
        <a
          key={`${x.kind}:${x.id}`}
          className="ygg-row"
          data-active={x.id === id}
          title={`${x.cwd}\n${x.command}\nКлик — продолжить в терминале bb`}
          onClick={(e) => {
            e.preventDefault();
            setOpened(null);
            navigate.toPluginPanel("external", { subPath: x.id });
          }}
        >
          <span style={{ width: 22, fontSize: 10, opacity: 0.7 }}>{x.kind === "claude" ? "CC" : "CX"}</span>
          <span className="ygg-title">{x.title}</span>
          <span style={{ fontSize: 11, opacity: 0.6 }}>{x.cwd.split("/").slice(-1)[0]}</span>
          <span style={{ fontSize: 11, opacity: 0.6, width: 56, textAlign: "right" }}>{ago(x.at)}</span>
        </a>
      ))}
    </div>
  );
}

// ── Страница «Мои PR» ──────────────────────────────────────────────────────────

function PrsPanel() {
  const { prs, error } = usePrs();
  const navigate = useBbNavigate();
  return (
    <div style={{ padding: 16, maxWidth: 900 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>Мои PR в Bitbucket</h2>
      {error && <p style={{ fontSize: 13, color: "#f87168", marginBottom: 8 }}>{error}</p>}
      {!prs.length && !error && <p style={{ fontSize: 13, opacity: 0.7 }}>Открытых PR нет.</p>}
      {(["author", "reviewer"] as const).map((role) => {
        const list = prs.filter((p) => p.role === role);
        if (!list.length) return null;
        return (
          <div key={role}>
            <div className="ygg-group">{role === "author" ? "Мои" : "На ревью"}</div>
            {list.map((p) => (
              <a
                key={`${p.repo}#${p.id}`}
                className="ygg-row"
                href={p.url}
                title={`${p.repo} #${p.id} · ${p.branch}. Клик — открыть в Bitbucket`}
                onClick={(e) => {
                  if (navigate.openUrl(p.url)) e.preventDefault();
                }}
              >
                <span style={{ fontSize: 11, opacity: 0.6, width: 120 }}>{p.repo.split("/")[1]}</span>
                <span className="ygg-title">{p.title}</span>
                <span style={{ fontSize: 11, opacity: 0.7 }}>{p.state === "DRAFT" ? "черновик" : `#${p.id}`}</span>
              </a>
            ))}
          </div>
        );
      })}
    </div>
  );
}

// ── Бейдж PR Bitbucket на строке треда: по ветке окружения ─────────────────────

type PrByBranch = Map<string, BitbucketPr>;
function usePrByBranch(): PrByBranch {
  const { prs } = usePrs();
  return useMemo(() => new Map(prs.filter((p) => p.role === "author").map((p) => [p.branch, p])), [prs]);
}
function PrBadge({ thread, data }: { thread: PluginSidebarThread; data: PrByBranch }) {
  const pr = thread.environment?.branchName ? data.get(thread.environment.branchName) : undefined;
  if (!pr) return null;
  return (
    <span title={`PR #${pr.id} в ${pr.repo}: ${pr.title}`} style={{ fontSize: 10, opacity: 0.75, whiteSpace: "nowrap" }}>
      #{pr.id}
    </span>
  );
}

// ── Бюджет LiteLLM в подвале ───────────────────────────────────────────────────

function BudgetPanel() {
  const rpc = useRpc<Rpc>();
  const [budget, setBudget] = useState<Budget | null | undefined>(undefined);
  useEffect(() => {
    rpc.call("budget_get", null).then((r) => setBudget(r.budget), () => setBudget(null));
  }, [rpc]);
  if (budget === undefined) return <div className="ygg-more">Загрузка…</div>;
  if (!budget) return <div className="ygg-more">Нет litellm.json или ключа LiteLLM</div>;
  const pct = Math.min(100, Math.round((budget.spend / budget.budget) * 100));
  return (
    <div style={{ padding: "8px 10px", fontSize: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
        <span>DeepSeek · LiteLLM</span>
        <span>
          ${budget.spend.toFixed(2)} из ${budget.budget}
          {budget.period ? ` в ${budget.period}` : ""}
        </span>
      </div>
      <div style={{ height: 4, borderRadius: 2, background: "rgba(161,189,217,.15)" }}>
        <div style={{ width: `${pct}%`, height: 4, borderRadius: 2, background: pct > 90 ? "#e5b45b" : "#9fadbc" }} />
      </div>
      <div style={{ opacity: 0.6, marginTop: 4 }}>Осталось ${Math.max(0, budget.budget - budget.spend).toFixed(2)}; время сброса шлюз не сообщает</div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "ygg",
    title: "Ygg",
    description: "Как в Herdr: группы, иконки и цвета проектов, статусы Yggdrasil, сессии вне bb.",
    component: YggThreadList,
  });
  app.slots.navPanel({ id: "external", title: "Вне bb", icon: "ygg/terminal", path: "external", component: ExternalPanel });
  app.slots.navPanel({ id: "prs", title: "Мои PR", icon: "ygg/git-branch", path: "prs", component: PrsPanel });
  app.slots.experimental_threadRowMetadata<PrByBranch>({
    id: "bitbucket-pr",
    order: 20,
    useData: usePrByBranch,
    component: PrBadge,
  });
  // Как «Скопировать команду продолжения» и «Скопировать папку» в меню сессии ygg-sidebar.
  app.slots.experimental_threadAction<RpcClient>({
    id: "copy-resume",
    title: "Скопировать команду продолжения",
    icon: "ygg/terminal",
    group: GROUPS.open,
    useData: () => useRpc<Rpc>(),
    item: ({ thread, data }) => ({
      label: "Скопировать команду продолжения",
      icon: "ygg/terminal",
      run: async () => {
        const { command } = await data.call("resume_command", { threadId: thread.id });
        if (!command) return void toast.error("Сессия агента ещё не началась");
        await navigator.clipboard.writeText(command);
        toast.success("Команда продолжения скопирована");
      },
    }),
  });
  app.slots.experimental_threadAction({
    id: "copy-folder",
    title: "Скопировать папку",
    icon: "ygg/folder",
    group: GROUPS.open,
    item: ({ thread }) => {
      const path = thread.environment?.path;
      return path
        ? {
            label: "Скопировать папку",
            icon: "ygg/folder",
            run: async () => {
              await navigator.clipboard.writeText(path);
              toast.success("Папка скопирована");
            },
          }
        : null;
    },
  });
  app.experimental_sidebarFooter.register({ kind: "disclosure", id: "budget", label: "Бюджет DeepSeek", icon: "ygg/wallet", component: BudgetPanel });
});
