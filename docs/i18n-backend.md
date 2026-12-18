# Бэкенд: ошибки, уведомления и стабильные ID

Документ фиксирует контракт этапа 12. Исходный код helper’ов — `electron/lib/backend-i18n.js`, каталоги — `client/locales/ru/{errors,errors-projects,errors-git,errors-scripts,errors-browser,events*,builtins}.json` (исходный язык) и `client/locales/en/` (полный английский перевод).

## 1. Ошибки API

### 1.1. Формат ответа

Любой пользовательский ответ с ошибкой сохраняет legacy-поле `error` (готовая строка на языке текущей локали) и добавляет стабильные поля:

```json
{
  "error": "Текст заметки пуст",
  "code": "NOTE_TEXT_REQUIRED",
  "params": {},
  "fieldErrors": [
    { "field": "text", "code": "NOTE_TEXT_REQUIRED", "params": {} }
  ],
  "hint": "Необязательная подсказка",
  "candidates": [],
  "detail": "Необязательная техническая деталь"
}
```

- `error` — legacy-совместимость; вычисляется сервером из `code`/`params` по каталогу. Клиенты постепенно переходят на `code` + `params` и локализацию у себя.
- `code` — стабильный ASCII-идентификатор (`AUTH_REQUIRED`, `PROJECT_NOT_FOUND`, `GIT_NO_FOLDER`, `SCRIPT_ALREADY_RUNNING`, `NOTE_TEXT_REQUIRED`, ...). Реестр кодов и их категорий/статусов/ключей находится в `ERROR_DEFINITIONS` (`electron/lib/backend-i18n.js`).
- `params` — только данные (строки, числа, булевы значения, массивы примитивов). Никаких заранее склеенных фраз, дат и относительного времени. Параметры подставляются в ICU-сообщение каталога.
- `fieldErrors` — массив `{ field, code, params }`. `field` — стабильный ASCII-ID поля (`text`, `name`, `number`, `projectId`, `categoryId`, `branch`, `hash`, `message`, ...). Один и тот же код может использоваться на верхнем уровне и в `fieldErrors`; при ошибке одного поля верхний `code` — максимально конкретный код этого поля, при ошибке нескольких полей/аргументов MCP — `VALIDATION_FAILED`.
- `hint` — локализованная подсказка из каталога (если задана у кода) или переданная явно.
- `candidates` — массив кандидатов (например, для неоднозначного имени проекта/папки).
- `detail` — только техническая деталь, переданная явно (сырой вывод git/скрипта, текст ошибки запуска процесса). В пользовательские поля (`error`, `hint`) она не попадает.

Неизвестные/сырые исключения (`Error`, SQLite, файловые пути, stack trace) не раскрываются: `toErrorBody` возвращает `code: "SERVER_ERROR"`, локализованный `error` и пустые `params`. Исключение — явно переданный `detail` в `BackendError`/`backendError(..., { detail })`.

### 1.2. Категории и HTTP-статусы

`getStatusCode(err)` берёт `err.status` (если задан), затем статус из реестра кода, затем категорию:

| Категория | Статус |
| --- | --- |
| `AUTH` | 401 |
| `VALIDATION`, `DENIED` | 400 |
| `CONFLICT` | 409 |
| `NOT_FOUND` | 404 |
| `PAYLOAD_TOO_LARGE` | 413 |
| `ALREADY_RUNNING` | 409 |
| `FOLDER_MISSING`, `INVALID_WORKDIR`, `INVALID_COMMAND`, `SHELL_MISSING`, `SPAWN_FAILED`, `STOP_TIMEOUT` | 400 |
| прочее / `SERVER` | 500 |

Старые категории сохранены для совместимости с прежними клиентскими проверками; новые ответы используют конкретные коды и `fieldErrors`.

### 1.3. Helper’ы

```js
const backend = require('./lib/backend-i18n');

backend.backendError('NOTE_TEXT_REQUIRED', {}, { field: 'text' });
backend.errorResponse('PROJECT_NOT_FOUND');
backend.sendErrorCode(res, 'GIT_INVALID_BRANCH', {}, { field: 'branch' });
backend.sendCaughtError(res, err, { logLabel: 'controller error:' });
backend.makeFieldError('text', 'NOTE_TEXT_REQUIRED', {});
backend.translateError('NOTE_TEXT_REQUIRED'); // локализованная строка
```

