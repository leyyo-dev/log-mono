<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██                           ░██                              ░██
░██                           ░██                              ░██
░██ ░███████  ░████████       ░██ ░███████ ░██    ░██ ░███████ ░██ ░███████
░██░██    ░██░██    ░██░██████░██░██    ░██░██    ░██░██    ░██░██░██
░██░██    ░██░██    ░██       ░██░█████████ ░██  ░██ ░█████████░██ ░███████
░██░██    ░██░██   ░███       ░██░██         ░██░██  ░██       ░██       ░██
░██ ░███████  ░█████░██       ░██ ░███████    ░███    ░███████ ░██ ░███████
                    ░██
              ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 log
🟩 levels
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/log-levels

Levels per logger name for leyyo/core: rules from the environment, the code and over the air
(OTA), matched by name or FQN prefix. The levels the central application sets come through the
logger area of `@leyyo/app-hub`, which feeds the OTA layer. Without this package every logger has
the general level `LOG_LEVEL` of leyyo/core.

## Setup

```bash
npm install @leyyo/core @leyyo/log-levels
```

Once at startup:

```ts
import { logLevels } from '@leyyo/log-levels';

logLevels.install(); // fills logger.useRules of leyyo/core
```

## Rules

A rule is `*`, a name, or a prefix ending with `.*`; the longest match wins, and a later layer
wins on the same key: default < environment < code < OTA. The general level is `LOG_LEVEL` of
the core; a `*` rule of any layer (`LOG_LEVELS_RULES=*=debug` too) replaces it. Invalid keys of
`LOG_LEVELS_RULES` are skipped with a warning, once per key (log-t24).

| Where       | How                                                                                            |
| ----------- | ---------------------------------------------------------------------------------------------- |
| Environment | `LOG_LEVELS_RULES=velo.orders.*=debug;velo.orders.OrderService=trace`                          |
| Code        | `logLevels.setLevels({ 'velo.*': 'debug' })`, `logLevels.resetLevels('code')`                  |
| OTA         | `logLevels.ota.setLevels(patch, { actor, reason })`; the hub's logger area of `@leyyo/app-hub` |

`logLevels.match(name)` tells the level and the rule it comes from; `logLevels.levels()` lists
the rules in effect. `logLevels.ota.setPiiKeys(patch, change)` adds masked keys over the air.
The OTA layer holds at most 1000 rules and 1000 PII keys, each key at most 256 characters; entries
past the limit are rejected (returned and logged), and removing entries makes room again.

The OTA layer never reaches the audit loggers, `leyyo.audit` and below (`AUDIT_LOGGER`): only the
environment and the code set their levels (log-t25). An OTA change of the levels is written before it
applies, at `warn` through `leyyo.audit.LogLevels` (tagged `audit`), so a `*: silent` sent over the
air can hide neither itself nor the changes after it (decided 2026-11-15, section 6.12 of
`docs/hooks.md` in leyyo/common-mono).

| Variable           | Default |                          |
| ------------------ | ------- | ------------------------ |
| `LOG_LEVELS_RULES` | empty   | levels by name or prefix |
