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
const parsed = parseWithPositionsSync(command, {
  Variant: LangBash,
  KeepComments: true,
});
const inventory = enumerateCommands(parsed.File, { dialect: "bash" });
for (const site of inventory.commands) {
  const resolution = resolveArgv0(site, {
    dialect: "bash",
    embeddedCommandInterpreters: DEFAULT_EMBEDDED_COMMAND_INTERPRETERS,
    transparentWrappers: [...DEFAULT_TRANSPARENT_WRAPPERS, ...customWrappers],
  });
  // Retain the site and resolution before building any predicate view.
}
```

Bash-aware inventory preserves the uncertainty Bash needs. For example, the argument
`$'é'` in `printf '%s\n' $'é'` is non-static with reason `locale`. This reflects Bash's
locale-dependent treatment of that word.

The builder retains the full inventory in sh-analysis order and adds the
[environment facts](#environment-facts) to bounded views. Every inventoried site is available as the current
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

## Builder API

`buildRuleContexts(command, options)` analyzes one input once. Its options supply `cwd`, the
environment facts and the custom wrapper table. A successful result carries the initial bounded
`contexts` and a separate `fullFacts` value. An unanalyzable result carries the error and has no
contexts or facts.

```ts
interface FullSiteFacts {
  readonly name: string | null;
  readonly site: ShAnalysisCommandSite;
  readonly resolution: Argv0Resolution;
}

interface FullFacts {
  readonly source: string;
  readonly parsed: ParsedFile;
  readonly sites: readonly FullSiteFacts[];
  readonly uncertainties: readonly CommandUncertainty[];
}

type BuildResult =
  | {
      readonly status: "ok";
      readonly contexts: readonly Context[];
      readonly fullFacts: FullFacts;
    }
  | { readonly status: "unanalyzable"; readonly error: Error };
