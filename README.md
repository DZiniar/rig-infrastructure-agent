# Rig (demo2)

Electron-харнес для работы с инфраструктурой: проекты, чат с агентом и единый
протокол событий. Заменяет прежний Go/TUI-проект `rig` из этого каталога.

Пока это каркас: UI работает с **локальным мок-агентом**, но рядом уже подняты
настоящий API с авторизацией и Python-сайдкар. Транспорт, IPC и поток событий
настоящие — живой рантайм подключается одним слоем, без переделки UI.

## Что уже работает

- Electron-окно с изолированным renderer (context isolation, sandbox, preload).
- Сайдбар проектов: здоровье, окружение, провайдер, регион, последняя активность.
- Создание проекта через диалог (в памяти процесса main).
- Чат со стримингом: `status → tool → text → usage`, отмена посреди ответа.
- Markdown-ответы с таблицами и кодом, tool-чипы, счётчик токенов.
- Единый контракт событий в `@rig/shared`, пригодный для Python-сайдкара.
- API (`apps/api`): Hono + Better Auth + SQLite, email/пароль, демо-аккаунт,
  сессия, `/api/me`, `/api/config`, `/api/health`.
- Backoffice (`apps/backoffice`): отдельный веб-интерфейс для админов —
  пользователи, сессии, провайдеры входа, график регистраций, экспорт CSV и
  журнал действий. В продакшене API отдаёт собранный UI по `/admin`.
- Python-сервис (`apps/agent`): FastAPI + LangGraph, NDJSON `/run` в формате
  `ChatEvent`, `/health` и защита общим токеном или loopback.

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
| Backoffice | React 19 + Vite, отдельное приложение, отдаётся API по `/admin` |
| Агент (сейчас) | детерминированный мок в `@rig/shared` |
| Агент (дальше) | Python FastAPI + LangGraph в `apps/agent` |

## Структура

```
demo2/
  apps/api/
    src/config.ts             порт, секреты, demo-доступ, URL агента
    src/db.ts                 SQLite для Better Auth
    src/auth.ts               better-auth, анонимный плагин, demo-аккаунт
    src/middleware/session.ts sessionMiddleware / requireSession / requireAdmin
    src/app.ts                /api/health, /api/config, /api/me, /api/auth/*
    src/admin-store.ts        аналитика, списки, аудит, CSV
    src/routes/admin.ts       /api/admin/* (только админы)
    src/schema.ts             миграции Better Auth + admin_audit при старте
    src/index.ts              схема, demo-аккаунт и запуск сервера
  apps/backoffice/
    index.html                точка входа отдельного админ-приложения
    vite.config.ts            base /admin, dev-proxy /api → 8787
    src/App.tsx               сессия, вход, разделы
    src/components/           Login, Shell, StatCard, Pagination
    src/pages/                Overview, Users, Sessions, Audit
    src/lib/                  fetch-хук, форматирование
    src/styles.css            тёмная тема, таблицы, графики
  apps/agent/
    pyproject.toml            FastAPI, LangGraph, OpenCode Go
    rig_agent/config.py       чтение demo2/.env и apps/agent/.env
    rig_agent/agents.py       системный промпт и блок контекста проекта
    rig_agent/graph.py        LangGraph-граф (позже — tool node)
    rig_agent/app.py          POST /run (NDJSON), GET /health, токен
  apps/desktop/
    electron.vite.config.ts   main / preload / renderer
    src/main/index.ts         окно, IPC, запуск мока
    src/preload/index.ts      contextBridge → window.rig
    src/renderer/
      index.html
      src/App.tsx             состояние проектов, тредов и активного run
      src/components/         Sidebar, ChatPanel, NewProjectDialog, ui/*
      src/lib/                типы UI, форматирование, cn()
  packages/shared/
    src/types.ts              Project, ChatEvent, RigApi, IPC-контракт
    src/projects.ts           seed-проекты
    src/mock-agent.ts         генератор событий мок-агента
  shell.nix                   GUI-библиотеки Electron для NixOS
```

