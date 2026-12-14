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

For one decision, the engine parses with sh-ast in the Bash variant, with comments retained.
It passes the same dialect to command inventory and argument resolution:

```ts
const tree = parseSync(command, { Variant: LangBash, KeepComments: true });
const inventory = enumerateCommands(tree, { dialect: "bash" });
for (const site of inventory.commands) {
  const resolution = resolveArgv0(site, {
    dialect: "bash",
    embeddedCommandInterpreters: DEFAULT_EMBEDDED_COMMAND_INTERPRETERS,
    transparentWrappers: [...DEFAULT_TRANSPARENT_WRAPPERS, ...customWrappers],
  });
  // Project the site and resolution into the fields below.
}
```

Bash-aware inventory preserves the uncertainty Bash needs. For example, the argument
`$'é'` in `printf '%s\n' $'é'` is non-static with reason `locale`. This reflects Bash's
locale-dependent treatment of that word.

The engine projects the full inventory in sh-analysis order and adds the
[environment facts](#environment-facts). Every inventoried site is available as the current
`site` for candidate evaluation, even when the [bounds](#bounds) cut an entry from
`commands`. The [pipeline](evaluation.md#pipeline) sets evaluation order, eligibility, and
budgets.

Every field is either a sh-analysis fact copied as is, a projection of sh-analysis facts that is
defined exactly in the table below, or an environment fact. If parsing or analysis fails (a sh-ast
parse error, `ShAnalyzeMaxDepthError`, `ShAnalyzeResourceError`), there is no context and no rule
is evaluated; the input is [unanalyzable](evaluation.md#unanalyzable-input).

Literal text in quotes, comments, and heredocs does not make a command site. Command
substitutions in double quotes or expanding heredocs do make sites, with a `cmdSubst`
frame. A heredoc with a quoted delimiter treats its body literally. For example:

```sh
printf '%s\n' "$(uname)"
cat <<EOF_EXPANDING
$(date)
EOF_EXPANDING
cat <<'EOF_LITERAL'
$(date)
EOF_LITERAL
```

In source order the inventory contains `printf`, `uname`, `cat`, `date`, and `cat`.
The `uname` and the first `date` have a `cmdSubst` frame. A rule anchored on
`site.name == "date"` is a candidate for the expanding heredoc's substitution.
The final heredoc adds no site for its literal body.

## Type

Celscript authors import this type. The evaluator represents the records and lists as CEL maps
and lists. Registration [checks their fields and operand types structurally](registration.md#context-type-check)
for both celscript output and hand-written CEL.

```ts
/**
 * Why a word has no static text. sh-analysis `WordResolutionReason`, plus `oversized` for a
 * static word longer than 4,096 characters, as a predicate that is not prefix-safe sees it.
 */
export type WordReason =
  | "expansion"
  | "tilde"
  | "glob"
  | "brace"
  | "locale"
  | "unsupported"
  | "oversized";

/** One word of a command, as sh-analysis `WordResolution` reports it. */
export type Word =
  | { readonly static: true; readonly text: string }
  | { readonly static: false; readonly reason: WordReason };

/**
 * The command a wrapper chain reaches, as sh-analysis `Argv0Resolution.effective` reports it.
 * The extra reasons come from sh-analysis `Argv0UnresolvedReason`.
 */
export type Effective =
  | { readonly static: true; readonly text: string }
  | {
      readonly static: false;
      readonly reason:
        | WordReason
        | "unknown-flag"
        | "embedded-command"
        | "ambiguous-assignment"
        | "replacement-string";
    };

/** One enclosing construct, outermost first, projected from sh-analysis `CommandContext`. */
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
  | { readonly kind: "function"; readonly names: readonly (string | null)[] }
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
  /** True when this site is cut for the predicate being evaluated: see Bounds. */
  readonly truncated: boolean;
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
  /** True when data was cut from `commands` or `uncertainties`. */
  readonly truncated: boolean;
};
```

## Fields

| Field                     | Source                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site`                    | The command site this evaluation is about. Its index also identifies its entry in `commands` when that list includes it.                                                                                                                                                                                                        |
| `commands`                | `inventory.commands`, in sh-analysis order, each projected as below.                                                                                                                                                                                                                                                            |
| `uncertainties`           | `inventory.uncertainties`, without the syntax `node`. A non-empty list means the inventory may be incomplete.                                                                                                                                                                                                                   |
| `cwd`                     | The working directory the host reports in the hook payload, as an absolute path, or `null` when the host reports none. It is not tracked through `cd`, `pushd` or `popd` in the input.                                                                                                                                          |
| `environment`             | The [environment facts](#environment-facts).                                                                                                                                                                                                                                                                                    |
| `CommandSite.index`       | The site's position in the full inventory, from 0.                                                                                                                                                                                                                                                                              |
| `CommandSite.effective`   | `resolution.effective`.                                                                                                                                                                                                                                                                                                         |
| `CommandSite.name`        | When `effective` is static: the part of its `text` after the last `/`, or the whole text when it has none. Otherwise `null`. For `git` and `/usr/bin/git`, `"git"`. This is how sh-analysis itself names wrappers; nothing checks that the file exists. It is computed from the full text, before any [bound](#bounds) applies. |
| `CommandSite.wrappers`    | The `text` of every entry of `resolution.chain` except the last. Each entry is a static word, including any path. For `sudo -u deploy env make`, `["sudo", "env"]`. The final entry is always represented by `effective`, even when it is a configured wrapper.                                                                 |
| `CommandSite.args`        | When `effective` is static: `argv` after the effective command word, that is `argv.slice(chainIndices[chainIndices.length - 1] + 1)`. When `effective` is not static: the empty list. For `sudo -u deploy gh api user`, `[api, user]`. Wrapper flags and operands are never in `args`.                                          |
| `CommandSite.argv`        | `site.argv`: every word of the simple command, wrappers included.                                                                                                                                                                                                                                                               |
| `CommandSite.assignments` | `resolution.assignmentsSkipped`: the number of `NAME=value` assignments before the command. Names and values are not in the fact model.                                                                                                                                                                                         |
| `CommandSite.context`     | `site.context`, with function `names` projected as described below.                                                                                                                                                                                                                                                             |
| `CommandSite.truncated`   | Whether this site is [cut](#bounds) for the predicate being evaluated.                                                                                                                                                                                                                                                          |
| `truncated`               | Whether a [bound](#bounds) cut a top-level list or an uncertainty construct.                                                                                                                                                                                                                                                    |

The engine keeps the syntax tree, sh-ast positions, and `chainIndices` for rendering and
[justification](evaluation.md#justification). These are outside the predicate context.

Each function frame projects sh-analysis's `names: readonly GoString[]` in source order, with
one entry per name, including aliases. String names are kept as supplied. Byte-valued names
are decoded as UTF-8 without stripping a byte-order mark. Invalid UTF-8 becomes `null` at that
position. An empty name list stays empty. The same projection applies to constructs in
`uncertainties`. A frame with two string names and one invalid byte-valued name projects to:

```json
{ "kind": "function", "names": ["setup", "setup-alias", null] }
```

Every field of the selected object variant is present. Unknown nullable fields use `null`.
`Word` and `Effective` have either `text` or `reason`, selected by `static`. A construct has
only the fields for its `kind`. Test the discriminant before reading a variant field.

### CEL integer facts

`site.index`, `site.assignments`, and each pipeline frame's `stage` are CEL `int` values.
This applies at every occurrence, including sites in `commands` and frames in uncertainty
contexts. TypeScript uses `number` for these counts and indices, and the JSON Schema uses
`integer`. The production adapter supplies signed integer values to cel-js using JavaScript
`bigint`. The [oracle adapter](matching.md#typed-oracle-input) passes the same CEL types.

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
named `constructor`, cel-js raises an error where the CEL specification gives an answer. If the
command could choose a map's keys, adding one such key would make every rule that reads the map
raise an error.

The [failure behavior](evaluation.md#unchecked-rules) for an unchecked rule applies here.
The context and evaluator address the issue in four ways:

- the context's shape above leaves the command no keys to choose;
- a rule that raises an error is [unchecked](evaluation.md#unchecked-rules), not silently dropped;
- the [decision record](decision-records.md#decision-record) carries a site's evaluation error
  with its error class in the rule's `unchecked` list, alongside any matching sites;
- the evaluator's [conformance gate](matching.md#conformance-gate) includes adversarial fact
  shapes.

## Bounds

**Proposed default:** context bounds limit work under the
[deadline](matching.md#isolation-and-deadline). The `commands` bound affects the list a predicate
sees. It does not remove any site from candidate selection.

| Bound                                      | Value | When exceeded                                                                                                                                                                                                 |
| ------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Words in one site's `argv`, per evaluation | 128   | A [windowed](#windows) predicate sees all the site's words, up to 4,096, 128 at a time. For any other predicate, `argv` keeps its first 128 words and `args` the words of that prefix after the command word. |
| Words in one site's `argv`, windowed       | 4,096 | `argv` keeps its first 4,096 words, and the site is cut for every predicate.                                                                                                                                  |
| Characters (UTF-16 code units) in a word   | 4,096 | See [long words](#long-words): the word's first 4,096 characters for a prefix-safe predicate, `{ static: false, reason: "oversized" }` for any other. `effective` too.                                        |
| Entries in one site's `wrappers`           | 8     | `wrappers` keeps its first 8 entries. [Candidate selection](evaluation.md#pipeline) still uses the whole wrapper chain.                                                                                       |
| Constructs in one site's `context`         | 32    | `context` keeps its outermost 32 constructs.                                                                                                                                                                  |
| Names in one function construct            | 8     | Keep the first 8 names.                                                                                                                                                                                       |
| Sites in `commands`                        | 64    | `commands` keeps its first 64 sites. Every site is still evaluated as `site`.                                                                                                                                 |
| Entries in `uncertainties`                 | 16    | `uncertainties` keeps its first 16 entries.                                                                                                                                                                   |

A site is **cut** when it loses words, wrapper entries, constructs, or function names, or a
name or word becomes shorter or unknown. A cut site has `truncated: true` in that evaluation.
The top-level `truncated` is true when the `commands` or `uncertainties` list, or a construct
inside `uncertainties`, loses data. Compute `name` from the effective word before shortening any
word. If the final path segment is longer than 255 characters, expose `name: null` and mark the
site cut. Apply the same code-point boundary as for [long words](#long-words) to wrapper entries
and function names. Apply the construct and name bounds to uncertainty contexts as well.

A predicate is **truncation-safe for a bound** only when validation can establish that the
evaluation gives the same result as with the full facts. A predicate can be independent of the
cut fields, or use the lossless [window](#windows) or [prefix](#long-words) evaluation for that
bound. Treat indirect reads whose dependencies cannot be determined as reads of all affected
fields. This includes reads of a truncation flag when the corresponding data was cut.
If a bound can change the result, neither true nor false establishes a match or a non-match.
The rule is [unchecked](evaluation.md#unchecked-rules) for that site. The same rule applies to
cuts in a site reached through `commands` and to cuts in the top-level lists.

### Windows

**Proposed default.** `validate` marks a predicate **windowed** when every reference to the
current site's `args` or `argv` is one of the following:

- the direct range of an `exists` or `all` whose body depends on the element independently of
  `args`, `argv`, `commands`, and window position;
- a direct literal index below 128 in `site.args`, read from its first window throughout;
- a lower-bound test `size(site.args) >= n` for an integer literal `0 <= n <= 128`, evaluated
  with the length of that first window.

Evaluate the direct comprehensions over consecutive windows of up to 128 entries for their own
range. Combine `exists` results by disjunction and `all` results by conjunction before evaluating
the surrounding expression. The first `args` window starts at the first argument regardless of
the wrapper count. Each window has its own [deadline](matching.md#isolation-and-deadline) and draws
from the [engine budget](evaluation.md#deadline). Up to 4,096 original words are available across
the windows. A larger list or a budget that runs out leaves the applicable rule unchecked.
The windowed fact substitution applies only to `site`; other sites in `commands` keep their
ordinary bounded view.

A comprehension that relates two words, such as one that looks for a word followed by another, can
be true over the whole list and false in every window, so it is not windowed. Two separate
comprehensions joined by `&&`, as in [`git-no-verify`](examples/README.md#git-no-verify), are
windowed, because each is combined over all windows before the `&&`.

### Long words

**Proposed default.** `validate` marks a predicate **prefix-safe** when it reads a word's `text`,
`effective.text`, a wrapper entry or one of a function construct's names only:

- with `==`, `!=` or `in` against string literals shorter than 4,095 characters;
- with `startsWith` and such a literal;
- with `size(…)` compared to a constant smaller than 2,048;
- with `matches` and a pattern whose longest possible match is shorter than 4,095 characters,
  which needs a pattern with no unbounded quantifier.

A longer word is cut at a code point boundary: it keeps its longest prefix of at most 4,096 UTF-16
code units that does not split a surrogate pair, which is 4,095 or 4,096 units. The bounds above
follow from that. The literal and pattern bounds stay below the shortest such prefix. CEL's
`size` counts code points, not UTF-16 units, and a prefix of 4,095 or more units holds at least
2,048 code points, so a constant smaller than 2,048 compares the same way on the prefix as on the
whole word; a word of 3,000 characters outside the Basic Multilingual Plane, for example, has
`size` 3,000 and a prefix of `size` 2,048.

Each of these gives the same answer on the shortened word as on the whole word. For a prefix-safe
predicate, the corresponding shortened value can be used without making the rule unchecked.
For other predicates, an oversized `Word` or `Effective` is
`{ static: false, reason: "oversized" }`. An evaluation that depends on its lost facts is
unchecked. For example, a long inline commit message under a predicate that needs the entire
message word leaves the rule unchecked. The
[message](evaluation.md#unchecked-rules) tells the agent to pass the text from a file or a heredoc
instead.

## Environment facts

**Proposed default:** predicates may read exactly these three facts about the environment. Each is
`null` when the engine cannot establish it.

| Fact           | Value                                                                                                                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`     | The operating system the engine runs on: `"darwin"`, `"linux"` or `"win32"`; `null` for any other.                                                                                                                                                                      |
| `machineClass` | A label the user sets in the user [settings file](scopes.md#settings-files) (`environment.machineClass`), such as `"work"` or `"personal"`; `null` when it is not set. Steering gives the label no meaning of its own; rules compare it with literals.                  |
| `worktreeRoot` | The absolute path of the [project root](registration.md#directories) located for this decision: the nearest ancestor of `cwd` that contains a `.git` entry, which for a linked git worktree is that worktree. `null` when there is no such ancestor or `cwd` is `null`. |

Expose string facts as Unicode scalar values. If a host-supplied environment fact contains an
unpaired surrogate, expose `null` for that fact.

The reported `cwd` and these three fields are environment dependencies. A `null` value
means the corresponding fact is unknown. Before considering a rule for any site, the engine
checks the dependency set derived by [validation](registration.md#environment-dependencies).
If any dependency is unknown, the rule is ineligible for the whole request and contributes no
verdict or failure. This applies even when evaluation could short-circuit around the read or
the predicate explicitly compares the fact with `null`. For example, a rule reading
`environment.platform != "darwin"` cannot match an unknown platform. A rule with no environment
dependencies remains eligible.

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
because a custom wrapper is an executable, never a shell builtin. Custom wrappers follow
sh-analysis's defaults. Any entry whose name or basename equals a name from the default wrapper
or interpreter tables is refused under the [registration check](registration.md#reserved-default-names)
in both user and local settings. Local entries are added to user entries. `validate` and the engine use the same
configured table. The validation report and decision record identify an available table by digest.

## Writing predicates against it

- **Match the effective name.** `site.name == "git"` matches `git`, `sudo git`, and
  `/usr/bin/git`. A configured wrapper can itself be effective. For `command -v printf`,
  sh-analysis stops the chain at `command`, and `site.wrappers` is empty. An anchor on
  `site.name == "command"` matches that form. To cover both forms, use
  `site.name == "command" || "command" in site.wrappers`. Wrapper anchors use the exact
  resolved word. For example, a rule covering `/usr/bin/env` as a wrapper uses that path
  as an additional wrapper anchor.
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
