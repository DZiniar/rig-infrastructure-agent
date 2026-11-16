# Rig (demo2)

Electron-харнес для работы с инфраструктурой: проекты, чат с агентом и единый
протокол событий. Заменяет прежний Go/TUI-проект `rig` из этого каталога.

Десктоп уже подключается к **живому Python-агенту** по NDJSON, а без ключа или
при выключенном сайдкаре автоматически откатывается на локальный мок. Рядом
подняты API с авторизацией и весь сервисный контур; транспорт, IPC и поток
событий у мока и живого рантайма общие.

## Что уже работает

- Electron-окно с изолированным renderer (context isolation, sandbox, preload).
- Сайдбар проектов: здоровье, окружение, провайдер, регион, последняя активность.
- Создание проекта через диалог. Проекты, треды, сообщения и запуски хранятся в
  SQLite API и переживают перезапуск приложения.
- Чат со стримингом: `status → tool → text → usage`, отмена посреди ответа.
- История тредов: при выборе проекта подгружаются сохранённые сообщения и
  usage; каждый запуск и его события пишутся в базу.
- Живой агент: main ходит в `apps/agent` по HTTP/NDJSON, показывает модель и
  статус `LIVE`, а при недоступном сервисе откатывается на мок без перезапуска.
- Markdown-ответы с таблицами и кодом, tool-чипы, счётчик токенов.
- Единый контракт событий в `@rig/shared`, пригодный для Python-сайдкара.
- API (`apps/api`): Hono + Better Auth + SQLite, email/пароль, демо-аккаунт,
  сессия, `/api/me`, `/api/config`, `/api/health`.
- Control plane в API: проекты, треды, сообщения, запуски агента и события
  запусков; все данные привязаны к пользователю сессии.
- Web-портал (`apps/web`): отдельное приложение для обычных пользователей —
  публичный лендинг с мок-тарифами для гостей, вход и регистрация, приветствие,
  проекты, данные аккаунта.
- Backoffice (`apps/backoffice`): отдельный веб-интерфейс для админов —
  пользователи, сессии, провайдеры входа, график регистраций, экспорт CSV и
  журнал действий. В продакшене API отдаёт собранный UI по `/admin`.
- Python-сервис (`apps/agent`): FastAPI + LangGraph, NDJSON `/run` в формате
  `ChatEvent`, `/health` и защита общим токеном или loopback.
- Docker Compose: четыре независимых сервиса — `web`, `admin`, `api`, `agent`.

## Стек

| Задача | Решение |
| --- | --- |
| Desktop | Electron 45 + electron-vite 6 |
| UI | React 19, TypeScript, Vite 8 |
| Стили | Tailwind CSS 4, компоненты в стиле shadcn/ui |
| Примитивы | Radix Dialog, `class-variance-authority`, `lucide-react` |
| Markdown | `react-markdown` + `remark-gfm` |
| Шрифты | Inter Variable, JetBrains Mono Variable |
| Монорепо | pnpm workspaces |
| API | Hono + Better Auth + SQLite (`better-sqlite3`) |
| Web | React 19 + Vite, отдельное приложение для пользователей |
| Backoffice | React 19 + Vite, отдельное приложение, отдаётся API по `/admin` |
| Docker | отдельные образы nginx для web и admin, node для API, uv для агента |
| Агент (сейчас) | детерминированный мок в `@rig/shared` |
| Агент (дальше) | Python FastAPI + LangGraph в `apps/agent` |

## Структура

