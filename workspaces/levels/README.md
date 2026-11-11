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

# @leyyo/log-levels

Levels per logger name for leyyo/core: rules from the environment, the code and over the air
(OTA), matched by name or FQN prefix, and the levels the central application sets through the
hub. Without this package every logger has the general level `LOG_LEVEL` of leyyo/core.

## Setup

```bash
npm install @leyyo/core @leyyo/log-levels
```

Once at startup:

```ts
import { logLevels } from '@leyyo/log-levels';

logLevels.install(); // fills logger.useRules of leyyo/core and joins the hub's logger area
```

## Rules

A rule is `*`, a name, or a prefix ending with `.*`; the longest match wins, and a later layer
wins on the same key: default < environment < code < OTA.

| Where       | How                                                                                    |
| ----------- | -------------------------------------------------------------------------------------- |
| Environment | `LOG_LEVELS_RULES=com.acme.orders.*=debug;com.acme.orders.OrderService=trace`          |
| Code        | `logLevels.setLevels({ 'com.acme.*': 'debug' })`, `logLevels.resetLevels('code')`      |
| OTA         | `logLevels.ota.setLevels(patch, { actor, reason })`; the hub's `logger.levels-changed` |

`logLevels.match(name)` tells the level and the rule it comes from; `logLevels.levels()` lists
the rules in effect. `logLevels.ota.setPiiKeys(patch, change)` adds masked keys over the air.

| Variable                           | Default |                                                               |
| ---------------------------------- | ------- | ------------------------------------------------------------- |
| `LOG_LEVELS_RULES`                 | empty   | levels by name or prefix                                      |
| `LOG_LEVELS_SHOULD_FETCH_ON_START` | `true`  | with a hub, take the levels set centrally when the pod starts |
