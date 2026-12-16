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

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/log-mono

Log providers of the Leyyo platform for Node.js: the writers and the schemas of the logger of
`@leyyo/core`, which lives in leyyo/common-mono and is installed from the registry. Without a
provider the logger writes to the console in its own `leyyo` shape. Each workspace versions on its
own.

| Workspace | Folder               | Package              | What it is                                                  |
| --------- | -------------------- | -------------------- | ----------------------------------------------------------- |
| stdout    | `workspaces/stdout`  | `@leyyo/log-stdout`  | buffered writing to stdout, for containers                  |
| console   | `workspaces/console` | `@leyyo/log-console` | the console by level, for runtimes without `process.stdout` |
| pino      | `workspaces/pino`    | `@leyyo/log-pino`    | writing through pino and its transports                     |
| otel      | `workspaces/otel`    | `@leyyo/log-otel`    | OpenTelemetry log records over OTLP                         |
| ecs       | `workspaces/ecs`     | `@leyyo/log-ecs`     | the Elastic Common Schema for JSON lines                    |
| levels    | `workspaces/levels`  | `@leyyo/log-levels`  | levels per logger name, OTA and the hub                     |
| stack     | `workspaces/stack`   | `@leyyo/log-stack`   | shorter stacks in log lines                                 |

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
