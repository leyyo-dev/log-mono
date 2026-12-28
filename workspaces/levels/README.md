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
A rule set over the air may have an end (log-101): `{ level, expiresAt }` in place of the level,
`expiresAt` in milliseconds since the epoch. The pod ends it by itself at that moment, also while the
hub is away, and the layers below apply again:

```ts
logLevels.ota.setLevels(
  { 'velo.orders.*': { level: 'debug', expiresAt: Date.now() + 3_600_000 } },
  { actor: 'ops', reason: 'ticket 9' },
);
```

- The end is a moment, not a duration, so a pod that starts late or takes the state again never moves
  it (log-t107). A rule whose end has passed is not set, and it removes the rule of its key.
- A key holds one OTA rule: an ending rule replaces one without an end, which does not come back.
- Rules without an end stay until the next change. `levels()` shows the end of a rule; the end itself
  is written at `info` through `leyyo.audit.LogLevels` (`log levels ended`).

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

## Levels per call

A call whose context matches gets a more verbose level in every logger, or in the loggers the rule
names: "debug for the calls of tenant 42" (log-69).

```ts
logLevels.setCallLevels([{ when: { tenant: '42' }, level: 'debug', ttlMs: 3_600_000 }]);
logLevels.ota.setCallLevels(
  [{ when: { 'user.id': ['7', '8'], tenant: '42' }, level: 'trace', ttlMs: 600_000 }],
  { actor: 'ops', reason: 'ticket 9' },
);
```

- `when` names fields of the `defineAslRules` sets: a field by its name, a field of a DTO in it by
  a dotted path (`user.id`); every condition must hold, a list of values means one of them.
- `logger` keeps a rule to some loggers (log-100), e.g. `logger: 'velo.orders.*'` next to `when`. It is
  written as a key of the name rules: a name, or a prefix over whole parts, so `velo.orders.*` reaches
  `velo.orders` and what is below it, never `velo.ordersync` (log-t104). Without it, or with `*`, the
  rule holds for all loggers. Of several matching rules the most verbose counts, not the longest pattern.
- In the environment: `LOG_LEVELS_CALL=tenant:42|44=debug;user.id:7,tenant:42=trace@0.5`, the
  logger last (`tenant:42=debug/velo.orders.*`, `=debug@0.1/velo.orders.*`). These rules have no end; those of the code and OTA need `ttlMs`, at most one day (`MAX_CALL_RULE_TTL_MS`),
  and are dropped when it ends.
- A call is matched once, the first time one of its lines asks, and keeps the result in its
  context; a call matched before a field it needs was set is matched again once the field is set.
  Several matching rules: the most verbose. A rule only ever makes a logger more verbose (never
  `silent`), and the audit loggers (`leyyo.audit` and below) are left out.
- Without call rules a line takes no extra step: only a level that is off asks the call, and only
  while call rules exist.
- A `pii` field's values are kept as their hash (`sha256:...`), so the rules and the audit line of
  a change hold no personal data. OTA writes the change through `leyyo.audit.LogLevels` before it
  applies, and its call rules count in its limit of 1000 rules with the name rules.
- `sample` (0 to 1) holds a rule for part of the matching calls: `{ when: { tenant: '42' }, level:
'debug', ttlMs: 600_000, sample: 0.1 }` is one call of tenant 42 in ten (`=debug@0.1` in
  `LOG_LEVELS_CALL`). The call is rolled once (`0000` to `9999`), at the first line a sampled rule
  matches, where it enters; the roll goes on in `baggage` (`leyyo.log.Call.levelRoll`, four
  characters, `maxLength: 4`), so the services after it take the same decision and a call has one
  level all the way. A service that gets no roll, or one that is no roll, rolls itself. A call
  that logs nothing before it leaves is rolled when it leaves, whenever a sampled rule is loaded
  (`propagation.onOutbound` of `@leyyo/core`, log-t79), so it never goes on without one.
- A `secret` field of `defineAslRules` is never a condition: such a rule is left out.
- A rule on a `propagate` field holds in every service the call passes; on another field only in
  the service that sets it, where the call enters. `leyyo doctor` warns about such a rule in
  `LOG_LEVELS_CALL` of `.env` or in `setCallLevels` of the code.
- The logger area of `@leyyo/app-hub` feeds `logLevels.ota.setCallLevels` from the `callLevels` of
  the hub, as it feeds the name rules.
- `logLevels.callLevels()` lists the rules in effect; `resetLevels(layer)` drops the call rules of
  that layer too.