```
demo2/
  apps/api/
    src/config.ts             порт, секреты, demo-доступ, URL агента
    src/db.ts                 SQLite: auth, проекты, треды, запуски
    src/auth.ts               better-auth, JWT, demo-аккаунт, admin по email
    src/middleware/session.ts sessionMiddleware / requireSession / requireAdmin
    src/app.ts                /api/health, /api/config, /api/me, /api/auth/*
    src/admin-store.ts        аналитика, списки, аудит, CSV
    src/project-store.ts      проекты, треды, сообщения, runs, run_event
    src/routes/admin.ts       /api/admin/* (только админы)
    src/routes/projects.ts    /api/projects, /api/threads, /api/runs
    src/schema.ts             миграции Better Auth + admin + control plane
    src/index.ts              схема, demo-аккаунт и запуск сервера
  apps/backoffice/
    index.html                точка входа отдельного админ-приложения
    vite.config.ts            base /admin, dev-proxy /api → 8787
    src/App.tsx               сессия, вход, разделы
    src/components/           Login, Shell, StatCard, Pagination
    src/pages/                Overview, Users, Sessions, Audit
    src/lib/                  fetch-хук, форматирование
    src/styles.css            тёмная тема, таблицы, графики
    Dockerfile, nginx.conf    самостоятельный админ-сервис (порт 80)
  apps/web/
    index.html                точка входа пользовательского портала
    vite.config.ts            base /, dev-proxy /api → 8787
    src/App.tsx               лендинг для гостей, сессия, вход, welcome
    src/pricing.ts            мок-тарифы для лендинга (без биллинга)
    src/components/           Landing, Login (вход и регистрация), Welcome
    src/styles.css            тёмная тема портала
    Dockerfile, nginx.conf    самостоятельный пользовательский сервис
  apps/agent/
    pyproject.toml            FastAPI, LangGraph, OpenCode Go
    rig_agent/config.py       чтение demo2/.env и apps/agent/.env
    rig_agent/agents.py       системный промпт и блок контекста проекта
    rig_agent/graph.py        LangGraph-граф (позже — tool node)
    rig_agent/app.py          POST /run (NDJSON), GET /health, токен
  apps/desktop/
    electron.vite.config.ts   main / preload / renderer
    src/main/index.ts         окно, IPC, запуск агента и сохранение run
    src/main/api-client.ts    сессия, JWT-токен, проекты, треды, запуски
    src/preload/index.ts      contextBridge → window.rig
    src/renderer/
      index.html
      src/App.tsx             проекты, сохранённые треды и активный run
      src/components/         Sidebar, ChatPanel, NewProjectDialog, AccountDialog, LoginScreen, ui/*
      src/lib/                типы UI, форматирование, cn()
  packages/shared/
    src/types.ts              Project, Thread, AgentRun, ChatEvent, RigApi
    src/projects.ts           seed-проекты
    src/mock-agent.ts         генератор событий мок-агента
  shell.nix                   GUI-библиотеки Electron для NixOS
  docker-compose.yml          web, admin, api и agent отдельными сервисами
```

## Запуск

```bash
pnpm install
cp .env.example .env   # вписать OPENCODE_API_KEY, если нужен живой агент
pnpm dev          # electron-vite dev + HMR renderer
```

API и агент — отдельные процессы:

```bash
pnpm dev:all        # всё сразу: API, агент, админка, портал и десктоп
pnpm dev:api        # Hono + Better Auth на http://localhost:8787
pnpm dev:agent      # FastAPI + LangGraph на http://127.0.0.1:8788
pnpm dev:web        # портал пользователей на http://localhost:5175
pnpm dev:backoffice # админка на http://localhost:5174
```

`pnpm dev:all` запускает всё в одном терминале с префиксами в логах и
останавливает все процессы по Ctrl+C. Ненужные приложения можно пропустить:
`SKIP="desktop" pnpm dev:all` или `SKIP="desktop,agent" pnpm dev:all`.

То же самое через Makefile:

```bash
make dev                 # всё сразу
make dev SKIP=desktop    # без Electron
make nix-dev             # принудительно в nix-shell
make help                # остальные команды
```

