# Установка и обслуживание

## 1. Проверить существующий Jarvis

Выполняйте установку под тем же Linux-пользователем, которому принадлежит
Jarvis и его локальный CLI-вход. Проверьте его home и `workspace/MEMORY.md`.
Запишите PID, рабочий каталог и хеш `index.js` Telegram, не выводя его `.env`.
Не запускайте upstream setup-bot.sh или update-bot.sh: они меняют Telegram.

Нужны Git, Node.js 22+, npm и установленный Claude Code либо Codex.
Авторизацию CLI выполните локально под выбранным пользователем. Расширение не
переносит OAuth между учётными записями. Внешний proxy/CA при необходимости
настраивается оператором; `NODE_TLS_REJECT_UNAUTHORIZED=0` не используйте.

## 2. Установить отдельный пакет

```bash
git clone --branch v0.1.1 https://github.com/butbik2025/jarvis-max-extension.git
cd jarvis-max-extension
npm ci --ignore-scripts
npm test
bash install.sh --check
bash install.sh
cd "$HOME/.local/share/jarvis-max-extension"
npm run configure
npm run doctor
```

Можно выбрать отдельный путь через `--prefix /absolute/path`. Повторная установка
в существующий каталог отвергается. `.env` создаётся с режимом 0600 и не заменяет
существующий файл. Не вводите токен в промпт агента, GitHub, argv или переписку.

Для Jarvis домашняя папка обычно `/home/agent`; на NaDia проверьте фактический
путь. `MAX_STATE_DIR` должен быть отдельной папкой рядом с `.agent`, вне workspace
и каталога установки. Нельзя указывать Telegram `.agent`, `.claude` или `.codex`.

## 3. Настроить приём событий

Для production задайте webhook. Выберите свободный TCP-порт по реестру своего
хоста и оставьте listener на `127.0.0.1`. Настройте существующий reverse proxy:
публичный HTTPS URL с отдельным путём → `/max/webhook` выбранного локального порта, передавая без изменения
POST body и `X-Max-Bot-Api-Secret`. Подтвердите доверие TLS штатным CA-файлом.
Расширение само не меняет proxy/firewall и не выделяет фиксированный порт.

Пример user-unit — `deploy/jarvis-max.service.example`. Замените
`/ABSOLUTE/INSTALL` и при необходимости путь к Node. Сохраните как
`~/.config/systemd/user/jarvis-max.service`. Для работы без входа пользователя
оператор может настроить linger; это не выполняется установщиком автоматически.

```bash
systemctl --user daemon-reload
systemctl --user enable --now jarvis-max
node --env-file=.env scripts/webhook.mjs list
node --env-file=.env scripts/webhook.mjs register
```

Регистрация сначала проверяет HTTPS endpoint. Если у токена уже другой webhook,
она прекращается и не удаляет чужую подписку: используйте отдельного MAX-бота.
Telegram-службу эти команды не перезапускают.

Для разработки допустим `MAX_UPDATES_MODE=polling` и `npm start` без production
unit. Существующий webhook блокирует polling. MAX не рекомендует его для production.

## 4. Личка, группа, ASR

`MAX_ADMIN_ID` — ID пользователя-владельца. Только он получает доступ в личке.
Группы включаются точным списком `MAX_GROUP_CHAT_IDS`. Добавьте бота в выбранную
группу и предоставьте права чтения/отправки, если MAX требует их для получения
сообщений. Каждый участник отправляет собственный `/start`. Неизвестные группы
и посторонние личные сообщения игнорируются.

Память общая: предупредите участников о доступности личного контекста владельца.
Проверьте сначала с тестовой памятью. `JARVIS_HOME` выбирает общую память,
`MAX_STATE_DIR` хранит отдельные сессии/очередь/участников.

Для автоматического распознавания задайте `MAX_ASR_URL` на OpenAI-совместимый
`/v1/audio/transcriptions`; опциональный `MAX_ASR_TOKEN` — локально в `.env`.
HTTPS или HTTP loopback; встроенного облачного провайдера/нашего Nebula-сервера нет.
При отсутствии ASR бот сообщает об этом вместо выдумывания расшифровки.

## 5. Приёмка

- Владелец пишет `/start` и текст; посторонний пользователь не получает ответа.
- В разрешённой группе два участника регистрируются каждый по `/start`.
- `/remember контрольная заметка` в группе; спросить её в личке и другой группе.
- Отправить голосовое, фото, TXT/PDF и обычное видео. Проверить ограничения модели,
  настроенный ASR, квоту 50 МиБ и понятный отказ неподдерживаемому типу.
- Повтор webhook не повторяет задачу; после перезапуска история/участники сохранены.
- PID и хеш Telegram совпадают с исходными, Telegram продолжает отвечать.

## Сбой и восстановление

```bash
node --env-file=.env scripts/inbox.mjs list
systemctl --user stop jarvis-max
# Убедитесь, что процесс действительно завершён. После аварии lock может остаться.
# Проверьте записанный PID и команду; удалите ТОЛЬКО MAX_STATE_DIR/process.lock.
node --env-file=.env scripts/inbox.mjs discard INBOX_KEY
# Либо сознательно разрешите повтор, который может повторить действия/ответ:
node --env-file=.env scripts/inbox.mjs retry INBOX_KEY --ack-duplicate-risk
systemctl --user start jarvis-max
```

Не удаляйте память/всю папку состояния ради lock. `npm run doctor` не выводит токен
и подсказывает состояние блокировки. `journalctl --user -u jarvis-max` показывает
только коды ошибок расширения, без вывода CLI.

## Обновление и удаление

Установите новый проверенный tag в новую папку через `--prefix`, протестируйте его,
остановите только `jarvis-max`, перенесите `.env` с правами 0600, оставив прежние
`JARVIS_HOME` и `MAX_STATE_DIR`. Обновите путь в user-unit, reload и start только MAX.
Для отката верните путь предыдущей версии; память и state не копируются поверх старых.
Схемы состояния несовместимых будущих релизов потребуют отдельной миграции.

Для удаления: `scripts/webhook.mjs remove` удаляет только настроенный URL, затем
`systemctl --user disable --now jarvis-max`. Уберите только его user-unit и папку
установки. State и `workspace/memory/max` сохраняйте, если явно не решили удалить
их после резервной копии. Telegram unit/env/код/память не изменяются.
