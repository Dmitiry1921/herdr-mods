// ygg: ответ на кусок ответа агента, как в Claude. Выделил текст в чате: у конца выделения полоска
// (bar): «Ответить», «Цитировать», микрофон. «Ответить» и микрофон открывают окошко (box) с цитатой и полем: пишешь
// или диктуешь ответ, Enter добавляет в поле ввода чата пару «> цитата / ответ». Так можно ответить на десяток
// вопросов агента по очереди и в любом порядке и отправить всё одним сообщением. Окна — копии мода (overlay),
// свой чат они находят по id: команда идёт через shared «ygg.quoteCmd» (main.js takeQuote).
import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { appHome, closeOverlay, exec, openOverlay, props, setShared, shared, theme } from "herdr";
import * as fs from "fs/promises";
import { alpha, icon, spinner, MOD } from "./util.js";
import { openUrl } from "./links.js";

const RUN = 'n=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1); exec "${n:-node}" "$0" "$@"';
export const BAR = { w: 296, h: 40 }, BOX = { w: 440, h: 222 };
// Меню правого клика по ссылке в тексте чата (rich.js linkMenu): та же копия мода, режим link.
export const LINK_MENU = { w: 230, h: 76 };
export const quoteCmdFile = (chat) => `${appHome()}/data/herdr-chat/quote-cmd/${chat}.json`;

// Черновик ответа на кусок: окошко — всплывающее, клик мимо его закрывает, и набранное (три абзаца) пропадало
// (пользователь, 07.12.2026). Текст держится в shared по чату и цитате; та же цитата открывается с ним снова.
const DRAFTS = "ygg.quoteDrafts";
const draftKey = (p) => `${p.chat}:${String(p.text ?? "").slice(0, 300)}`;
const draftOf = (p) => shared(DRAFTS)?.[draftKey(p)] ?? "";
function saveDraft(p, text) {
  const all = { ...(shared(DRAFTS) ?? {}) };
  if (text.trim()) all[draftKey(p)] = text; else delete all[draftKey(p)];
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 30))) delete all[k]; // не копить
  setShared(DRAFTS, all);
}

export class QuoteBar {
  constructor(p, cx) {
    this.p = p;
    cx.spawn(async (cx) => { await cx.sleep(16); cx.notify(); }); // первый кадр сразу, а не на следующем событии ввода
    if (p.link) return;
    if (!p.box) {
      // Полоска забирает фокус у текста, и ⌘C выделенного уходил в никуда (пользователь, 08.12.2026): ловим его здесь.
      this.focus = cx.focus_handle();
      cx.spawn(async (cx) => { await cx.sleep(30); this.focus.focus(); });
      return;
    }
    // ygg: многострочное поле — длинный (надиктованный) ответ уезжал одной строкой вправо (пользователь, 09.12.2026).
    // Поле с одной строки растёт по тексту до 4, дальше прокрутка (окно Herdr не растёт — под 4 строки оно и рассчитано). Enter — добавить (composer.js, HerdrQuoteBox).
    this.input = TextareaState.new({ placeholder: "Ответ на этот кусок" });
    this.input.set_auto_grow(1, 4);
    // ygg: правка цитаты из поля ввода (composer.js, клик по строке цитаты): в поле — уже написанный ответ
    if (draftOf(p) || p.reply) this.setText(draftOf(p) || p.reply);
    this.input.on("change", () => saveDraft(this.p, this.input.value()));
    cx.spawn(async (cx) => { await cx.sleep(30); this.input.focus(); if (p.dictate) this.dictate(cx); });
  }

  // Черновик стирает чат, когда забрал ответ (main.js takeQuote): не забрал — текст остаётся, «Продолжить ответ» вернёт.
  // Команда — и в shared, и в файл (quoteCmdFile): shared из всплывашки чат видел только на следующем событии ввода —
  // Enter в окошке «ничего не делал», цитата появлялась со вторым выделением (пользователь, 08.12.2026). Файл чат
  // читает сам, пока ждёт ответа. Окно закрывается, когда файл записан.
  send(reply) {
    const cmd = { chat: this.p.chat, text: this.p.text, reply, n: Date.now(), ...(this.p.edit != null ? { edit: this.p.edit } : {}) };
    setShared("ygg.quoteCmd", cmd);
    const file = quoteCmdFile(this.p.chat);
    fs.mkdir(file.slice(0, file.lastIndexOf("/")), { recursive: true })
      .then(() => fs.writeFile(file, JSON.stringify(cmd))).catch(() => {})
      .finally(() => closeOverlay(props()?.overlay));
  }

  open(dictate) {
    const at = this.p.at;
    closeOverlay(props()?.overlay);
    openOverlay({ mod: MOD, kind: "popup", width: BOX.w, height: BOX.h, at, props: { quoteBar: { ...this.p, box: true, dictate } } });
  }

  // Текст и курсор в конец: поле прокручивается к последним словам, как поле ввода чата при диктовке.
  setText(text) {
    this.input.set_value(text);
    this.input.set_selected_range({ start: text.length, end: text.length });
  }

  submit(cx) {
    if (this.dict) { this.after = true; this.stop(cx); return; } // дораспознать хвост и потом добавить
    const reply = this.input.value().trim();
    if (reply || this.p.edit != null) this.send(reply); // правка: пустой ответ — убрать ответ, цитата остаётся
  }

