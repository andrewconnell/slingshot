# TypeScript Only

Every file this repo maintains is TypeScript. Git may track no `.js`, `.mjs`, `.cjs` or `.jsx` file except those named in the allowlist at the top of `scripts/typescript-only.mts`. `scripts/typescript-only.test.mts` enforces this under `npm run test:scripts`, which runs on every PR and every push to `main`. See ADR [0005](../../docs/adrs/0005-repository-code-is-typescript-only.md).

## Tooling and scripts: `.mts` through type stripping

- Write tooling as `.mts` (ESM) or, only when CommonJS is required, `.cts`. Never plain `.ts` for tooling: the root `package.json` has no `"type"`, so Node would guess each file's module system.
- Repo tooling stays `.mts` under `scripts/`.
- Run it directly: `node scripts/foo.mts`. Node 22 strips the types; there is no build step and no output file.
- A module that is also a CLI guards its entry point with `if (import.meta.main) main();`, and resolves paths from its own location with `import.meta.dirname`. `import.meta.main` needs Node 22.18+ on the 22 line or 24.2+; on 23.x and 24.0–24.1 it is `undefined`, so a guarded CLI would exit 0 having run nothing. The root `package.json` `engines` field pins that floor.
- Relative imports name the real file: `import { x } from './lib/foo.mts'`.
- Erasable syntax only — no `enum`, `namespace`, constructor parameter properties, or anything else Node cannot strip. `erasableSyntaxOnly` rejects them at type-check time; at run time they fail.
- New tests are `*.test.mts` on `node --test`.
- Type-check: `npm run typecheck:scripts` (`tsconfig.scripts.json`) for `scripts/`; `npm run typecheck` for the workspace packages.

## Workers and library packages: `tsc --noEmit`

`redirect` and `admin` are Workers bundled by Wrangler, and `core` is a library they and the CLI import, so it ships as source and is bundled into them. None of the three emits JavaScript, so `tsc` only type-checks them: `tsc --noEmit` against `@cloudflare/workers-types`, with Vitest running in the Workers pool. Nothing is emitted to `dist/`.

## The CLI package: `tsc` to `dist/`

`packages/cli` is published to npm, so it builds to `dist/` with `tsc -p tsconfig.build.json` (`rootDir: src`, `outDir: dist`). Its plain `tsconfig.json` stays `noEmit` and covers `src` and `test`.

## Typing policy

- `strict: true`, always.
- Data entering from outside — parsed JSON, D1 rows, KV values, `process.argv`, `fetch` bodies, environment variables and Worker bindings — is typed `unknown` or as a declared interface, and narrowed before use.
- `any` only with an inline `// reason:` comment saying why narrowing is not worth it.
- Add missing `@types/*` packages as devDependencies.

## Exceptions

When a tool genuinely requires a JavaScript file, add an `ALLOWLIST` entry to `scripts/typescript-only.mts` with a `reason` that names the tool and why it cannot take TypeScript. The entry is reviewed in the PR like any other change. The guard also fails on an entry that no longer covers any JavaScript, so delete an entry when its file converts.
