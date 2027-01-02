// The timeline's own scroller. Only the rows on screen (plus some margin)
// are built, as ordinary elements, so cards can have their own click and
// hover handlers (rows of the app's virtual lists can't). Each row's height
// is measured with on_size_change once drawn; unmeasured rows use an
// estimate. While sticky, the last row's bottom is pinned to the viewport's
// bottom (absolute bottom 0), so a growing streamed answer needs no second
// layout pass. Scrolling up unsticks; reaching the bottom sticks again.
// A new row is drawn in the frame that makes room for it, with no fade: the
// rows above move at once, so a fade would show a blank hole first (#16).

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";

const OVERSCAN = 400;
// what a row shows: a change here (new text, a tool done, a group opened) may truly shrink it
const sig = (r) => r.kind === "item" ? `${r.item.text?.length ?? 0}|${r.item.output?.length ?? 0}|${r.item.status ?? ""}|${r.item.streaming ? 1 : 0}`
  : r.kind === "group" ? `${r.items.length}|${r.items.at(-1)?.status ?? ""}|${r.open ?? ""}` : r.kind;
const EST = { user: 80, assistant: 120, thinking: 34, tool: 44, notice: 32, custom: 56, group: 40, footer: 32, activity: 38 };

export class Timeline {
  constructor(id) {
    this.id = id;
    this.heights = new Map();
    this.offsets = new Map();
    this.sticky = true;
    this.top = 0;
    this.viewH = 0;
    this.total = 0;
    this.shown = [];
    this.heightsSeen = null; // debug only (trace()): row id → [[ms, height]…], the heights it was measured at
    // ygg: якорь прокрутки — первая видимая строка и её место на экране {id, y}. Строки выше неё рисуются отдельным
    // блоком, прижатым низом к якорю, и растут вверх: строка, впервые измеренная выше (оценка ≠ настоящая высота),
    // и подгруженная история больше не сдвигают то, что на экране (пользователь, 07.12.2026: «скролл постоянно дёргается»).
    this.anchor = null;
    // ygg: строка, обрезанная краем ленты, меряет себя меньше настоящей: TextView Herdr считает только видимый кусок
    // (1440 → 74, дамп c-3f6c985c; 4153 → 2747, дамп c-1f384aa3, 09.12.2026). Поэтому якорь — НИЖНИЙ край первой
    // видимой строки: она и всё выше рисуются низом к нему, ниже — верхом, и размер строки на краю ничего на экране
    // не двигает. Удержание старой высоты (pin, 881e61b) убрано: при настоящем уменьшении оно оставляло пустые полосы
    // (пользователь, 10.12.2026: «огромные пробелы между сообщениями»).
    // Ложное уменьшение всё же не принимаем: пока у строки тот же текст и та же ширина ленты (hkey), высота только
    // растёт. Иначе якорная строка, обрезанная сверху, меряла себя то 1078, то 2775 и раскачивала ленту (дамп
    // c-2a70cf14, 11.12.2026). На раскладку это не влияет (min_h нет), только на расчёт прокрутки: пустых полос нет.
    this.hkey = new Map();
    this.viewW = 0;
  }

  unpin() { this.hkey.clear(); } // main.js toggle: свернуть/раскрыть меняет высоту по-настоящему

  h(r) {
    return this.heights.get(r.id) ?? EST[r.kind === "item" ? r.item.kind : r.kind] ?? 60;
  }

  scrollBy(dy) {
    if (this.sticky && dy > 0) {
      this.sticky = false;
      this.top = Math.max(0, this.total - this.viewH);
      this.anchor = null;
    }
    if (this.sticky) return;
    this.top -= dy;
    if (this.anchor) this.anchor.y += dy; // якорь едет вместе с прокруткой
    if (this.top < 0) { this.top = 0; this.anchor = null; }
    // к низу прилипает только прокрутка вниз: укоротившаяся по ложному замеру лента не кидает вниз при прокрутке вверх
    if (dy < 0 && this.top >= this.total - this.viewH - 2) { this.sticky = true; this.anchor = null; }
  }

  trace(debug) {
    this.heightsSeen = debug.trace();
  }

  toBottom() {
    this.sticky = true;
    this.anchor = null;
  }

  // Items were put in front (history): what's on screen stays put by the anchor (view() puts top back from it).
  // ygg: раньше top сдвигался на оценки сырых сообщений, а строки ленты — другие (группы, подвалы): скачок на подгрузке.
  prepended(_items) {}