## Запуск

```bash
pnpm install
cp .env.example .env   # вписать OPENCODE_API_KEY, если нужен живой агент
pnpm dev          # electron-vite dev + HMR renderer
```

API и агент — отдельные процессы:

```bash
pnpm dev:api        # Hono + Better Auth на http://localhost:8787
pnpm dev:agent      # FastAPI + LangGraph на http://127.0.0.1:8788
pnpm dev:backoffice # админка на http://localhost:5174
```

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

На NixOS Electron не находит системные GUI-библиотеки, поэтому запускайте через
dev shell:

```bash
nix-shell --run 'pnpm dev'
```

Другие команды:

```bash
pnpm build        # сборка main, preload и renderer в apps/desktop/out
pnpm start        # запуск собранного приложения
pnpm typecheck    # tsc для shared, api и desktop
```

## Где мок и где живой рантайм

Мок живёт в `packages/shared/src/mock-agent.ts`. Main-процесс подписывается на
его async generator и отправляет события в renderer через `webContents.send`.
Python-сервис в `apps/agent` уже отдаёт тот же набор событий:

1. `apps/agent` принимает `POST /run` и стримит NDJSON: `status`, `tool`,
   `text`, `done`, `error`.
2. `src/main/agent-client.ts` (следующий шаг) читает NDJSON и приводит события к
   тем же `ChatEvent`.
3. Renderer, preload и UI не меняются.

API с авторизацией уже поднят, но desktop пока не использует сессию: вход,
привязка проектов к пользователю и approvals — следующие шаги. Реальные
инструменты (`terraform`, `kubectl`, AWS) в этот каркас намеренно не добавлены.

## IPC

| Канал | Направление | Назначение |
| --- | --- | --- |
| `app:info` | invoke | имя, версия, платформа, режим рантайма |
| `projects:list` | invoke | список проектов |
| `projects:create` | invoke | создание проекта в памяти |
| `chat:send` | invoke | старт run, ответ приходит событиями |
| `chat:cancel` | invoke | отмена по `runId` |
| `chat:event` | main → renderer | `{ runId, event: ChatEvent }` |

`ChatEvent` — размеченное объединение: `status`, `tool`, `text`, `done`,
`error`. Один и тот же тип будет отдавать живой сервис.

## Backoffice

Отдельное приложение `apps/backoffice`, доступное только админам. Вход — та же
сессия Better Auth, что и у API; в dev работает через прокси, в продакшене
собирается в `apps/backoffice/dist` и отдаётся API по `/admin`.

| Раздел | Что показывает |
| --- | --- |
| Overview | пользователи, регистрации за 14 дней, активные сессии, провайдеры входа, состояние агента |
| Users | поиск по email/имени, флаги admin/anonymous, последняя активность, экспорт CSV |
| Sessions | активные и истёкшие сессии, клиент, IP, срок действия |
| Audit log | привилегированные действия, сейчас — экспорт пользователей |

Эндпоинты (`requireAdmin`): `GET /api/admin/overview`, `/users`,
`/users/export`, `/sessions`, `/audit`. Экспорт пишет запись в `admin_audit`.

## Дальше

- `src/main/agent-client.ts`: спавн `uv run …` и чтение NDJSON, fallback на мок
  без ключа.
- Экран входа в desktop: сессия Better Auth из `apps/api`, привязка проектов к
  пользователю.
- Хранение проектов и тредов: SQLite в `app.getPath('userData')` или в API.
- Расширить backoffice: проекты, запуски агента, расход токенов, управление
  `ADMIN_EMAILS` через БД вместо переменной окружения.
- Политика approvals: риск инструмента, allow/deny, журнал запусков.
- Инструменты: read-only облако, Terraform plan, Kubernetes.
- Упаковка: `electron-builder`, иконка, подпись, автозапуск сайдкара.
