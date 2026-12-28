# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of leyyo/common-mono's `docs/todo.md`) can tell the story
behind each API. One section per feature: the situation, what NestJS does, what Leyyo offers and
what it brings.

The logger itself (named loggers, PII masking, limits, text and JSON) is in `@leyyo/core`; this
repository holds its providers: writers, schemas, levels and stacks.

## Levels per logger name, changed while running

**Situation.** Orders fail in production. The team wants `debug` lines of `OrderService` only, on
every pod, for an hour, without a deploy and without drowning in the debug lines of every library.

**In NestJS.** The built-in logger has one set of levels for the whole application, set at start;
nestjs-pino has one level per logger instance. Changing levels while running, by name and on every
pod, is the team's own endpoint and broadcast.

**What Leyyo offers.** `@leyyo/log-levels` gives levels by name or FQN prefix, the longest match
winning, in layers: default < environment < code < over the air. The central application sets the
over-the-air layer through the logger area of `@leyyo/app-hub`, signed and opt-in.

```ts
logLevels.install(); // once at startup

logLevels.setLevels({ 'velo.orders.*': 'debug' }); // in code
```

```text
LOG_LEVELS_RULES=velo.orders.*=debug;velo.orders.OrderService=trace
```

**What it brings.**

- Debug lines of one service class, not of the whole process.
- A level set from the hub reaches every pod and stays after a restart (the pod asks for it at
  start).
- `debug` for an hour ends by itself: a level over the air may be `{ level, expiresAt }`, and every pod
  drops it at that moment, also while the hub is away (log-101).
- `debug` for the calls of one tenant can be kept to some loggers: `logger: 'velo.orders.*'` in a rule
  of `setCallLevels` (log-100).
- `logLevels.match(name)` tells the level and the rule it comes from.
- A level that is off is one empty function, so changing levels costs nothing per line.

**Why it is shaped this way (2026-11-15).** The over-the-air layer never reaches the audit loggers
(`leyyo.audit` and below), and a change of levels is written at `warn` through
`leyyo.audit.LogLevels` before it applies: a `*: silent` sent over the air can hide neither itself
nor the changes after it. The layer holds at most 1000 rules and 1000 PII keys.

**log-u1**

## Shorter stacks in log lines (moved out of the core 2026-11-11)

**Situation.** A stack trace of ten frames takes a screen: absolute paths into `node_modules`,
`dist` folders and Node internals push the line that matters out of view, and log storage pays for
every byte.

**In NestJS.** Stacks are written as they are; shortening them is a custom formatter.

**What Leyyo offers.** `@leyyo/log-stack` writes the project's paths as `~/`, `node_modules/` as
`$/`, npm scopes as `#letter` (`@leyyo` is `#_`), drops `dist` and `src` and the Node internal
frames, and logs a legend once at start.

```ts
logStack.install(); // fills logger.useStackShaper of @leyyo/core
logStack.addShortcut('m', 'mercedes'); // @mercedes/ → #m/
```

**What it brings.**

- The application's own frames stand out; stacks fit a screen.
- The legend at start makes every short path readable again.
- Without the package stacks are written as they are, so the core stays small.

**log-u2**

## Elastic Common Schema with its index template

**Situation.** Logs go to Elasticsearch and Kibana. Fields must have the names Kibana knows, an
index template must type them, and a log line must join its trace.

**In NestJS.** nestjs-pino with `@elastic/ecs-pino-format` writes ECS lines; the index template and
the names of the OpenTelemetry attributes are the team's own.

**What Leyyo offers.** `@leyyo/log-ecs` writes ECS lines (`@timestamp`, `log.level`, `service.*`,
`error.*`, `event.duration`, `trace.id`, `span.id`) and `buildTemplate()` gives the Elasticsearch
component template of the fields. The call fields that name an OpenTelemetry attribute are written
under that name, the one the span carries.

```ts
const ecs = EcsSchemaProvider.create()
  .schema({
    context: (read, to) => {
      to.label('tenant', read(tenant.tokens.id));
    },
  })
  .attach();
logger.setFormat('json');

ecs.buildTemplate(); // attach as e.g. logs@custom
```

**What it brings.**

- A template that matches what is written, so no field is mapped dynamically by surprise.
- Kibana joins the logs of a call with its trace.
- The error's group goes to `event.category` (security → authentication, connection → network).

**log-u3**

## Writers that neither crash nor fill the memory

**Situation.** A log agent blocks, a pipe's reader is slow (`node app | head`), a disk is full. The
logger must not take the process down, must not pile lines up in memory, and must not hold the
shutdown for ever.

**In NestJS.** pino through nestjs-pino is fast and asynchronous; what happens when its transport
falls behind (thread-stream keeps what does not fit its shared buffer without a limit) or never
answers a flush is left to the team.

**What Leyyo offers.** `@leyyo/log-stdout` buffers lines and writes them together on the next turn
of the event loop; a stream that does not take more fills a bounded backlog
(`LOG_STDOUT_MAX_BACKLOG_BYTES`, 16 MiB), and lines beyond it are dropped and counted. A failing
stream (EPIPE) stops the writer instead of crashing the process. `@leyyo/log-pino` uses pino's
destinations and transports with the same bounds (`LOG_PINO_MAX_BUFFER_BYTES`) and a flush limit
(`LOG_PINO_FLUSH_TIMEOUT_MS`, 10 s).

```ts
StdoutWriterProvider.create().attach();
// or several targets through pino transports
PinoWriterProvider.create()
  .pino({ transport: { targets: [{ target: 'pino/file', options: { destination: 1 } }] } })
  .attach();
```

**What it brings.**

- A slow log path costs dropped lines, counted and reported on stderr at most once a minute, never
  an out-of-memory pod.
- A transport whose worker hangs cannot hold the stop of the application or the end of a task.
- Writers created again (tests, hot reload) add no listeners to `process.stdout`.

**log-u4**

## pino's speed without pino's logger

**Situation.** A team wants pino's fast destinations and its transports, but the lines must be
built and masked by the platform: PII masking, limits and the chosen schema.

**In NestJS.** nestjs-pino uses pino's logger; masking is pino's `redact` paths.

**What Leyyo offers.** `@leyyo/log-pino` uses pino's writing machinery only: Leyyo builds and masks
every line in the active schema (the core's, or ECS), and pino writes it as it is. pino is
installed by this package and re-exported (`import { pino } from '@leyyo/log-pino'`).

**What it brings.**

- Masking by field and type (`@Pii`, `@Secret`, known personal data) also on pino's fast path.
- One schema for every writer: switching stdout for pino changes nothing in the lines.

**Why it is shaped this way.** pino's logger was tried first: with its own level field turned off
it writes broken JSON (`{,"x":1}`). Writing finished lines keeps one model of a line, whatever the
writer.

**log-u5**
