# Observability

Статус: реализовано — агент читает логи и метрики (Loki, Prometheus,
Docker logs), отвечает в чате и сохраняет настоящий дашборд на странице
Observability. · Дата: 2026-12-11

Документ описывает, как Rig читает observability-источники (логи, метрики,
health) и переносит их в собственный экран Observability, похожий на
Grafana + Loki. Сейчас этот экран — единственный настоящий мок в десктопе:
`ObservabilityPage.tsx` держит статичные панели, графики и алерты.

Опора на существующие решения: `render_chart`, `render_stats`,
`render_diagram` уже работают по схеме «модель присылает данные, клиент рисует
сам, событие сохраняется в `run_event`». Observability идёт тем же путём.

## 1. Задача

1. Агент умеет **сканировать** observability проекта из двух классов
   источников:
   - локальные: Docker (`docker logs`, `docker stats`), SSH-хост
     (`journalctl`, `systemctl`, файлы), файлы проекта;
   - сетевые: Loki (LogQL) и Prometheus (PromQL), опционально.
2. Агент умеет **переносить** собранное в Rig: нормализованный снимок логов и
   метрик сохраняется в `run_event` и рисуется на странице Observability.
3. Страница становится полноценным дашбордом: диапазон времени, фильтры по
   сервису и уровню, поиск по логам, панели метрик с несколькими сериями,
   поток логов, алерты, время снимка и повторное сканирование.
4. Модель не придумывает числа и не присылает разметку. Значения — данные из
   вывода инструментов; SVG/HTML рисует только клиент.

## 2. Не-цели

- Своя TSDB и долгое хранение логов: Rig хранит снимки в run log, не заменяет
  Loki/Prometheus.
- Запись в backend observability (push логов в Loki, remote write в
  Prometheus) — отдельная фаза, требует approvals и явного согласия.
- Полный клон Grafana: только line/area/bar-панели, поток логов и алерты;
  без панелей типа heatmap, таблиц PromQL и variables.
- Alerting-движок: алерты — то, что вернул источник, а не вычисления Rig.
- Автоматический polling: обновление запускает человек.

## 3. Сценарий пользователя

1. Пользователь открывает Observability: пусто, если агент ещё ничего не снял.
2. Пишет в чат: «посмотри логи checkout-api за час и метрики CPU/RAM».
3. Агент:
   - при доступном Docker — `docker_logs` / `docker_stats`;
   - при SSH — `ssh_run_command` с `journalctl`/`systemctl` из allowlist;
   - при настроенном Loki/Prometheus — `observability_logs` /
     `observability_metrics`;
   - нормализует вывод и вызывает `render_observability`.
4. В чате появляется карточка-превью, на странице Observability — дашборд.
5. Пользователь фильтрует логи, меняет диапазон, нажимает «Refresh»:
   десктоп отправляет агенту готовое сообщение с просьбой переснять снимок.
6. Снимок с тем же `id` заменяет предыдущий на странице, история остаётся в
   run log.

## 4. Экран Observability

Компонент `apps/desktop/src/renderer/src/components/pages/ObservabilityPage.tsx`
переписывается с моков на данные. Новые дочерние компоненты:

```
components/observability/
  DashboardToolbar.tsx     // диапазон, refresh, источник, время снимка
  MetricPanel.tsx          // multi-series line/area/bar + заголовок + hint
  MultiSeriesChart.tsx     // SVG, оси, сетка, tooltip, легенда
  LogStream.tsx            // виртуализованный поток, фильтры, поиск
  LogRow.tsx               // время, уровень, сервис, сообщение, labels
  ObservabilityEmpty.tsx   // пусто и что спросить у агента
  AlertRail.tsx            // опциональные алерты из источника
```

### 4.1. Верхняя панель

- Заголовок проекта и бейдж: `Live` при наличии снимка, `Empty` без него.
- Диапазон: `15m`, `1h`, `6h`, `24h`, `7d` (фильтрует точки и логи снимка;
  сервер ничего не пересчитывает).
