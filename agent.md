# demo2 — Rig

Второй проект рабочей папки: desktop-харнес для инфраструктуры. Пользователь
открывает проект (окружение, провайдер, регион) и общается с агентом, который
видит контекст проекта, вызывает инструменты и просит подтверждение перед
изменениями. Ориентир — t3code, но фокус на инфраструктуре, а не на
редактировании кода.

Прежний `rig` был Go/TUI; этот каталог заменён на Electron-приложение. Имя и
идея сохранены, стек новый.

## Состояние

Каркас с живым агентом. Работает Electron-окно, проекты, создание проекта, чат
со стримингом, tool-события, отмена и usage. Desktop ходит в `apps/agent`
(FastAPI + LangGraph) по HTTP/NDJSON, показывает модель и статус `LIVE`; если
ключ не задан или сервис выключен, до первого события откатывается на
детерминированный мок. Проекты, треды, сообщения и запуски хранятся в SQLite
API; desktop входит в него настоящей сессией Better Auth. Рядом инициализированы
`apps/api` (Hono + Better Auth + SQLite), `apps/web` (портал обычных
пользователей: вход, регистрация, приветствие, проекты) и `apps/backoffice`
(веб-админка на React/Vite). Гость в `apps/web` видит публичный лендинг с
мок-тарифами (`src/pricing.ts`, без биллинга), любая кнопка действия открывает
вход или регистрацию. Все четыре сервиса разведены по контейнерам в
`docker-compose.yml`. Guest-аккаунтов нет: без сессии desktop сразу показывает
экран входа с регистрацией и демо-креденшелами. В сайдбаре — панель аккаунта с
личностью, ролью и выходом, который возвращает на экран входа. Старые
anonymous-сессии из прежних сборок API отклоняет. Реальные инструменты и
approvals не добавлены.

## Стек

| Задача | Решение |
| --- | --- |
| Desktop shell | Electron + electron-vite |
| UI | React 19 + TypeScript + Vite |
| Стили | Tailwind CSS 4 |
| Компоненты | shadcn-подход: cva + Radix + lucide, без готовой библиотеки |
| Markdown | react-markdown + remark-gfm |
| Монорепо | pnpm workspaces |
| API | Hono + Better Auth + `better-sqlite3` |
| Web | React 19 + Vite, портал пользователей |
| Backoffice | React 19 + Vite, отдаётся API по `/admin` |
| Агент сейчас | Python FastAPI + LangGraph, HTTP/NDJSON; мок как fallback |
| Агент дальше | инструменты, approvals и журнал запусков |

## Ключевые решения

- **Три процесса, чёткие границы.** Renderer не имеет Node и не видит ключей.
  Всё, что трогает систему, живёт в main. Preload отдаёт только типизированный
  `window.rig`: invoke-команды и подписку на `chat:event`. `contextIsolation:
  true`, `sandbox: true`, `nodeIntegration: false`. CSP в `index.html` разрешает
  только self и inline-стили.
- **Протокол событий — общий тип, а не UI-детали.** `ChatEvent` в
  `packages/shared/src/types.ts` описывает `status`, `tool`, `text`, `done`,
  `error`. Мок и Python-сервис отдают одно и то же, поэтому замена продюсера не
  трогает renderer. `ChatEvent` намеренно повторяет форму стрима demo1, чтобы
  sidecar встал без переделки UI.
- **Живой агент — HTTP-клиент в main, мок — fallback.** `agent-client.ts`
  читает `demo2/.env`, проверяет `/health`, стримит `/run` и разбирает NDJSON в
  `ChatEvent`. Если сервис недоступен или ключа нет, main до первого события
  запускает `mockAgentRun` из `packages/shared`; renderer и UI не меняются.
  Модель и режим приходят в `app:info`, поэтому сайдбар показывает `LIVE` или
  `MOCK`.
- **Проект — единица контекста.** У проекта есть окружение, провайдер, регион,
  здоровье и описание. Чат, история запусков и approvals привязаны к проекту.
  Проекты, треды, сообщения, runs и run_event лежат в SQLite API; каждая строка
  скоупится по `user_id`, поэтому renderer не знает о базе и ходит через IPC.
- **Guest-аккаунтов нет, desktop сразу требует вход.** `api-client.ts` не
  создаёт сессию сам: `getAccount()` возвращает `null`, если cookie не даёт
  валидной сессии, и renderer показывает `LoginScreen`. Refresh-cookie
  шифруется через Electron `safeStorage` (OS keychain) в
  `app.getPath('userData')/api-session.json`; данные идут с JWT-access-токеном
  на 15 минут из `/api/auth/token`, cookie остаётся только для обмена на новый
  токен. Старые anonymous-пользователи и сессии из прежних SQLite API
  отклоняются в `sessionMiddleware`, а плагин `anonymous` удалён.
- **Вход — отдельный экран, панель аккаунта — диалог.** `LoginScreen` делает
  вход/регистрацию по email/паролю и подставляет демо-креды из `/api/config`.
  Карточка в сайдбаре открывает `AccountDialog` с личностью, ролью и выходом;
  после выхода main очищает кэши, отменяет запуски, а renderer возвращается на
  логин. Смена аккаунта — это тот же выход и новый вход.
