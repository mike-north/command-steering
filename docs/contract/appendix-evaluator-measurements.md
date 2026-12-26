# Appendix: evaluator measurements

Benchmark measurements on one machine, recorded to inform the [evaluator](matching.md#the-evaluator)
choice. They are not guarantees and not release gates; repeat them with the real engine on
supported lower-end machines before setting a budget from them.

- **Machine:** Apple M5 Max, macOS (Darwin kernel 27.3.0), arm64.
- **Node:** v24.14.0.
- **Evaluators:** cel-js 8.0.0; cel-go v0.28.1 compiled to WebAssembly, as built for celscript's
  conformance suites.
- **Rules:** five predicates compiled from celscript sources by the celscript compiler 0.2.0: a
  deny on recursive `rm` of a path outside the repository, a nudge on `gh api`, a deny on a git
  global option, a rule on `git stash` without a prior list, and an `exists` over the pipeline
  stages of a command (`curl` piped into a shell). The fact object was a plausible parsed command,
  not the [rule context](rule-context.md) of this contract; shapes are comparable in size.

## Warm path

One long-lived Node process with the evaluator loaded and the rules parsed. 20,000 iterations per
rule (10,000 for all five) after 3,000 warmup iterations. The cel-go figures include serializing
the facts to JSON and the WebAssembly round trip, which is how an engine would call it.

| Rule                       | cel-js p50  | cel-js p99  | cel-go p50    | cel-go p99    |
| -------------------------- | ----------- | ----------- | ------------- | ------------- |
| deny recursive `rm`        | 0.42 µs     | 0.75 µs     | 23.67 µs      | 140.46 µs     |
| nudge `gh api`             | 0.17 µs     | 0.29 µs     | 24.21 µs      | 151.46 µs     |
| deny a git global option   | 0.17 µs     | 0.54 µs     | 23.87 µs      | 171.92 µs     |
| `git stash` without a list | 0.21 µs     | 0.29 µs     | 20.25 µs      | 141.88 µs     |
| `exists` over stages       | 0.42 µs     | 0.54 µs     | 29.58 µs      | 174.71 µs     |
| **all five, per command**  | **1.29 µs** | **1.46 µs** | **134.37 µs** | **451.79 µs** |

Single outliers reached 194 µs for cel-js and 9.4 ms for cel-go. Parsing one rule (2,000
repetitions of distinct text) took 4.46 µs median and 29 µs p99 with cel-js, and 382 µs median and
1,019 µs p99 to compile with cel-go. With cel-js, evaluating through a kept parsed handle took
0.62 µs where evaluating from text took 6.42 µs, because the text form parses on every call.

## Cold path

A fresh Node process that loads the evaluator, parses or compiles one rule and evaluates it once,
measured as wall time over 30 runs after discarding the first three, interleaved.

| Path                                   | min      | p50          | p95      | max      |
| -------------------------------------- | -------- | ------------ | -------- | -------- |
| `node -e 0`, for comparison            | 24.3 ms  | 28.0 ms      | 34.2 ms  | 50.6 ms  |
| cel-js: start, load, parse, evaluate   | 42.1 ms  | **51.2 ms**  | 70.2 ms  | 85.9 ms  |
| cel-go: start, load, compile, evaluate | 274.5 ms | **418.5 ms** | 726.2 ms | 760.0 ms |

Loading and instantiating the cel-go module took 79–93 ms, and its first compile 38–45 ms.

## Size

| Evaluator | Shipped size                                                                  |
| --------- | ----------------------------------------------------------------------------- |
| cel-js    | 82.6 KB minified bundle (23.8 KB gzip); no runtime dependencies               |
| cel-go    | 22,750,926-byte WebAssembly module (4,199,148 bytes gzip) plus a 17 KB loader |

## Runaway cost

| Probe                                                      | cel-js                               | cel-go (WebAssembly)              |
| ---------------------------------------------------------- | ------------------------------------ | --------------------------------- |
| `matches("^(a+)+$")` over 40 `a` characters and `!`        | did not return within 8 s            | `false` in 695 ms, including load |
| Two nested `exists` over 2,000 elements (4×10⁶ steps)      | 1.5 s                                | did not return within 8 s         |
| Three nested `exists` over 2,000 elements                  | did not return within 8 s            | did not return within 8 s         |
| Terminating a worker during the first probe, 100 ms budget | stopped about 70 ms after the budget | not measured                      |
| Starting a worker                                          | about 16 ms                          | not measured                      |

These probes are why the contract validates patterns, limits nesting and the size of the context,
and runs every evaluation in a worker with a deadline.

## Iteration cost

Measured separately, on the same machine model under macOS 27.3 with Node v24.14.0 and cel-js
8.0.0, to set the [cost budget](matching.md#cost) and the [context bounds](rule-context.md#bounds).
Each figure is the median of seven runs after three warmup runs, in one process, over contexts
shaped like this contract's rule context with words of 8 characters unless stated.

| Predicate and input                                                    | Iterations | Median   | Per iteration |
| ---------------------------------------------------------------------- | ---------- | -------- | ------------- |
| `site.args.exists(a, …)`, 128 arguments                                | 128        | 0.015 ms | 0.11 µs       |
| `commands.exists(c, c.args.exists(a, …))`, 64 sites × 128 arguments    | 8,192      | 0.91 ms  | 0.11 µs       |
| `site.args.exists(a, site.args.exists(b, …))`, 64 arguments            | 4,096      | 0.77 ms  | 0.19 µs       |
| `site.args.exists(a, site.args.exists(b, …))`, 128 arguments           | 16,384     | 3.49 ms  | 0.21 µs       |
| `site.args.exists(a, site.args.exists(b, …))`, 256 arguments           | 65,536     | 34.9 ms  | 0.53 µs       |
| `commands.exists(c, c.args.exists(a, …))`, 256 sites × 1,024 arguments | 262,144    | 103 ms   | 0.39 µs       |
| `site.args.exists(a, site.args.exists(b, …))`, 1,024 arguments         | 1,048,576  | 793 ms   | 0.76 µs       |
| `matches` with a 1-branch pattern, 128 arguments of 4,096 characters   | 128        | 0.024 ms | 0.19 µs       |
| `contains`, 128 arguments of 4,096 characters                          | 128        | 0.041 ms | 0.32 µs       |

Cost per iteration grows with the size of the lists, so the larger contexts that earlier drafts
allowed are both slower per step and much larger in steps.

Patterns, timed in plain V8 on one word, best of five runs:

| Pattern and word                                                        | 1,024 characters | 4,096 characters |
| ----------------------------------------------------------------------- | ---------------- | ---------------- |
| `^-?[a-z]?[a-z]?n*x` (branching factor 8) over `n…`                     | 4.3 µs           | 12.9 µs          |
| `^-[a-zA-Z]*n[a-zA-Z]*$`, two overlapping unbounded quantifiers, `-n…!` | 443 µs           | 6.94 ms          |
| unanchored `a*b` over `a…`                                              | 0.64 ms          | 8.27 ms          |
| unanchored `[a-z]*[0-9]*!` over `a…`                                    | 0.62 ms          | 20.5 ms          |

The v1 [pattern subset](matching.md#regular-expressions) caps the branching factor at **16**.
For example, `^(?:ab|cd)?[a-n]?[a-n]?n*x` has factor 16. The original stress test used one
more optional `[a-n]?`, giving factor 32. That out-of-subset pattern measured 7.8 µs and
25.6 µs at the two lengths. The last three rows also fall outside the subset, and their
measured cost grows with the square of the word's length.

Further runs on the same machine, Node and cel-js version, timed per evaluation over repeated runs
after warmup, for the [cost estimate](matching.md#cost) and the
[deadline and retry](matching.md#isolation-and-deadline):

| Predicate or operation                                                                        | Runs | p50     | p99    | Max    |
| --------------------------------------------------------------------------------------------- | ---- | ------- | ------ | ------ |
| `exists` over 127 words of 4,096 characters, body `size(a.text + a.text) < 0`                 | 200  | 3.4 ms  | 40 ms  | 63 ms  |
| The same with 40 operands to `+`                                                              | 30   | 161 ms  | 446 ms | 446 ms |
| `exists` over 127 words, body `a.text in [256 string literals]`                               | 200  | 0.39 ms | 2.0 ms | 3.3 ms |
| `exists` over 128 words of 4,096 characters, `matches` with branching factor 15 (3,968 units) | 500  | 0.45 ms | 1.8 ms | 28 ms  |
| `structuredClone` of 64 sites × 128 words of 20 characters                                    | 50   | 2.4 ms  | 2.9 ms | 2.9 ms |
| `structuredClone` of 64 sites × 128 words of 4,096 characters                                 | 10   | 12 ms   | 98 ms  | 98 ms  |

String `+` copies its operands, which is why the cost estimate charges it by operand size. The
regular-expression row is the estimate working as intended at the median and 99th percentile, with
single outliers well above the deadline. In plain V8 on one 4,096-character word, `^x|a*b`, whose
second branch is unanchored, took 8.3 ms, and `^x|^a*b` took 0.003 ms.

## Conformance

Of 34 cases compiled from celscript sources, cel-js agreed with the hand-derived expected value in
27 and cel-go in 33. The cel-js differences were the global `matches`, the three-argument
`replace`, `charAt`, `math.*` and a literal `int == double` comparison; the case both evaluators
failed read an absent context key. These are measurements of the initial corpus. The
[conformance gate](matching.md#conformance-gate) tests the production-configured evaluator,
including code-point string semantics and the overloads it replaces. The
[rule context](rule-context.md#fields) defines which keys each object variant supplies.
