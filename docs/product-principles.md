# Product principles

Command-steering intercepts an AI coding agent's shell commands at `PreToolUse` and helps it choose a better next action. A nudge lets the command proceed with advice. A rewrite supplies a canonical form, normally by declining the attempt and asking the agent to resubmit. A block stops the attempt and supplies an exit: another tool, a justified retry, a different command shape, or a decision reserved for the human.

These principles govern the product and its implementation. The [integration guide](integration-guide.md) describes the complete customer journey; scope is derived from what that journey needs. Brainstorm sequencing and older permission-layer designs do not define delivery scope.

## What we solve for

The human operator chooses the working conventions, approves autonomous tools, and bears the cost of interruptions. The agent is a second audience: it must understand feedback without prior knowledge of this plugin. A matched rule is useful only when the agent can respond appropriately and continue the authorized task.

Success means agents choose the intended alternatives, preserve task outcomes, and need fewer repeated redirects and human interventions. Count correct responses to steering, unnecessary blocks, repeated justifications, and added latency. A growing redirect count can indicate that agents cannot discover the better tool; it is not inherently success.

### Every block points somewhere

A block names the rule, explains the concrete concern, and gives at least one relevant next action. Hard denies tell the agent what to stop, what to report to the human, and whether independent work can continue. Justified blocks explain the alternative and carry a complete retry form. Blocks requiring agent-driven rewrites describe the desired shape and any permitted justification exit.

The message teaches its own syntax. A fresh agent must be able to copy the shown command and supply a substantive reason without searching documentation. Justifications identify the rule they address; marker text inside strings or heredoc data is not a justification. Comments never override hard denies or unrelated rules. The integration guide defines the chosen comment convention and examples.

A runnable redirect must match a form the operator has actually granted. Merely naming an installed tool does not establish permission; without a verified grant, offer a tool pointer rather than promise a preapproved invocation. When coverage is partial, describe the covered subset and the remaining gap rather than claiming a full substitution. Unknown argument values must not become fabricated runnable commands. These safeguards are retained from the superseded ai-plugins design notes, without inheriting their permission model.

The predecessor dotfiles bypass gate demonstrates second-attempt friction and audit records, not syntax we must preserve. The predecessor raw-text ripgrep guard illustrates why heredoc non-matches belong in the corpus. Neither its security-boundary claim nor regex fallback defines this product.

For unattended work, prefer a denial with useful routing over an interactive `ask` that can stall indefinitely. Stop-and-report is an intentional exit. Human approval integrations must be explicit choices with bounded waits, rather than assumptions embedded in ordinary rules.

## What we are not solving for

We provide guardrails for cooperative agents sharing the operator's environment. We explicitly do not solve for:

- Sandboxing or guaranteed command safety.
- Containment of hostile agents.
- Obfuscation chasing across encoded or dynamically constructed equivalents.
- Replacement of host permissions.
- Tool vetting; see the fenced [ecosystem map](../AGENTS.md#ecosystem-map).
- Async approval.

A justified retry removes only the named steering objection; it neither grants host permission nor proves safety. A hard deny means this plugin offers no agent-controlled exception, not that the environment makes circumvention impossible.

## How we build

### Ownership and boundaries

The [design notes](reference/brainstorm-2026-11.md) supply exploration and host research, not a specification; the fenced [ecosystem map](../AGENTS.md#ecosystem-map), TypeScript architecture, and journey-first planning decisions govern where it differs.

See the fenced [ecosystem map](../AGENTS.md#ecosystem-map) for ownership and contribution boundaries. The engine, rule schema, outcome corpus, and plugin packaging are versioned and tested together. Rule instances are data with stable identities and independently expressed matchers and actions; changing advice must not require editing a hook script. Data must not disguise executable updates or evade host trust review.

Steering supplies actionable denials and a readable record of decisions; it does not silently grant an invocation.

Preserve unknown analysis facts as unknown. A word in prose is not a command site; executable substitutions within shell input need their own analysis.

Every package stays in the 0.x series until its contracts are declared stable, with no override. No consumers exist yet: add no compatibility shims, re-exports, or deprecation periods. Make breaking changes cleanly and update consumers together.

### Runtime architecture

Product logic is TypeScript only. Ship no unsigned native executables, Go or Rust clients, or compiled native transport helpers. The purpose is to avoid introducing binaries that trigger enterprise endpoint protection such as Google Santa. The existing Node runtime, system shell tools, and parser WASM are dependencies, not permission to add a native client.

From the first implementation, a resident Node daemon keeps the parser warm. A thin shell hook talks over a Unix socket using system tools. Cold Node evaluation follows the request-delivery boundary in [Failure behavior](#failure-behavior). Resolve and invoke a real Node executable, never a version-manager shim. Daemon lifecycle, concurrent requests, version skew, and stale sockets are part of the product's responsibilities.

The [latency spike](reference/latency-spike.md) measured roughly 6 ms median for warm Bash/`nc`, 11 ms with its wrapper, 51 ms for cold Node, and 57–73 ms for daemon auto-start, against a sequential existing-hook baseline of 141–207 ms. These are experiment results on one machine, excluding host dispatch and full analysis; they are not release latency guarantees.

### Failure behavior

Steering fails closed and loudly when no engine returns a validated decision, then gets out of the way if the operator chooses. In that case the shim returns a bounded deny that says what failed and that the operator can [pause](glossary.md#pause) steering. This holds whatever rules are active, because the shim cannot know them. When a running engine cannot parse the command or complete evaluation, the affected rule outcomes determine the failure direction, so a nudge-only evaluation failure lets the command proceed. The [failure decision table and worked examples](glossary.md#fail-open--fail-closed) specify the decisions and messages.

These guarantees hold only while the shim emits valid output before the host timeout. A shim the host kills, times out or cannot run falls under the host's own hook-failure behavior, which lets the command proceed on both supported hosts [unverified: H1, H3].

While steering is paused, the shim emits valid, host-appropriate neutral output without contacting an engine. Neutral output resumes ordinary host permissions; it is not an explicit permission grant.

**Proposed default — cold fallback.** The shim may evaluate once in cold Node only after a [definite connection failure](glossary.md#fail-open--fail-closed) establishes that the request could not have reached the daemon, and only within the remaining budget. A lost connection, timeout or malformed reply after possible delivery leaves the daemon as the sole owner of evaluation and its side effects. The exchange has one reply, so without a validated reply the shim cannot tell what the daemon decided. The shim returns the bounded deny without resending the request, evaluating it in cold Node, or opening another steering prompt.

Use a total internal deadline with time reserved for any eligible fallback, the engine's reply and emission before the configured host timeout. Validate daemon replies; never forward unvalidated daemon bytes or print diagnostics on protocol stdout. Fault tests must cover stalled connections, stale sockets, failed startup, malformed replies, exhausted budgets and pauses. The [latency spike](reference/latency-spike.md#correctness-failure-behavior-and-pitfalls) used EOF to frame the request and a half-close to let the daemon send its reply.

**Acceptance case — cold engine cannot start.** With an active hard deny, remove the daemon's socket file and make the cold engine fail at startup. Expect a deny with the [unconfirmed-decision message](glossary.md#fail-open--fail-closed) within the internal deadline.

**Acceptance case — cold engine exhausts its budget.** With an active hard deny, remove the daemon's socket file and make the hard-deny predicate stall in the cold engine. Expect the cold engine to report incomplete evaluation and the shim to deny with a message naming the unchecked hard deny, within the internal deadline. This requires an engine that can interrupt a stalled predicate, for example by evaluating in a worker under a watchdog.

**Acceptance case — crashed daemon.** With only the installation-check nudge active, kill the daemon and leave its socket file. Expect a deny with the unconfirmed-decision message within the internal deadline, zero cold evaluations, and a background recovery that does not hold the hook open. After recovery succeeds, the next request receives the nudge.

**Acceptance case — no reply.** With only the installation-check nudge active, deliver one request and drop the daemon's reply before the shim receives it. Assert a valid host deny with the unconfirmed-decision message within the internal deadline. Assert one evaluation and zero resends or cold evaluations.

**Acceptance case — pause.** With the daemon stopped and Node unavailable, a request is denied with the unconfirmed-decision message. The operator starts a pause with system tools alone. The same request then receives neutral output within the internal deadline and no engine is contacted. A second start command while the pause is in effect is refused. After the pause ends, the deny returns.

### Host neutrality

The core produces host-neutral decisions. Thin adapters handle event envelopes and model-visible delivery. A nudge is accepted only when a real agent receives it while the command proceeds. On Claude Code, advice belongs in `additionalContext`; an allow reason is not model-visible. Host schema capabilities do not automatically establish product support. See the [Claude hook reference](https://code.claude.com/docs/en/hooks).

Canonicalization and rewrite analysis precede policy evaluation in one invocation. Evaluate policy against the proposed canonical result before suggesting it, and evaluate the resubmission again. Decline-and-resubmit is the default so all hooks see the new attempt. Do not depend on ordering between independent hooks or silently report the original command as what executed.

### Validation and durable intent

Before software implementation, write tests for these intended outcomes, including non-matches and failure paths. Keep durable semantic intent in module, type, and behavior comments. Keep progress and completion notes outside code. A passing matcher test is distinct from live evidence that each host surface delivered the steer.

## Tradeoffs we lean toward

1. **Latency versus depth.** A stalled script read cannot consume the host timeout. Bound analysis, retain unknown facts, and apply the [failure behavior](#failure-behavior) within the internal deadline. Add deeper analysis only with outcome tests and measured total cost; a native client is not an escape from the TypeScript constraint.
2. **Strictness versus cooperation.** A raw API call receives a narrow-tool suggestion and, where permitted, a taught justification exit. Repeated justified retries indicate a missing tool or overbroad rule. Tightening until the agent hides the call in `eval` defeats the product.
3. **Literal matching versus obfuscation chasing.** Detect an actual `sudo rm` command site, not those characters in a heredoc document. Opaque execution receives honest guidance about limited visibility, not a claim that exhaustive analysis succeeded.
4. **Convenience versus semantic fidelity.** A file-name search may have an `rg` alternative; directory discovery or modification does not become equivalent merely by replacing `find`. Decline unsupported rewrites, state partial coverage, and preserve the intended outcome.