- **Запуск пишется до стриминга, события — при финише.** `POST
  /api/threads/:id/runs` создаёт user/assistant сообщения и run со статусом
  `running`; `PATCH /api/runs/:id` финализирует статус, usage, текст и пачку
  событий в `run_event`. Если API недоступен, main стримит как раньше и держит
  проекты в памяти, без записи в базу.
- **Один run за раз.** Пока идёт ответ, композер в другом проекте блокируется с
  пояснением, а не молча игнорирует отправку. Отмена — `AbortController` в main.
  Параллельные run'ы появятся вместе с реальным рантаймом и очередью.
- **Tailwind 4 + shadcn-подход без готовой библиотеки.** Токены темы — CSS
  переменные в `index.css`, компоненты (`Button`, `Badge`, `Input`, `Dialog`)
  лежат в репозитории и правятся под продукт. Тёмная тема — единственная:
  инфраструктурный инструмент, который живёт открытым весь день.
- **Desktop повторяет визуальный язык лендинга.** Палитра берётся из
  `apps/web/src/styles.css`: нейтрали Linear, один голубой акцент `#5de3ff`,
  янтарный warn и коралловый danger. Primary-кнопки — голубые с тёмным текстом,
  бренд — монограмма `R` в рамке, иконка приложения совпадает с фавиконом web.
- **Графика и markdown — часть ответа агента.** Ответы рендерятся через
  react-markdown с GFM-таблицами; tool-вызовы показываются отдельной строкой над
  текстом, а usage — под ответом. Это будущая база для approvals и логов
  инструментов.
- **pnpm workspaces без Turborepo.** Два пакета (`apps/desktop`,
  `packages/shared`) не требуют оркестратора. Скрипты root вызывают `pnpm -r`.
  `onlyBuiltDependencies` разрешает postinstall только Electron и esbuild.
- **NixOS — отдельный dev shell.** Системный Electron требует GUI-библиотек,
  которых нет в loader path NixOS. `shell.nix` выставляет `LD_LIBRARY_PATH`;
  на macOS/Windows и обычных дистрибутивах он не нужен.
- **Имена и копирайт — английские.** Интерфейс продуктовый и рассчитан на
  инфраструктурные команды; документация — русская, как в demo1.
- **API отдельным процессом, а не в main.** Авторизация и будущие проекты живут
  в `apps/api` (порт 8787), а не в Electron main: main остаётся тонким, а API
  можно поднять и протестировать без окна. Better Auth с email/паролем, demo-
  аккаунтом, JWT и SQLite повторяет проверенный стек demo1;
  `sessionMiddleware`, `requireSession` и `requireAdmin` уже готовы для роутов.
- **Python-сайдкар отдаёт ChatEvent, а не свой формат.** `apps/agent` использует
  тот же `ChatEvent` (`status` / `tool` / `text` / `done` / `error`), что мок и
  renderer. `/run` — NDJSON, `/health` — проверка модели. Защита: `x-agent-token`
  при заданном `AGENT_SERVICE_TOKEN`, иначе только loopback. Без
  `OPENCODE_API_KEY` `/run` отвечает 503, а UI продолжает работать на моке.
- **Один `.env` на проект.** Оба сервиса читают `demo2/.env`, локальный
  `apps/agent/.env` перекрывает его. Ключ модели никогда не попадает в renderer
  и не коммитится.
- **Backoffice — отдельное приложение, а не страница в API.** `apps/backoffice`
  — самостоятельная Vite-сборка с тёмной темой Rig: Overview, Users, Sessions,
  Audit. В dev она ходит в API через Vite-прокси на 5174; в продакшене API
  отдаёт `dist` по `/admin` с того же origin, поэтому cookie сессии работают без
  CORS. Доступ закрыт `requireAdmin`; admin определяется по `ADMIN_EMAILS`.
  Аналитика читает таблицы Better Auth напрямую (`user`, `session`, `account`);
  привилегированные действия пишутся в собственную `admin_audit`. Экспорт CSV —
  первый такой аудит-ивент и пример расширения.
- **Портал пользователей — отдельное приложение.** `apps/web` не требует прав
  админа: без сессии показывается публичный лендинг (демо чата, возможности,
  мок-тарифы, FAQ), его кнопки ведут на вход/регистрацию, а после входа —
  приветствие, проекты и аккаунт. Тарифы — заглушка для показа клиенту,
  биллинга нет. Он не встроен в API,
  а живёт на своём origin; в dev ходит через Vite-прокси, в Docker — через
  nginx. Ссылка на админку приходит из `/api/config` (`ADMIN_URL`) и видна
  только админам.
- **Web и admin — обязательно разные контейнеры.** `docker-compose.yml` поднимает
  четыре сервиса: `web` (8080), `admin` (8081), `api` (8787), `agent` (8788).
  Каждый UI-контейнер — nginx со своей сборкой и прокси `/api` → `api`, поэтому
  cookie сессии same-origin и CORS не нужен. Backoffice собирается с
  `VITE_BASE=/` для отдельного хоста; тот же код без переменной остаётся на
  `/admin` для раздачи из API. SQLite — в volume `rig-data`.

