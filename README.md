<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██
░██
░██ ░███████  ░████████       ░█████████████  ░███████ ░████████  ░███████
░██░██    ░██░██    ░██░██████░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██░██    ░██░██    ░██       ░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██░██    ░██░██   ░███       ░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██ ░███████  ░█████░██       ░██   ░██   ░██ ░███████ ░██    ░██ ░███████
                    ░██
              ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Schemas, writers, and providers for application logs._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/log-mono

Log providers of the Leyyo platform for Node.js: the writers and the schemas of the logger of
`@leyyo/core`, which lives in leyyo/common-mono and is installed from the registry. Without a
provider the logger writes to the console in its own `leyyo` shape. Each workspace versions on its
own.

| Workspace                                                                     | Package                                                                  | What it is                                                  |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| [stdout](https://github.com/leyyo-dev/log-mono/tree/main/workspaces/stdout)   | [`@leyyo/log-stdout`](https://www.npmjs.com/package/@leyyo/log-stdout)   | buffered writing to stdout, for containers                  |
| [console](https://github.com/leyyo-dev/log-mono/tree/main/workspaces/console) | [`@leyyo/log-console`](https://www.npmjs.com/package/@leyyo/log-console) | the console by level, for runtimes without `process.stdout` |
| [pino](https://github.com/leyyo-dev/log-mono/tree/main/workspaces/pino)       | [`@leyyo/log-pino`](https://www.npmjs.com/package/@leyyo/log-pino)       | writing through pino and its transports                     |
| [otel](https://github.com/leyyo-dev/log-mono/tree/main/workspaces/otel)       | [`@leyyo/log-otel`](https://www.npmjs.com/package/@leyyo/log-otel)       | OpenTelemetry log records over OTLP                         |
| [ecs](https://github.com/leyyo-dev/log-mono/tree/main/workspaces/ecs)         | [`@leyyo/log-ecs`](https://www.npmjs.com/package/@leyyo/log-ecs)         | the Elastic Common Schema for JSON lines                    |
| [levels](https://github.com/leyyo-dev/log-mono/tree/main/workspaces/levels)   | [`@leyyo/log-levels`](https://www.npmjs.com/package/@leyyo/log-levels)   | levels per logger name, OTA and the hub                     |
| [stack](https://github.com/leyyo-dev/log-mono/tree/main/workspaces/stack)     | [`@leyyo/log-stack`](https://www.npmjs.com/package/@leyyo/log-stack)     | shorter stacks in log lines                                 |

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                      |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests of every workspace                                      |
| `npm run test:dist`        | runs the tests against the built `dist/` output                        |
| `npm run fix`              | formats and fixes lint problems                                        |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks |
