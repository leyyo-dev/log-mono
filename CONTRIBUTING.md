# Contributing

Leyyo monorepo of the log providers (the leyyo `prv` and `mon` rules). Every sub-project lives in
`workspaces/{role}` and is published as `@leyyo/log-{role}`; the root `workspaces` field lists
them in build order. The developer commands (commit, bump, publish, banner) come from the global
leyyo CLI (`@leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it); it is the peer
  dependency of every provider, and a dev dependency for its own tests.
- The library of a provider is installed by that provider only and re-exported from it.
- Inside this repository packages resolve to their source through the `@leyyo/log-mono` condition
  (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`. Every Leyyo
  monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[log-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- A writer is tested with a target of its own (a stream, a file), never the real stdout.
- Shared helpers come from `@leyyo/core/testing` (`testTool`: config sources, `errorOf`, `codeOf`,
  ...); never copy them into a test file.
- Test runs are quiet: console output, where log lines go without a writer, shows only for
  failing tests.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
