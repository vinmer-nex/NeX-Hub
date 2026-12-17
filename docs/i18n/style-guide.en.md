# English style guide (UI strings)

This guide applies to every message in `client/locales/en/*.json`. The source of truth is `ru`; translations must preserve its meaning, structure and level of detail without adding or removing information.

## Tone and voice

- Use a neutral, friendly, concise product tone. Address the user implicitly (imperative), without “you” unless a sentence needs a possessive or a direct statement.
- Russian informal/formal mixing (“Заполни” / “Введите”) does not carry over: English is always neutral.
- Avoid slang, jokes, exclamation marks unless present in `ru`, and marketing language.
- Do not add apologies (“Sorry”), politeness fillers (“Please try again” only if `ru` says «попробуйте ещё раз»), or explanations that are not in `ru`.
- Preserve emphasis where it exists in `ru` (emoji such as ✅/❌, dots `·`, dashes `—`).

## Capitalization

- **Sentence case** for buttons, labels, menu items, headings, tooltips, empty states, toasts and errors: `Create project`, `Quick Capture`, `Move to Trash`, `Couldn’t load projects`.
- Do not use Title Case except for proper names and acronyms: `NeX Hub`, `NeX Browser`, `Quick Capture` (feature name), `Kanban`, `Git`, `GitHub`, `OneDrive`, `Windows`, `P0`–`P4`, `JSON`, `API`, `MCP`.
- Tab and section names in navigation: sentence case (`Activity log`, `Mind map`), except established product names.
- Proper names (`NeX Hub`, `NeX Browser`, `Kanban`) keep their spelling everywhere.
- In Russian `ru` UI, sentences often start lowercase (e.g. `sidebar.runtime.startedAt`: «с {time}»). In English use the natural capitalization for the fragment’s place in the UI; follow the `description` to know whether the string is a sentence or a fragment.

## Terms and terminology

- Follow `docs/i18n/glossary.md` strictly. Do not invent synonyms for documented terms (e.g. always `folder`, never `directory`; always `note`, never `memo`; always `task`, never `todo`).
- “проект” — project; “задача” — task; “заметка” — note; “дедлайн” — deadline; “папка” — folder; “чеклист” — checklist; “скрипт” — script; “уведомление” — notification; “событие” — event; “настройки” — settings; “профиль” — profile; “аккаунт” — account.
- “Быстрый захват” is the feature name **Quick Capture** (both words capitalized) everywhere, including mid-sentence.
- “Карта” in mindmap context is **mind map** (two words); “мини-карта” is **minimap**.
- “Корзина” — **Trash** (capitalized as a destination: `Move to Trash`). As a common noun in sentences, `trash` may be lowercase only if `ru` uses it generically; prefer the established UI label `Trash`.
- Statuses: `В работе` — `Active`; `На паузе` — `Paused`; `Завершён` — `Done`; `Архив` — `Archived`.
- Priorities: `P0 — Critical`, `P1 — High`, `P2 — Medium`, `P3 — Low`, `P4 — Background` (in `ru` «Фон»).
- Time and dates: preserve meaning; do not hardcode month names, relative-time words, or number formats where the string describes a formatted value (parameters already carry formatted text).
- File sizes: `bytes`/`KB`/`MB`/`GB` with `{value}` preserved: `{value} B`, `{value} KB`, `{value} MB`, `{value} GB`.

## Buttons, menus, links

- Buttons and menu items: imperative verb, no trailing period: `Save`, `Create project`, `Open settings`, `Remove from Favorites`.
- Menu items that open a dialog or perform a destructive action keep the same brevity: `Delete forever`, `Move to Trash`.
- Destructive confirmations: keep the exact question form, e.g. `Move project {name} to Trash?` / `Delete project {name} forever?`. Keep the warning `This action can’t be undone.` only where `ru` has it.
- Tooltips (`title`) and `aria-label`s: short noun phrases or imperative phrases matching the action, no trailing period unless `ru` has one.
- Placeholders: concise prompt; no trailing period unless `ru` has one. Keep ellipsis if `ru` uses it.
- Keyboard hints: `Enter — save · Shift+Enter — new line` (preserve the `·` separator and key names exactly).

## Errors, warnings, empty states