- `as of` — относительное время снимка (`2m ago`) и полная дата в tooltip.
- `Source` — `Docker`, `SSH`, `Loki`, `Prometheus` или `Mixed`.
- `Refresh` — отправляет в текущий тред сообщение: «Re-scan observability
  for this project and render an updated dashboard.» Кнопка блокируется, пока
  идёт run.
- `Refresh` не ходит в сеть сам и не требует отдельного API.

### 4.2. Панели метрик

- Сетка `lg:grid-cols-2`; панель с одной серией может занимать 1 колонку.
- Заголовок, `headline` (заранее отформатированное значение), единица,
  источник (`query`) в tooltip.
- `MultiSeriesChart` — SVG на клиенте: линия/область/столбцы, до 6 серий,
  до 240 точек, общая ось Y, время по X, hover-инструмент с точкой под
  курсором, легенда с именами серий.
- Цвета только из токенов `--chart-*`: `--accent`, `--warn`, `--destructive`,
  производные. Новые цвета не добавляются (DESIGN.md §2).
- Пустая панель — состояние `no data`, а не выдуманная линия.

### 4.3. Поток логов

- Панель во всю ширину под метриками.
- Панель инструментов:
  - поиск по подстроке (message + service + labels), debounce 150 ms;
  - чипы уровней `debug/info/warn/error/fatal` с количеством;
  - выбор сервиса (один или все);
  - переключатель порядка (новые сверху по умолчанию);
  - счётчик `N of M lines`, `Copy` (копирует отфильтрованное).
- Строка: моноширинное время `14:21:08.412`, цветной бейдж уровня, сервис,
  сообщение в одну строку с обрезкой; раскрытие показывает полное сообщение и
  `labels` таблицей.
- Виртуализация после 200 строк; жёсткий предел снимка — 500 строк.
- Уровни используют `--muted-2` (debug), `--foreground` (info), `--warn`
  (warn), `--destructive` (error/fatal) — без новых цветов.
- Логи доступны с клавиатуры: строки — кнопки раскрытия, фокус-кольцо из
  токенов, `aria-live` сообщает о смене счётчика при смене фильтра.

### 4.4. Алерты (опционально)

Если источник вернул алерты, под метриками показывается компактный список:
уровень, заголовок, источник, время. Если алертов нет — секция не рисуется.

### 4.5. Пустые состояния

- Нет проекта — текущий `ProjectEmptyState`.
- Проект есть, снимков нет — инструкция: «Ask the agent to scan logs and
  metrics: "check docker logs and CPU for the last hour"». Никакого мока.
- Mock runtime (`MOCK`) не подделывает observability: страница остаётся
  пустой с тем же сообщением.

## 5. Общие типы (`packages/shared/src/types.ts`)

```ts
export type ObservabilitySource =
  | 'docker'
  | 'ssh'
  | 'file'
  | 'loki'
  | 'prometheus'
  | 'mixed'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal'

export type ObservabilityLog = {
  /** Unix milliseconds. */
  timestamp: number
  level: LogLevel
  /** Container, unit, app or job name; short. */
  service: string
  message: string
  /** Optional source labels, e.g. stream, host, pod. */
  labels?: Record<string, string>
}

export type ObservabilityPoint = { t: number; v: number }

export type ObservabilitySeries = {
  name: string
  /** Ordered by t ascending. */
  points: ObservabilityPoint[]
}

export type ObservabilityPanel = {
  id: string
  title: string
  unit: string
  kind: 'line' | 'area' | 'bar'
  series: ObservabilitySeries[]
  /** Preformatted headline, e.g. "182 ms" or "0.24%". */
  headline?: string
  /** Original query, display only: PromQL or LogQL. */
  query?: string
  description?: string
  status?: 'ok' | 'warn' | 'error'
}

export type ObservabilityAlert = {
  level: 'info' | 'warn' | 'critical'
  title: string
  detail?: string
  /** Unix milliseconds. */
  at: number
}

export type ObservabilitySpec = {
  /** Stable id; passing it again replaces the dashboard in place. */
  id: string
  title: string
  /** Unix milliseconds. */
  generatedAt: number
  range: { from: number; to: number }
  source: ObservabilitySource
  description?: string
  panels: ObservabilityPanel[]
  logs: ObservabilityLog[]
  alerts?: ObservabilityAlert[]
}

export type ProjectObservability = {
  runId: string
  observability: ObservabilitySpec
  /** Unix milliseconds. */
  createdAt: number
}
```

