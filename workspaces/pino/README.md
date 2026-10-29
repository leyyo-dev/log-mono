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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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
