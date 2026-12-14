<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██                                     ░██
░██
░██ ░███████  ░████████       ░████████ ░██░████████  ░███████
░██░██    ░██░██    ░██░██████░██    ░██░██░██    ░██░██    ░██
░██░██    ░██░██    ░██       ░██    ░██░██░██    ░██░██    ░██
░██░██    ░██░██   ░███       ░███   ░██░██░██    ░██░██    ░██
░██ ░███████  ░█████░██       ░██░█████ ░██░██    ░██ ░███████
                    ░██       ░██
              ░███████        ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 log
🟩 pino
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (pino).

# @leyyo/log-pino

A log writer of the Leyyo platform on pino's writing machinery: its fast asynchronous destination and its transports (several targets at once, in worker threads). Leyyo builds and masks every line in the active schema; pino writes it as it is. JSON only.

```bash
npm install @leyyo/log-pino @leyyo/core
```

```ts
import { PinoWriterProvider } from '@leyyo/log-pino';

// stdout, asynchronously
PinoWriterProvider.create().attach();

// or several targets through pino transports
PinoWriterProvider.create()
  .pino({
    transport: {
      targets: [
        { target: 'pino/file', options: { destination: 1 } },
        { target: 'pino/file', options: { destination: './logs/app.log', mkdir: true } },
      ],
    },
  })
  .attach();
```

pino is installed by this package only; import it from here when the application needs it: `import { pino } from '@leyyo/log-pino'`.

## A destination that does not keep up

What waits in memory is bounded: `.pino({ maxBufferBytes })` or `LOG_PINO_MAX_BUFFER_BYTES` (16 MiB
by default; the option wins; the config's value applies once the config is loaded).

- `pino.destination` (stdout, a file): SonicBoom's `maxLength`; it drops a write that would pass it.
- A transport (`pino.transport`, thread-stream) or a stream of your own: thread-stream keeps what
  does not fit its shared buffer (4 MiB) in memory without a limit, so the writer counts the bytes
  written after the stream signalled backpressure (`write` returned false) until `'drain'` and
  drops beyond the limit.

Dropped lines are counted (`writer.dropped`: `{ lines, bytes }`) and reported on stderr: the first
at once, later ones at most once a minute with the count since the last report (log-t65).

A flush waits for the stream at most `.pino({ flushTimeoutMs })` or `LOG_PINO_FLUSH_TIMEOUT_MS`
(10 seconds by default, `0` without a limit): a transport whose worker never answers would keep
the stop of the application or the end of a task waiting for ever (log-t39). Lines it still held then may
be lost; the timeout is reported on stderr.