  // items: the rows (rows.js); row(r): its element; onNearTop(): page older
  // items; thumb: the scrollbar's color (drawn at the pane's edge while scrolled up).
  view(items, row, { onNearTop, thumb } = {}) {
    let total = 0;
    const offs = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      offs[i] = total;
      total += this.h(items[i]);
    }
    this.total = total;
    const rows = [];
    let place;
    if (this.sticky || total <= this.viewH) {
      let used = 0;
      let i = items.length - 1;
      while (i >= 0 && used < this.viewH + OVERSCAN) used += this.h(items[i--]);
      for (let k = i + 1; k < items.length; k++) rows.push(k);
      this.top = Math.max(0, total - this.viewH);
      place = (e) => (total <= this.viewH ? e.top(0) : e.bottom(0));
    } else {
      // место на экране держит якорь — нижний край первой видимой строки: top — от него, а не наоборот
      const ai = this.anchor ? items.findIndex((x) => x.id === this.anchor.id) : -1;
      if (ai >= 0) this.top = this.anchor.top ? offs[ai] - this.anchor.y : offs[ai] + this.h(items[ai]) - this.anchor.y;
      this.top = Math.max(0, Math.min(this.top, total - this.viewH));
      let i = 0;
      while (i < items.length && offs[i] + this.h(items[i]) < this.top - OVERSCAN) i++;
      while (i < items.length && offs[i] < this.top + this.viewH + OVERSCAN) rows.push(i++);
      // ygg: в самом верху ленты первая строка рисуется верхом к краю, якорь — её ВЕРХНИЙ край. Иначе строка, измеренная
      // меньше настоящей (обрезанная сверху TextView меряет только видимый кусок), вылезала за верх низом к якорю, а
      // top уже 0 — дальше не прокрутить, и начало первого сообщения не увидеть никогда (пользователь, 03.01.2027:
      // «почему не могу выше проскролить»). Верх строки у края не зависит от её высоты: подросла — растёт вниз.
      if (this.top <= 0 && rows[0] === 0) {
        this.anchor = { id: items[0].id, y: 0, top: true };
        place = (e, measured) => e.child(v_flex().absolute().left(0).right(0).top(0).children(rows.map((k) => measured(items[k]))));
      }
    }
    if (!place) {
      // новый якорь — первая строка, видная хотя бы краем
      const a = rows.find((k) => offs[k] + this.h(items[k]) > this.top) ?? rows[0];
      this.anchor = a === undefined ? null : { id: items[a].id, y: offs[a] + this.h(items[a]) - this.top };
      const y = this.anchor?.y ?? 0;
      const cut = a === undefined ? 0 : rows.indexOf(a) + 1;
      const above = rows.slice(0, cut), below = rows.slice(cut);
      // якорная строка и выше — низом к якорю (растут вверх), ниже — верхом к нему
      place = (e, measured) => e.child(v_flex().absolute().left(0).right(0).bottom(this.viewH - y).children(above.map((k) => measured(items[k]))))
        .child(v_flex().absolute().left(0).right(0).top(y).children(below.map((k) => measured(items[k]))));
    }
    this.offsets = new Map(rows.map((i) => [items[i].id, offs[i]]));
    this.shown = rows.map((i) => items[i].id);
    // ygg: следующая пачка истории — за три экрана до верха (не меньше 2000 px), а не у самого потолка: пока листаешь,
    // она успевает прийти выше экрана, и в потолок не упираешься (пользователь, 07.12.2026)
    if (this.top < Math.max(2000, this.viewH * 3) && onNearTop && !this.sticky) onNearTop();
    else if (this.sticky && total < this.viewH && onNearTop) onNearTop();
    const measured = (it) => div().id(`row-${it.id}`).w_full()
      .child(div().w_full().child(row(it)).on_size_change((s, cx) => {
      const old = this.heights.get(it.id);
      const key = `${sig(it)}|${this.viewW}`;
      if (old !== undefined && s.height < old && it.kind !== "activity" && this.hkey.get(it.id) === key) return;
      this.hkey.set(it.id, key);
      if (old === s.height) return;
      this.heights.set(it.id, s.height);
      this.heightsSeen?.add(it.id, Math.round(s.height));
      // A row above the viewport changed size: the anchor keeps the view still (view() puts top back from it).
      // Sticky, a known row growing needs no redraw: it's pinned to the bottom.
      if (!this.sticky || old === undefined) cx.notify();
    }));
    return div().id(this.id).relative().flex_1().min_h(0).w_full().overflow_hidden()
      .on_size_change((s, cx) => {
        if (s.height === this.viewH && s.width === this.viewW) return;
        this.viewH = s.height;
        this.viewW = s.width;
        cx.notify();
      })
      .on_scroll_wheel((e, cx) => {
        const before = [this.top, this.sticky];
        this.scrollBy(e.delta.y);
        if (before[0] !== this.top || before[1] !== this.sticky) cx.notify();
      })
      .when(this.sticky || total <= this.viewH, (e) => e.child(place(v_flex().absolute().left(0).right(0)).children(rows.map((i) => measured(items[i])))))
      .when(!(this.sticky || total <= this.viewH), (e) => place(e, measured))
      .when(!this.sticky && total > this.viewH && Boolean(thumb), (e) => {
        const h = Math.max(28, (this.viewH * this.viewH) / total);
        const y = ((this.viewH - h) * this.top) / Math.max(1, total - this.viewH);
        return e.child(div().absolute().right(2).top(y).w(2).h(h).rounded(1).bg(thumb).opacity(0.5)); // ygg: тонкая полупрозрачная полоса, 2 px
      });
  }
}
