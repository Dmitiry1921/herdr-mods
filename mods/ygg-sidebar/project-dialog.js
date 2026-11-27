import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { appHome, closeOverlay, exec, machines, pickFolder, props, readTextFile, setShared, shared, spaces, theme, writeTextFile } from "herdr";
import { projectCatalog, sameFolder } from "./project-catalog.js";

const FOLDERS = `set -e
p=$1
case "$p" in
  '~') p=$HOME ;;
  '~/'*) p=$HOME/\${p#??} ;;
  /*) ;;
  *) p=$HOME/$p ;;
esac
if [ "$2" = create ]; then mkdir -p "$p"; fi
cd -P "$p"
printf '%s\\0' "$PWD"
if [ "$2" = list ]; then
  for sub in ./*; do
    if [ -d "$sub" ]; then printf '%s\\0' "\${sub#./}"; fi
  done
fi`;

async function folderOn(on, path, mode) {
  const result = await exec("sh", ["-c", FOLDERS, "herdr-project", path, mode], { on, timeout: 10000 });
  if (result.code !== 0) throw new Error(mode === "create" ? `Не удалось создать папку ${path}` : `Нет такой папки: ${path}`);
  const [folder, ...children] = result.stdout.split("\0").filter(Boolean);
  if (!folder?.startsWith("/")) throw new Error("Не удалось получить путь к папке");
  return { folder, children };
}

export class ProjectDialog {
  constructor(cx) {
    const p = props();
    this.overlay = p.overlay;
    this.reply = p.projectReply;
    this.machine = p.machine ?? null;
    this.path = InputState.new({ placeholder: "Путь к папке" });
    this.path.set_value("~");
    this.name = InputState.new({ placeholder: "Название проекта (по имени папки)" });
    this.children = [];
    this.path.on("submit", (_e, cx) => this.browse(cx));
    this.name.on("submit", (_e, cx) => this.save(cx, false));
    this.path.focus();
    this.browse(cx);
  }

  // Контекст клика живёт до первого await: дальше перерисовка только через cx.spawn, иначе notify после await
  // падает и диалог навсегда остаётся «Проверяю папку…» с серыми кнопками.
  perform(cx, task) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await task(); }
      catch (e) { this.error = e?.message ?? String(e); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  browse(cx, path = this.path.value() || "~") {
    this.perform(cx, async () => {
      let p = path;
      if (!this.machine && path === null) {
        p = await pickFolder({ prompt: "Выбрать папку" });
        if (!p) return;
      }
      const found = await folderOn(this.machine, p, "list");
      this.folder = found.folder;
      this.children = found.children;
      this.path.set_value(found.folder);
    });
  }

  choose(machine, cx) {
    if (this.busy) return;
    this.machine = machine;
    this.path.set_value("~");
    this.folder = null;
    this.children = [];
    this.browse(cx);
  }

  save(cx, create) {
    if (!this.path.value().trim()) return;
    this.perform(cx, async () => {
      const { folder } = await folderOn(this.machine, this.path.value(), create ? "create" : "check");
      const file = `${appHome()}/data/ygg-sidebar/known.json`;
      const raw = await readTextFile(file);
      const known = JSON.parse(raw ?? "{}");
      const project = { folder, machine: this.machine };
      const all = projectCatalog(spaces(), known, shared("ygg.ext"));
      let selected = all.find((p) => sameFolder(p, project));
      if (!selected) {
        const name = this.name.value().trim() || folder.split("/").filter(Boolean).at(-1) || this.machine || "Mac";
        const taken = new Set(all.map((p) => p.name));
        let key = name;
        for (let n = 2; taken.has(key); n++) key = `${name} (${n})`;
        await writeTextFile(file, JSON.stringify({ ...known, [key]: project }, null, 2) + "\n", raw);
        selected = { ...project, name: key, id: null, absent: true, tabs: [] };
      }
      if (this.reply) {
        const { id, name, codexTitle, absent } = selected;
        setShared("ygg.newProjectResult", { request: this.reply,
          project: { id, name, codexTitle: codexTitle ?? null, absent: Boolean(absent), ...project } });
      }
      closeOverlay(this.overlay);
    });
  }

  render() {
    const t = theme();
    const button = (id, text, action, active = false, disabled = this.busy) =>
      div().id(id).px(9).h(30).flex_none().flex().items_center().rounded(6)
        .bg(active ? t.selected : t.raised).text_color(disabled ? t.dim : t.foreground)
        .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => action(cx)))
        .child(text);
    const options = [null, ...new Set(machines().map((m) => m.name).filter(Boolean))];
    const parent = this.folder?.replace(/\/[^/]+$/, "") || "/";
    return v_flex().size_full().gap(10).p(16).bg(t.chrome).text_color(t.foreground).text_size(13)
      .child(div().text_size(17).font_semibold().child("Новый проект"))
      .child(h_flex().w_full().gap(6).overflow_x_scroll().children(options.map((m) =>
        button(`machine-${m ?? "local"}`, m ?? "Этот Mac", (cx) => this.choose(m, cx), this.machine === m))))
      .child(Input.new(this.name).w_full())
      .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).child(Input.new(this.path).w_full()))
        .child(button("browse-path", "Перейти", (cx) => this.browse(cx)))
        .when(!this.machine, (el) => el.child(button("pick-path", "Обзор…", (cx) => this.browse(cx, null)))))
      .child(v_flex().id("project-folders").flex_1().min_h(0).overflow_y_scroll().rounded(6).bg(t.input).p(5).gap(2)
        .when(Boolean(this.folder && this.folder !== "/"), (el) =>
          el.child(button("parent-folder", "↑ Родительская папка", (cx) => this.browse(cx, parent))))
        .children(this.children.map((name) => button(`folder-${name}`, name, (cx) =>
          this.browse(cx, `${this.folder.replace(/\/$/, "")}/${name}`)))))
      .child(div().text_color(t.muted).child(this.folder
        ? `Клик по папке в списке открывает её. «Добавить» берёт открытую: ${this.folder}`
        : "Открой нужную папку в списке или выбери через «Обзор…»"))
      .when(Boolean(this.error || this.busy), (el) => el.child(div().text_color(this.error ? t.ansi1 : t.muted)
        .child(this.error ?? "Проверяю папку…")))
      .child(h_flex().gap(6).justify_end()
        .child(button("cancel-project", "Отмена", () => closeOverlay(this.overlay)))
        .child(button("create-project-folder", "Создать папку и добавить", (cx) => this.save(cx, true)))
        .child(button("add-project-folder", this.folder ? `Добавить «${this.folder.split("/").filter(Boolean).at(-1) ?? "/"}»` : "Добавить папку",
          (cx) => this.save(cx, false), true)));
  }
}
