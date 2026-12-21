---
name: ygg
description: "Настройки Ygg в bb: группы, иконки, цвета и аккаунт Claude проектов, сессии Claude и Codex вне bb, PR из Bitbucket, бюджет LiteLLM. Использовать, когда просят перенести проект в группу, сменить иконку или цвет проекта, запускать проект под другим аккаунтом Claude, найти сессию вне bb, посмотреть мои PR или бюджет DeepSeek."
---

# Ygg

- `bb ygg config` — группы, проекты (группа, иконка, цвет, аккаунт Claude), аккаунт по умолчанию и по группам.
- `bb ygg project <id|имя> group=Работа icon=plane color=#579dff account=personal` — изменить проект; пустое значение (`account=`) убирает ключ. Иконки: имена файлов из `icons/` плагина.
- `bb ygg group-account <группа> <аккаунт>` — аккаунт Claude группы. `bb ygg accounts` — список (`@primary` — обычный `~/.claude`).
- Аккаунт применяется к новым запускам Claude в проекте через `CLAUDE_CONFIG_DIR` (событие `provider.env-resolved` в треде).
- `bb ygg external [N]` — сессии Claude и Codex вне bb за 14 дней с командой продолжения.
- `bb ygg prs` — мои открытые PR в Bitbucket (автор и ревьюер). `bb ygg budget` — расход ключа LiteLLM.
