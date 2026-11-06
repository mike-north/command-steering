# Product principles

Command-steering intercepts an AI coding agent's shell commands at `PreToolUse` and helps it choose a better next action. A nudge lets the command proceed with advice. A rewrite supplies a canonical form, normally by declining the attempt and asking the agent to resubmit. A block stops the attempt and supplies an exit: another tool, a justified retry, a different command shape, or a decision reserved for the human.

These principles govern the product and its implementation. The [integration guide](integration-guide.md) describes the complete customer journey; scope is derived from what that journey needs. Brainstorm sequencing and older permission-layer designs do not define delivery scope.

The [original brainstorm](/private/tmp/claude-501/-Users-mnorth-Development-sh-ast--claude-worktrees-agent-tool-proposal-ecosystem-ef69e9/5961c5e6-cd08-4d72-8203-82102902b5cf/scratchpad/command-steering-handoff.md) supplies exploration and host research, not a specification. The settled ownership, TypeScript architecture, and journey-first planning decisions govern where it differs. Local evidence links identify source material, not portable installation dependencies.

## Solve for useful cooperation

The human operator chooses the working conventions, approves autonomous tools, and bears the cost of interruptions. The agent is a second audience: it must understand feedback without prior knowledge of this plugin. A matched rule is useful only when the agent can respond appropriately and continue the authorized task.

Success means agents choose the intended alternatives, preserve task outcomes, and need fewer repeated redirects and human interventions. Count correct responses to steering, unnecessary blocks, repeated justifications, and added latency. A growing redirect count can indicate that agents cannot discover the better tool; it is not inherently success.

We provide guardrails for cooperative agents sharing the operator's environment. We do not contain hostile agents, replace host permissions, guarantee command safety, or chase every encoded or dynamically constructed equivalent. A justified retry removes only the named steering objection; it neither grants host permission nor proves safety. A hard deny means this plugin offers no agent-controlled exception, not that the environment makes circumvention impossible.

## Every block points somewhere

A block names the rule, explains the concrete concern, and gives at least one relevant next action. Hard denies tell the agent what to stop, what to report to the human, and whether independent work can continue. Justified blocks explain the alternative and carry a complete retry form. Blocks requiring agent-driven rewrites describe the desired shape and any permitted justification exit.

The message teaches its own syntax. A fresh agent must be able to copy the shown command and supply a substantive reason without searching documentation. Justifications identify the rule they address; marker text inside strings or heredoc data is not a justification. Comments never override hard denies or unrelated rules. The integration guide defines the chosen comment convention and examples.

A runnable redirect must match a form the operator has actually granted. Merely naming an installed tool does not establish permission; without a verified grant, offer a tool pointer rather than promise a preapproved invocation. When coverage is partial, describe the covered subset and the remaining gap rather than claiming a full substitution. Unknown argument values must not become fabricated runnable commands. These safeguards are retained from the [superseded design notes](/Users/mnorth/Development/ai-plugins/.claude/worktrees/agent-tool-proposal-ecosystem-9b5c1c/docs/command-steering/verdict-payload-schema.md), without inheriting their permission model.

The [existing bypass gate](/Users/mnorth/.claude/hooks/lib/command-steering.sh) demonstrates second-attempt friction and audit records, not syntax we must preserve. The [raw-text ripgrep guard](/Users/mnorth/.claude/hooks/deny-rg-exec.sh) illustrates why heredoc non-matches belong in the corpus. Neither its security-boundary claim nor regex fallback defines this product.

For unattended work, prefer a denial with useful routing over an interactive `ask` that can stall indefinitely. Stop-and-report is an intentional exit. Human approval integrations must be explicit choices with bounded waits, rather than assumptions embedded in ordinary rules.

## Own the product together

This repository owns the engine, rule schema, outcome corpus, and plugin packaging. They are versioned and tested together. Rule instances are data with stable identities and independently expressed matchers and actions; changing advice must not require editing a hook script. Data must not disguise executable updates or evade host trust review.

Toolsmith owns proposing and building narrow tools, not steering's engine or schema. It registers rule instances using command-steering's format. Steering supplies actionable denials and a readable record of decisions; it does not certify a proposed tool or silently grant its invocation.

Use `sh-ast`, the npm shell parser backed by mvdan/sh through WASM, and consume `sh-analysis` for higher-level observations and canonicalization, including command sites, wrapper chains, and interpreter invocations. Do not build another lexer or wrapper interpreter inside steering. Preserve unknown analysis facts as unknown. A word in prose is not a command site; executable substitutions within shell input need their own analysis.

## Keep the invocation path predictable

Product logic is TypeScript only. Ship no unsigned native executables, Go or Rust clients, or compiled native transport helpers. The purpose is to avoid introducing binaries that trigger enterprise endpoint protection such as Google Santa. The existing Node runtime, system shell tools, and parser WASM are dependencies, not permission to add a native client.

From the first implementation, a resident Node daemon keeps the parser warm. A thin shell hook talks over a Unix socket using system tools; unreachable service calls fall back to cold Node. Resolve and invoke a real Node executable, never a version-manager shim. Daemon lifecycle, concurrent requests, version skew, and stale sockets are part of the product's responsibilities.

The [latency spike](/Users/mnorth/.herdr/worktrees/ai-plugins/command-steering-latency-spike/docs/command-steering/latency-spike.md) measured roughly 6 ms median for warm Bash/`nc`, 11 ms with its wrapper, 51 ms for cold Node, and 57–73 ms for daemon auto-start, against a sequential existing-hook baseline of 141–207 ms. The nodenv shim alone added about 80 ms. These are experiment results on one machine, excluding host dispatch and full analysis; they are not release latency guarantees.

Engine failure must fail open. The shim must emit valid, host-appropriate neutral output before the configured host timeout, including when Node is unavailable or a daemon returns corrupt output. Use a total internal deadline with time reserved for fallback and emission. Never forward unvalidated daemon bytes or print diagnostics on protocol stdout. Neutral output resumes ordinary host permissions; it is not an explicit permission grant. Fault tests must cover stalled connections, failed startup, malformed replies, and exhausted budgets. The spike wrapper did not prove this contract.

## Keep policy independent of the host

The core produces host-neutral decisions. Thin adapters handle event envelopes and model-visible delivery. A nudge is accepted only when a real agent receives it while the command proceeds. On Claude Code, advice belongs in `additionalContext`; an allow reason is not model-visible. Host schema capabilities do not automatically establish product support. See the [Claude hook reference](https://code.claude.com/docs/en/hooks).

Canonicalization and rewrite analysis precede policy evaluation in one invocation. Evaluate policy against the proposed canonical result before suggesting it, and evaluate the resubmission again. Decline-and-resubmit is the default so all hooks see the new attempt. Do not depend on ordering between independent hooks or silently report the original command as what executed.

## Resolve conflicts with concrete outcomes

1. **Latency versus depth.** A stalled script read cannot consume the host timeout. Bound analysis, retain unknown facts, and return neutral output on engine failure. Add deeper analysis only with outcome tests and measured total cost; a native client is not an escape from the TypeScript constraint.
2. **Strictness versus cooperation.** A raw API call receives a narrow-tool suggestion and, where permitted, a taught justification exit. Repeated justified retries indicate a missing tool or overbroad rule. Tightening until the agent hides the call in `eval` defeats the product.
3. **Literal matching versus obfuscation chasing.** Detect an actual `sudo rm` command site, not those characters in a heredoc document. Opaque execution receives honest guidance about limited visibility, not a claim that exhaustive analysis succeeded.
4. **Convenience versus semantic fidelity.** A file-name search may have an `rg` alternative; directory discovery or modification does not become equivalent merely by replacing `find`. Decline unsupported rewrites, state partial coverage, and preserve the intended outcome.

Before software implementation, write tests for these intended outcomes, including non-matches and failure paths. Keep durable semantic intent in module, type, and behavior comments. Keep progress and completion notes outside code. A passing matcher test is distinct from live evidence that each host surface delivered the steer.
