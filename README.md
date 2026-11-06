# command-steering

Steers AI coding agents away from risky or wasteful shell commands and toward better ones,
at the moment the agent is about to run them. Runs as a PreToolUse hook for Claude Code and
Codex. Guardrails for cooperative agents, not a sandbox.

Project documentation lives in `docs/`. Start with `docs/product-principles.md`.

## TypeScript tooling

Use Node 24 and the pinned pnpm version. Run `pnpm build`, `pnpm check`, and
`pnpm test` before committing. `pnpm check:lint-ts` runs strict type-aware ESLint
for all `.ts`, `.tsx`, `.mts`, and `.cts` sources; every source must belong to its
nearest tsconfig. Extend the root tsconfig for workspace packages, keeping
`strict` and `noImplicitAny` enabled. Suppressions require a description on the
same directive and must be used. An `any` exception is permitted only on the
specific line with a reason why that type is appropriate; prefer `unknown` and
runtime narrowing.

`pnpm check:syncpack` runs `syncpack lint` across the root and `packages/*`.
It aligns dependencies without prescribing a different semver range style.
`pnpm check:knip` checks unused code and dependencies.

## Future package API reports and documentation

This private workspace root contains only development scripts and has no
programmatic API to document. There are currently no workspace packages. Each
future package with any programmatic API must extend `../../api-extractor-base.json`
in its `api-extractor.json`. A package exposing only a CLI or plugin manifest is
exempt and must state that exemption in its own README.

For an API package, emit declarations to `dist/index.d.ts` (override
`mainEntryPointFilePath` if necessary), and keep
`api-extractor.json` next to its `tsconfig.json` so the default project-folder
lookup selects the package.
The base config enables a committed `api-report/<unscopedPackageName>.api.md`
and a generated `temp/<unscopedPackageName>.api.json` model. Add these scripts
in the package, alongside its `build`, `check`, and `test` scripts:

```json
{
  "check:api-report": "api-extractor run",
  "fix:api-report": "api-extractor run --local",
  "build:docs": "api-extractor run && api-documenter markdown -i temp -o ../../docs/api/<unscopedPackageName>"
}
```

Replace `<unscopedPackageName>` in the documenter command with the package's
actual unscoped name. The root supplies the pinned Extractor and Documenter CLIs.
Mark exported symbols with TSDoc release tags and document their intent. Include
`check:api-report` in the package's `check` script. Build declarations before
running the report check. To accept an intentional surface change, run the
package's `fix:api-report`, review the diff, then regenerate its markdown docs
with `build:docs`. Commit both the report and `docs/api/<unscopedPackageName>/`.

CI runs `pnpm build` before `pnpm check:api-report`, which recursively invokes
package report checks in validation mode (without `--local`). Report drift fails
CI. `pnpm build:docs` recursively regenerates markdown for packages that provide
the script; it is deliberately separate from validation. No package or API docs
are generated until an API surface exists.
