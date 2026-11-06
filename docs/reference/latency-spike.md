Provenance: Command-steering latency spike report from the ai-plugins command-steering-latency-spike branch, measured November 6, 2026; retained verbatim below.

# Command-steering latency spike

Measured November 6, 2026, on branch `command-steering-latency-spike`, starting at
repository commit `b8fe843`. This is an implementation experiment for the supplied
handoff's §§3, 4, and 10/M1, not a product implementation or a final stack decision.

**Result:** fresh Node/WASM processes took about **51–54 ms median**. A resident
Node/WASM engine reached **3.5 ms median through a Go client**, while direct native
Go reached **3.1–3.2 ms**. The V8 module compile cache provided little improvement.
Starting the daemon on demand cost **57–73 ms median**. The measured six-hook subset
cost **141–142 ms median**; the actual ten configured Bash hooks cost **206–209 ms**.
These are process-to-response costs, before the agent host's own hook dispatch.

## Method and boundaries

Machine: Apple M5 Max, 18 physical/logical CPUs reported by `sysctl`, 128 GiB RAM,
macOS 27.2 build 26B123, arm64. Node **24.14.0**, TypeScript **5.9.3** with `strict`
and `noUncheckedIndexedAccess`, Go **1.26.3**, sh-ast **0.10.0**, jq **1.8.1**,
Python on PATH **3.15.2**, and Apple's Bash **3.2.57**. This was a shared working
machine, not an isolated benchmark host; a mid-sweep load-average observation was
12.12/6.81/6.09. Results should be repeated on supported lower-end machines before
setting a release gate. No CPU affinity, thermal control, or disk-cache flush was used.

`brew list hyperfine` reported no installed keg. Installing it would write outside
the worktree, contrary to this task's filesystem boundary, so the fallback was a
Go measurement loop run under `/usr/bin/time -l`. The loop uses Go's monotonic
clock around child startup through complete stdout receipt and process exit,
retaining sub-millisecond resolution. `/usr/bin/time` corroborates the entire sweep
(85.18 s real, 43.98 s user, 28.72 s system); its coarse printed precision is not
used to calculate individual percentiles. Build, setup, cache-directory deletion,
and daemon teardown are outside the individual timings. Cold startup itself is inside.

There are **40 observations per candidate per command**, 1,560 timed observations
plus five initial observations. Warm variants and commands were randomly interleaved
over 40 rounds after three `ls` warmups per variant. Cold-daemon, empty-cache, and
unreachable variants ran separately afterward. p50 is the mean of sorted values 20
and 21; p95 is nearest-rank value 38 of 40. No observations were discarded.

The input to every invocation is JSON on stdin:

```json
{"tool_name":"Bash","tool_input":{"command":"ls"},"cwd":"/tmp"}
```

The three command fixtures are:

1. `ls`.
2. `printf '%s\n' hello | sort | head -n 1 && (pwd; ls)` — three pipeline
   stages followed by `&&` and a subshell containing two simple commands.
3. A **40-line** heredoc script: opener `cat <<'DATA'`, 38 lines `rm find line N`
   for N=1…38, then delimiter `DATA`. The body deliberately resembles commands
   but must remain data. This measures a long heredoc, not 40 executable statements.

The sample commands are never executed. New probes read the payload, parse Bash
syntax, visit every simple command including command substitutions, extract static
program words, compare basenames against ten file-backed JSON rules, and emit one
hook JSON response. Static quoted program names are supported; dynamic names remain
unknown. The ten rules match these program names:

```json
["ls","cat","curl","find","rm","git","gh","dd","mkfs","fdisk"]
```

Rules are objects with a `program` field, loaded once per process. The daemon
amortizes this file read as well as WASM initialization. The other engines reread
the file on every invocation. Matching scans the ten rules for each discovered word.
Outputs for `ls` and the pipeline carry context `ls`; the heredoc carries `cat`:

```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"ls"}}
```

No `permissionDecision: allow` is emitted. A transport failure emits neutral `{}`
rather than a permission grant. The existing hooks emit nothing on these samples;
their output is checked separately. Thus the baseline measures the installed
chain's actual cost, not equivalent rule coverage or identical policy behavior.

This is deliberately less than the full §4 pipeline: no prefix unwrapping,
cwd tracking, path/symlink resolution, script-file recursion, rewrites, logging,
or host-specific adapter integration. The numbers establish a lower-cost M1-shaped
steel thread; they do not prove the eventual M3 pipeline meets its budget.

## Results

