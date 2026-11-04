# Rig (demo2)

Electron-харнес для работы с инфраструктурой: проекты, чат с агентом и единый
протокол событий. Заменяет прежний Go/TUI-проект `rig` из этого каталога.

Пока это каркас с **локальным мок-агентом**: реальная модель и инструменты не
подключены. Транспорт, IPC и поток событий уже настоящие — живой рантайм
подставляется одним слоем.

## Что уже работает

- Electron-окно с изолированным renderer (context isolation, sandbox, preload).
- Сайдбар проектов: здоровье, окружение, провайдер, регион, последняя активность.
- Создание проекта через диалог (в памяти процесса main).
- Чат со стримингом: `status → tool → text → usage`, отмена посреди ответа.
- Markdown-ответы с таблицами и кодом, tool-чипы, счётчик токенов.
- Единый контракт событий в `@rig/shared`, пригодный для Python-сайдкара.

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
| Агент (сейчас) | детерминированный мок в `@rig/shared` |
| Агент (дальше) | Python FastAPI + LangGraph, как в `demo1` |

## Структура

```
demo2/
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
pnpm dev          # electron-vite dev + HMR renderer
```

На NixOS Electron не находит системные GUI-библиотеки, поэтому запускайте через
dev shell:

```bash
nix-shell --run 'pnpm dev'
```

Другие команды:

```bash
pnpm build        # сборка main, preload и renderer в apps/desktop/out
pnpm start        # запуск собранного приложения
pnpm typecheck    # tsc для shared и desktop
```

## Где мок и где живой рантайм

Мок живёт в `packages/shared/src/mock-agent.ts`. Main-процесс подписывается на
его async generator и отправляет события в renderer через `webContents.send`.
Когда появится Python-сервис:

1. `apps/agent/` получает FastAPI + LangGraph (стек `demo1`).
2. `src/main/agent-client.ts` читает NDJSON и приводит события к тем же
   `ChatEvent`.
3. Renderer, preload и UI не меняются.

Авторизация, approvals, реальные инструменты (`terraform`, `kubectl`, AWS) и
хранение истории в этот каркас намеренно не добавлены.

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

## Дальше

- `apps/agent`: Python-сайдкар из `demo1`, NDJSON over localhost.
- Хранение проектов и тредов: SQLite в `app.getPath('userData')`.
- Политика approvals: риск инструмента, allow/deny, журнал запусков.
- Инструменты: read-only облако, Terraform plan, Kubernetes.
- Настройки модели и ключа OpenCode Go (только в main, никогда в renderer).
- Упаковка: `electron-builder`, иконка, подпись, автозапуск сайдкара.
