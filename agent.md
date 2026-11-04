# demo2 — Rig

Второй проект рабочей папки: desktop-харнес для инфраструктуры. Пользователь
открывает проект (окружение, провайдер, регион) и общается с агентом, который
видит контекст проекта, вызывает инструменты и просит подтверждение перед
изменениями. Ориентир — t3code, но фокус на инфраструктуре, а не на
редактировании кода.

Прежний `rig` был Go/TUI; этот каталог заменён на Electron-приложение. Имя и
идея сохранены, стек новый.

## Состояние

Каркас. Работает Electron-окно, проекты, создание проекта, чат со стримингом,
tool-события, отмена и usage. Агент — детерминированный мок. Python-сайдкара,
БД, ключей и реальных инструментов пока нет: по договорённости на этом этапе
только фронт и моки.

## Стек

| Задача | Решение |
| --- | --- |
| Desktop shell | Electron + electron-vite |
| UI | React 19 + TypeScript + Vite |
| Стили | Tailwind CSS 4 |
| Компоненты | shadcn-подход: cva + Radix + lucide, без готовой библиотеки |
| Markdown | react-markdown + remark-gfm |
| Монорепо | pnpm workspaces |
| Агент сейчас | мок-генератор в `packages/shared` |
| Агент дальше | Python FastAPI + LangGraph + OpenCode Go (стек demo1) |

## Ключевые решения

- **Три процесса, чёткие границы.** Renderer не имеет Node и не видит ключей.
  Всё, что трогает систему, живёт в main. Preload отдаёт только типизированный
  `window.rig`: invoke-команды и подписку на `chat:event`. `contextIsolation:
  true`, `sandbox: true`, `nodeIntegration: false`. CSP в `index.html` разрешает
  только self и inline-стили.
- **Протокол событий — общий тип, а не UI-детали.** `ChatEvent` в
  `packages/shared/src/types.ts` описывает `status`, `tool`, `text`, `done`,
  `error`. Мок и будущий Python-сервис отдают одно и то же, поэтому замена
  продюсера не трогает renderer. `ChatEvent` намеренно повторяет форму стрима
  demo1, чтобы sidecar встал без переделки UI.
- **Мок живёт в main, но код общий.** `mockAgentRun` — async generator в
  `packages/shared`. Main запускает его, проверяет `AbortSignal` и пересылает
  события. Это позволяет позже заменить генератор HTTP-клиентом к Python и
  сохранить main тонким.
- **Проект — единица контекста.** У проекта есть окружение, провайдер, регион,
  здоровье и описание. Чат, история запусков и approvals будут привязаны к
  проекту, а не к глобальному окну. Сейчас проекты лежат в памяти main; API уже
  асинхронный, поэтому SQLite подставляется без изменения renderer.
- **Один run за раз.** Пока идёт ответ, композер в другом проекте блокируется с
  пояснением, а не молча игнорирует отправку. Отмена — `AbortController` в main.
  Параллельные run'ы появятся вместе с реальным рантаймом и очередью.
- **Tailwind 4 + shadcn-подход без готовой библиотеки.** Токены темы — CSS
  переменные в `index.css`, компоненты (`Button`, `Badge`, `Input`, `Dialog`)
  лежат в репозитории и правятся под продукт. Тёмная тема — единственная:
  инфраструктурный инструмент, который живёт открытым весь день.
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

## Поток одного сообщения

```
Composer → App.sendMessage
  → window.rig.sendChat({ runId, projectId, message, history })
    → ipcMain 'chat:send'
      → mockAgentRun(...)  // позже: POST /run к Python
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
apps/desktop/
  electron.vite.config.ts   три сборки: main, preload, renderer
  src/main/index.ts         окно, IPC, projects store, запуск run
  src/preload/index.ts      contextBridge → RigApi
  src/preload/index.d.ts    Window.rig для renderer
  src/renderer/src/
    App.tsx                 проекты, треды, активный run, подписка на события
    components/Sidebar.tsx
    components/NewProjectDialog.tsx
    components/chat/ChatPanel.tsx
    components/ui/          button, badge, input, textarea, dialog
    lib/types.ts            UiMessage, ActiveRun, форматирование
    lib/utils.ts            cn()
packages/shared/src/
  types.ts                  Project, ChatEvent, RigApi, IPC-контракт
  projects.ts               seed-проекты
  mock-agent.ts             мок-рантайм
shell.nix                   Electron libs для NixOS
```

## Следующие шаги

1. `apps/agent/`: FastAPI + LangGraph, `POST /run` с NDJSON — портировать
   минимальный набор из `demo1/agent-service`.
2. `src/main/agent-client.ts`: спавн `uv run …` и чтение NDJSON, fallback на мок
   без ключа.
3. SQLite в `app.getPath('userData')`: проекты, треды, сообщения.
4. Approvals: риск инструмента (`read` / `write` / `destructive`), диалог в UI,
   журнал запусков.
5. Инструменты: AWS read-only, `terraform plan`, `kubectl get`.
6. Упаковка: electron-builder, иконка, подпись, автозапуск сайдкара.