- `BackendError` хранит `code`, `category`, `status`, `params`, `fieldErrors`, `hint`/`hintKey`, `candidates`, `detail`, `extra`; `runId` дублируется в `extra` для совместимости (`SCRIPT_ALREADY_RUNNING`).
- `session.js` использует конкретные коды; `deniedPassword(field)` переиспользует `AUTH_INVALID_PASSWORD` с `{ category: 'DENIED', status: 400 }`.
- `folderController` возвращает успешный ответ удаления с `code: "FOLDER_DELETED"` и локализованным `message` (это не ошибка, статус 200).
- `projectController` для отсутствующей папки проекта сохраняет compatibility sentinel `error: "folder_missing"` (старый renderer проверяет `err.message === 'folder_missing'`), при этом в ответе есть `code: "PROJECT_FOLDER_MISSING"`, локализованные `message` и `params`.
- `api-server.js` для MCP сохраняет текстовый формат ошибки инструмента (`Ошибка [CODE] ...`, `Подсказка: ...`, `Кандидаты: ...`) и одновременно отдаёт структурированные `code`, `params`, `fieldErrors`, `hint`, `candidates`. Ошибки аргументов инструментов используют `MCP_ARG_*` в `fieldErrors`.
- `ipc.js` (загрузки) возвращает тот же формат ошибок (`INVALID_UPLOAD`, `INVALID_UPLOAD_FIELD`, `UPLOAD_FAILED`, `AUTH_REQUIRED`).

### 1.4. Границы

- Сырой вывод git и скриптов (`stderr`, команды, вывод терминала) остаётся техническим и не переводится; он передаётся в `detail` или технических полях ответа.
- Пользовательские данные (названия проектов, заметок, папок, скриптов, комментарии, пути) не переводятся и возвращаются как есть.
- Ключи каталогов: общие коды — `ru/errors.json`, проекты/папки/сущности/ФС — `errors-projects.json`, git — `errors-git.json`, скрипты/терминал — `errors-scripts.json`, браузер — `errors-browser.json`.

## 2. Уведомления

### 2.1. Дескриптор

Новое уведомление хранит рядом с legacy-текстом структурированный дескриптор:

```json
{
  "descriptor": {
    "type": "script.exit",
    "params": {
      "failed": false,
      "scriptId": "scr_1",
      "projectId": "prj_1",
      "scriptName": "Dev server",
      "projectName": "NeX Hub",
      "exitCode": 0,
      "durationMs": 12000,
      "runId": "run_1"
    }
  },
  "title": "Скрипт завершён",
  "body": "Dev server · NeX Hub · 12 с"
}
```

Поддерживаемые типы (`NOTIFICATION_SCHEMAS`):

| `type` | Обязательные `params` | Необязательные `params` |
| --- | --- | --- |
| `capture` | `kind` (`task`/`note`) | `title`, `projectName`, `projectId`, `itemId` |
| `script.exit` | `failed`, `scriptId`, `projectId` | `scriptName`, `projectName`, `exitCode`, `durationMs`, `runId` |
| `update.available` | — | `version` |
| `deadline` | `projectId`, `dueDate` (`YYYY-MM-DD`), `diffDays` | `projectName` |

Правила:

- `params` содержат только ID, числа, булевы значения, сырые ISO-даты (`YYYY-MM-DD`) и пользовательские имена. Никаких готовых фраз, форматированных дат и «5 дней назад».
- Строковые пользовательские параметры ограничены 200 символами; билдеры обрезают их до создания дескриптора.
- Валидация — `validateNotificationDescriptor` / `normalizeNotificationDescriptor`; ошибки валидации: `DESCRIPTOR_INVALID`, `DESCRIPTOR_UNKNOWN_TYPE`, `DESCRIPTOR_PARAMS_INVALID`, `DESCRIPTOR_PARAM_UNKNOWN`, `DESCRIPTOR_PARAM_REQUIRED`, `DESCRIPTOR_PARAM_INVALID`.
- Рендер — `renderNotificationDescriptor(descriptor, locale)`; форматирование даты дедлайна происходит в момент показа (`formatDeadlineDate`), а не при сохранении.
- `push()` пишет `descriptor` и одновременно legacy `title`/`body` (для старых читателей). Десктопное уведомление перерисовывает дескриптор в момент показа, поэтому новые уведомления ОС выходят на текущем языке. Уже показанное уведомление ОС не переводится после смены языка (им управляет ОС); история in-app уведомлений с `descriptor` отображается через текущий переводчик и форматтеры, а legacy-записи без дескриптора остаются сохранённым текстом. Подробнее — `docs/i18n.md`, раздел «Нативные поверхности (этап 13)».

### 2.2. Миграция истории

История лежит в `app_settings.notifications_history` (JSON-массив). `migrateNotificationHistory(items)`:

- сохраняет записи без дескриптора читаемыми (legacy `title`/`body`);
- если дескриптор есть — нормализует его, невалидный удаляет;
- если дескриптора нет — пытается вывести его из legacy-записи (`update`, `capture`, `script` по `action`/`body`/`dedupeKey`); если вывести нельзя, запись остаётся без дескриптора;
- идемпотентна: повторный запуск не меняет уже мигрированные записи;
- `notifications.js` в `readHistory()` сравнивает сериализованный результат и записывает историю только при изменениях.

Каталоги текстов: `ru/events.json` и `en/events.json` (общие/обновление), `ru/events-projects.json` и `en/events-projects.json` (захват, дедлайны), `ru/events-scripts.json` и `en/events-scripts.json` (скрипты), `ru/events-git.json`, `en/events-git.json`, `ru/events-browser.json`, `en/events-browser.json` (зарезервированы под доменные события).

## 3. Стабильные ID встроенных сущностей

Встроенные системные значения хранятся как ASCII-ID вида `builtin:<namespace>.<key>` и отображаются через `{ru,en}/builtins.json` (ключ — часть после `builtin:`).

| Где | Стабильный ID | Ключ `builtins` |
| --- | --- | --- |
| Автор комментария по умолчанию | `builtin:comment.authorAnonymous` | `comment.authorAnonymous` |
| Описание начальной версии | `builtin:version.initial` | `version.initial` |
| Системные папки в выборе папки (API) | `builtin:place.home`, `desktop`, `documents`, `downloads`, `pictures`, `videos`, `music`, `desktopOneDrive`, `documentsOneDrive` | `place.*` |
| Шаблоны проектов (клиент) | `builtin:template.web`, `mobile`, `design`, `research` | `template.*.name`, `template.*.description` |

- Статусы и приоритеты уже хранятся стабильными ASCII-ID (`active`/`paused`/`done`/`archive`, `p0`..`p4`) и маппятся на `builtins:status.*` / `builtins:priority.*`.
- БД: `SCHEMA_VERSION` 3; миграция v3 заменяет точные legacy-значения по умолчанию (`comments.author = 'Аноним'`, `versions.description = 'Начальная'`) на sentinel-ID. Пользовательские имена и описания не затрагиваются; повторный запуск идемпотентен.
- Новые записи создаются сразу с sentinel-ID (default колонки `comments.author`, `projectController`/`content` для версий, `modal-forms.js` для комментария).
- Отображение в мигрированных экранах: `project-detail.js` (автор комментария, описание версии), `modal-forms.js` (редактирование комментария/версии), `folder-picker.js` (системные папки по ID), `project-list.js` (шаблоны по `data-id` → `builtins:template.*`), `modal-edit.js` (статусы/приоритеты). Сырые `data-name`/`data-desc` и пользовательские значения остаются нетронутыми.

## 4. Проверка

```bash
npm test
npm run i18n:check
node scripts/i18n-scan.js <изменённые client-файлы>
```

Тесты этапа 12 — `tests/i18n/backend.test.mjs`, `tests/i18n/notifications.test.mjs`, `tests/i18n/builtins.test.mjs`.
