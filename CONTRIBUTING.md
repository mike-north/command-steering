# Contributing to command-steering

Thank you for helping. command-steering steers an agent's shell commands toward preferred tools at
invocation time, on syntax alone. [AGENTS.md](AGENTS.md) describes what this repository is and is not
responsible for, and applies to every contributor. Report security vulnerabilities as described in
[SECURITY.md](SECURITY.md), not in a public issue.

Pull requests need an approving maintainer review before merge.

## Propose a change

Open an issue before starting anything non-trivial. Work that belongs to another layer of the
ecosystem (shell parsing, command analysis, lint rules) goes to that repository; see the ecosystem
map in [AGENTS.md](AGENTS.md).

## Set up

You need Node.js 24 or later and pnpm. Run `corepack enable` and the version pinned in
`packageManager` is used.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test
```

Run all of them before pushing. Tooling details are in [docs/tooling.md](docs/tooling.md).

## Changesets

A change to a publishable package's behavior or types needs a changeset: run `pnpm changeset` and
choose `patch` or `minor`. Documentation, tooling, and CI changes do not need one. No publishable
package exists yet. Maintainers release by merging the "Version Packages" pull request that
Changesets opens; see [docs/tooling.md](docs/tooling.md#releases).

## Versions stay in 0.x

Versions stay in the 0.x series until the package contracts are declared stable. `pnpm check:release`
rejects major changesets and any version outside 0.x, and it has no override.

## No compatibility shims yet

There are no consumers before the first usable version. Do not add compatibility shims, re-exports or
deprecation periods; make breaking changes cleanly and update consumers together.
