# Rule context

The rule context is the typed value a rule's predicate is evaluated against. It is built from the
facts sh-analysis reports about the command, plus a few facts about the environment. It carries no
raw command text: a predicate sees command sites, resolved words and their uncertainty, never the
string the agent typed. Matching raw text is therefore impossible by construction, which keeps
predicates on the parser's answer (see the [ecosystem map](../../AGENTS.md#ecosystem-map)).

Matching raw text fails in both directions. A raw-text matcher that looks for `gh api` blocks
`git commit -m "replace gh api call"` and a heredoc that only writes data mentioning the API host,
and a raw-text matcher for `--no-verify` misses `git commit -n`. Command sites from sh-analysis do
not have either problem.

This file defines context version **1**. A rule file names the context version its predicate was
checked against (`predicate.context`). The JSON Schema is
[`schemas/rule-context.v1.schema.json`](schemas/rule-context.v1.schema.json).

## How the context is built

For one decision, the engine:

1. parses the command with sh-ast (`parseSync`, Bash variant, `KeepComments: true`);
2. calls sh-analysis `enumerateCommands` on the syntax tree;
3. calls sh-analysis `resolveArgv0` on every command site, with sh-analysis's default embedded
   command interpreter table (`DEFAULT_EMBEDDED_COMMAND_INTERPRETERS`) and a wrapper table made of
   sh-analysis's `DEFAULT_TRANSPARENT_WRAPPERS` followed by the [custom wrappers](#custom-wrappers);