  stop(cx) {
    if (this.dict !== "rec") return;
    this.dict = "busy";
    fs.writeFile(`${this.base}.stop`, "1").catch(() => {});
    cx.notify();
  }

  // Диктовка тем же dictate.mjs, что и в поле ввода: текст растёт с конца, к набранному дописывается.
  dictate(cx) {
    if (this.dict) return this.stop(cx);
    this.base = `${appHome()}/data/dictate/q-${Math.random().toString(36).slice(2, 8)}`;
    const pre = this.input.value();
    let shown = "";
    const show = async (cx) => {
      const text = await fs.readFile(`${this.base}.txt`, "utf8").catch(() => "");
      if (text !== shown) { shown = text; this.setText(pre && text && !/\s$/.test(pre) ? `${pre} ${text}` : `${pre}${text}`); saveDraft(this.p, this.input.value()); cx.notify(); }
      if (!this.live && (await fs.readFile(`${this.base}.live`, "utf8").catch(() => ""))) { this.live = true; cx.notify(); }
    };
    this.dict = "rec"; this.live = false;
    cx.notify();
    const tick = cx.timer.every(100, (cx) => { cx.spawn(show); });
    const base = this.base, beat = cx.timer.every(1000, () => { fs.writeFile(`${base}.beat`, "").catch(() => {}); }); // dictate.mjs: окно живо
    cx.spawn(async (cx) => {
      await exec("sh", ["-c", RUN, `${appHome()}/mods/ygg-new/dictate.mjs`, this.base], { timeout: 16 * 60000 }).catch(() => {});
      beat.cancel();
      tick.cancel();
      await show(cx);
      this.dict = null;
      cx.notify();
      if (this.after) this.submit(cx);
    });
  }

  render(cx) {
    const t = theme(), p = this.p;
    const btn = (id, tip, act) => h_flex().id(id).h(28).px(9).gap(6).items_center().rounded(6).cursor_pointer().flex_none()
      .hover((st) => st.bg(t.hover ?? alpha(t.foreground, 0.08))).tooltip(tip).on_click((_e, cx) => act(cx));
    const bg = t.popover ?? t.background;
    if (p.link) {
      const url = p.link.url, close = () => closeOverlay(props()?.overlay);
      const row = (id, ic, text, tip, act) => btn(id, tip, (cx) => { act(cx); close(); }).w_full().child(icon(ic, 14)).child(text);
      return v_flex().size_full().p(4).gap(2).bg(bg).text_size(13).text_color(t.foreground)
        .child(row("l-open", "globe", "Открыть в браузере", url, () => {
          const session = /^herdr:\/\/session\/[\w-]+\/([\w-]+)/i.exec(url);
          if (session) setShared("ygg.openSession", { id: session[1], n: Date.now() });
          else if (/^https?:\/\//i.test(url)) openUrl(url); else exec("open", ["--", url]).catch(() => {});
        }))
        .child(row("l-copy", "copy", "Скопировать ссылку", url, (cx) => cx.write_to_clipboard(url)));
    }
    if (!p.box) {
      return h_flex().size_full().px(4).gap(2).items_center().justify_center().bg(bg).text_size(13).text_color(t.foreground)
        .track_focus(this.focus)
        .on_key_down((e, cx) => {
          if (!(e.modifiers.platform || e.modifiers.control) || e.key !== "c") return;
          cx.write_to_clipboard(p.text);
          cx.stop_propagation();
          closeOverlay(props()?.overlay);
        })
        .child(btn("q-reply", draftOf(p) ? "Есть недописанный ответ на этот кусок. Клик — продолжить" : "Ответить на выделенное. Клик — поле для ответа", () => this.open(false))
          .child(icon("reply", 14)).child(draftOf(p) ? "Продолжить ответ" : "Ответить"))
        .child(btn("q-quote", "Цитировать. Клик — выделенное в поле ввода", () => this.send("")).child(icon("text-quote", 14)).child("Цитировать"))
        .child(div().w(1).h(18).bg(t.border))
        .child(btn("q-mic", "Ответить голосом. Клик — поле для ответа и запись", () => this.open(true)).child(icon("mic", 15)));
    }
    const warm = this.dict === "rec" && !this.live; // микрофон ещё открывается: говорить после звука
    const rec = this.dict === "rec", busy = this.dict === "busy" || warm;
    return v_flex().size_full().p(10).gap(8).bg(bg).text_size(13).text_color(t.foreground)
      .child(div().pl(8).border_l_2().border_color(t.border).text_color(t.muted).max_h(38).overflow_hidden().child(p.text))
      .child(h_flex().gap(6).items_start()
        .child(div().flex_1().min_w(0).key_context("HerdrQuoteBox").on_action("herdrchat_quote_send", (_e, cx) => this.submit(cx))
          .child(Textarea.new(this.input).w_full()))
        .child(btn("q-dict", rec ? "Остановить запись. Клик — дораспознать" : "Надиктовать ответ. Клик — запись", (cx) => this.dictate(cx))
          .text_color(rec ? t.ansi1 ?? t.foreground : t.muted)
          .child(busy ? spinner(14, t.muted) : icon(rec ? "square" : "mic", rec ? 11 : 15))))
      .child(div().text_size(11.5).text_color(t.dim).child(warm ? "Включаю микрофон: говори после звука" : rec || busy ? "Говори; Enter — дораспознать и добавить" : (p.edit != null ? "Enter — сохранить ответ; пусто — цитата без ответа" : "Enter — добавить к сообщению, ответы уйдут вместе")));
  }
}