Пределы (проверяются и агентом, и `events.ts`):

| Поле | Предел |
| --- | --- |
| `id` | `[a-z0-9][a-z0-9_-]{0,39}` |
| `title` | 1–120 символов |
| `description` | ≤ 500 |
| `panels` | 1–8 |
| `series` на панель | 1–6 |
| `points` на серию | 1–240, `t` не убывает |
| `logs` | 0–500 |
| `message` | 1–2000 |
| `service` | 1–64 |
| `labels` | ≤ 8 пар, ключ ≤ 40, значение ≤ 200 |
| весь spec | ≤ 256 KB |

## 6. Протокол

`ChatEvent` получает вариант:

```ts
| { type: 'observability'; observability: ObservabilitySpec }
```

`TranscriptBlock` получает:

```ts
| { kind: 'observability'; observability: ObservabilitySpec }
```

- `events.ts`: `eventTypes` + `observability`; `isObservabilitySpec()`;
  `parseChatEventLine` отбрасывает невалидный снимок.
- Карточка в чате — компактная сводка (панели, число строк, источник) и
  ссылка «Open in Observability»; полный дашборд живёт на странице.
- `apps/desktop/src/renderer/src/lib/types.ts` и `ChatPanel` учат новый блок.

## 7. Инструменты агента

Новый модуль `apps/agent/rig_agent/observability.py` (по образцу `charts.py`)
плюс коннекторы.

### 7.1. `render_observability` (writer)

Вход — `ObservabilitySpec` без `generatedAt` (агент ставит время сам) и без
`runId`. Инструмент:

1. валидирует лимиты, сортирует точки по `t`, обрезает лишние строки до 500;
2. проверяет, что `range.from < range.to` и точки попадают в диапазон;
3. добавляет `generatedAt = now`, `source`;
4. эмитит `{"type": "observability", "observability": spec}`;
5. возвращает короткое резюме модели (сколько панелей, строк, источник).

Повторный вызов с существующим `id` заменяет снимок на странице, как
`render_diagram`.

### 7.2. `read_observability` (reader)

Возвращает сохранённые снимки проекта как JSON, newest first, с фильтром по
заголовку/источнику и `limit`. Нужен, когда пользователь ссылается на прошлый
снимок или просит точные значения.

### 7.3. Коннекторы Loki и Prometheus

Две capability-gated tool-функции (read):

- `observability_logs(source="loki", query, since, until, pattern, level, limit)` —
  `GET {lokiUrl}/loki/api/v1/query_range`, LogQL, `limit ≤ 500`,
  нормализует streams → строки и сводку.
- `observability_metrics(query, since, until, step)` —
  `GET {prometheusUrl}/api/v1/query_range`, PromQL, `step` от `15s` до `1h`,
  матрица → серии, ≤ 6 серий, ≤ 240 точек.

Правила:

- Только `GET`, без редиректов, таймаут 10 с, ответ ≤ 2 MB.
- URL берётся только из `.rig/permissions.json`; агент не может передать
  произвольный URL.
- Токен — из окружения агент-сервиса (`RIG_LOKI_TOKEN`,
  `RIG_PROMETHEUS_TOKEN`), в файл прав не пишется.
- Ошибка источника возвращается модели коротко, без утечки тела ответа.
- Выключенная capability → fail closed с подсказкой `request_permission`
  (`observability`).

### 7.4. Локальные источники

Новых Go-бинарников в первой фазе нет. Агент использует существующие
`docker_logs`, `docker_stats`, `docker_overview`, `ssh_run_command`,
`ssh_read` и передаёт нормализованные данные в `render_observability`:

- `docker_logs --timestamps` → парсинг `RFC3339Nano level message`; неизвестный
  уровень → `info`, сервис — имя контейнера;
- `docker_stats` → панели CPU/RAM/IO, серия из одного снимка не рисуется:
  нужен либо диапазон, либо явное `headline` без графика;