```

`ParsedFile` is the sh-ast result containing the syntax tree and its position snapshot.
`ShAnalysisCommandSite`, `Argv0Resolution`, and `CommandUncertainty` are the original
sh-analysis values. Each `name` is the unbounded basename of the effective word, or `null`
for an unresolved command or an empty basename, as in `/usr/bin/`. The resolution retains the unbounded effective word and its
reason, all chain words, and `chainIndices`. The site retains the full `argv` and syntax
node. Context and fact entries share the same index in the full inventory.

Create additional predicate views and windows by projecting this same result at the requested
site index. The first view uses the ordinary bounds. Later views can apply a rule's prefix and
window rules to the preserved data, with no repeat parsing or analysis. The engine keeps the
source and parse snapshot for justification and rendering, and the full sites for anchors and
template arguments. Only each bounded view and the exact-operation results defined under
[Bounds](#bounds) can enter predicate evaluation. A newly rendered candidate is a different input
with its own builder result.

## Type

Celscript authors import this type. The evaluator represents the records and lists as CEL maps
and lists. Registration [checks their fields and operand types structurally](registration.md#context-type-check)
for both celscript output and hand-written CEL.

```ts
/**
 * Why a projected word has no static text. The view can carry `oversized` as metadata for
 * omitted text. CEL reason observations use the original sh-analysis value.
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

| Field                     | Source                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site`                    | The command site this evaluation is about. Its index also identifies its entry in `commands` when that list includes it.                                                                                                                                                                                                                                                                                                    |
| `commands`                | `inventory.commands`, in sh-analysis order, each projected as below.                                                                                                                                                                                                                                                                                                                                                        |
| `uncertainties`           | `inventory.uncertainties`, without the syntax `node`. A non-empty list means the inventory may be incomplete.                                                                                                                                                                                                                                                                                                               |
| `cwd`                     | The working directory the host reports in the hook payload, as an absolute path, or `null` when the host reports none. It is not tracked through `cd`, `pushd` or `popd` in the input.                                                                                                                                                                                                                                      |
| `environment`             | The [environment facts](#environment-facts).                                                                                                                                                                                                                                                                                                                                                                                |
| `CommandSite.index`       | The site's position in the full inventory, from 0.                                                                                                                                                                                                                                                                                                                                                                          |
| `CommandSite.effective`   | `resolution.effective`.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CommandSite.name`        | When `effective` is static and the part of its `text` after the last `/` (the whole text when it has none) is not empty: that part. Otherwise `null`, including for a static word that ends in `/`, such as `/usr/bin/`. For `git` and `/usr/bin/git`, `"git"`. This is how sh-analysis itself names wrappers; nothing checks that the file exists. It is computed from the full text, before any [bound](#bounds) applies. |
| `CommandSite.wrappers`    | The `text` of every entry of `resolution.chain` except the last. Each entry is a static word, including any path. For `sudo -u deploy env make`, `["sudo", "env"]`. The final entry is always represented by `effective`, even when it is a configured wrapper.                                                                                                                                                             |
| `CommandSite.args`        | When `effective` is static: `argv` after the effective command word, that is `argv.slice(chainIndices[chainIndices.length - 1] + 1)`. When `effective` is not static: the empty list. For `sudo -u deploy gh api user`, `[api, user]`. Arguments consumed while peeling wrappers are excluded. If the wrapper itself remains effective, its arguments are included: `command -v printf` has `args` of `[-v, printf]`.       |
| `CommandSite.argv`        | `site.argv`: every word of the simple command, wrappers included.                                                                                                                                                                                                                                                                                                                                                           |
| `CommandSite.assignments` | `resolution.assignmentsSkipped`: the number of `NAME=value` assignments before the command. Names and values are not in the fact model.                                                                                                                                                                                                                                                                                     |
| `CommandSite.context`     | `site.context`, with function `names` projected as described below.                                                                                                                                                                                                                                                                                                                                                         |
| `CommandSite.truncated`   | Whether this site is [cut](#bounds) for the predicate being evaluated.                                                                                                                                                                                                                                                                                                                                                      |
| `truncated`               | Whether a [bound](#bounds) cut a top-level list or an uncertainty construct.                                                                                                                                                                                                                                                                                                                                                |

The [builder result](#builder-api) keeps the syntax tree, sh-ast positions and
`chainIndices` outside the predicate context.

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

Bounds limit what a predicate can observe while preserving its CEL result on full facts.
The reference context uses the builder's full sites, words, constructs and uncertainties.
Its truncation flags are false. Environment eligibility is unchanged.

| Bound                                            | Value | When exceeded                                                                                          |
| ------------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------ |
| Entries in an ordinary site's `argv` view        | 128   | Keep the first 128 words. Its `args` view is the part of that prefix after the effective command word. |
| Entries per window of `site.args` or `site.argv` | 128   | Each direct list has its own consecutive windows starting at index zero.                               |
| Entries in each windowed list                    | 4,096 | Expose only the first 4,096 entries of that list. The remaining entries are omitted.                   |
| UTF-16 code units per word                       | 4,096 | Apply the [long-word](#long-words) projection.                                                         |
| Entries in a site's `wrappers`                   | 8     | Keep the first eight entries. The complete chain stays in the builder result.                          |
| Constructs in a site's `context`                 | 32    | Keep the outermost 32 constructs.                                                                      |
| Names in a function construct                    | 8     | Keep the first eight names.                                                                            |
| Sites in `commands`                              | 64    | Keep the first 64 sites. Every site remains available as the current `site`.                           |
| Entries in `uncertainties`                       | 16    | Keep the first 16 entries.                                                                             |

A bounded view marks a cut site with `site.truncated: true`. The top-level flag records a cut to
the `commands` or `uncertainties` list or an uncertainty construct. A basename longer than 255
Unicode code points projects to `null` and marks the site cut. That unit matches the schema's
`maxLength`; the 4,096 bound on a word stays in UTF-16 code units. Apply the construct and name bounds
to uncertainty contexts as well. These projections describe the view. They are not replacement
facts that a predicate can use to change the full-input result.

### Bounded evaluation

Evaluate the checked expression in CEL evaluation order. Apply one rule to all cuts: **only a
demanded observation with a proven full-context value can resolve normally**. Evaluate an
unaffected field or retained list element normally. A lookup into an omitted element, a
projection-only field value, a changed presence test, or a read of a changed truncation flag is
unavailable. An index outside the actual list is an ordinary CEL error. Treat whole-object or
whole-list observations as unavailable when part of the value was cut, except for the exact
operations specified below. Preserve this distinction through aliases, selections and macro
variables.

The exact operations for a cut view are the registered [anchor terms](registration.md#anchoring),
the supported [window operations](#windows), and the [prefix-safe operations](#long-words).
For a retained word, its `static` discriminator, field presence, and any original non-static
reason are also exact from the original resolution, even when its text was shortened or omitted.
When encountered, evaluate an anchor term against the full matching facts for that site. This
includes full-path string equality and membership in the unbounded wrapper list. Preserve CEL's
ordinary errors for absent fields, even for anchor terms. Never replace an anchor term with true
solely because it appears in the candidate index.

For `&&` and `||`, evaluate the left operand first. A false left operand for `&&` or a true left
operand for `||` settles the result without running the right operand. When the left operand is
an ordinary CEL error, evaluate the right operand to allow false for `&&` or true for `||` to
absorb it. For a conditional, evaluate only the selected branch of a known condition. If a
demanded observation is unavailable, stop that predicate at that point and report
[unchecked](evaluation.md#unchecked-rules). The evaluator does not run an alternative operand or
later window speculatively. A surviving CEL error also reports unchecked under the error policy.

An exact true result establishes a match. An exact false result establishes a non-match. A cut
alone decides neither. Apply this same rule when a predicate observes an element of
`commands` or `uncertainties`. Only the current `site` supports the word windows below.

### Windows

`validate` marks a predicate **windowed** when every read of the current site's `args` or `argv`
is one of these forms:

- the direct range of `exists` or `all`, whose body depends on the current element and stable
  facts independently of `args`, `argv`, `commands`, and window position;
- a literal `site.args` index from 0 through 127, read from the first argument window;
- a direct lower-bound test `size(site.args) >= n` for an integer literal from 0 to 128. The
  test is true when the first window contains at least `n` arguments, and otherwise false
  because that window already contains the whole list.

When the surrounding CEL expression demands a supported comprehension, scan its list in
order, in windows of up to 128, up to index 4,095 inclusive. The outer expression resumes
with that comprehension's result, without restarting the outer expression for each window. Keep one accumulator for the
comprehension across all of its windows. For `exists`, a true element body settles the
comprehension to true. For `all`, a false body settles it to false. Continue past an ordinary
CEL error and preserve it unless an absorbing result settles the comprehension. At the actual
end of the list, a pending error is the result. With no pending error, the result is false for
`exists` and true for `all`. At the cutoff, a nonempty omitted suffix is unavailable if
no absorbing result has already settled the comprehension. Use the same unavailable rule if
an element body demands a cut fact or a necessary window cannot finish. An absorbing result
avoids reading the rest, including any omitted suffix.

Each requested window gets its own [attempt deadline](matching.md#isolation-and-deadline)
inside the [engine budget](evaluation.md#deadline). Unreached windows consume no attempt budget.
`site.truncated` is set per evaluation, and one window is one evaluation, so windows of one site
may differ in it.
When an expression has multiple comprehensions, evaluate each only when CEL reaches it. The
[worked cases](examples/README.md#bounded-evaluation) show a guard, a lower bound, and an
unresolved suffix.

### Long words

**Proposed default.** `validate` marks a predicate **prefix-safe** when it reads a word's `text`,
`effective.text`, a wrapper entry or one of a function construct's names only:

- with `==`, `!=` or `in` against string literals shorter than 4,095 UTF-16 code units;
- with `startsWith` and such a literal;
- with `size(…)` compared to a constant smaller than 2,048;
- with `matches` and a pattern whose longest possible match is shorter than 4,095 UTF-16 code units,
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
`{ static: false, reason: "oversized" }`. The placeholder is view metadata. Use the original variant for discriminator, reason and
presence observations. A demanded text operation that cannot establish its original result is
unavailable. For example, a long inline commit message under a predicate that needs the entire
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
