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

- **Variables:** `site`, `commands`, `uncertainties`, `cwd` and `environment`, typed as in the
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

The context is bounded too. **Proposed default:** when an input has more than 256 command sites, or
one site has more than 1,024 words, no rule is evaluated, the verdict is `continue`, and the
decision record says why. Two nested comprehensions over a bounded context stay cheap; the
[per-evaluation deadline](#isolation-and-deadline) covers the rest.

### Regular expressions

`matches` takes a pattern. **Proposed default:** every pattern is validated when the rule loads:

- it is a string literal in the predicate, never computed;
- it is at most 512 characters;
- it uses only literal characters, escapes of punctuation, `.`, the classes `\d` and `\w` and
  their negations, bracket expressions, the anchors `^` and `$`, alternation, capturing and
  non-capturing groups, and the quantifiers `*`, `+`, `?`, `{n}`, `{n,}` and `{n,m}` with `m` at
  most 1,000;
- no quantifier applies to a group that itself contains a quantifier.

This subset has the same meaning in JavaScript and in RE2, which the conformance oracle uses, so a
pattern behaves the same in tests and at run time. It excludes backreferences, lookaround, inline
flags, named groups and `\s`, whose definitions differ between the two, and the nested
quantifiers behind catastrophic backtracking. A pattern outside it fails validation
(`cel/pattern`).

The context has no raw command text, so `matches` only ever runs over resolved words, for example
`site.args.exists(a, a.static && a.text.matches("^repos/[^/]+/[^/]+/actions/"))`.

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
  very long; the largest contexts the [context bounds](#limits) allow; and maps with own keys named
  `constructor`, `__proto__` and `prototype`. The context has no such maps
  ([keys never come from the command](rule-context.md#keys-never-come-from-the-command)); the
  case stays as a regression guard;
- `exists` and `all` over an empty list literal (`[].all(x, x > 0)`), which cel-js rejects while
  the oracle answers, alongside the same macros over an empty list taken from the context, which
  both evaluators handle.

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
refused, and a rule that raises an error for a site contributes nothing for that site. CEL's `&&`
and `||` absorb an error on the side they do not need, so `false && site.args[5].static` is
`false`, not an error.

### Isolation and deadline

Neither evaluator limits the cost of one evaluation, and a JavaScript regular expression cannot be
interrupted from the same thread. **Proposed default:**

- every evaluation runs in a worker thread, never on the engine's main thread;
- each evaluation has a deadline of **5 ms**, measured by the main thread;
- when an evaluation passes its deadline, the engine abandons and terminates that worker, starts
  using a spare worker it keeps ready, and starts a new spare;
- the rule that timed out contributes nothing for that decision, and the decision record lists it
  with outcome `timeout`;
- the remaining candidates are evaluated in the new worker while the [engine budget](evaluation.md#deadline)
  lasts.

The validated subset and limits make a timeout unlikely; the deadline is what makes it harmless.

### Rule cache

**Proposed default:** the engine keeps one parsed handle per loaded rule, and reuses it for every
evaluation. A handle is invalidated when its file's device, inode, modification time or size
changes, and then only if the file's content hash also differs, so an atomic rename that writes the
same bytes does not reparse. When a changed file fails to load, the rule it held contributes nothing
and every other rule's handle stays as it was.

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