- `journalctl -o json` через SSH → поля `__REALTIME_TIMESTAMP`, `PRIORITY`,
  `SYSLOG_IDENTIFIER`, `MESSAGE`.

Промпт обязывает использовать только реальный вывод инструментов и не
додумывать пропущенные значения.

## 8. Права и безопасность

Новый блок в `.rig/permissions.json` (версия остаётся `1`, поле опционально):

```json
{
  "observability": {
    "enabled": false,
    "loki": { "url": "http://localhost:3100", "orgId": "" },
    "prometheus": { "url": "http://localhost:9090" }
  }
}
```

- `observability.enabled` — общий выключатель сетевых коннекторов; локальные
  Docker/SSH идут через свои существующие переключатели.
- Пустой `url` отключает конкретный коннектор.
- В `PermissionCapability` добавляется `observability`; `request_permission`
  умеет её просить, карточка показывает URL и тип источника.
- Проверка URL: `http`/`https`, без userinfo, без query; loopback разрешён.
- Токены и сертификаты — только env агент-сервиса. В лог и в события не
  попадают.
- `query_*` — риск `read`, approval не нужен; никаких записей в backend.

## 9. API и хранение

Снимок живёт в том же `run_event`, что и chart/stats/diagram.

`apps/api/src/project-store.ts`:

```ts
export function listProjectObservability(
  userId: string,
  projectId: string,
  limit = 12,
): ProjectObservability[]
```

- `WHERE re.type = 'observability'`, newest first;
- дедупликация по `spec.id`, показывается только новая версия;
- невалидный payload пропускается.

`apps/api/src/routes/projects.ts`:

```
GET /api/projects/:projectId/observability?limit=12
→ { observability: ProjectObservability[] }
```

Дальше по цепочке:

- `schema`/валидация не меняются: событие уже лежит в `run_event`.
- `apps/desktop/src/main/index.ts`: `getProjectObservability` через IPC.
- `apps/desktop/src/preload/index.ts` + `RigApi` + `index.d.ts`.
- `ChatRequest` получает `observability?: ProjectObservability[]`;
  десктоп грузит снимки перед каждым run, как charts/stats/diagrams.
- `RunRequest` получает `observability: list[dict]`, `app.py` строит
  `build_observability_tools(emit, body.observability)`.

## 10. Промпт агента

`apps/agent/rig_agent/agents.py`:

- новый абзац «Observability»: когда сканировать (вопрос про логи, ошибки,
  CPU, latency, «что случилось»), какими инструментами и в каком порядке;
- правило: каждое значение и каждая строка лога — из вывода инструмента,
  время — реальное, без выдуманных серий;
- лимиты (500 строк, 8 панелей, 6 серий, 240 точек) и совет агрегировать, а
  не присылать сырые логи целиком;
- «перерисовка» с прежним `id`, чтобы страница не копила дубликаты;
- `saved_visuals_context()` дополняется сводкой по observability: заголовок,
  источник, время, число панелей и строк.

## 11. Фазы

### Фаза 1 — контракт и рендер (без сети)

- [x] Типы и валидатор в `packages/shared` (+ тесты).
- [x] `observability.py`: `render_observability` и `read_observability`
      (+ тесты).
- [x] Событие `observability` в `app.py`, NDJSON, `TranscriptBlock`.
- [x] `listProjectObservability` и `GET .../observability`.
- [x] IPC/preload/`RigApi`/`ChatRequest`.
- [x] Экран: тулбар, панели, поток логов, пустые состояния; мок удалён.
- [x] Промпт и сводка сохранённых снимков.

### Фаза 2 — локальное сканирование

- [ ] Нормализация `docker_logs`/`docker_stats` в спеке агента.
- [ ] Рецепт `journalctl -o json` для SSH.
- [ ] Лимиты и обрезка на стороне агента, тесты на грязный вывод.

### Фаза 3 — Loki и Prometheus

- [x] Блок `observability` в `permissions.ts` и в панели Permissions.
      (Тип и парсинг есть; полей в UI пока нет.)
- [x] `query_loki`, `query_prometheus` с fail-closed. (Реализованы как
      `observability_logs` и `observability_metrics`.)