На NixOS `make dev` сам перезапускается в `nix-shell`, если должен стартовать
десктоп: Electron нужны библиотеки из `shell.nix`. Отключить автозапуск:
`NO_NIX=1 make dev`. Если 5174/5175 заняты (например, запущен demo1), скрипт
возьмёт 5274/5275. В конце работы печатается список приложений и их фактические
адреса.

Первый запуск API создаёт демо-аккаунт (`demo@rig.dev` / `rig-demo-2026`) и
таблицы Better Auth. Схему можно прогнать вручную: `pnpm auth:migrate`. Агент
без `OPENCODE_API_KEY` отвечает на `/health`, но `/run` возвращает 503.

Backoffice в dev ходит в API через Vite-прокси. Для продакшена соберите UI и
откройте его с того же origin, что API:

```bash
pnpm build:backoffice   # apps/backoffice/dist
pnpm dev:api            # UI на http://localhost:8787/admin
```

Доступ к `/admin` и `/api/admin/*` есть только у email из `ADMIN_EMAILS`.

### Docker

Пользовательский портал и админка — **разные сервисы и разные контейнеры**.
Каждый nginx-контейнер проксирует `/api` в `api`, поэтому cookie сессии
same-origin и CORS не участвует.

```bash
cp .env.example .env    # секрет, demo-доступ, ADMIN_EMAILS, ключ агента
docker compose up --build
```

| Сервис | URL | Что это |
| --- | --- | --- |
| `web` | http://localhost:8080 | портал обычных пользователей |
| `admin` | http://localhost:8081 | админ-консоль |
| `api` | http://localhost:8787 | Hono + Better Auth + SQLite |
| `agent` | http://localhost:8788 | FastAPI + LangGraph |

SQLite живёт в volume `rig-data`. `ADMIN_URL=http://localhost:8081` сообщает
порталу ссылку на админку; `APP_ORIGINS` должен содержать оба публичных origin.
`BETTER_AUTH_SECRET` в compose по умолчанию демонстрационный — замените его вне
локального стенда.

На NixOS Electron не находит системные GUI-библиотеки, поэтому запускайте через
dev shell:

```bash
nix-shell --run 'pnpm dev'
```

Другие команды:

```bash
pnpm build        # сборка main, preload и renderer в apps/desktop/out
pnpm start        # запуск собранного приложения
pnpm typecheck    # tsc для shared, api, web, backoffice и desktop
```

## Где мок и где живой рантайм

Живой путь включён по умолчанию:

1. `apps/agent` принимает `POST /run` и стримит NDJSON: `status`, `tool`,
   `text`, `done`, `error`.
2. `src/main/agent-client.ts` читает `demo2/.env`, проверяет `/health` и
   превращает каждую строку NDJSON в тот же `ChatEvent`.
3. Main отправляет события в renderer через `webContents.send`; UI показывает
   модель и статус `LIVE`.

Если агент выключен или `OPENCODE_API_KEY` не задан, main до первого события
переключается на мок из `packages/shared/src/mock-agent.ts`. Renderer, preload
и UI при этом не меняются — отображается `MOCK`.

API с авторизацией уже поднят. Guest-аккаунтов нет: desktop при запуске проверяет
сессию и, если её нет, сразу показывает экран входа. Вход и регистрация идут по
email/паролю, есть кнопка demo-креденшелов. Refresh-cookie шифруется Electron
`safeStorage` (OS keychain) в `app.getPath('userData')`; данные запросы идут с
JWT-токеном на 15 минут, который desktop обновляет через `/api/auth/token`.
Панель аккаунта в сайдбаре показывает личность и роль, а Sign out очищает
сессию и возвращает на экран входа. Старые anonymous-сессии из прежних сборок
API отклоняет. Реальные инструменты (`terraform`, `kubectl`, AWS) в этот
каркас намеренно не добавлены.

