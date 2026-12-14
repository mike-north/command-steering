# Matching

A rule's predicate is a [CEL](https://github.com/google/cel-spec) expression evaluated over the
[rule context](rule-context.md). Rules are authored in
[celscript](https://github.com/mike-north/celscript), a restricted TypeScript subset that compiles
to CEL, with editor and ESLint support. Authors do not have to write CEL by hand.

An installed rule is data. A rule file carries the compiled CEL string and never TypeScript, so
installing or updating a rule never installs or updates anything executable. The engine never
loads, transpiles or runs a celscript source at decision time.

## The CEL environment

The engine evaluates every predicate in one fixed CEL environment:

- **Variables:** `site`, `commands`, `uncertainties`, `cwd`, `environment` and `truncated`, typed as in the
  [rule context](rule-context.md) for the context version the rule file declares.
- **Standard functions and macros**, as far as the [conformance gate](#conformance-gate) admits
  them: operators, `size`, `in`, `has`, `all`, `exists`, `exists_one`, `map`, `filter`, type
  conversions, and the string methods `contains`, `startsWith`, `endsWith`, `matches`, `split`,
  `substring`, `indexOf`, `lastIndexOf`, `lowerAscii`, `trim` and `join`.
- **Bindings:** `cel.bind`, which celscript uses for every `const`, optional chain and `??`.
- **Registered functions:** **Proposed default:** the engine registers exactly three functions,
  each with the meaning celscript's lowering expects:

  | Function                                        | Meaning                                                                          |
  | ----------------------------------------------- | -------------------------------------------------------------------------------- |
  | `matches(string, string) -> bool`               | The global form of `string.matches`, which celscript emits for `matches(s, re)`. |
  | `string.replace(string, string, int) -> string` | Replace up to n occurrences (all when n is negative).                            |
  | `string.charAt(int) -> string`                  | The character at an index.                                                       |

- **Not available:** the math extension (`math.*`, which celscript emits for `Math.*`), the
  `strings16.*` functions of celscript's `advanced-strings` pack, and any function not listed above.
  A predicate that calls one fails validation (`cel/function`).
- **Result type:** `bool`. Any other result is refused at validation and treated as an evaluation
  error at run time.

A predicate cannot reach the filesystem, the clock, the network or process environment variables;
the context is everything it sees.

### Limits

**Proposed default:** these limits apply to every predicate and are checked at validation. The
first four are the evaluator's parse limits, tightened from its defaults (shown for comparison).

| Limit                                                                      | Value  | Evaluator default |
| -------------------------------------------------------------------------- | ------ | ----------------- |
| Expression nodes                                                           | 2,000  | 100,000           |
| Nesting depth                                                              | 32     | 250               |
| Elements in a list literal                                                 | 256    | 1,000             |
| Entries in a map literal                                                   | 256    | 1,000             |
| Arguments to one call                                                      | 8      | 32                |
| CEL source length                                                          | 16 KiB | none              |
| Nesting of comprehensions (`exists`, `all`, `exists_one`, `map`, `filter`) | 2      | none              |
| Estimated [cost](#cost)                                                    | 4,000  | none              |

The context is bounded too, per site; see [bounds](rule-context.md#bounds).

### Cost

**Proposed default:** `validate` estimates each predicate's worst-case cost from the
[context bounds](rule-context.md#bounds) and refuses a predicate whose estimate is over 4,000
units (`cel/cost`). The estimate is the sum over the expression of:

- for each comprehension, the bound of the list it ranges over times one plus the cost of its body.
  The bounds are 128 for `args` and `argv`, 64 for `commands`, 32 for `context`, 16 for
  `uncertainties`, 8 for `wrappers` and function `names`, the source list's bound for a list produced by `filter` or
  `map`, and 4,096 for a list produced by `split`;
- for each call to `matches`, twice the pattern's branching factor
  ([regular expressions](#regular-expressions));
- for each `+` whose operands are strings or lists, the sum of the operands' size bounds: 4,096
  for a word's text, a wrapper entry or a function name, a literal's length, a list's bound,
  and for the result of another `+` the bound it produces. A concatenation that includes a word
  therefore costs at least 4,096, and one with two words is over the budget, because `+` copies its
  operands;
- for each `in` against a list, one per 64 elements of the list's length or bound, rounded up;
- for each call to any other function, 1;
- nothing for anything else.

The budget comes from measurements in the [appendix](appendix-evaluator-measurements.md#iteration-cost).
One comprehension iteration took 0.11–0.21 µs at the sizes these bounds allow, and 0.76 µs at a
million iterations. String functions over 4,096-character words took under 0.5 µs a call, and a
pattern inside the subset took 0.8–1.6 µs per unit of branching factor on a 4,096-character word,
which is why a `matches` call is charged twice its branching factor. Taking one unit as 1 µs, more
than the slowest of these per unit charged, 4,000 units is at most about 4 ms, under the 5 ms
[deadline](#isolation-and-deadline):

| Predicate shape                                                                  | Estimate                    | Result  |
| -------------------------------------------------------------------------------- | --------------------------- | ------- |
| `site.args.exists(a, a.static && a.text == "-n")`                                | 128 × 1 = 128               | allowed |
| `site.args.exists(a, a.static && matches(a.text, "^-[aeiopqsvz]*n"))`            | 128 × (1 + 2) = 384         | allowed |
| `commands.exists(c, c.context.exists(k, k.kind == "cmdSubst"))`                  | 64 × (1 + 32) = 2,112       | allowed |
| `commands.exists(c, commands.exists(d, d.name == c.name && d.index != c.index))` | 64 × (1 + 64) = 4,160       | refused |
| `commands.exists(c, c.args.exists(a, a.static && a.text == "--force"))`          | 64 × (1 + 128) = 8,256      | refused |
| `site.args.exists(a, site.args.exists(b, …))`                                    | 128 × (1 + 128) = 16,512    | refused |
| `site.args.exists(a, a.static && a.text + "=" == "--x=")`                        | 128 × (1 + 4,097) = 524,544 | refused |

A predicate that needs every argument of every eligible site should use `site` and allow
evaluation to run separately for each candidate site.

The estimate is an upper bound on typical cost, not on every run. In the
[measurements](appendix-evaluator-measurements.md#iteration-cost), a predicate estimated at 3,968
units had a median of 0.45 ms and a 99th percentile of 1.8 ms, but a single run reached 28 ms,
consistent with garbage collection or scheduling. Such outliers are expected; the
[retry](#isolation-and-deadline) absorbs an isolated one.

### Regular expressions

`matches` takes a pattern. **Proposed default:** every pattern is validated when the rule loads,
and a pattern outside this subset fails validation (`cel/pattern`):

- it is a string literal in the predicate, never computed, of at most 512 characters;
- it is ASCII only;
- it starts with `^`, and so does every alternative at its top level (`^a|^b`, never `^a|b`), so
  that no branch is tried at every start position;
- it uses only literal ASCII characters, the classes `\d` and `\w`, the anchors `^` and `$`,
  alternation, capturing and non-capturing groups, and the quantifiers
  `*`, `+`, `?`, `{n}`, `{n,}` and `{n,m}`. Each explicit count is an integer from 0 to
  1,000, and `n <= m` in `{n,m}`, which keeps counted forms within RE2's limits;
- a backslash may quote `\`, `^`, `$`, `.`, `|`, `?`, `*`, `+`, `(`, `)`, `[`, `]`,
  `{`, or `}`; within a bracket expression it may also quote `-`. Bracket expressions are
  nonempty positive sets of ASCII literals, ASCII ranges with literal endpoints, or the two
  admitted classes. Exclude nested brackets and POSIX named classes such as `[[:alpha:]]`;
- parse the pattern with neither inline nor external flags. Both anchors refer to the whole word.
  Reject malformed patterns and stacked or lazy quantifiers;
- a quantifier other than `?` applies only to a single character, escape or bracket expression,
  never to a group;
- at most one quantifier is unbounded (`*`, `+` or `{n,}`);
- its branching factor is at most 16. The branching factor is the product, over the pattern, of
  the number of branches of each alternation, 2 for each `?`, and `m - n + 1` for each `{n,m}`.

The subset closes the two ways a pattern could behave differently from its author's intent:

- **Backtracking.** A pattern whose every branch is anchored at the start, with one unbounded
  quantifier and a bounded
  branching factor, does work proportional to the word's length times its branching factor, so
  it cannot run away. That rules out the patterns behind catastrophic and polynomial
  backtracking: a quantified group (`^(a|aa)+$`, `^(a+)+$`), two overlapping unbounded
  quantifiers (`^-[a-z]*n[a-z]*$`), and unanchored patterns or branches, which try every start
  position (`^x|a*b` took 8.3 ms on a 4,096-character word; `^x|^a*b` took 0.003 ms).
- **Meaning.** The subset has the same meaning in JavaScript and in RE2, which the conformance
  oracle uses. It leaves out `.`, negated bracket expressions and the negated classes `\D`, `\W`
  and `\S`, which treat a carriage return, U+2028 and characters outside the Basic Multilingual
  Plane differently in the two engines; `\s`, whose whitespace set differs; and backreferences,
  lookaround, inline flags, named groups and `\b`. A class that needs "anything but" is spelled
  out (`[A-Za-z0-9_-]`).

The context has no raw command text, so `matches` only ever runs over resolved words, for example
`site.args.exists(a, a.static && a.text.matches("^repos/[A-Za-z0-9_.-]+/"))`.

## Authoring in celscript

A celscript rule source is one TypeScript file in celscript's snippet format: it exports the
`Context` type and default-exports one `expr<Context>(…)` call. The `Context` type is the one in
[rule context](rule-context.md), for the context version the rule targets.

```ts
import { expr } from "@mike-north/celscript-core";
import type { Context } from "./rule-context.ts";

export type { Context };

/** A raw GitHub API call through the gh CLI. */
export default expr<Context>(
  (ctx) =>
    ctx.site.name === "gh" &&
    ctx.site.args.length >= 1 &&
    ctx.site.args[0]?.static === true &&
    ctx.site.args[0].text === "api",
);
```

The source file carries the predicate only. The rule's name, action and message are data in the
[rule file](rule-file.md); the author writes those in JSON next to the source.

## Compiling a rule

Compiling turns a celscript source and a rule file without a predicate into a complete rule file.
The steps, in order:

1. Compile the source with the celscript compiler, declaring no extension packs
   (`compile(source, { fileName, packs: [] })`).
2. Stop on any diagnostic of severity `error`. Stop unless there is exactly one compiled zone and
   its `cel` is a string. Stop if the zone lists any required pack.
3. Write the zone's `cel` string to `predicate.cel`, the context version to `predicate.context`,
   and the provenance to `predicate.source`:

   ```json
   {
     "language": "celscript",
     "file": "gh-api-intent.ts",
     "sha256": "<SHA-256 of the source file, lowercase hex>",
     "compiler": "<compiler package version>"
   }
   ```

4. Run every [validation check](registration.md#checks) on the result. A compiled rule passes the
   same validation as any other rule; compiling without errors is not a substitute for it. In
   particular, celscript accepts `Math.*`, which the engine does not provide.

`predicate.source` is provenance for people. The engine never reads the source file it names, and a
missing or changed source file does not affect loading. **Proposed default:** command-steering
provides this as a `command-steering compile <source.ts> <rule.json>` command that writes
`<rule.json>` in place.

## Hand-written CEL

**Proposed default:** a rule file may carry hand-written CEL, with `predicate.source` set to
`{ "language": "cel" }`. It goes through exactly the same validation as compiled CEL: the type
check against the declared context version, the function list, the limits, pattern validation,
anchoring and wrapper-awareness. Nothing distinguishes the two at load time; provenance only says
who wrote the expression.

## The evaluator

**Proposed default:** the engine evaluates predicates with
[cel-js](https://github.com/marcbachmann/cel-js), a CEL implementation in JavaScript with no
runtime dependencies, published on npm as `@marcbachmann/cel-js`. It is pinned to an exact version
and bundled into command-steering's shipped artifacts.

cel-go compiled to WebAssembly, which celscript uses for its own conformance suites, is a
development-only test oracle. It never ships. Benchmark measurements of both evaluators are in the
[appendix](appendix-evaluator-measurements.md): a warm evaluation of five rules took about a
microsecond with cel-js, and a cold process with cel-js stayed near the cost of starting Node, where
the WebAssembly evaluator took several hundred milliseconds.

### Conformance gate

CI evaluates every construct celscript can emit for rule predicates with both cel-js and the oracle,
over the same contexts, and the results must agree. That gate defines the supported predicate
subset: the [environment](#the-cel-environment) lists only what passes it. A rule that uses a
function outside it fails `validate`. Upgrading the pinned cel-js version, or the bundled celscript
compiler, requires the gate to pass again.

The gate's corpus must include, at least:

- every function, macro and operator the environment lists, over static words, non-static words,
  `null` facts and empty lists;
- adversarial fact shapes: words whose text is `constructor`, `__proto__`, `prototype`, empty, or
  4,096 characters long; the largest contexts the [bounds](rule-context.md#bounds) allow, with
  `truncated` set; and maps with own keys named `constructor`, `__proto__` and `prototype`. The
  context has no such maps
  ([keys never come from the command](rule-context.md#keys-never-come-from-the-command)); the
  case stays as a regression guard;
- `exists` and `all` over an empty list literal (`[].all(x, x > 0)`), which cel-js rejects while
  the oracle answers, alongside the same macros over an empty list taken from the context, which
  both evaluators handle;
- for [regular expressions](#regular-expressions): every allowed construct over words that contain
  a carriage return, a line feed, U+2028, U+00A0 and a character outside the Basic Multilingual
  Plane. Check the 1,000 boundary in each counted form. Refusal cases include
  `^(a|a)+$`, `^(a|aa)+$`, `^(a+)+$`, `^-[a-z]*n[a-z]*$`,
  an unanchored `a*b`, an unanchored branch `^x|a*b`, `.`, `[^a]`, `\s`,
  `^[[:alpha:]]$`, and counts over 1,000 in each counted form (`^a{1001}$`, `^a{1001,}$`,
  and `^a{1000,1001}$`);
- for the [cost estimate](#cost): a string `+` with a word operand and an `in` against a
  256-element list, which must be estimated as described there;
- predicates at the cost budget, evaluated over the largest contexts the bounds allow, which must
  finish within the deadline on the CI machine at the 99th percentile;
- for [windows](rule-context.md#windows) and [long words](rule-context.md#long-words): each
  windowed or prefix-safe predicate over a site cut by the bound, compared with the same predicate
  over the uncut site, which must agree.

Known differences, all handled by the environment above: cel-js does not provide the global
`matches`, the three-argument `replace` or `charAt` (registered by the engine), cannot register the
namespaced `math.*` or `strings16.*` functions (not available), and rejects a comparison of an
integer literal with a double literal (`1 == 1.0`), which context fields, being dynamic, do not
trigger.

### Known evaluator issues

The cel-js issue tracker had 10 open issues when this draft was written. These are the ones that
touch rule predicates, and how the contract handles each:

| Issue                                                                                                                | Effect                                                                                                                                                                              | Handling                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| [#106](https://github.com/marcbachmann/cel-js/issues/106)                                                            | A macro over an empty list literal raises an error.                                                                                                                                 | In the gate corpus. A macro applied to an empty list literal fails `validate` (`cel/unsupported`).                                              |
| [#111](https://github.com/marcbachmann/cel-js/issues/111)                                                            | Map literals lose `constructor`, `__proto__` and `prototype` keys and turn integer and boolean keys into strings. A map in the input with an own `constructor` key raises an error. | The context has no command-derived keys. A map literal with a non-string key or one of those three keys fails `validate` (`cel/unsupported`).   |
| [#104](https://github.com/marcbachmann/cel-js/issues/104)                                                            | `has()` on a field of a map literal raises an error.                                                                                                                                | `has()` on a map literal fails `validate` (`cel/unsupported`). Predicates have no need for `has()` on context fields, which are always present. |
| [#112](https://github.com/marcbachmann/cel-js/issues/112)                                                            | A map literal with a repeated key keeps the last value instead of raising an error.                                                                                                 | A repeated map literal key fails `validate` (`cel/unsupported`).                                                                                |
| [#105](https://github.com/marcbachmann/cel-js/issues/105)                                                            | Integer overflow is not reported.                                                                                                                                                   | No effect on context facts, which are small counts and indexes.                                                                                 |
| [#101](https://github.com/marcbachmann/cel-js/issues/101), [#109](https://github.com/marcbachmann/cel-js/issues/109) | Cross-type equality ignores registered overloads; serialization mis-escapes some Unicode.                                                                                           | No effect: the engine registers no custom types and does not serialize expressions.                                                             |

Two behaviors that matter more are not tracked as issues: the missing global `matches`, `replace`
and `charAt`, handled by the [registered functions](#the-cel-environment), and a regular expression
that never finishes, handled by [isolation](#isolation-and-deadline). Recent issues are conformance
reports that had no response when this draft was written, so the contract assumes that any fix the
engine needs is carried as a local shim or patch, checked by the gate.

### Failure surface

cel-js reports every failure by throwing: a parse error, a type error (detected at evaluation), an
absent key or variable, and a runtime error such as division by zero or an index out of range. It
never returns a partial result. The engine catches every exception from parsing and evaluation, and
maps it to the [failure behavior](evaluation.md#failure-behavior): a rule that fails to parse is
refused, and a rule that raises an error for a site is [unchecked](evaluation.md#unchecked-rules)
for that site. CEL's `&&`
and `||` absorb an error on the side they do not need, so `false && site.args[5].static` is
`false`, not an error.

### Isolation and deadline

Neither evaluator limits the cost of one evaluation, and a JavaScript regular expression cannot be
interrupted from the same thread. **Proposed default:**

- every evaluation runs in a worker thread, never on the engine's main thread;
- the engine sends a decision's facts to the worker once per decision, not once per evaluation,
  and names the site each evaluation is for. Copying the largest context the bounds allow took a
  median of 12 ms with 4,096-character words, so transfer is never charged to an evaluation;
- each evaluation has a deadline of **5 ms**, measured by the main thread from when the worker
  acknowledges that it holds the decision's facts;
- when an evaluation passes its deadline, the engine abandons and terminates that worker, starts
  using a spare worker it keeps ready (sending it the facts first), and starts a new spare;
- the evaluation that timed out is retried once in the new worker. The decision record notes the
  retry (`retried: true`). Only when the retry also passes its deadline is the rule
  [unchecked](evaluation.md#unchecked-rules) for that site, with outcome `timeout`;
- the remaining candidates are evaluated in the new worker while the [engine budget](evaluation.md#deadline)
  lasts.

The [cost estimate](#cost) keeps a validated predicate's typical run under the deadline over the
largest context the bounds allow. A single slow run, from garbage collection or a loaded machine,
is absorbed by the retry; two in a row mean a much slower machine or an evaluator defect, not an
input the command chose. Either way, an input being too large, too complex or malformed is never a
cheaper way past a deny rule than satisfying it: that requirement is stated in
[evaluation](evaluation.md#unchecked-rules), and a timeout falls under it.

### Rule cache

**Proposed default:** reuse a parsed handle and validation results only for the same validation
inputs. The key includes the file's content digest, name and scope, the effective wrapper and
interpreter tables, dialect, the declared schema and context versions, and the validator build
(including the CEL environment, limits and synthetic corpus). Include resolved paths or other
configuration values wherever a validation check reads them. Validate against one snapshot.
Rescan and read the applicable rule and settings files when taking it. File metadata can guide
discovery but cannot substitute for content identity. A settings change invalidates the affected
validation keys, including refusals, even when no rule file changed.

Choose the mode from current settings. Compute readiness and other informational annotations each
time they are needed. A fresh `validate` and a daemon with the same inputs report the same
validation results. A configuration that fails to load follows
[registration's refusal rules](registration.md#what-refused-means).

## Shipping celscript

celscript, meaning its compiler and any evaluator pieces the engine needs, is a build-time
dependency of command-steering. It is bundled into command-steering's shipped artifacts. No
published command-steering package declares a runtime dependency that resolves from GitHub
Packages, so installing command-steering needs only the public npm registry. The cel-go
WebAssembly oracle is used only in development and CI.

Because the compiler is bundled, `command-steering compile` and `validate` work without the author
installing celscript. The authoring support (the `Context` type, editor plugin and ESLint plugin) is
for rule authors and is separate from what the engine runs.

**Follow-up (not part of this contract's implementation):** the release workflow's build will need
read access to GitHub Packages to fetch celscript at build time.
