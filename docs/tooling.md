# Tooling

How the repository's build, checks and release gates work. For the contributor workflow, see
[CONTRIBUTING.md](../CONTRIBUTING.md).

## TypeScript tooling

Use Node.js 24 or later and the pinned pnpm version. Run `pnpm build`, `pnpm check`, and `pnpm test`
before committing. `pnpm check:lint-ts` runs strict type-aware ESLint for all `.ts`, `.tsx`, `.mts`,
and `.cts` sources; every source must belong to its nearest tsconfig. Extend the root tsconfig for
workspace packages, keeping `strict` and `noImplicitAny` enabled. Suppressions require a description
on the same directive and must be used. An `any` exception is permitted only on the specific line
with a reason why that type is appropriate; prefer `unknown` and runtime narrowing.

`pnpm check:syncpack` runs `syncpack lint` across the root and `packages/*`. It aligns dependencies
without prescribing a different semver range style. `pnpm check:knip` checks unused code and
dependencies.

The root `tsconfig.json` covers the maintained tests and helpers under `scripts/`. The tooling
regression suite injects an implicit parameter type into an isolated copy of a real test helper,
requires `pnpm check` to report TS7006, and verifies that restoring the type restores a passing check.

## Release gates

Every package, including the private root, must have a valid 0.x SemVer version.
`pnpm check:changesets` rejects major declarations in changeset frontmatter; empty changesets from
`changeset add --empty` and major mentions in prose are valid. `pnpm check:versions` checks current
manifests and uses the same Changesets planning APIs as the installed CLI for projected versions,
including dependency, fixed-group, and prerelease behavior. It validates the current snapshot without
requiring Git history or changed-package release eligibility. An empty next plan is valid, including
after Version Packages consumes the changesets. There is no override for the 0.x boundary.

## Releases

Releases flow through Changesets and `.github/workflows/release.yml`, which runs on pushes to `main`
in `mike-north/command-steering` only:

1. Pending changesets on `main` make the workflow open or update a "Version Packages" pull request.
   It runs `pnpm version-packages`: the 0.x gates, `changeset version`, a lockfile refresh, and the
   gates again.
2. Merging that pull request makes the workflow publish every unpublished public package to npm. It
   runs `pnpm release` (build, `pnpm check`, `pnpm test`, the 0.x gates, a clean-tree check, then
   `changeset publish`), pushes one git tag per published package and creates a GitHub Release for each.
3. With no pending changesets and no unpublished public package, no mode is selected and the workflow
   does nothing. Private packages are neither versioned nor tagged by Changesets. This is the state
   today: no public package exists.

The workflow uses the three sub-actions of `changesets/action` (select-mode, version, publish), each
pinned to the v2.1.2 commit. It grants no permissions by default; only the publish job has the `npm`
environment and `id-token: write`, and no npm token is configured. Every job runs
`pnpm check:release` before its action. The version commit is pushed with the git CLI (`push-with-git-cli: true`), because the version step
may rewrite executable files and the GitHub API commit path cannot write them.

The npm environment and trusted publisher are configured when a package exists. `scripts/release-workflow.test.ts`
checks the workflow, the Changesets configuration and the no-public-package behavior.

## Future package API reports and documentation

This private workspace root contains only development scripts and has no programmatic API to
document. There are currently no workspace packages. Each future package with any programmatic API
must extend `../../api-extractor-base.json` in its `api-extractor.json`. A package exposing only a
CLI or plugin manifest is exempt and must state that exemption in its own README.

For an API package, emit declarations to `dist/index.d.ts` (override `mainEntryPointFilePath` if
necessary), and keep `api-extractor.json` next to its `tsconfig.json` so the default project-folder
lookup selects the package. The base config enables a committed
`api-report/<unscopedPackageName>.api.md` and a generated `temp/<unscopedPackageName>.api.json` model.
Add these scripts in the package, alongside its `build`, `check`, and `test` scripts:

```json
{
  "check:api-report": "api-extractor run",
  "fix:api-report": "api-extractor run --local",
  "build:docs": "api-extractor run && api-documenter markdown -i temp -o ../../docs/api/<unscopedPackageName>"
}
```

Replace `<unscopedPackageName>` in the documenter command with the package's actual unscoped name.
The root supplies the pinned Extractor and Documenter CLIs. Mark exported symbols with TSDoc release
tags and document their intent. Build declarations before running the report check. To accept an
intentional surface change, run the package's `fix:api-report`, inspect the diff, then regenerate
its markdown docs with `build:docs`.
Commit both the report and `docs/api/<unscopedPackageName>/`.

Packages are published unscoped, or under a project organization scope.

The workspace `check:api-report` is the sole owner of report validation during aggregate `pnpm check`.
Keep `check:api-report` and any `build:docs` that runs Extractor out of each package's `check`,
`precheck`, and `postcheck` scripts. The coverage guard flags calls to those scripts by name and
`pnpm run` regular expressions that select them. Run API documentation generation separately
from the aggregate check.

The workspace check discovers packages and verifies their report wiring. A workspace package is
exempt from report validation only when it declares `bin` (or the plugin-only marker
`"commandSteering": { "pluginOnly": true }`) and declares none of `main`, `module`, `browser`,
`exports`, `types`, `typings` or `typesVersions`. Every other package, including one that relies on
Node's implicit `index.js` entry, must have an `api-extractor.json` that extends the root
`api-extractor-base.json`. Its `check:api-report` script must be exactly `api-extractor run` for
single-package validation. Use `fix:api-report` to accept intentional drift.

CI runs `pnpm build` before `pnpm check:api-report`. Once coverage passes, the workspace check runs
the pinned Extractor once per eligible package with that package's config. Report drift fails CI.
Run `pnpm build:docs` to regenerate markdown for packages that provide the script.
