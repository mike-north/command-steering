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

## Tests

CI and publication both run the root `pnpm test`. It runs the repository tooling suites in order,
then runs `test:packages` if they all pass. The workspace step runs the `test` script of each package
that defines one, excludes the root directory and passes when the workspace has no packages. A
failing package test fails the root command.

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
   Immediately before publication, the clean-tree check rejects unstaged and staged changes and
   untracked files that Git does not ignore. Ignored build outputs are allowed.
3. With no pending changesets and no unpublished public package, no mode is selected and the workflow
   does nothing. Private packages are neither versioned nor tagged by Changesets. This is the state
   today: no public package exists.

The workflow uses the three sub-actions of `changesets/action` (select-mode, version, publish), each
pinned to the v2.1.2 commit. It grants no permissions by default; only the publish job has the `npm`
environment and `id-token: write`, and no npm token is configured. Every job runs
`pnpm check:release` before its action. The version commit is pushed with the git CLI (`push-with-git-cli: true`), because the version step
may rewrite executable files and the GitHub API commit path cannot write them.

The npm environment and trusted publisher are configured when a package exists. `scripts/release-workflow.test.ts`
checks the workflow, the Changesets configuration, the clean-tree gate and the no-public-package behavior.

## Future package API reports and documentation

This private workspace root contains only development scripts and has no programmatic API to
document. There are currently no workspace packages. Each future package with any programmatic API
must extend `../../api-extractor-base.json` in its `api-extractor.json`. A package exposing only a
CLI or plugin manifest is exempt and must state that exemption in its own README.

For an API package, emit declarations to `dist/index.d.ts` (override `mainEntryPointFilePath` if
necessary), and keep `api-extractor.json` next to its `tsconfig.json` so the default project-folder
lookup selects the package. The base config enables a committed
`api-report/<unscopedPackageName>.api.md` and a generated `temp/<unscopedPackageName>.api.json` model.
Mark exported symbols with TSDoc release tags and document their intent. The base config makes an
export without a release tag (`ae-missing-release-tag`) and an `@internal` export whose name lacks a
leading underscore (`ae-internal-missing-underscore`) errors, so neither can be accepted into a
report. `pnpm check:lint-ts` applies the `@api-extractor-tools` ESLint rules to `packages/*/src`, which
report the same release-tag mistakes in the editor.

The root owns API report validation. `pnpm check:api-report` runs `scripts/check-api-coverage.ts`,
which invokes API Extractor itself for every covered workspace package; it does not run or read
package scripts, so a package needs no `check:api-report` script of its own. A
workspace package is exempt only when it declares `bin` (or the plugin-only marker
`"commandSteering": { "pluginOnly": true }`) and declares none of `main`, `module`, `browser`,
`exports`, `types`, `typings` or `typesVersions`. Every other package, including one that relies on
Node's implicit `index.js` entry, fails unless its `api-extractor.json` (comments allowed) extends
the root `api-extractor-base.json`, keeps `apiReport` enabled, and matches its committed report.

To accept an intentional surface change, build declarations, run `pnpm fix:api-report` (Extractor's
local mode, which rewrites the committed reports), and review the diff. A package that publishes
markdown docs can add, alongside its `build`, `check`, and `test` scripts:

```json
{
  "build:docs": "api-extractor run && api-documenter markdown -i temp -o ../../docs/api/<unscopedPackageName>"
}
```

Replace `<unscopedPackageName>` with the package's actual unscoped name. The root supplies the
pinned Extractor and Documenter CLIs. Commit both the report and `docs/api/<unscopedPackageName>/`.

Packages are published unscoped, or under a project organization scope.

CI runs `pnpm build` before `pnpm check:api-report`. Report drift fails CI. `pnpm build:docs`
recursively regenerates markdown for packages that provide the script; it is deliberately separate
from validation. No package or API docs are generated until an API surface exists.