All cells are **p50 / p95 milliseconds**, rounded to two decimals. Each successful
new-engine result was checked for valid JSON, `PreToolUse`, and the expected context.

| Candidate and state | `ls` | Pipeline + subshell | 40-line heredoc |
| --- | ---: | ---: | ---: |
| A: Node, fresh process/WASM each time | 50.85 / 55.20 | 53.70 / 56.94 | 51.77 / 55.40 |
| A: Node, populated V8 module compile cache | 50.46 / 54.67 | 53.70 / 58.64 | 50.88 / 54.47 |
| A: Node, empty compile cache before each call | 53.83 / 58.01 | 57.17 / 59.41 | 55.89 / 60.21 |
| B: resident Node + bare Bash/`nc` | 5.96 / 7.23 | 6.18 / 7.76 | 6.21 / 7.32 |
| B: resident Node + Bash/`nc` startup/fallback wrapper | 10.64 / 11.79 | 10.97 / 12.50 | 10.87 / 12.32 |
| B: resident Node + Go client | 3.48 / 4.07 | 3.50 / 4.78 | 3.46 / 3.87 |
| B: daemon absent, Bash wrapper auto-starts | 71.98 / 75.34 | 72.90 / 75.12 | 72.65 / 74.18 |
| B: daemon absent, Go client auto-starts | 62.72 / 75.03 | 58.98 / 62.00 | 56.96 / 77.40 |
| B: unreachable, Bash wrapper, auto-start disabled | 9.31 / 10.01 | 9.39 / 10.34 | 9.18 / 9.71 |
| B: unreachable, Go client, auto-start disabled | 2.64 / 3.04 | 2.62 / 2.88 | 2.75 / 3.03 |
| C: native Go, fresh process each time | 3.17 / 3.57 | 3.15 / 3.66 | 3.14 / 3.93 |
| D: six-hook steering/guard subset, sequential | 141.32 / 156.63 | 141.14 / 152.64 | 141.89 / 155.29 |
| D: all ten explicitly configured Bash hooks, sequential | 206.47 / 241.67 | 208.72 / 240.15 | 206.71 / 221.31 |

“Warm” here means filesystem/runtime caches are warm; every A and C sample still
starts a new process. A still instantiates a new WASM module on every call. For B,
warm means the same process, rules, and WASM instance remain resident. Cold B means
the socket, startup lock, and service are absent before **every** measurement; the
client starts the service and waits for the response. The daemon parses `true`
before listening, so service readiness includes actual parser initialization.
Successful cold calls were verified as real engine responses, not `{}` fallbacks.

Before warmup, single `ls` observations were Node **51.95 ms**, empty-cache Node
**55.89 ms**, Go **9.05 ms**, six hooks **281.61 ms**, and ten hooks **351.00 ms**.
These are single pre-sweep observations, after correctness testing, not statistically
measured OS-cold performance. In particular, the large first baseline samples
should not replace the repeated-run table.

On warm `ls`, native Go and the Go-client daemon are about **45×** and **41×**
faster than the six-hook subset. The approximately **0.3 ms** median difference
between those two options is small relative to their different maintenance and
lifecycle costs. Warm Node is about **2.8×** faster than six hooks. “Tens of
milliseconds” needs a concrete acceptance threshold: A is approximately 50–60 ms,
B warm and C are comfortably below 10 ms, and B cold is approximately 53–90 ms in
the observed samples. None of these numbers establishes an end-to-end host budget.

### Baseline inventory discrepancy

There are **three**, not six, `/Users/mnorth/.claude/hooks/steer-*.sh` files in this
snapshot. The user settings contain **ten** hooks under the explicit `Bash` matcher.
To preserve a useful six-hook comparison without silently inventing six matching
filenames, the six-hook subset is these actual scripts, in configured relative order:

1. `deny-no-verify.sh`
2. `steer-gh-api-to-toolsmith.sh`
3. `steer-rm-to-safe-tools.sh`
4. `deny-rg-exec.sh`
5. `steer-find-to-rg.sh`
6. `hc-run-agent-to-herdr-agent.sh`

The last, `steer-rm`, and `steer-find` call the shared `command_words.py` lexer on
these samples; `steer-gh-api` uses its regex fast path. These are not six Python
parses. The ten-hook comparison additionally includes `ensure-gitignore-local.sh`,
`hunk-guard.sh`, `rust-cargo-bash.sh`, and `gh-write-org-allowlist.py`, inserted in
their actual configured positions. Each script gets the same complete payload on
fresh stdin and runs as its own executable, preserving its shebang and PATH.
The working directory is the spike directory; payload `cwd` remains `/tmp`.
`TMPDIR` points inside scratch. None of these samples enters a hook's mutation path.