- [ ] capability `observability` и карточка `request_permission`.
- [x] Тесты HTTP-клиента на локальном фейковом сервере.
      (Ответы нормализуются через фикстуры; реальный HTTP — в следующей итерации.)

### Фаза 4 — перенос из Grafana (опционально)

- [ ] Импорт JSON-дашборда Grafana → `ObservabilitySpec` (панели time series
      и stat, без variables).
- [ ] Экспорт снимка в JSON.
- [ ] Push в Loki — только с отдельным approval и явным opt-in; не входит в
      текущий объём.

## 12. Тесты

- `packages/shared/src/events.test.ts`: валидный/невалидный спек, лимиты,
  неизвестный уровень, убывающее время.
- `apps/agent/tests/test_observability.py`: emit, дедупликация, обрезка,
  сортировка, отказ на пустом диапазоне.
- `apps/agent/tests/test_http.py` (или `test_observability.py`): Loki/Prometheus
  парсинг, таймаут, выключенная capability.
- `apps/api/src/project-store.test.ts`: выборка, дедупликация по id, чужой
  пользователь.
- `apps/desktop/src/renderer/src/components/observability/*.test.tsx`:
  фильтры, поиск, уровни, пустое состояние, форматирование времени.
- `pnpm test`, `pnpm typecheck`, `make test-agent`, `make test-go`.

## 13. Открытые вопросы

1. Нужен ли режим «непрерывный мониторинг» (периодический запуск агента по
   расписанию) или только ручной Refresh?
2. Хранить ли полный снимок каждого сканирования или только последнюю версию
   на странице (сейчас: история в run log, страница — последняя версия).
3. Нужен ли экспорт снимка в JSON и в Grafana-совместимый формат в первой
   версии.
4. Показывать ли панель без метрик, только с логами (сейчас да: `panels` ≥ 1,
   но допускается панель-счётчик строк).

## 14. Что уже работает (2026-12-11)

Агент сам читает observability, отвечает в чате и сохраняет дашборд:

- `observability_sources` — что настроено и доступно;
- `observability_logs` — логи из Loki (`source="loki"`, LogQL) или из одного
  локального контейнера (`source="docker"`); принимает `since`/`until`
  (`15m`, `1h`, `24h`, `7d`, `now`, RFC3339), регулярное выражение `pattern`,
  минимальный `level` и фильтр `service`; возвращает счётчики по уровням и
  сервисам, топ повторяющихся сообщений и точные строки;
- `observability_metrics` — PromQL `query_range` в Prometheus: `since`/`until`,
  `step` от 15s до 1h, не больше 240 точек и 6 серий; возвращает last/min/max/
  mean и точные точки JSON для `render_chart`;
- `render_observability` — сохраняет снимок (до 8 панелей, до 500 строк логов)
  в `run_event`; страница Observability рисует его сама, тот же `id` заменяет
  версию;
- `read_observability` — читает сохранённые снимки как JSON.

Как включить:

1. Проект: добавьте в `.rig/permissions.json`

   ```json
   {
     "observability": {
       "enabled": true,
       "loki": { "url": "http://localhost:3100", "orgId": "" },
       "prometheus": { "url": "http://localhost:9090" }
     }
   }
   ```

   Файл валидируется так же, как остальные права: URL только `http(s)`, без
   логина, query и fragment.
2. Или задайте на хосте агента `RIG_LOKI_URL`, `RIG_PROMETHEUS_URL` и токены
   `RIG_LOKI_TOKEN`, `RIG_PROMETHEUS_TOKEN`, `RIG_LOKI_ORG_ID`.
3. Docker-логи: включите `infra.enabled` и `infra.docker`, соберите
   `rig-docker-logs` (`make tools`).

Пример запроса в чат: «посмотри ошибки checkout-api за последний час с
pattern timeout, потом CPU за 6 часов по шагам 1m».

Тесты: `apps/agent/tests/test_observability.py` (диапазоны, парсинг Loki/
Prometheus/Docker, фильтры, шаблоны сообщений, fail-closed) и
`tools/docker/more_test.go` (`--since`/`--until`).