## Control plane

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/projects` | проекты пользователя |
| `POST` | `/api/projects` | создать проект и его первый тред |
| `GET` | `/api/projects/:id/thread` | тред с сообщениями и запусками |
| `GET` | `/api/projects/:id/runs` | последние запуски проекта |
| `POST` | `/api/threads/:id/runs` | создать run и пару сообщений |
| `PATCH` | `/api/runs/:id` | финализировать run, usage и события |

Все роуты требуют сессию и фильтруют данные по её `user.id`. Запуск создаётся
до стриминга, поэтому сообщение пользователя не теряется при обрыве. События
(`status`, `tool`, `text`, `done`, `error`) сохраняются в `run_event` одной
пачкой при завершении.

Если API недоступен, main работает как раньше: держит проекты и треды в памяти
и стримит ответ без записи в базу. При следующем запуске с живым API данные
снова берутся из SQLite.

## IPC

| Канал | Направление | Назначение |
| --- | --- | --- |
| `app:info` | invoke | имя, версия, платформа, режим рантайма |
| `projects:list` | invoke | список проектов из API |
| `projects:create` | invoke | создание проекта в API |
| `threads:get` | invoke | тред проекта с сохранёнными сообщениями |
| `chat:send` | invoke | старт run, ответ приходит событиями |
| `chat:cancel` | invoke | отмена по `runId` |
| `chat:event` | main → renderer | `{ runId, event: ChatEvent }` |

`ChatEvent` — размеченное объединение: `status`, `tool`, `text`, `done`,
`error`. Один и тот же тип отдают и мок, и живой сервис.

## Web-портал

`apps/web` — точка входа обычного пользователя. Гость видит публичный
лендинг: hero с демонстрацией чата, как это работает, возможности, тарифы и
FAQ. Тарифы — заглушка в `src/pricing.ts` (Starter, Pro, Enterprise,
переключатель месяц/год, таблица сравнения); биллинга за ними пока нет. Любая
кнопка действия ведёт на вход или регистрацию: вход по email/паролю, потом
приветственный экран, список проектов из `/api/projects`, статус агента и
данные аккаунта. Админам дополнительно показывается ссылка на `ADMIN_URL`, но
сам портал не требует прав администратора.

В dev — `pnpm dev:web` (http://localhost:5175), в Docker — отдельный сервис
`web` (http://localhost:8080). Оба варианта проксируют `/api`, поэтому сессия
Better Auth работает без CORS.

## Backoffice

Отдельное приложение `apps/backoffice`, доступное только админам. Вход — та же
сессия Better Auth, что и у API; в dev работает через прокси, в продакшене
собирается в `apps/backoffice/dist` и отдаётся API по `/admin`.

| Раздел | Что показывает |
| --- | --- |
| Overview | пользователи, регистрации за 14 дней, активные сессии, провайдеры входа, состояние агента |
| Users | поиск по email/имени, флаги admin/verified, последняя активность, экспорт CSV |
| Sessions | активные и истёкшие сессии, клиент, IP, срок действия |
| Audit log | привилегированные действия, сейчас — экспорт пользователей |

Эндпоинты (`requireAdmin`): `GET /api/admin/overview`, `/users`,
`/users/export`, `/sessions`, `/audit`. Экспорт пишет запись в `admin_audit`.

## Дальше

- Автозапуск сайдкара из desktop: спавн `uv run …` и переподключение, если агент
  поднялся позже окна. Сейчас клиент ходит по HTTP и откатывается на мок.
- Социальный вход в desktop (Google/GitHub) поверх уже готового email/пароля и
  панели аккаунта.
- UI для нескольких тредов в проекте: база и API уже поддерживают список
  тредов, десктоп пока показывает первый.
- Расширить backoffice: проекты, запуски агента, расход токенов, управление
  `ADMIN_EMAILS` через БД вместо переменной окружения.
- Политика approvals: риск инструмента, allow/deny, журнал запусков.
- Инструменты: read-only облако, Terraform plan, Kubernetes.
- Упаковка: `electron-builder`, иконка, подпись, автозапуск сайдкара.