The timing intentionally follows the requested **sequential** model. It excludes
matcherless/global, plugin, and project hooks, and is not a measurement of the
host's actual scheduling, concurrent dispatch, or total installed hook overhead.

## Parser API and dependency facts

Inspection of the installed package's `package.json` found root exports mapping
types to `dist/sh-ast.d.ts` and runtime to `dist/index.js`, plus `sh-ast/analyze`.
The probe uses **`import { parseSync, walk } from 'sh-ast'`**. There is no assumed
named `parse` export. `parseSync(command)` returns the synchronous syntax `File`;
`walk(tree, callback)` traverses syntax nodes in TypeScript, including nested
`CallExpr` nodes. The callback returns `true` and handles null exit callbacks.
Program words come from `CallExpr.Args[0].Parts`, with `Lit`, `SglQuoted`, and
static `DblQuoted` handling. The probe does not use the higher-level analyze export.

`dist/wasm-instance.js` lazily reads `shim/sh-ast.wasm`, constructs
`WebAssembly.Module` and `WebAssembly.Instance`, starts the Go runtime, and caches
the instance in a module singleton. That reuse helps a daemon, not successive
processes. Parsing crosses the package's syntax transport; traversal of returned
records is local TypeScript.

The supplied shim `go.mod` actually reads `module eslint-sh-shim`, `go 1.26.5`, and
`require mvdan.cc/sh/v3 v3.13.1`, with **no fork replacement**. Upstream v3.13.1
was fetchable and was used directly. Local Go is 1.26.3, so the independent probe
module declares that toolchain rather than copying the shim's higher minimum.
Native parsing uses `syntax.NewParser(syntax.Variant(syntax.LangBash))`,
`Parser.Parse`, and `syntax.Walk`. Both implementations passed the same outcome
corpus; this does not establish full sh-ast/sh-analysis semantic equivalence.

### Compile cache and snapshot experiment