- “Не удалось …” → `Couldn’t …` (most common): `Couldn’t save`, `Couldn’t load projects`, `Couldn’t change language`.
- Use `Failed to …` only when it sounds more natural for a technical failure; do not mix styles within one namespace without reason.
- “Ошибка …” → `… error` or `Couldn’t …`: `Ошибка загрузки проекта` → `Couldn’t load project`.
- Keep fallback-error phrasing consistent: `Something went wrong` is only acceptable if `ru` says «Что-то пошло не так»; otherwise translate the actual statement (`Не удалось сохранить` → `Couldn’t save`).
- Validation errors: terse and direct: `Enter a name`, `Enter text`, `Choose a project`, `Version format: 1.2.3`.
- Empty states: short statement or instruction: `No projects`, `No projects yet`, `No scripts`.
- Warnings: preserve the exact warning strength; never soften `cannot be undone`.
- Error messages from the API/backends passed as `{message}` parameters are technical/user data — do not translate or alter the parameter.

## Pluralization and grammar

- English ICU plural has categories `one` and `other`. Keep exact matches (`=0`, `=1`, …) if and only if they exist in `ru`. Remove `few` and `many`.
- Example:
  - ru: `{count, plural, one {# проект} few {# проекта} many {# проектов} other {# проекта}}`
  - en: `{count, plural, one {# project} other {# projects}}`
- Countable nouns must agree with the plural branch: `# file` / `# files`, `# task` / `# tasks`.
- If a Russian message uses a noun in a case that depends on a preposition, restructure English naturally but keep all information: e.g. `Задача добавлена · {projectName}` → `Task added · {projectName}`.
- Possessives: prefer `of` or noun modifiers over awkward `’s` chains.
- No gendered pronouns unless `{gender, select, ...}` or similar is present in `ru`; keep `select` option keys unchanged and translate only the branch texts.
- Do not add articles/words that change meaning of placeholders; do not reorder parameters if the ICU syntax forbids it (ICU parameters are named and may be reordered freely, but keep all of them).
- Use contractions naturally (`couldn’t`, `can’t`, `doesn’t`) where they fit UI tone; keep consistency within a file.

## Punctuation and typography

- Use the typographic apostrophe `’` (U+2019) for contractions and possessives: `Couldn’t`, `doesn’t`, `project’s`. **Never** put a straight ASCII apostrophe `'` directly before `{`, `}` or `#` — ICU treats it as an escape.
- Use curly double quotes `“ ”` for quoted UI labels/names in prose: `Open the “Scripts” section`. Simple labels without quotes are fine when `ru` has none.
- Preserve the em dash `—` and middle dot `·` separators used in `ru` where they are part of the visual layout (`Задача · {projectName}` → `Task · {projectName}`).
- Use `…` (single ellipsis character) where `ru` uses it; do not turn `…` into `...` unless the source has three periods.
- No trailing period on buttons, labels, placeholders, menu items, tooltips, or single-sentence empty states unless `ru` has one. Keep periods in full sentences, errors and descriptions.
- Colon usage: `label: value` with a normal space after the colon; follow `ru`.

## ICU and parameters

- Copy every parameter name exactly: `{count}`, `{projectName}`, `{date}`, `{seconds}`, etc. Do not rename, add, or remove parameters.
- Preserve ICU argument types and skeletons exactly: `{count, number}`, `{date, date}`, `{value, number}`, etc.
- Preserve ICU `plural`/`select`/`selectordinal` structure and required options. For `plural` in English use `one` and `other` (plus exact `=N` options from `ru`). For `select`, keep all option keys from `ru` (they are identifiers, not translations).
- Keep `#` inside plural branches where `ru` uses it and where the number should be formatted.
- Keep quotes/escapes valid ICU; verify with the lint command.

## Formatting of the JSON file

- Each entry is `{ "message": "…" }` only. **No `description` field in `en`** (the linter forbids it; context comes from `ru`).
- Keys and their order must match `client/locales/ru/<namespace>.json` exactly.
- Output valid UTF-8 JSON with 2-space indentation and a trailing newline.
- Do not leave Cyrillic characters in `en` messages. Exception: none — product name «Яндекс» becomes `Yandex`.
- Do not modify `ru` files, code, docs, manifest, or other namespaces.
