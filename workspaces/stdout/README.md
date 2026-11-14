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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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
stream drains, fails or closes, at most 5 seconds); lines still buffered are written when the
process exits. A stream that fails (EPIPE of `node app | head`, a full disk) does not crash the
process: the writer stops writing and reports errors other than EPIPE once on stderr.