## Поток одного сообщения

```
Composer → App.sendMessage
  → window.rig.sendChat({ runId, projectId, message, history })
    → ipcMain 'chat:send'
      → streamAgentRun(...)          // POST /run к Python
        → NDJSON: status / tool / text / done
        ↳ при ошибке до первого события — mockAgentRun(...)
        → status planning
        → tool running → tool done
        → status thinking / executing
        → text delta...
        → done + usage
    ← webContents.send('chat:event', { runId, event })
  ← preload listener → App обновляет UiMessage
```

## Структура

```
apps/api/
  src/app.ts                /api/health, /api/config, /api/me, /api/auth/*, /admin
  src/auth.ts               Better Auth, demo-аккаунт, admin по email
  src/db.ts                 SQLite
  src/middleware/session.ts гейты сессии
  src/admin-store.ts        overview, users, sessions, audit, CSV
  src/project-store.ts      projects, threads, messages, runs, run_event
  src/routes/admin.ts       /api/admin/*
  src/routes/projects.ts    /api/projects, /api/threads, /api/runs
  src/schema.ts             миграции Auth + admin + control plane при старте
  src/index.ts              запуск, ensureDemoAccount
  src/migrate.ts            ручной запуск миграций
apps/backoffice/
  vite.config.ts            base /admin, proxy /api
  src/App.tsx               сессия, вход, разделы
  src/components/           Login, Shell, StatCard, Pagination
  src/pages/                Overview, Users, Sessions, Audit
  src/lib/                  useAdminData, форматирование
  src/styles.css            тёмная тема и графики
  Dockerfile, nginx.conf    отдельный админ-сервис
apps/web/
  vite.config.ts            base /, proxy /api
  src/App.tsx               лендинг для гостей, сессия, вход, welcome
  src/pricing.ts            мок-тарифы для лендинга
  src/components/           Landing, Login (вход/регистрация), Welcome
  src/styles.css            тёмная тема портала
  Dockerfile, nginx.conf    отдельный пользовательский сервис
apps/agent/
  pyproject.toml            FastAPI, LangGraph, OpenCode Go
  rig_agent/app.py          POST /run (NDJSON), GET /health
  rig_agent/graph.py        граф на MessagesState
  rig_agent/agents.py       промпт и контекст проекта
  rig_agent/config.py       .env и Settings
apps/desktop/
  electron.vite.config.ts   три сборки: main, preload, renderer
  src/main/index.ts         окно, IPC, projects store, запуск run
  src/main/agent-client.ts  .env, /health, NDJSON /run, fallback на мок
  src/main/api-client.ts    аккаунт, JWT-токен, projects, threads, runs
  src/preload/index.ts      contextBridge → RigApi
  src/preload/index.d.ts    Window.rig для renderer
  src/renderer/src/
    App.tsx                 проекты, треды, активный run, подписка на события
    components/Sidebar.tsx
    components/LoginScreen.tsx
    components/NewProjectDialog.tsx
    components/AccountDialog.tsx
    components/chat/ChatPanel.tsx
    components/ui/          button, badge, input, textarea, dialog
    lib/types.ts            UiMessage, ActiveRun, форматирование
    lib/utils.ts            cn()
packages/shared/src/
  types.ts                  Project, Account, AuthConfig, ChatEvent, RigApi
  projects.ts               seed-проекты
  mock-agent.ts             мок-рантайм
shell.nix                   Electron libs для NixOS
docker-compose.yml          web / admin / api / agent
```

## Правила работы с репозиторием

- **Коммитить каждое изменение.** Любое изменение файлов (код, конфиги,
  документация) завершается коммитом в git. После выполненной задачи не должно
  оставаться незакоммиченных изменений.
- У `demo2` собственный git-репозиторий с корнем в `demo2/`; он не зависит от
  `demo1` и рабочей папки `workfinding`.
- Сообщения коммитов — в стиле Conventional Commits: `feat:`, `fix:`, `docs:`,
  `chore:`, `refactor:`, `style:`, кратко и по делу.
- Один коммит — одна осмысленная порция работы; не смешивать несвязанные
  изменения.
- Не коммитить секреты (`.env`, ключи), `node_modules` и артефакты сборки
  (`dist`, `out`).
- Перед коммитом проверять, что проект собирается и проходит линтер.

## Следующие шаги

1. Автозапуск и переподключение сайдкара: спавн `uv run` из desktop, если агент
   поднялся позже окна. HTTP-клиент и fallback на мок уже есть.
2. Соцвход в desktop (Google/GitHub) поверх email/пароля и панели аккаунта.
3. Несколько тредов в проекте: база и API готовы, десктоп показывает первый.
4. Backoffice: проекты, запуски агента, расход токенов, управление админами.
5. Approvals: риск инструмента (`read` / `write` / `destructive`), диалог в UI,
   журнал запусков.
6. Инструменты: AWS read-only, `terraform plan`, `kubectl get`.
7. Упаковка: electron-builder, иконка, подпись, автозапуск сайдкара.
