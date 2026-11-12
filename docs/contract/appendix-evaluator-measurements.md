# Appendix: evaluator measurements

Benchmark measurements on one machine, recorded to inform the [evaluator](matching.md#the-evaluator)
choice. They are not guarantees and not release gates; repeat them with the real engine on
supported lower-end machines before setting a budget from them.

- **Machine:** Apple M5 Max, macOS (Darwin kernel 27.3.0), arm64.
- **Node:** v24.14.0.
- **Evaluators:** cel-js 8.0.0; cel-go v0.28.1 compiled to WebAssembly, as built for celscript's
  conformance suites.
- **Rules:** five predicates compiled from celscript sources by the celscript compiler 0.2.0: a
  deny on recursive `rm` of a path outside the repository, a nudge on `gh api`, a deny on
  `git -C`, a rule on `git stash` without a prior list, and an `exists` over the pipeline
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
| deny `git -C`              | 0.17 µs     | 0.54 µs     | 23.87 µs      | 171.92 µs     |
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

## Conformance

Of 34 cases compiled from celscript sources, cel-js agreed with the hand-derived expected value in
27 and cel-go in 33. The cel-js differences were the global `matches`, the three-argument
`replace`, `charAt`, `math.*` and a literal `int == double` comparison; the case both evaluators
failed read an absent context key. The [environment](matching.md#the-cel-environment) registers the
first three and excludes the rest, and the [rule context](rule-context.md) never omits a key.
