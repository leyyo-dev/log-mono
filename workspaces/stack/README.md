<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██                                       ░██                     ░██
░██                                       ░██                     ░██
░██ ░███████  ░████████        ░███████░████████░██████  ░███████ ░██    ░██
░██░██    ░██░██    ░██░██████░██         ░██        ░██░██    ░██░██   ░██
░██░██    ░██░██    ░██        ░███████   ░██   ░███████░██       ░███████
░██░██    ░██░██   ░███              ░██  ░██  ░██   ░██░██    ░██░██   ░██
░██ ░███████  ░█████░██        ░███████    ░████░█████░██░███████ ░██    ░██
                    ░██
              ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 log
🟩 stack
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/log-stack

Shorter stacks in log lines: the project's paths as `~/`, `node_modules/` as `$/`, npm scopes as
`#letter` (`@leyyo` is `#_`), `dist` and `src` dropped, and no Node internal frames. Moved out of
leyyo/core (2026-11-11): without this package stacks are written as they are.

```bash
npm install @leyyo/core @leyyo/log-stack
```

```ts
import { logStack } from '@leyyo/log-stack';

logStack.install(); // fills logger.useStackShaper of leyyo/core; logs the legend at start
logStack.addShortcut('m', 'mercedes'); // @mercedes/ → #m/
```

| Variable               | Default    |                                                                      |
| ---------------------- | ---------- | -------------------------------------------------------------------- |
| `LOG_STACK_SHORTCUTS`  | empty      | `m=mercedes;v=velo`: letters for npm scopes                          |
| `LOG_STACK_PREFIXES`   | empty      | more project paths written as `~/` (the working directory always is) |
| `LOG_STACK_COMPACT`    | `true`     | `node_modules/` as `$/`                                              |
| `LOG_STACK_STRIP_DIRS` | `dist;src` | folders dropped at the start of paths; never `bin` (skipped, warned) |
