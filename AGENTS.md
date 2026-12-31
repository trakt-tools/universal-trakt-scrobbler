# AGENTS.md

Instructions for AI coding agents working in this repository. Read this **before** running any command. It covers the things agents most often get wrong; `README.md` has the full developer setup and user documentation.

## Golden rules

1. **Use pnpm, never npm or yarn.** Do not run `npm install`, `npm run ...`, `npx ...`, or create a `package-lock.json` / `yarn.lock`. See [Package manager](#package-manager).
2. Before finishing any code change, run `pnpm run check` (TypeScript + Biome) and fix what it reports. There is no automated test suite, so this is the main gate.
3. Do not hand-edit generated or build output: `build/`, `dist/`, `src/services/services.ts`, `src/services/apis.ts`, and the services table in `README.md` (between `<!-- services-start -->` and `<!-- services-end -->`).
4. Maintainers release by pushing to `master`. Do not bump the version in `package.json` and do not add `[bump-version]` to commits unless explicitly asked. Add `[skip-beta]` to the commit/PR message when a change should not publish a beta build.
5. Never commit secrets. `.env` is gitignored; use `.env.example` as the template.

## Package manager

- The repo pins `"packageManager": "pnpm@9.5.0"` in `package.json` and ships `pnpm-lock.yaml`. `.gitignore` ignores `package-lock.json`.
- Install: `pnpm install`
- Run a script: `pnpm run <script>` (e.g. `pnpm run check`)
- Run an installed binary: `pnpm exec <bin>`; one-off packages: `pnpm dlx <pkg>`
- Where `README.md` says `npx trakt-tools dev ...`, use `pnpm exec trakt-tools dev ...` (after `pnpm install`).

Node version: `.nvmrc` and `.mise.toml` specify Node 24 (`nvm use` or `mise install`). CI workflows currently run Node 20 with pnpm 9.

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm start` | Development build with watch; load `build/{browser}` as an unpacked extension |
| `pnpm run build-dev` | Development build without watching |
| `pnpm run build` | Production build; also writes `dist/chrome.zip` and `dist/firefox.zip` |
| `pnpm run check` | `tsc --noEmit && biome check` (typecheck + lint + format check) |
| `pnpm run fix` | `biome check --write` (auto-fix formatting/lint) |
| `pnpm run tsc` | Typecheck only |

There is **no** `test` script or test framework — do not invent one. Verify changes with `pnpm run check`, `pnpm run build-dev`, and by loading the extension from `build/{browser}`.

## Setup and build

- A `.env` file is required for the build (loaded by `dotenv-webpack`). Copy `.env.example` and fill in the values: `TRAKT_CLIENT_ID`, `TRAKT_CLIENT_SECRET`, `ROLLBAR_TOKEN`, `TMDB_API_KEY`, `CHROME_EXTENSION_ID`, `CHROME_EXTENSION_KEY`, `FIREFOX_EXTENSION_ID`.
- Build output goes to `build/{browser}` (dev) and `dist/` (production zips); both are gitignored.

## Code style and tooling

- **Biome** handles both formatting and linting. There is no ESLint or Prettier; do not add them or add new configs.
- Formatting (`biome.json`): tabs for indentation, single quotes, semicolons always, line width 100, ES5 trailing commas, LF line endings, organized imports off.
- Linting: recommended rules are **off**; the only enabled rule is `correctness.noUnusedVariables: error` for `.ts`/`.tsx`. Unused variables fail `pnpm run check`.
- A husky `pre-commit` hook runs `lint-staged` → `biome check --write` on staged files.
- CI (`.github/workflows/format-lint.yml`) runs `pnpm install` + `pnpm run check` on every pull request.

## Architecture

Browser extension (TypeScript, React 19, MUI, webextension-polyfill) bundled by webpack. Entry points: `background`, `trakt`, `popup`, `history`, `options`, `kino-pub-auth`, plus one content-script entry per scrobbling service.

- `src/services/<service-id>/` — one folder per streaming service (~34). Folders are **auto-discovered by webpack at build time** (`loadServices` in `webpack.config.ts`):
  - Folder names are kebab-case; webpack derives the PascalCase name (`tv2-play` → `Tv2Play`) and expects `<PascalCase>Service.ts` and `<PascalCase>Api.ts`.
  - `<PascalCase>Service.ts` must contain a `Service({ ... })` call whose argument is a **JSON-like literal only** (quoted keys, no variables or expressions) — it is parsed by regex/JSON.parse, not executed.
  - `<service-id>.ts` is the content-script entry (calls `init('<service-id>')`) and is only bundled when the service has `hasScrobbler: true`.
  - `src/services/services.ts` and `src/services/apis.ts` contain placeholder comments (`// @import-services`, `// @import-services-apis`) that webpack replaces with imports for every service. Do not edit the imports by hand.
- `ServiceValues` (`src/models/Service.ts`): `id`, `name`, `homePage`, `hostPatterns`, `hasScrobbler`, `hasSync`, `hasAutoSync`, `limitations`, `loginPage`.
- `src/modules/` — feature modules: `background`, `content`, `history`, `options`, `popup`, `kino-pub-auth`.
- Use the TypeScript path aliases from `tsconfig.json` (`@services/*`, `@services-apis`, `@common/*`, `@models/*`, `@components/*`, `@background`, `@service`, `@trakt`, `@history`, `@options`, `@popup`, `@/*`, …) instead of deep relative imports.
- `strict` TypeScript is on; new code must typecheck under `pnpm run tsc`.

## Adding or changing a streaming service

- Scaffold a new service: `pnpm exec trakt-tools dev create-service` (use `--help` for non-interactive options).
- Backfill a missing scrobbler or sync: `pnpm exec trakt-tools dev update-service`.
- After changing services, regenerate the README support table with `pnpm exec trakt-tools dev update-readme` instead of editing the table manually.
- Use an existing service folder as the reference pattern for parser, API, progress, and service files.

## Git, CI, and releases

- Default branch is `master`; open pull requests against `master`.
- Every push to `master` triggers **Deploy Beta** unless the head commit message contains `[skip-beta]` or `[bump-version]`.
- Commits whose message contains `[bump-version]` trigger **Deploy Stable**: builds production zips, creates a GitHub release, and publishes to the Chrome Web Store and Firefox Add-ons. These commits are produced only by the **New Version** workflow (`workflow_dispatch`, `.github/workflows/new-version.yml`), which bumps `package.json`. Do not create them by hand.
- Commit subjects follow loose conventional style where applicable (`feat:`, `fix:`, `fix(scope):`, `build:`).

## Translations

- Translations are managed on Crowdin (`crowdin.yml`); English source lives in `src/_locales/en/messages.json`. Do not hand-edit non-English `src/_locales/*/messages.json` files unless the task is specifically about translations, and never delete the `translations` branch after merging Crowdin PRs.
