<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██                                       ░██            ░██
░██                                       ░██            ░██
░██ ░███████  ░████████        ░███████░████████░███████ ░██
░██░██    ░██░██    ░██░██████░██    ░██  ░██  ░██    ░██░██
░██░██    ░██░██    ░██       ░██    ░██  ░██  ░█████████░██
░██░██    ░██░██   ░███       ░██    ░██  ░██  ░██       ░██
░██ ░███████  ░█████░██        ░███████    ░████░███████ ░██
                    ░██
              ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 log
🟩 opentelemetry
🟩 otlp
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only.

# @leyyo/log-otel

A log writer of the Leyyo platform that sends every line as an OpenTelemetry log record over OTLP,
next to the other writers (stdout, pino, ...). With `@leyyo/app-otel` (traces and metrics) a
service exports traces, metrics and logs over OTLP.

```bash
npm install @leyyo/log-otel @leyyo/core
```

```ts
import { OtelWriterProvider } from '@leyyo/log-otel';

// to LOG_OTEL_ENDPOINT, http://localhost:4318/v1/logs by default
OtelWriterProvider.create().attach();
```

## What a line becomes

| Line                                                           | Log record                                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| level                                                          | `severityNumber` (`TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR`, `FATAL`) and text                          |
| message                                                        | `body`                                                                                                  |
| logger name                                                    | the instrumentation scope                                                                               |
| fields, call attributes                                        | attributes (dates as ISO text)                                                                          |
| error                                                          | `exception.type`, `exception.message`, `exception.stacktrace`; `leyyo.error.code`, `leyyo.error.params` |
| call the error was created in, when the line is of another one | `leyyo.error.origin.kind`, `.context_id`, `.correlation_id`, `.trace_id`                                |
| trace and span of the call                                     | the record's trace and span, so the Collector joins the line to its span                                |
| correlation id, context kind                                   | `leyyo.correlation_id`, `leyyo.context.kind`                                                            |
| duration, tags                                                 | `leyyo.duration_ms`, `leyyo.tags`                                                                       |

Leyyo builds and masks every line first; the writer only maps it. The resource is the service, as
`@leyyo/app-otel` gives its spans (`service.name`, `service.version`, `service.instance.id`,
`deployment.environment.name`, `host.name`). Lines of every format are taken. Records go out in
batches; `flush()` (called at the stop) exports what is held, within the time limit.

The writer is attached before the config loads: the lines of that time wait (at most 1000; more
are dropped, counted in `dropped` and reported on stderr) and go out once the config is there.

**Behaviour change (2026-12-24):** `dropped` also counts the lines a full queue did not take
(`LOG_OTEL_MAX_QUEUE_SIZE`; one long synchronous loop fills it, as nothing is exported meanwhile)
and those of an export that failed after the exporter's own retries. Both are reported on stderr
with the reason, the first at once, later ones at most once a minute; before, they were lost
without a word (log-t91, log-t92). `flush()` reports the losses not told yet at once, so those of
the last minute are told at the stop (log-t95). `dropped.bytes` is always 0: sizes are not measured.

## Settings

| Key                        | Default                         | Meaning                                                                             |
| -------------------------- | ------------------------------- | ----------------------------------------------------------------------------------- |
| `LOG_OTEL_ENDPOINT`        | `http://localhost:4318/v1/logs` | the full URL of the logs                                                            |
| `LOG_OTEL_HEADERS`         |                                 | `key=value,...` sent with every export, values percent-encoded; a secret            |
| `LOG_OTEL_TIMEOUT_MS`      | `10000`                         | milliseconds an export may take, and the longest wait of `flush()`                  |
| `LOG_OTEL_MAX_QUEUE_SIZE`  | `2048`                          | lines that may wait for an export; more are dropped and counted                     |
| `LOG_OTEL_BATCH_SIZE`      | `512`                           | the most lines of one export                                                        |
| `LOG_OTEL_DELAY_MS`        | `1000`                          | milliseconds a batch that is not full waits for more lines                          |
| `LOG_OTEL_INSECURE_REASON` |                                 | the exception from the transport policy for a plain `http://` endpoint off loopback |

They are Leyyo keys, not the `OTEL_*` keys of the specification that `@leyyo/app-otel` reads: a
service sends its lines over OTLP only when it attaches this writer, and may send them elsewhere
than its spans. `.otel({ endpoint, headers, timeoutMs, maxQueueSize, batchSize, delayMs })` in code wins over them. A plain
`http://` endpoint off loopback is refused at the first line (`leyyo.core.transport.refused`), as
for the spans.

## Tests

`OtelWriterProvider.create().otel({ exporter: new InMemoryLogRecordExporter(), isImmediate: true }).attach()`
exports each line at once into memory; `await writer.$testClose()` ends it.
