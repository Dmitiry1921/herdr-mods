#!/bin/sh
# Ставит моды в Herdr: свои — копией в папку Herdr (после git pull запустить ещё раз; Herdr перечитывает мод только
# при записи в свою папку, правки в клоне по ссылке он не видел до перезапуска),
# правки встроенных модов (overrides/) — копией поверх, оригинал сохраняется как .orig.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
HERDR=${HERDR_APP_HOME:-${HERDR_HOME:-$HOME/.config/herdr-app}}
[ -d "$HERDR/mods" ] || { echo "Нет $HERDR/mods: Herdr не запускался или HERDR_APP_HOME другой"; exit 1; }
for m in "$HERE"/mods/*/; do
  n=$(basename "$m"); dst="$HERDR/mods/$n"
  [ -L "$dst" ] && rm "$dst"
  mkdir -p "$dst" && rsync -a --checksum --exclude jsconfig.json --exclude '*.d.ts' "$HERE/mods/$n/" "$dst/"; echo "мод $n"
done
for f in $(cd "$HERE/overrides" && find . -type f ! -name jsconfig.json); do
  dst="$HERDR/mods/$f"
  [ -f "$dst" ] && [ ! -f "$dst.orig" ] && cp "$dst" "$dst.orig"
  # Только изменённое: каждая запись перезагружает мод, а с ним пропадает недописанный текст.
  cmp -s "$HERE/overrides/$f" "$dst" || { cp "$HERE/overrides/$f" "$dst"; echo "правка $f"; }
done
# Herdr разрешает импорт только из папки самого мода.
for m in ygg-new ygg-sidebar chat; do
  src="$HERE/mods/ygg-settings/claude-profiles.mjs"; dst="$HERDR/mods/$m/claude-profiles.mjs"
  cmp -s "$src" "$dst" || cp "$src" "$dst"
done
for d in themes layouts; do
  mkdir -p "$HERDR/$d"
  for f in "$HERE/$d/"*.json; do cmp -s "$f" "$HERDR/$d/$(basename "$f")" || cp "$f" "$HERDR/$d/"; done
done
# Сторож диктовки (mods/ygg-new/dictate-reaper.sh): раз в минуту гасит брошенные записи микрофона, и без Herdr тоже.
if [ "$(uname)" = Darwin ]; then
  plist="$HOME/Library/LaunchAgents/com.ygg.dictate-reaper.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$plist.new" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.ygg.dictate-reaper</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$HERDR/mods/ygg-new/dictate-reaper.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>HERDR_APP_HOME</key><string>$HERDR</string></dict>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$HERDR/data/dictate-reaper.log</string>
  <key>StandardErrorPath</key><string>$HERDR/data/dictate-reaper.log</string>
</dict></plist>
PLIST
  if cmp -s "$plist.new" "$plist" && launchctl print "gui/$(id -u)/com.ygg.dictate-reaper" >/dev/null 2>&1; then rm "$plist.new"
  else
    mv "$plist.new" "$plist"
    launchctl bootout "gui/$(id -u)/com.ygg.dictate-reaper" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$plist" && echo "сторож диктовки (launchd, раз в минуту)"
  fi
fi
# Откуда кнопка «Обновить» (ygg-status/update.sh) берёт новые версии: клон, из которого ставили руками.
mkdir -p "$HERDR/data/ygg-mods"
[ -d "$HERE/.git" ] && echo "$HERE" > "$HERDR/data/ygg-mods/repo"
echo "Раскладка ygg: herdr-app do layout.switch '{\"name\":\"ygg\"}'"
