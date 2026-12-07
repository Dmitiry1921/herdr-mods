// ygg: общий снимок списков Herdr для фоновой работы чатов. Тик каждого чата (раз в 400 мс) звал panes(),
// terminals(), spaces(), focused() по нескольку раз, и каждый вызов копирует в JS весь список: при 21 чате и 43
// терминалах на это уходило ~75% главного потока, Herdr тормозил целиком (замер data/chat-perf, 07.12.2026).
// Вне отрисовки все чаты берут один снимок на 200 мс (верх файла мода один на все копии). Во время отрисовки —
// всегда живой вызов: чтение в render подписывает вид на изменения, снимок бы её потерял.
import { panes as livePanes, terminals as liveTerminals, spaces as liveSpaces, focused as liveFocused } from "herdr";

const TTL = 200;
let rendering = 0;
export const renderScope = (fn) => { rendering++; try { return fn(); } finally { rendering--; } };

function snap(fn) {
  let value, at = -Infinity;
  return (...args) => {
    if (rendering || args.length) return fn(...args);
    const now = Date.now();
    if (now - at >= TTL) { value = fn(); at = now; }
    return value;
  };
}

export const panes = snap(livePanes);
export const terminals = snap(liveTerminals);
export const spaces = snap(liveSpaces);
export const focused = snap(liveFocused);
