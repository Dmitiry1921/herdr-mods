# Ygg для bb

Плагин [bb](https://getbb.app) повторяет моды Herdr из этого репозитория.

| В Herdr | В bb |
|---|---|
| ygg-sidebar: группы, иконки, цвета, статусы сессий | список тредов `ygg/ygg`: группы, иконки и цвета проектов, точки состояний как в Yggdrasil; правый клик по проекту открывает редактор |
| ygg-new: новая сессия в проекте | «+» у проекта |
| ygg-settings: аккаунт Claude по проекту и группе | `CLAUDE_CONFIG_DIR` подставляется в каждый тред Claude Code |
| ygg-panel: мои PR в Bitbucket | страница «Мои PR» и бейдж PR у треда по ветке |
| ygg-panel: бюджет LiteLLM | «Бюджет DeepSeek» внизу боковой панели |
| overrides/chat: диктовка | голосовой сервис `whisper` (локальный whisper-server) |
| сессии Claude и Codex вне Herdr | «Вне bb»: такие сессии видны в боковой панели и открываются в терминале bb |

При первом запуске настройки берутся из `~/.config/herdr-app/data/ygg-sidebar` и `ygg-settings`.

## Поставить

```sh
cd bb/ygg && npm install && bb plugin install . --yes
bb settings ui set sidebar.threadListProvider ygg/ygg
bb settings ai-services set voice whisper --plugin ygg
```

## Команды

`bb ygg config | accounts | external [N] | prs | budget | project <id|имя> key=val… | group-account <группа> <аккаунт>`