`NODE_COMPILE_CACHE=<scratch directory>` was tested both populated and freshly
deleted. For `ls`, its populated median improved only 0.39 ms; pipeline medians
were effectively identical and cached p95 was worse. There is no useful budget
change demonstrated here. The cache contained 73,188 bytes after the experiment.
Node 24 documents this feature as a cache for JavaScript/ESM/TypeScript compilation;
the observed sh-ast loader constructs its WASM module explicitly, so this experiment
does not persist the live WASM instance between processes. See the version-specific
[Node module-cache documentation](https://nodejs.org/download/release/v24.14.0/docs/api/module.html#module-compile-cache).

The direct snapshot attempt was:

```sh
node --snapshot-blob=snapshot.blob --build-snapshot out/hook.js
```

It failed before producing a usable snapshot: `SyntaxError: Cannot use import
statement outside a module`, at the compiled ESM entrypoint. Node's snapshot builder
documents a single-entrypoint model without arbitrary userland module loading and
suggests bundling first. Bundling and demonstrating serialization of the initialized
Go/WASM runtime were not attempted; there is **no measured working snapshot
candidate**, and this failure does not prove every bundled snapshot strategy is
impossible. See the [Node 24 snapshot limitations](https://nodejs.org/download/release/v24.14.0/docs/api/cli.html#--build-snapshot).

## Deployment sizes

Sizes are file bytes, not gzip estimates or resident memory. No bundled/minified
artifact was produced; TypeScript compiled to ESM JavaScript.

| Artifact | Bytes | Meaning |
| --- | ---: | --- |
| A: compiled core + hook entrypoint | 2,887 | Probe code, excluding parser and runtime |
| B: compiled core + daemon entrypoint | 3,604 | Server code, excluding parser and runtime |
| sh-ast installed package, all files | 5,449,067 | Includes declarations/maps and analyze export |
| sh-ast WASM asset alone | 4,607,341 | Included in package total |
| Go socket client, stripped | 2,408,706 | Transport only; no parser/rule implementation |
| Native Go probe, stripped | 2,519,954 | Parser + JSON rules + response |
| Existing Node executable | 119,133,456 | Runtime prerequisite for A and B, not bundled |
| Existing `/usr/bin/nc` | 268,960 | System dependency of shell client |
| Existing `/bin/bash` | 1,961,872 | System dependency of shell client and baseline |

Go builds used `CGO_ENABLED=0 go build -trimpath -ldflags='-s -w'`. They require no
Go installation at invocation time. On **Darwin**, `otool -L` still reports
`libSystem.B.dylib` and `libresolv.9.dylib`; these are self-contained Go executables
with system-library dependencies, not literally fully static Mach-O files.
Linux fully static linking and other platforms were not measured.

## Correctness, failure behavior, and pitfalls

The scratch corpus was written and run before the probes existed: execution tests
failed on missing Node/Go entrypoints. Transport tests likewise failed before the
runner/client binaries existed. The completed probes pass **21 tests**: command-word
discovery, matching outputs, command substitution, assignment-only commands,
quoted text and heredoc non-matches, malformed JSON/syntax, absent daemon, successful
auto-start, and failed auto-start. TypeScript strict compilation also passes.
Every timed result was checked; the baseline's expected no-output/zero-exit path
was checked for every script. An additional report audit checks all 39 percentile
pairs against full-precision JSONL observations. These are probe tests, not product
or live-host tests.

Transport uses a relative Unix socket path `daemon.sock` inside scratch. A relative
path avoids Unix socket pathname-length limits imposed by long worktree paths.
EOF terminates the request; the server keeps the receive half closed while sending
one response and then closing the connection. Correct half-close handling matters:
waiting for a newline or leaving the response connection open would measure a
timeout rather than a round trip. Existing macOS `nc -U -w 1` was sufficient;
`socat` was absent and was not installed.

The bare shell path is just Bash invoking `nc`; it has no startup/failure wrapper.
The fuller shell variant captures stdin, tries `nc`, uses an exclusive lock to
start Node on a miss, polls for readiness, and emits `{}` for an empty response.
This explains its extra roughly 5 ms. It **does not validate nonempty replies**.
Its `nc` calls have a one-second timeout and its 100 readiness attempts use 5 ms
sleeps, but that is not a strict total deadline: process overhead and repeated
stalled connections can compound. With Node deliberately unavailable, one fault
test returned neutral JSON in **1,198 ms**. That is failure evidence, not a p95.

The Go client owns only transport. It half-closes writes, caps replies at 1 MiB,
checks JSON validity, and uses a **650 ms total request/startup deadline** with short
connect attempts. A deliberately unavailable Node executable returned `{}` in
**657 ms** in one fault test. Those bounded startup failures are far slower than
the no-autostart unreachable rows; the latter measure immediate neutral fallback
when a socket is simply absent. JSON validity is not full hook-schema validation.

Neither daemon probe is production lifecycle management. Startup locks can become
stale, a dead service can leave a socket file, the shell wrapper accepts malformed
nonempty replies, and service identity, socket permissions/authentication, concurrent
restart races, rule reloads, version skew, stdout contamination, and stale-lock
recovery remain unproven. The service is single-process and handles parsing
synchronously; saturation and concurrent-client tail latency were not measured.
No fully initialized snapshot, Codex trust dialog, Claude/Codex plugin installation,
or model-visible nudge delivery was demonstrated.

## Recommendation for the architecture lead

The trust-review premise below comes from **handoff §8**: changing a bundled hook
script triggers Codex plugin trust review, while ordinary rule changes should ship
as data. This spike did not exercise that UI or verify how it hashes binaries,
imports, daemon payloads, or rule files. A stable launcher must not be treated as
proof that changing its executable dependencies avoids review.

| Candidate | One TypeScript shell-analysis implementation | Codex trust-review implications | Fail-open robustness and recommendation |
| --- | --- | --- | --- |
| A: per-call Node, including compile cache | Keeps sh-ast → sh-analysis and rule evaluation together in TypeScript; no second analysis implementation. | Stable compiled entrypoint plus data rules is the simplest packaging story. Engine/script updates still need review under the handoff premise; dependency scope must be verified. A compile cache does not change that boundary. | No service lifecycle or IPC failure surface. Probe catches malformed payloads and syntax; module/rule-load failures still depend on host error handling. Retain if a measured 50–60 ms engine budget is acceptable after adding real analysis/adapters. Compile cache is optional, not a demonstrated solution to startup cost. |
| B: resident Node with Bash/`nc` or Go client | Keeps all shell analysis and policy in the same TypeScript implementation. Go client duplicates transport only. | A stable tiny hook client and data rules can reduce launcher churn, but daemon code/version changes are executable changes, not rule-data updates. Verify the host's actual trust treatment; do not use indirection to evade review. | Best measured path for retaining TypeScript with low warm latency: Go client about 3.5 ms. Costs a service and a roughly 57–73 ms cold median. Prefer evaluating the Go transport over Bash for bounded deadlines/validation, while explicitly budgeting lifecycle, identity, restart, and reload work. |
| C: native Go | Reuses the same upstream parser lineage, but cannot directly reuse a TypeScript sh-analysis implementation. Canonicalization, wrappers, cwd/path semantics, and policy interpretation would need a Go implementation or generated/shared contracts with parity tests. Sharing AST syntax alone does not eliminate duplicated semantics. | A stable binary and data rules separate engine updates from rule edits conceptually. Binary-update trust behavior must be verified; a wrapper does not make changed native code “data.” | Lowest measured process cost, about 3.2 ms, and no daemon lifecycle. Strong latency/headroom option if analysis duplication is acceptable. Define neutral behavior for missing rules, parser/internal errors, and stdout before treating the probe as robust. |
| D: existing sequential hooks | Already mixes Bash, regex, and a separate Python lexer; continuing it does not establish one TypeScript analysis implementation. | Multiple mutable scripts mean multiple executable changes to review if packaged for Codex; these were user-level Claude hooks, not a tested Codex plugin. | Remains the measured baseline, with substantially higher overhead and inconsistent per-hook error policies. Its successful no-match path is not evidence of uniform fail-open behavior. |

Bring **A, B with Go transport, and C** to the stack decision with an explicit
per-invocation and cold-start budget. B and C have similar warm latency here; their
decisive difference is preserving TypeScript analysis versus avoiding a service.
A buys operational simplicity at roughly 50 ms of startup-inclusive cost. Before
choosing, the architecture lead should weigh actual sh-analysis semantics and
Codex trust behavior against those costs, then repeat the selected steel thread
with real host adapters, rule reloads, lifecycle faults, and the intended analysis.
**No final stack is selected by this report.**

## Local receipts and reproduction

All probes, dependencies, raw samples, and logs remain under ignored
`scratch/latency-spike/`; `scratch/` was already in the tracked `.gitignore`.
Only this report is intended for the commit. No product source or host configuration
was changed, and no sample shell command was executed.

Files include `core.ts`, `hook.ts`, `daemon.ts`, `native.go`, `client.go`,
`runner.go`, `contract.test.ts`, `transport.test.ts`, `rules.json`, `fixtures.json`,
`red.txt`, `transport-red.txt`, `final-tests.txt`, `results.jsonl`, `summary.txt`,
`sweep.txt`, `sweep-time.txt`, and `snapshot-error.txt`. Scratch sources are deliberately
uncommitted, so these commands depend on this retained local worktree:

```sh
cd scratch/latency-spike
./node_modules/.bin/tsc
env GOTOOLCHAIN=local GOPATH="$PWD/go-path" GOCACHE="$PWD/go-cache" \
  GOTMPDIR="$PWD" CGO_ENABLED=0 \
  go build -mod=mod -trimpath -ldflags='-s -w' -o native native.go
env GOTOOLCHAIN=local GOPATH="$PWD/go-path" GOCACHE="$PWD/go-cache" \
  GOTMPDIR="$PWD" CGO_ENABLED=0 \
  go build -trimpath -ldflags='-s -w' -o client client.go
env GOTOOLCHAIN=local GOPATH="$PWD/go-path" GOCACHE="$PWD/go-cache" \
  GOTMPDIR="$PWD" CGO_ENABLED=0 \
  go build -trimpath -ldflags='-s -w' -o runner runner.go
env SPIKE_NODE=/Users/mnorth/.nodenv/versions/24.14.0/bin/node \
  /Users/mnorth/.nodenv/versions/24.14.0/bin/node \
  --test out/contract.test.js out/transport.test.js
env SPIKE_NODE=/Users/mnorth/.nodenv/versions/24.14.0/bin/node \
  /usr/bin/time -l ./runner > sweep.txt 2> sweep-time.txt
```

SHA-256 receipts for the measured artifacts:

```text
results.jsonl  f12ea2a9c18df740df89db8c9d150bc0953f9b4bf42cac88c6687a2415011504
runner.go      44683b5b105e65cb42bf6b3b70450d99c7a3cd2300ca1f93c0e83f72bb139aa4
core.ts        cde2f2aa752f7576b9b78c839baea4c657d6151be36e50897ddc5267cc966933
native.go      e1f9a293a372c6d348e46f232290069ddfdd3331b60747476a620686faf80f63
client.go      44372c504fa1c8e010f3570a46bf02226565052874365811424b88703e42cf20
sh-ast.wasm    e72e5dd7d80e4dabfa44035330440389aac64ebbd8d0b2d18969b49b51bd33bc
rules.json     9d0adf93f09150577d209525ee6b295abbaa5df312dfec3db6332d5d6f008814
```
