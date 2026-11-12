# command-steering

Deterministic, invocation-time steering of an AI coding agent's shell commands toward preferred
tools, decided on syntax alone. When an agent is about to run a command, command-steering can advise,
ask for a canonical form, or stop the attempt with a useful next step.

It is a guardrail for cooperative agents. It is not a sandbox and not a permission system: the host's
own permissions still apply to every command it lets through, and it makes no attempt to contain a
hostile agent.

## Status

Pre-release, at the design stage. There is no package to install yet, and no CLI or API. What exists
today is the draft design in [`docs/`](./docs) and the repository tooling. Versions stay in the 0.x
series until the package contracts are declared stable.

## What it will provide

- **Rules.** A rule is a predicate plus an action. The predicate is a CEL expression, authored
  type-safely with [celscript](https://github.com/mike-north/celscript), that matches the shape of a
  command. The action is the response: a nudge, a canonical form to resubmit, a block with a way out,
  or a hard deny. Rules are data, and other tools can register their own in the same format.
- **An engine and host adapters.** The engine canonicalizes the command it sees using sh-ast and
  sh-analysis, evaluates the rules, and returns advice the agent can act on. Adapters carry that to
  each host's hook mechanism.
- **A daemon and shell shim.** A resident Node daemon keeps the parser warm, and a thin shell hook
  reaches it over a Unix socket, so interception stays fast.
- **Decision logs.** A readable record of what was steered and why, for tuning rules.
- **Optional human answers.** An "ask" action can be delivered through
  [allw](https://github.com/mike-north/allw), so a person can answer with more than yes or no.
  Steering works without allw, and works best with it.

command-steering looks at what a command looks like, never at what it means. It does not build,
vet or approve tools, and it does not judge secrets, network reach or file effects.

## Supported hosts

The [integration guide](./docs/integration-guide.md) describes setup for:

- Claude Code CLI
- Claude Desktop and Cowork
- Codex CLI
- Codex desktop
- Claude Code and Codex IDE extensions

The guide marks which parts of each host are still unverified.

## Where it fits

command-steering is one layer of a small ecosystem in which each layer owns one concern:

| Layer                                          | Owns                                                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [sh-ast](https://github.com/mike-north/sh-ast) | Shell syntax: a typed syntax tree, positions, traversal and printing.                              |
| sh-analysis                                    | Facts about shell text: word resolution, command sites, wrapper chains, with explicit uncertainty. |
| eslint-sh                                      | Lint policy for shell files on disk.                                                               |
| **command-steering**                           | Invocation-time steering of an agent's shell commands, on syntax alone.                            |
| toolprep                                       | Assessment and readiness of executables a host will run.                                           |
| toolfab                                        | The lifecycle of agent-proposed tools; it registers rules with command-steering.                   |

Predicates are authored with [celscript](https://github.com/mike-north/celscript), and the optional
"ask" uses [allw](https://github.com/mike-north/allw). The full responsibilities, boundaries and
glossary are in the ecosystem map in [AGENTS.md](./AGENTS.md).

## Documentation

- [Product principles](./docs/product-principles.md): what command-steering is for and the
  decisions behind it.
- [Integration guide](./docs/integration-guide.md): the intended end-to-end experience, per host.
- [Glossary](./docs/glossary.md): command-steering's terms for rule outcomes and the terms around them.
- [Contract](./docs/contract/README.md): the proposed rule format, registration, evaluation and
  decision records.
- [Tooling](./docs/tooling.md): how the repository's build, checks and release gates work.
- [AGENTS.md](./AGENTS.md): repository instructions and the ecosystem map.
- [CONTRIBUTING.md](./CONTRIBUTING.md): how to propose and land a change.
- [SECURITY.md](./SECURITY.md): how to report a vulnerability.

The drafts describe intended contracts, not available behavior.

## Building and checking

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test
```

Requirements and details are in [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE)
