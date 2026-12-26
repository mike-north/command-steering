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
  [rule context](rule-context.md) for the context version the rule file declares. Registration
  applies a [schema-driven type check](registration.md#context-type-check) to both authored forms.
- **Standard functions and macros:** CEL operators, `size`, `in`, `has`, `all`, `exists`,
  `exists_one`, `map`, `filter`, and type conversions admitted by the
  [conformance gate](#conformance-gate). The string overloads are specified below.
- **Bindings:** `cel.bind`, which celscript uses for local constants, optional chaining and `??`.
- **Extensions:** Use the CEL string extension overloads listed below and the global
  `matches(string, string) -> bool`, which celscript emits for `matches(s, re)`.
- **Unavailable:** the math extension (`math.*`), the UTF-16 `strings16.*` extension,
  and overloads outside the supported subset. Calls to them fail validation (`cel/function`).
- **Result type:** `bool`. Any other result is refused at validation and treated as an evaluation
  error at run time.

A predicate cannot reach the filesystem, the clock, the network or process environment variables;
the context is everything it sees.

### String semantics

The reference is CEL with the cel-go string extensions used by the oracle. Every string is a
sequence of Unicode scalar values. Reject predicate literals containing unpaired surrogates
during validation (`cel/unsupported`) and apply the [context projection](rule-context.md) before
evaluation. Replace any native cel-js overload or operator whose result differs from the
reference, using a local patch where registration cannot replace it. Validation and
production evaluation use the same configured evaluator.

| Operations                                                   | Required result                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `size(s)`, `s.size()`                                        | Count Unicode code points. The native cel-js string overloads already do this. Context limits measured in UTF-16 code units are separate.                                                                                                                                                                  |
| `s.indexOf(needle[, from])`, `s.lastIndexOf(needle[, from])` | Return the zero-based code-point index or `-1` if absent. A nonempty needle with a negative offset is an error. An offset at or beyond the string length returns `-1`. An empty needle returns the supplied offset, or zero for forward search and the code-point length for backward search when omitted. |
| `s.substring(start[, end])`, `s.charAt(index)`               | Use code-point offsets. Substring is half-open and defaults its end to the string length. Negative, reversed, or out-of-range bounds are errors. At the string length, `charAt` returns the empty string.                                                                                                  |
| `s.lowerAscii()`, `s.trim()`                                 | Lowercase ASCII A–Z only. Trim Unicode White_Space, including U+0085 and excluding U+FEFF.                                                                                                                                                                                                                 |
| `s.split(separator[, n])`                                    | Split on the literal separator. With an empty separator, split between code points. A negative or omitted limit is unlimited, zero returns an empty list, and a positive limit keeps the unsplit remainder in its final entry.                                                                             |
| `s.replace(old, replacement, n)`                             | Replace up to `n` non-overlapping occurrences with literal replacement text. A negative limit replaces all, and zero returns the original. The empty needle matches at code-point boundaries, including both ends.                                                                                         |
| `contains`, `startsWith`, `endsWith`, `join`                 | Use literal string content. `join` takes a list of strings and an optional literal separator, which defaults to empty.                                                                                                                                                                                     |
| `matches(s, pattern)`, `s.matches(pattern)`                  | Both forms apply the same [pattern subset](#regular-expressions).                                                                                                                                                                                                                                          |
| String ordering with `<`, `<=`, `>`, or `>=`                 | Compare code points lexicographically, including across the Basic Multilingual Plane boundary.                                                                                                                                                                                                             |

For conversions with a string operand or result, v1 admits `string` from a string, bool, int
or uint, and `bytes` from a string. Refuse other such conversions, including any dynamically
resolved call that can select one of those excluded overloads. The rule subset has no need
for JavaScript numeric parsing or lossy decoding at predicate evaluation time.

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
million iterations. String functions over 4,096-character words took under 0.5 µs per call.
The measured factor-8 and factor-32 patterns took 0.8–1.6 µs per unit on a 4,096-character
word. The v1 cap is 16, and a `matches` call is charged twice its branching factor. At the
estimated 1 µs per cost unit, 4,000 units take about 4 ms, leaving 1 ms under the
[predicate attempt deadline](#isolation-and-deadline).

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

A pattern can test a string fact, for example a resolved word:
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

1. Compile with the bundled celscript compiler in its Node host, with an absolute source
   filename and no extension packs. Supply the declaration for the supported `matches` helper
   at the virtual builtins-module path beside the source. Other relative type imports resolve
   from the source file's directory. The bundled command uses this call, with `join` and
   `dirname` from `node:path`:

   ```ts
   const builtins = join(
     dirname(fileName),
     "node_modules",
     "@mike-north",
     "celscript-core",
     "builtins.d.ts",
   );
   const result = compile(source, {
     fileName,
     host: "node",
     packs: [],
     additionalFiles: {
       [builtins]:
         "export declare function matches(input: string, pattern: string): boolean;",
     },
   });
   ```

   The compiler's synthetic core declaration supplies `expr`. The virtual declaration supplies
   the builtins subpath used by the [Git example](examples/README.md#git-no-verify). This compiles
   without installing the core package in the rule source tree.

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

CI runs every supported construct against the production-configured cel-js evaluator and the
cel-go oracle over the same [typed contexts](#typed-oracle-input). Values and evaluation failure behavior must agree.
Excluded constructs are checked for refusal by `validate`. A change to the evaluator, its local
patches, the oracle or the bundled compiler requires the gate to pass again.

The gate's corpus must include, at least:

- every function, macro and operator the environment lists, over static words, non-static words,
  `null` facts and empty lists;
- the predicates of the four [examples](examples/README.md) as must-load cases: each must pass the
  [context type check](registration.md#context-type-check), including its `null` typing, and
  load;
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
- for [bounded evaluation](rule-context.md#bounded-evaluation), compare every established
  result with CEL on the full context. Include the [worked cases](examples/README.md#bounded-evaluation)
  for a skipped operand, a first-window lower bound, an omitted suffix, and an error absorbed
  across windows. Check that the suffix case is unchecked and that no skipped window is started;
- in the [full-path case](examples/README.md#full-path-anchors), check that the full index selects
  the rule and produces an exact match despite the word bound. Refuse anchor terms on reasons
  outside the [full-fact reason set](registration.md#anchoring).

The string corpus includes these pinned cases, plus the null-dependency preflight cases in
[registration](registration.md#synthetic-corpus):

| CEL expressions or inputs                                                              | Expected                                                                                                                                  |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `"a👋b".indexOf("b")`, `"👋b👋b".lastIndexOf("b")`                                     | `2` and `3`. Also test offset search with a nonempty needle at the length, a negative offset, and an empty needle with a supplied offset. |
| `"a👋b".substring(1, 2)`, `"a👋b".substring(2)`                                        | `"👋"` and `"b"`. Test reversed and out-of-range bounds as evaluation errors.                                                             |
| `"a👋b".charAt(1)`, `"a👋b".charAt(3)`, `"a👋b".charAt(4)`                             | `"👋"`, `""`, and an evaluation error.                                                                                                    |
| `size("a👋b")`, `"a👋b".size()`                                                        | Both return `3`.                                                                                                                          |
| `"ÄA".lowerAscii()`, `"\u0085x\u0085".trim()`, `"\uFEFFx".trim()`                      | `"Äa"`, `"x"`, and `"\uFEFFx"`.                                                                                                           |
| `"a👋b".split("")`, `"a👋b".split("", 2)`, `"a👋b".split("", 0)`                       | `["a", "👋", "b"]`, `["a", "👋b"]`, and `[]`.                                                                                             |
| `"👋".replace("", "-", -1)`, `"aba".replace("a", "$&", 1)`, `"a".replace("a", "b", 0)` | `"-👋-"`, `"$&ba"`, and `"a"`.                                                                                                            |
| `"a👋b".contains("👋")`, `"👋b".startsWith("👋")`, `"a👋".endsWith("👋")`              | All return true.                                                                                                                          |
| `["a", "👋"].join("-")`, `["a", "👋"].join()`                                          | `"a-👋"` and `"a👋"`.                                                                                                                     |
| `"\uE000" < "👋"`, `"a👋b".matches("^a")`, `matches("a👋b", "^a")`                     | All return true.                                                                                                                          |
| `string(12)`, `bytes("👋")`, `int("")`                                                 | `"12"`, UTF-8 bytes, and validation refusal, respectively.                                                                                |

The evaluator supplies missing overloads for global `matches`, counted `replace`, and
`charAt`. It replaces the incompatible index, split, case, trim and string-ordering behavior
before the gate runs. The gate checks the known literal int/double comparison difference as a
validation refusal (`cel/unsupported`).

### Typed oracle input

The [production context](rule-context.md#cel-integer-facts) gives cel-js signed CEL integers
for schema integer fields. The oracle must receive the same CEL values. Its input path uses
typed JSON solely for the development conformance gate. Encode each schema integer as a
tagged decimal string, for example `{"@type":"int","value":"1"}`. Encode it wherever it
occurs in the context, including lists and nested construct frames. The oracle input adapter
checks the type tag and signed 64-bit decimal range, and decodes directly to CEL `int` (or
Go `int64` in the activation). It rejects untagged numbers at integer fields. Other context
values keep their ordinary JSON shape. This encoding does not change the rule context schema.

On celscript main, `cel-eval-go` passes ordinary `json.Unmarshal` output from
`map[string]any` to evaluation. Untyped JSON numbers arrive as `float64`, and the existing
tagged bytes output is not an input decoder. The celscript oracle path
[needs typed input support](open-questions.md#follow-up) before it can satisfy the gate.

Include a fixture with `site.index`, `site.assignments`, and a pipeline frame's `stage`.
In a harness probe, verify that `type(fact) == int` and integer arithmetic give identical
results in both evaluators. Exercise the fields in `commands` and in nested frames as well. Compare CEL
values, including the result type where relevant, before any JSON output can erase a
numeric type distinction.

### Known evaluator issues

The cel-js issue tracker had 10 open issues when this draft was written. These are the ones that
touch rule predicates, and how the contract handles each:

| Issue                                                                                                                | Effect                                                                                                                                                                              | Handling                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [#106](https://github.com/marcbachmann/cel-js/issues/106)                                                            | A macro over an empty list literal raises an error.                                                                                                                                 | In the gate corpus. A macro applied to an empty list literal fails `validate` (`cel/unsupported`).                                            |
| [#111](https://github.com/marcbachmann/cel-js/issues/111)                                                            | Map literals lose `constructor`, `__proto__` and `prototype` keys and turn integer and boolean keys into strings. A map in the input with an own `constructor` key raises an error. | The context has no command-derived keys. A map literal with a non-string key or one of those three keys fails `validate` (`cel/unsupported`). |
| [#104](https://github.com/marcbachmann/cel-js/issues/104)                                                            | `has()` on a field of a map literal raises an error.                                                                                                                                | `has()` on a map literal fails `validate` (`cel/unsupported`). Context variants expose their fields through the documented discriminants.     |
| [#112](https://github.com/marcbachmann/cel-js/issues/112)                                                            | A map literal with a repeated key keeps the last value instead of raising an error.                                                                                                 | A repeated map literal key fails `validate` (`cel/unsupported`).                                                                              |
| [#105](https://github.com/marcbachmann/cel-js/issues/105)                                                            | Integer overflow is not reported.                                                                                                                                                   | Use checked CEL integer arithmetic. Include an overflowing signed expression in the gate and check for an evaluation error.                   |
| [#101](https://github.com/marcbachmann/cel-js/issues/101), [#109](https://github.com/marcbachmann/cel-js/issues/109) | Cross-type equality ignores registered overloads; serialization mis-escapes some Unicode.                                                                                           | No effect: the engine registers no custom types and does not serialize expressions.                                                           |

The [string semantics](#string-semantics) cover missing and divergent overloads.
[Isolation](#isolation-and-deadline) bounds evaluation of a regular expression that does not finish. Recent issues are conformance
reports that had no response when this draft was written, so the contract carries evaluator corrections as local patches checked by the gate.

### Failure surface

cel-js reports every failure by throwing: a parse error, a type error (detected at evaluation), an
absent key or variable, and a runtime error such as division by zero or an index out of range. It
never returns a partial result. The engine catches exceptions from parsing and evaluation.
A parse error refuses the rule. A runtime error that survives
[CEL absorption](rule-context.md#bounded-evaluation) leaves the rule
[unchecked](evaluation.md#unchecked-rules) for that site. For example,
`false && site.args[5].static` returns `false` without reading the index.

### Isolation and deadline

Neither evaluator limits the cost of one evaluation, and a JavaScript regular expression cannot be
interrupted from the same thread. **Proposed default:**

- every evaluation runs in a worker thread, never on the engine's main thread;
- the engine sends a decision's facts to the worker once per decision, not once per evaluation,
  and names the site each evaluation is for. Copying the largest context the bounds allow took a
  median of 12 ms with 4,096-character words, so transfer is never charged to an evaluation;
- each predicate attempt, including a window or retry, gets **5 ms** on a shared
  monotonic clock from the start of that attempt. The engine sends the attempt ID and
  the decision deadline. The worker reports the attempt ID and start time immediately
  before evaluating the predicate. The main thread enforces that
  attempt's deadline. The acknowledgement of context receipt starts no attempt timer;
- a worker starts an attempt only if its full 5 ms still fits in the remaining decision
  budget. Context transfer and waiting for a worker count against the decision budget.
  If the attempt cannot start with the full interval available, record `not-evaluated`;
- on timeout, the engine terminates the worker and transfers the facts to a spare. Retry
  the timed-out attempt once, with a fresh 5 ms, if that interval fits. Record
  `retried: true` when the retry starts. For a window attempt, restore the expression state
  and accumulator from the start of that window; completed windows stay complete.
  A second timeout leaves the site
  [unchecked](evaluation.md#unchecked-rules) with outcome `timeout`;
- the remaining candidates run while the [engine budget](evaluation.md#deadline) lasts.

For example, if facts arrive at 10 ms into the decision and a later window starts at
40 ms, that window's deadline is 45 ms. A window waiting to start at 97 ms of the
100 ms live budget is left `not-evaluated`.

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
