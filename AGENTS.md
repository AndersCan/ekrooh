<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Imports

Import `defineConfig` from `vite-plus` in `vite.config.ts`. Import test APIs (`describe`, `it`/`test`, `expect`, `vi`, hooks) from `vite-plus/test`, not from `vitest` or `@jest/globals`. A single `vite-plus` install provides them; `vp test` resolves its bundled Vitest 5 even if `vitest` is not in `package.json`, so run `tsc` and `vp lint` to catch leftover `vitest` imports that npm hoisting masks.

- Keep test configuration in the `test` block of `vite.config.ts` and remove `vitest.config.*` — Vitest loads `vitest.config.*` before `vite.config.ts` and ignores `test` settings in `vite.config.ts` while it exists.
- Custom matchers (`expect.extend`): declare methods directly on `interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown>` inside `declare module 'vite-plus/test'` with `import 'vite-plus/test'`. Keeping `declare module 'vitest'` requires a direct `vitest` dependency pinned to Vite+'s exact bundled version. Return `R` for synchronous matchers and `Promise<void>` for asynchronous matchers. Avoid legacy `Assertion<T>` declarations that return the received type, `unknown` or `any`. Keep generic defaults identical or `tsc` reports `TS2428`.
- Register jest-dom matchers with `import '@testing-library/jest-dom/vitest'` in a file listed in `test.setupFiles` or in each test file that uses them. The root entry targets Jest. For type checking, include the TypeScript setup file in `tsconfig.json` or add `@testing-library/jest-dom/vitest` to `compilerOptions.types`. The `types` entry loads declarations only. With jest-dom `<8` or `TS2428`/`TS2320` in `node_modules` `.d.ts` files, set `skipLibCheck: true` and verify matcher types in `.ts` files with `@ts-expect-error` probes. For global test types without a direct `vitest` dependency, use `"vite-plus/test/globals"` in `tsconfig.json` `types` instead of `"vitest/globals"`.
- Migrating from Jest? Follow `node_modules/vite-plus/docs/guide/migrate-jest.md`: `vp migrate` does not convert Jest tests or config. Move `jest.config.*` into `test` in `vite.config.ts` (merge `setupFiles` + `setupFilesAfterEnv` into `test.setupFiles`), convert `jest.*` to `vi` from `vite-plus/test`, rewrite `moduleNameMapper` aliases/extension regexes (anchor with `^.*` and absolute paths), remove `'jest'` from `tsconfig` `types`, and uninstall `jest`, `ts-jest`/`babel-jest`, `@types/jest`, and `jest-environment-*`.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

# Project Operating Manual

This repo is **`@ekrooh/bare`** — the boring bootstrap for cross-platform apps on
the Bare runtime. **Read `vision.md` first.** It defines what this project is
and is not, and it wins over any code-level decision.

## Canonical commands

Run from the repo root. **GitHub CI is the authority on whether a change works**
(see `docs/adr/0004-owner-initiated-agent-run-repo.md`). A local run is a quick
hint, never proof: do not report a change as verified from a local run, and do not
add test steps that only work on one machine. Push and read the CI result. The CI
gate is `npm run build:pkg` (compiles the package to `dist/`, which `vp check`,
`vp test`, `docs:check` and the web build resolve through the `exports` map)
followed by `npm run docs:check`, `vp check` + `vp test`, plus the e2e,
emulator and simulator jobs. A release tag is gated again by the `build` job of
`release.yml` (tag equals the version and is on `main`, then the same JS gates
and the Gradle build) before either publish job runs.

| Command                                         | Meaning                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `vp install`                                    | Install workspace dependencies                                                                          |
| `npm run build:pkg`                             | Compile the npm package to `dist/` (`vp pack`); prerequisite for `vp check`, `vp test`, and `build:web` |
| `vp check`                                      | Format (`oxfmt`) + lint (`oxlint`) + type-check (`tsc`)                                                 |
| `npm run typecheck`                             | `tsc --noEmit` only                                                                                     |
| `vp test`                                       | Unit tests (vitest, `**/*.test.ts`)                                                                     |
| `npm run test:e2e:web`                          | Playwright e2e (needs `npm run playwright:install` first)                                               |
| `npm run test`                                  | Unit + e2e                                                                                              |
| `npm run build:core`                            | Bundle `core/main.core.ts` for the Bare worklet (esbuild)                                               |
| `npm run build:web`                             | Build the reference web app into `examples/android-app/src/main/assets`                                 |
| `npm run dev`                                   | Vite dev server + Bare backend (watch + restart)                                                        |
| `./gradlew :examples:android-app:assembleDebug` | Build the Android APK                                                                                   |
| `npm run prebuilds`                             | Fetch Bare Kit prebuilds (Android + iOS) for the pinned release (SHA-256 checked, no token)             |
| `npm run docs:check`                            | Docs links, imports, ts snippet type-check against `dist/`, retired-API denylist (after `build:pkg`)    |
| `npm run api:snapshot`                          | Regenerate `api/public-api.d.mts.snap` after a reviewed type-surface change (after `build:pkg`)         |
| `./gradlew :bare-host:apiDump`                  | Regenerate `android/api/bare-host.api` after a reviewed Kotlin API change (`apiCheck` runs in `check`)  |
| `vp test security.apple.test.ts -u`             | Regenerate `ios/public-api.swift.snap` after a reviewed Swift API change                                |
| `npm run build:ios`                             | Build iOS reference app inputs (`bare-link`, `bare-pack`, web assets)                                   |
| `npm run test:ios`                              | Run the Swift host XCTest + UI tests on the iOS simulator                                               |

