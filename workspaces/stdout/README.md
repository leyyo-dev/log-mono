<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██
░██
░██ ░███████  ░████████
░██░██    ░██░██    ░██
░██░██    ░██░██    ░██
░██░██    ░██░██   ░███
░██ ░███████  ░█████░██
                    ░██
              ░███████

            ░██         ░██                       ░██
            ░██         ░██                       ░██
 ░███████░████████░████████ ░███████ ░██    ░██░████████
░██         ░██  ░██    ░██░██    ░██░██    ░██   ░██
 ░███████   ░██  ░██    ░██░██    ░██░██    ░██   ░██
       ░██  ░██  ░██   ░███░██    ░██░██   ░███   ░██
 ░███████    ░████░█████░██ ░███████  ░█████░██    ░████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 log
🟩 stdout
🟩 provider
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/log-stdout

The stdout log writer of the Leyyo platform: one line per record, JSON or text, to stdout (or
another stream), what a container platform collects. Lines wait in a buffer and are written
together on the next turn of the event loop (or when the buffer passes 64 KB). Without an attached
writer, the logger of `@leyyo/core` writes to the console instead.

```bash
npm install @leyyo/log-stdout @leyyo/core
```

```ts
import { StdoutWriterProvider } from '@leyyo/log-stdout';

StdoutWriterProvider.create().attach();
```

`.stdout({ stream, isBuffered })` sets another stream or turns the buffer off; `.writer({ textFormatter })`
builds the text lines. `logger.flush()` waits until the buffered lines are written (until the
stream drains, fails or closes, at most `.stdout({ flushTimeoutMs })` or
`LOG_STDOUT_FLUSH_TIMEOUT_MS`, 5 seconds by default, the option wins; `0` waits as long as the
stream takes); lines still buffered are written when the process exits. A stream that fails (EPIPE of `node app | head`, a full disk) does not crash the
process: the writer stops writing and reports errors other than EPIPE once on stderr.

## A stream that does not keep up

When the stream does not take more (its `write` returns false: a blocked log agent, a pipe whose
reader is slow, a socket), the writer keeps the lines in a backlog and writes them on `'drain'`.
The backlog has a limit, `.stdout({ maxBacklogBytes })` or `LOG_STDOUT_MAX_BACKLOG_BYTES` (16 MiB
by default; the option wins); lines beyond it are dropped, never piled up in memory (log-t57, log-t61). Drops are
counted (`writer.dropped`: `{ lines, bytes }`) and reported on stderr: the first at once, later
ones at most once a minute with the count since the last report (log-t57, log-t60).

All writers of one stream share one `'error'` listener on it, so writers created again (tests, hot
reload) add no listeners to `process.stdout` and are not kept alive by it.
