#!/bin/sh
# Сторож диктовки: launchd запускает раз в минуту (install.sh ставит ~/Library/LaunchAgents/com.ygg.dictate-reaper.plist).
# Диктовка (dictate.mjs) пишет микрофон через ffmpeg. Когда Herdr убивал её жёстко, ffmpeg оставался сиротой и писал
# часами (09.12.2026: шесть записей, 1,7 ГБ, самая старая 7 часов). Сторож работает и без Herdr:
#   - ffmpeg диктовки без хозяина (родитель — launchd, pid 1) — остановить;
#   - любая запись диктовки дольше 17 минут (сама диктовка кончается на 15) — остановить вместе с её dictate.mjs;
#   - файлы записи, которые не менялись 10 минут, — удалить.
DIR=${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/dictate
LIMIT=1020 # секунд

# Мягко (ffmpeg на SIGINT закрывает файл), а не ушёл за 2 с — SIGKILL.
stop() { kill "-$1" "$2" 2>/dev/null || return 1; ( sleep 2; kill -0 "$2" 2>/dev/null && kill -KILL "$2" 2>/dev/null ) & }

# etime ps (macOS): [[дд-]чч:]мм:сс → секунды
secs() { echo "$1" | awk -F'[-:]' '{ n = NF; s = $n + $(n-1) * 60; if (n > 2) s += $(n-2) * 3600; if (n > 3) s += $(n-3) * 86400; print s }'; }

ps -axo pid=,ppid=,etime=,command= | { while read -r pid ppid etime cmd; do
  case "$cmd" in
    ffmpeg*"$DIR/"*) ;;
    *dictate.mjs*"$DIR/"*) ;;
    *) continue ;;
  esac
  age=$(secs "$etime")
  if [ "$ppid" = 1 ] && [ "${cmd#ffmpeg}" != "$cmd" ]; then
    stop INT "$pid" && echo "$(date '+%F %T') сирота ffmpeg $pid ($etime)"
  elif [ "$age" -gt "$LIMIT" ]; then
    stop TERM "$pid" && echo "$(date '+%F %T') дольше 17 минут: $pid ($etime) ${cmd%% *}"
  fi
done; wait; } # wait: launchd не должен убить добивание вместе со скриптом

[ -d "$DIR" ] && find "$DIR" -maxdepth 1 -name '*.pcm' -mmin +10 -print -delete 2>/dev/null | sed "s/^/$(date '+%F %T') удалён /"
exit 0