4. projects each site into a `CommandSite` below, without adding analysis of its own;
5. adds the [environment facts](#environment-facts);
6. evaluates each candidate rule once per command site, with that site as `site`.

Every field is either a sh-analysis fact copied as is, a projection of sh-analysis facts that is
defined exactly in the table below, or an environment fact. If parsing or analysis fails (a sh-ast
parse error, `ShAnalyzeMaxDepthError`, `ShAnalyzeResourceError`), there is no context and no rule
is evaluated; see [failure behavior](evaluation.md#failure-behavior).

A word inside a quoted string, a heredoc body or a comment is not a command site, so no rule can
match it. `printf '%s\n' 'sudo rm -rf /'` has one command site, `printf`.

## Type

celscript authors import this type; hand-written CEL sees the same shape as dynamic maps and lists.

```ts
/** Why a word has no static text. Copied from sh-analysis `WordResolutionReason`. */
export type WordReason =
  "expansion" | "tilde" | "glob" | "brace" | "locale" | "unsupported";

/** One word of a command, as sh-analysis `WordResolution` reports it. */
export type Word =
  | { readonly static: true; readonly text: string }
  | { readonly static: false; readonly reason: WordReason };

/**
 * The command a wrapper chain reaches, as sh-analysis `Argv0Resolution.effective` reports it.
 * The three extra reasons come from `Argv0UnresolvedReason`.
 */
export type Effective =
  | { readonly static: true; readonly text: string }
  | {
      readonly static: false;
      readonly reason:
        | WordReason
        | "unknown-flag"
        | "embedded-command"
        | "ambiguous-assignment";
    };

/** One enclosing construct, outermost first. Copied from sh-analysis `CommandContext`. */
export type Construct =
  | { readonly kind: "and"; readonly side: "right" }
  | { readonly kind: "or"; readonly side: "right" }
  | { readonly kind: "pipeline"; readonly stage: number }
  | { readonly kind: "subshell" }
  | { readonly kind: "cmdSubst" }
  | { readonly kind: "procSubst" }
  | { readonly kind: "if"; readonly branch: "then" | "else" | "cond" }
  | { readonly kind: "case" }
  | { readonly kind: "loop"; readonly role: "body" | "cond" }
  | { readonly kind: "function"; readonly name: string }
  | { readonly kind: "background" }
  | { readonly kind: "negated" }
  | { readonly kind: "coproc" };

/** One place in the input where a command runs. */
export type CommandSite = {
  readonly index: number;
  readonly effective: Effective;
  readonly name: string | null;
  readonly wrappers: readonly string[];
  readonly args: readonly Word[];
  readonly argv: readonly Word[];
  readonly assignments: number;
  readonly context: readonly Construct[];
};

/** A part of the input sh-analysis could not inventory. */
export type Uncertainty = {
  readonly reason: "opaque-zsh-subscript";
  readonly context: readonly Construct[];
};

/** Facts about where the command runs. Each is null when unknown. */
export type Environment = {
  readonly platform: "darwin" | "linux" | "win32" | null;
  readonly machineClass: string | null;
  readonly worktreeRoot: string | null;
};

/** What a predicate is evaluated against. */
export type Context = {
  readonly site: CommandSite;
  readonly commands: readonly CommandSite[];
  readonly uncertainties: readonly Uncertainty[];
  readonly cwd: string | null;
  readonly environment: Environment;
};
```

## Fields

| Field                     | Source                                                                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site`                    | The command site this evaluation is about. It is also an element of `commands`.                                                                                                                                                                                                        |
| `commands`                | `enumerateCommands(tree).commands`, in sh-analysis order, each projected as below.                                                                                                                                                                                                     |
| `uncertainties`           | `enumerateCommands(tree).uncertainties`, without the syntax `node`. A non-empty list means the inventory may be incomplete.                                                                                                                                                            |
| `cwd`                     | The working directory the host reports in the hook payload, as an absolute path, or `null` when the host reports none. It is not tracked through `cd`, `pushd` or `popd` in the input.                                                                                                 |
| `environment`             | The [environment facts](#environment-facts).                                                                                                                                                                                                                                           |
| `CommandSite.index`       | The site's position in `commands`, from 0.                                                                                                                                                                                                                                             |
| `CommandSite.effective`   | `resolveArgv0(site).effective`.                                                                                                                                                                                                                                                        |
| `CommandSite.name`        | When `effective` is static: the part of its `text` after the last `/`, or the whole text when it has none. Otherwise `null`. For `git` and `/usr/bin/git`, `"git"`. This is how sh-analysis itself names wrappers; nothing checks that the file exists.                                |
| `CommandSite.wrappers`    | The `text` of every entry of `resolveArgv0(site).chain` except the last. Each is static, because a wrapper is recognized only by its static name. For `sudo -u deploy env make`, `["sudo", "env"]`.                                                                                    |
| `CommandSite.args`        | When `effective` is static: `argv` after the effective command word, that is `argv.slice(chainIndices[chainIndices.length - 1] + 1)`. When `effective` is not static: the empty list. For `sudo -u deploy gh api user`, `[api, user]`. Wrapper flags and operands are never in `args`. |
| `CommandSite.argv`        | `site.argv`: every word of the simple command, wrappers included.                                                                                                                                                                                                                      |
| `CommandSite.assignments` | `resolveArgv0(site).assignmentsSkipped`: the number of `NAME=value` assignments before the command. Names and values are not in the fact model.                                                                                                                                        |
| `CommandSite.context`     | `site.context`, with a function construct's `name` as a string.                                                                                                                                                                                                                        |

The `site.node` syntax node, sh-ast positions and `chainIndices` are not in the context. The engine
keeps them for rendering and for [justification](evaluation.md#justification), but predicates do not
see them.

**Every field is always present.** A fact that is unknown or does not apply is `null`, never an
absent key. CEL raises an error when an expression reads a key that is absent, even behind a null
check, so the engine supplies every field of every object, and a predicate can test `== null`
without `has()`. `Word.text` and `Word.reason` are the exception: exactly one is present,
selected by `static`, and a predicate tests `static` before reading either.

## Keys never come from the command

**Proposed default:** every object in the context has a fixed set of keys, defined by this
contract. The context never exposes a map whose keys come from the command or its environment, such
as environment variable names, assignment names or option names. Words of the command are always
values (`Word.text`), never keys.

When a later context version adds data of that kind, it is a list of `{ name, value }` entries, and
a rule tests it with a macro:

```cel
site.assignmentList.exists(e, e.name == "NODE_VERSION" && e.value == "20")
```

A rule that needs a direct lookup uses `exists` over the list, never `in` or field selection on a
map. (`assignmentList` is an illustration of the shape, not a field of context version 1.)

The reason is that the evaluator fails on some keys a map can hold. Given a map with an own key
named `constructor`, cel-js raises an error where the CEL specification gives an answer. A
predicate that raises an error contributes nothing, because steering fails open. If the command
could choose a map's keys, adding one such key would switch off every rule that reads the map.

The general requirement: an evaluation error caused by input whose shape the command controls must
not be a cheap way to switch a rule off. The contract meets it in three ways:

- the context's shape above leaves the command no keys to choose;
- every per-rule evaluation error is recorded in the
  [decision record](decision-records.md#decision-record) (`outcome: "error"`, with the error
  class), so errors tied to particular inputs are visible;
- the evaluator's [conformance gate](matching.md#conformance-gate) includes adversarial fact
  shapes.

## Environment facts

**Proposed default:** predicates may read exactly these three facts about the environment. Each is
`null` when the engine cannot establish it.

| Fact           | Value                                                                                                                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`     | The operating system the engine runs on: `"darwin"`, `"linux"` or `"win32"`; `null` for any other.                                                                                                                                                                      |
| `machineClass` | A label the user sets in the user [settings file](scopes.md#settings-files) (`environment.machineClass`), such as `"work"` or `"personal"`; `null` when it is not set. Steering gives the label no meaning of its own; rules compare it with literals.                  |
| `worktreeRoot` | The absolute path of the [project root](registration.md#directories) located for this decision: the nearest ancestor of `cwd` that contains a `.git` entry, which for a linked git worktree is that worktree. `null` when there is no such ancestor or `cwd` is `null`. |

A rule must treat `null` as unknown, never as a value. A condition that requires a fact to have a
value is false when it is `null` (`environment.platform == "darwin"`). A condition that excludes a
value must also require the fact to be known, so that unknown never matches by accident: write
`environment.platform != null && environment.platform != "darwin"`, not
`environment.platform != "darwin"`. A rule that depends on an unknown fact contributes nothing.

## Custom wrappers

**Proposed default:** a user can add wrappers to the table the engine passes to sh-analysis, in the
user or local [settings file](scopes.md#settings-files). A custom wrapper is a command that runs
another command given as its arguments; for example, a script `with-gh-token` that sets a
credential and then runs `gh api user` given as `with-gh-token gh api user`. With it registered,
`gh` is the site's `name`, `with-gh-token` is in `wrappers`, and a rule about `gh api` matches.

```json
{
  "schemaVersion": 1,
  "wrappers": [
    {
      "names": ["with-gh-token"],
      "argFlags": ["--profile"],
      "noArgFlags": ["-q"]
    }
  ]
}
```

Each entry uses the data fields of sh-analysis's `WrapperSpec`: `names` (required), `argFlags`,
`noArgFlags`, `stopsChainFlags`, `unresolvableFlags`, `positionalOperandsBeforeCommand` and
`assignmentOperands` (`"shell-identifier"`, `"env"` or `"sudo"`). The pattern field
`noArgFlagPattern` is not available, because settings are data, and neither is `shellBuiltin`,
because a custom wrapper is an executable, never a shell builtin. Custom wrappers are appended after sh-analysis's defaults; an entry that names a default
wrapper is refused, so a setting cannot change how `sudo` or `env` are read. Local entries are
added to user entries. `validate` uses the same combined table for its
[wrapper-awareness check](registration.md#checks), and every decision record names the table it
used by digest.

## Writing predicates against it

- **Match the command name, not the first word.** `site.name` sees through `sudo`, `env`,
  `command`, `exec`, `nohup`, `nice`, `time`, `timeout` and any custom wrapper, so
  `site.name == "git"` matches `git`, `sudo git` and `/usr/bin/git` alike. Test `site.wrappers` to
  match a wrapper itself: `sudo rm` has `name` `"rm"` and `wrappers` `["sudo"]`.
- **Read positional arguments from `args`.** An index into `argv` shifts when a wrapper is added.
  Validation refuses a constant index into `argv` ([wrapper-awareness](registration.md#checks)).
- **Guard before reading text.** A `Word` has `text` only when `static` is true. In celscript,
  `ctx.site.args.length >= 1 && ctx.site.args[0]?.static === true && ctx.site.args[0].text === "api"`
  compiles to CEL that never reads a missing key or index, because CEL's `&&` stops at the first
  false operand.
- **Treat unknown as unknown.** A word with `static: false` has no text to compare. A rule that
  should also fire on hidden forms tests the reason explicitly, for example
  `site.effective.reason == "embedded-command"` for `bash -c '…'`, and gives honest guidance about
  limited visibility rather than claiming a match.

## Versioning

The context version changes when a field is added, removed or changes meaning, including a change
to sh-analysis's default wrapper or interpreter tables. Custom wrappers are configuration, not a new
context version. An engine supports a declared set of context versions; a rule file naming another
version is [refused](registration.md#what-refused-means). **Proposed default:** an engine supports
exactly one context version until the first stable release, so a breaking change is made cleanly
instead of carried alongside the old version.