Notes:

- The web app lives at `examples/web`; Vite+ commands for it use
  `vp -C examples/web dev|build`. The root `vite.config.js` holds workspace
  tooling (lint/fmt/test); `examples/web/vite.config.ts` holds app build config.
- The Gradle build invokes npm scripts (`build:web`, `build:core`) via
  `examples/android-app/build.gradle`; it needs the Android SDK
  (`local.properties` with `sdk.dir=...`) and Bare Kit prebuilds (see below).

## Repo map (ownership)

| Path                                                                               | Owner        | Contents                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/messages`                                                                    | framework    | Wire protocol: codec, plugin kernel, RPC messenger, host IPC, types                                                                                                                      |
| `core/server`, `core/lib`, `core/main.core.ts`                                     | framework    | Unified loopback HTTP+WS server (web app + media + protocol socket, cookie auth) + Bare worklet entry                                                                                    |
| `plugins`                                                                          | framework    | Canonical plugins (`core.health`, `core.discovery`, `core.permissions`, `vendor.media`) + typed event builders                                                                           |
| `web/transports`, `web/websocket-client.ts`, `web/connection-machine.ts`           | framework    | `MessageTransport` + WebSocket (same-origin, cookie login, reconnect — the connection lifecycle is a mantaq actor) / mock transports                                                     |
| `android`                                                                          | framework    | Android host library (`:bare-host`): IPC coordinator, host plugin registry, WebView client; `android/bare-kit-runtime` (`:bare-kit-runtime`) repackages the Bare Kit prebuild (ADR 0007) |
| `ios`                                                                              | framework    | iOS host Swift package (`BareHost`): IPC coordinator, host plugin registry                                                                                                               |
| `examples/web`                                                                     | example      | Reference web UI (lit-html + nanostores + Tailwind)                                                                                                                                      |
| `examples/android-app`                                                             | example      | Reference Android app consuming `:bare-host` + web assets                                                                                                                                |
| `examples/ios-app`                                                                 | example      | Reference iOS app consuming `BareHost` + web assets (xcodegen project)                                                                                                                   |
| `e2e`                                                                              | tooling      | Playwright specs against the mock transport                                                                                                                                              |
| `scripts`                                                                          | tooling      | Dev-bare runner, playwright browser wrapper, prebuild fetcher                                                                                                                            |
| `prebuilds`                                                                        | build output | Bare Kit prebuilds (gitignored, fetched from a GitHub release)                                                                                                                           |
| `vision.md`, `CONTEXT.md`, `rendering.md`, `RELEASING.md`, `CHANGELOG.md`, `docs/` | docs         | Decision documents; ADRs live in `docs/adr/`                                                                                                                                             |

The framework's public API surface is the `exports` map in `package.json`
(`@ekrooh/bare/core`, `/runtime`, `/plugins`, `/plugins/*/events`,
`/transports`) — every entry points at the **compiled `dist/` output**
(`build:pkg`), never TypeScript source. Per the stability contract in
`vision.md`, breaking the wire protocol, plugin contracts, JS exports, or
Kotlin host API is a **major-version event**. Everything else (layout,
tooling, internals) can change freely.

## Do / don't

- **Do** read `vision.md` before deciding what belongs here.
- **Do** keep `vp check` and `vp test` green before finishing a change.
- **Do** co-locate unit tests as `*.test.ts` next to the source they cover.
- **Do** fetch Bare Kit prebuilds with `npm run prebuilds` before Android or
  iOS work (never commit them). It needs only Node and `unzip` (no `gh`, no
  token), checks the SHA-256 pinned in `scripts/prebuilds.lock.json`, and
  replaces `prebuilds/android` and `prebuilds/ios` wholesale.
- **Do** regenerate `gradle/verification-metadata.xml` after any Gradle
  dependency or plugin bump (the command is in the root `build.gradle`) and
  review the diff.
- **Do** treat a diff in any API snapshot (`api/public-api.d.mts.snap`,
  `android/api/bare-host.api`, `ios/public-api.swift.snap`) as a
  stability-boundary change: review it, then regenerate.
- **Don't** commit build output: `core/main.core.gen.js`, `dist/`, web assets
  under `examples/android-app/src/main/assets/`, `prebuilds/`,
  `examples/ios-app/addons/`, `examples/ios-app/Resources/`, `.playwright-browsers/`.
- **Don't** touch the `<!--VITE PLUS START/END-->` block — Vite+ manages it.
- **Don't** reference `npm run <script>` in docs when a `vp` built-in exists;
  `vp run <name>` runs a package script explicitly.

## Releasing

Releases are **tag-driven and single-version** (`vX.Y.Z`): CI builds and
publishes every artifact for the tag together. Follow `RELEASING.md`, never
ad-hoc publish.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `AndersCan/ekrooh`, managed via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles mapped to default label strings (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Security reviews

`docs/security.md` is the threat model and review checklist; run reviews with the
`security-review` skill. A change that moves a trust boundary (new route, mount,
plugin argument used as a path, host plugin, workflow permission) updates
`docs/security.md` in the same PR. Greppable invariants are enforced by
`security.test.ts`.
