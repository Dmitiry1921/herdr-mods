#!/bin/sh
# Установка GigaAM для диктовки в ~/.cache/gigaam: код с GitHub, Python 3.12 через uv, модель v4 (~0,5 ГБ).
# Запускает dictate.mjs в фоне, если GigaAM ещё нет; пока ставится, диктовка идёт через whisper.
set -e
D="$HOME/.cache/gigaam"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
mkdir -p "$D"
exec 9>"$D/setup.lock"
[ -d "$D/src" ] || git clone -q --depth 1 https://github.com/salute-developers/GigaAM.git "$D/src"
[ -x "$D/venv/bin/python" ] || uv venv -q -p 3.12 "$D/venv"
VIRTUAL_ENV="$D/venv" uv pip install -q -e "$D/src[torch]"
"$D/venv/bin/python" -c 'import gigaam; gigaam.load_model("v4_rnnt", device="cpu")'
touch "$D/ready"
