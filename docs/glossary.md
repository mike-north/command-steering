# Steering glossary

This glossary covers command-steering's rule outcomes and the terms around them. For ecosystem-wide terms, see the [ecosystem map's glossary](../AGENTS.md#glossary).

**Proposed default** marks a default that is not settled. **Open** marks a question that is not defined. **Definition pending** marks a term whose current source wording is quoted without a settled definition here.

Matching rules contribute outcomes to a single invocation decision. The integration guide describes the [proposed default for combining matching rules](integration-guide.md#combining-matching-rules). The host adapter maps the combined decision to a PreToolUse response.

## Allow

A PreToolUse response action that permits the tool use request to proceed unaltered. Unaltered separates allow from a [rewrite](#rewrite), which changes the request. Steering's allow is the hook stepping aside: the request goes through normal host permission handling, which may still ask the person or refuse. Command-steering never loosens a restriction in the host's permissions: its hook can tighten what the host allows and never loosen it. Steering's ask and deny add restriction. A request that the host's permissions would ask about is still asked about, and one they would refuse is still refused.

**Host mapping:** On Claude Code, steering's allow is delivered as a hook response that makes no permission decision. A winning nudge includes its advice as added context on that response. The hook reference says “Exit code 0 with no output means the hook has no decision to report, so the tool call continues through the normal permission flow.” ([How a hook resolves](https://code.claude.com/docs/en/hooks#how-a-hook-resolves)). Steering never returns a response that would loosen a host permission restriction: it does not use `permissionDecision: "allow"`, which the reference says “skips the permission prompt” with exceptions ([PreToolUse decision control](https://code.claude.com/docs/en/hooks#pretooluse-decision-control)).

## Ask

A steering outcome for a PreToolUse response, not a host field.

When the host supports an approval path, a winning ask uses it for the current invocation.

**Proposed default — unsupported ask.** When evaluation returns ask and the host lacks a supported approval path, steering [denies the invocation](#deny) and directs the requester to report the blocked request to the operator so they can handle it separately. This is a host capability decision after successful evaluation. Pause guidance is reserved for failure responses. See [Combining matching rules](integration-guide.md#combining-matching-rules).

**Host mapping — Proposed default:** On Claude Code, steering's ask is delivered as `permissionDecision: "ask"`; the [hook reference](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) says “\"ask\" prompts the user to confirm.”

**Definition pending — approval integrations.**

> An "ask" action can be delivered through [allw](https://github.com/mike-north/allw), so a person can answer with more than yes or no. Steering works without allw, and works best with it. — [README](../README.md#what-it-will-provide)

## Block

**Definition pending.**

> A block stops the attempt and supplies an exit: another tool, a justified retry, a different command shape, or a decision reserved for the human. — [Product principles](product-principles.md)

## Canonical form

**Definition pending.**

> A rewrite supplies a canonical form, normally by declining the attempt and asking the agent to resubmit. — [Product principles](product-principles.md)

See [Resubmit a canonical form](integration-guide.md#resubmit-a-canonical-form) for candidate validation.

## Challenge

A challenge requires a justification for using a command, and the reason can accompany the first submission. Once justified, the challenge contributes an allow, ask or deny outcome, as the rule's author chooses. The invocation decision also accounts for other matching rules.

| Outcome | What the challenge contributes once justified                        |
| ------- | -------------------------------------------------------------------- |
| Allow   | Clears this challenge. Other rules and host permissions still apply. |
| Ask     | Requests a human decision.                                           |
| Deny    | Blocks the submission.                                               |

See the [failure decision table](#fail-open--fail-closed) for the direction of each outcome when evaluation fails.

A challenge that resolves to deny exists to obtain the explanation for using the command. A missing or empty justification blocks the submission as intended. See [Combining matching rules](integration-guide.md#combining-matching-rules) for precedence and guidance on resubmission.

A challenge uses the same request for justification for every configured outcome and leaves that outcome undisclosed until it receives the justification. The denial names the rule that blocked the submission. When a challenge denies a submission after receiving its justification, the denial explains that decision and says it is a rare outcome for a challenge. The denial says what to stop, what to report, and whether independent work can continue, following the rule that [every block points somewhere](product-principles.md#every-block-points-somewhere). Steering records supplied justifications on a best-effort basis regardless of the invocation decision.

See [Justify an exceptional call](integration-guide.md#justify-an-exceptional-call) for an example request.

## Decision record

**Definition pending.**

> Review steering events by rule and outcome, including original/canonical/proposed command, host/surface/session, cwd and unknown facts, and justification. These records describe decisions, not proof of execution. Logging is best-effort and independent of verdicts. — [Integration guide](integration-guide.md#adjust-the-rules-as-you-learn)

## Deny

A steering outcome for a PreToolUse response, not a host field. See [Hard deny](#hard-deny) and the deny row in [Challenge](#challenge).

**Host mapping — Proposed default:** On Claude Code, steering's deny is delivered as `permissionDecision: "deny"`; the [hook reference](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) says “\"deny\" prevents the tool call.”

**Definition pending.**

## Fail open / fail closed

Fail open means the failure itself leaves the command subject to ordinary host permissions and any other steering decisions. Fail closed means steering stops the command because it cannot confirm a decision. Neither is silent: the agent is told what could not be checked, and a running engine records the failure on a [best-effort basis](integration-guide.md#adjust-the-rules-as-you-learn). Steering fails loudly and then gets out of the way if the operator chooses: every fail-closed message says the operator can [pause](#pause) steering. Messages point to the [pause steering](integration-guide.md#pause-steering) instructions rather than giving the command. The shim handles connection failures and reply validation within the [internal deadline](product-principles.md#failure-behavior).

A [pause](#pause) is checked first. While steering is paused, the shim returns neutral output and nothing below applies.

Failures come in two kinds:

- **Transport or engine failure.** The shim has no validated decision from any engine, or an engine answers that it could not load or validate its rule set, or the hook payload from the host is unreadable, whichever component finds that. Steering cannot know which rules are active, so it fails closed whatever they are, even when only nudges are active.
- **Evaluation failure in a running engine.** An engine with a loaded rule set cannot parse the command or finish a rule's predicate within its evaluation budget. The engine knows which rules are affected, so each affected rule's outcome sets the direction.

For an evaluation failure:

- Nudges and challenges that resolve to allow fail open.
- Hard denies and challenges that resolve to ask fail closed.
- **Proposed default:** a challenge that resolves to deny fails closed.
- **Proposed default:** a direct `ask` rule fails closed. (Ask is still [definition pending](#ask).)
- **Proposed default:** a fail-closed `ask` rule or ask-resolving challenge is delivered as deny, not as an approval prompt.
- **Proposed default:** a standalone rewrite fails open, because an unchecked predicate supplies no basis for proposing a replacement; the original command stays subject to ordinary host permissions and other steering decisions.
- When a block offers a rewrite as an exit, the block's outcome governs its failure direction.

**Proposed default — evaluation budget.** An engine stops evaluating when its evaluation budget ends, which leaves time inside the shim's internal deadline for the engine to reply and the shim to emit. A request still unfinished at that point is an evaluation failure, reported by the engine. A shim deadline that passes with no reply is a transport or engine failure.

**Proposed default — incomplete evaluation.** The affected rules are all active rules if evaluation cannot start, the unfinished active rules if evaluation stops partway through, or the rule whose predicate failed if evaluation can continue. For example, if the evaluation budget ends after a nudge finishes and before a hard-deny predicate starts, the hard-deny rule is still unfinished.

**Proposed default — definite connection failure.** Before writing any request byte, the shim establishes that the socket path does not exist. Every other transport failure, including a refused connection on a stale socket, means the daemon may have received the request. A Bash and `nc` shim cannot reliably tell a refused connection from a later failure, so the definition stays at what it can check. A crashed daemon that leaves a stale socket therefore ends in a deny.

**Proposed default — daemon recovery.** After a missing socket, a refused or reset connection, or no reply by the internal deadline, the shim starts a background recovery for later requests. Only one recovery runs at a time per user per machine. It first probes the daemon; it stops the daemon only if the daemon does not answer the probe, then replaces a stale socket and starts a fresh daemon. A rule set that fails to load does not trigger a restart; it clears through rule reload. [open: R6] Whether a malformed reply, such as one from a daemon left over from an older version, triggers a restart belongs with daemon version handling, along with locking and probe details. [open: R1] The recovery process detaches fully from the hook, with its own session and stdio redirected away from the host's pipes, so it never holds the hook open. The shim never sends the current request to a daemon it has just started; the current request gets at most the one cold evaluation. A crashed daemon therefore denies the request that found it and, once recovery succeeds, stops denying later ones.

**Validated reply.** A reply is validated when it arrives complete under the shim protocol's framing and is one of the responses the protocol allows. The exact checks a system-tool shim performs belong to the runtime contract. [open: R1]

| Failure or condition                                                                                                                                                                        | Host-neutral decision                                                                                                                                                                                                                                                   | Message                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A definite connection failure (proposed default above), with at least the [time reserved for fallback](product-principles.md#failure-behavior) left, where the cold engine loads its rules. | Evaluate once in cold Node and use the validated result. If the cold engine reports incomplete evaluation, apply the evaluation rows below.                                                                                                                             | Use the cold evaluation's message, if any.                                                                                                                                                                                                                                                                                                                                       |
| Any other transport or engine failure: no validated decision from the daemon or a cold engine within the internal deadline, or an engine that cannot load its rules.                        | Deny (fail closed) within the internal deadline, without a resend, a second evaluation or a new steering prompt.                                                                                                                                                        | The **unconfirmed-decision message**: say steering could not confirm a decision and what failed. Tell the agent to stop this attempt, report it to the operator, and continue independent work. Say the operator can pause steering, point to the pause instructions, and tell the agent not to start a pause itself.                                                            |
| An evaluation failure in which all affected rules fail open.                                                                                                                                | Skip the affected rules. Keep completed rule decisions in effect. If no other rule decides the request, return neutral output carrying the message as added context, as a nudge's advice is carried. This row also covers an evaluation failure with no affected rules. | State the cause and which rules could not be checked.                                                                                                                                                                                                                                                                                                                            |
| An evaluation failure in which any affected rule fails closed.                                                                                                                              | Deny (fail closed).                                                                                                                                                                                                                                                     | State the cause and name the fail-closed rules that could not be checked. If the agent's command text is malformed, say what to fix and resubmit. Otherwise tell the agent to stop this attempt, report it to the operator, and continue independent work. Say the operator can pause steering, point to the pause instructions, and tell the agent not to start a pause itself. |

The second row covers every transport or engine failure that is not a definite connection failure with time left: a definite connection failure with no time left, a cold engine that cannot start or returns no result, a daemon reply that is lost, late or malformed, an engine whose rule set failed to load or validate, and an unreadable hook payload. A lost reply can carry a refusal, so the shim never resends it or evaluates again.

These decisions hold only while the shim itself emits valid output before the host timeout. If the host kills the shim, times it out, or cannot run it, the host's own hook-failure behavior applies, and both supported hosts let the command proceed [unverified: H1, H3]. Bounding the shim's work inside the internal deadline exists to keep that from happening.

**Worked example — malformed input.** The running engine receives `grep "` with the `prefer-rg` nudge and the `deny-direct-deploy` hard deny active. The unclosed quote prevents parsing, so neither predicate can be evaluated. The engine returns deny because the active hard deny could not be checked. The response says “Steering could not parse the command because a quote was left open, so the required `deny-direct-deploy` check could not run. If the open quote was a mistake, close it and resubmit. Otherwise stop this attempt and report it to the operator, who can pause steering as the integration guide's “Pause steering” section describes; do not start a pause yourself. You can continue independent work.”

**Worked example — lost reply.** Only the `installation-check` nudge is active. The daemon crashes after receiving the request. The shim has no validated reply, so it denies. The response says “Steering could not confirm a decision because its daemon did not reply. Stop this attempt and report it to the operator. The operator can pause steering while they investigate, as the integration guide's “Pause steering” section describes; do not start a pause yourself. You can continue independent work.”

## Hard deny

A hard deny contributes deny immediately, regardless of any justification comment in the input. A [challenge](#challenge) configured to deny can use a justification supplied on the first submission and records the reason on a best-effort basis.

Following [every block points somewhere](product-principles.md#every-block-points-somewhere), a hard deny's message says what to stop, what to report to the operator, and whether independent work can continue. The integration guide's [Respect a hard deny](integration-guide.md#respect-a-hard-deny) example shows this.

When a running engine cannot evaluate a hard deny, it fails closed according to the [failure decision table](#fail-open--fail-closed).

> A hard deny means this plugin offers no agent-controlled exception, not that the environment makes circumvention impossible. — [Product principles](product-principles.md#what-we-are-not-solving-for)

> The exit is a human decision, not a bypass token. Deny avoids leaving an unattended run waiting on an approval dialog. — [Integration guide](integration-guide.md#respect-a-hard-deny)

## Host adapter

**Definition pending.**

> The core produces host-neutral decisions. Thin adapters handle event envelopes and model-visible delivery. — [Product principles](product-principles.md#host-neutrality)

## Justification

A justification uses a leading full-line comment of the form `# command-steering:justify <rule> -- <reason>`. The [integration guide](integration-guide.md#justify-an-exceptional-call) gives the exact line grammar:

```text
^# command-steering:justify (?<rule>[a-z][a-z0-9-]*) -- (?<reason>\S(?:[^\r\n]*\S)?)$
```

Each marker names one rule and applies only to the current submission. Only actual full-line comments before executable content count, so strings and heredoc bodies cannot supply one. Multiple eligible rules require separate leading comment lines. Host permissions, hard denies, and other matching rules still apply. See [product principles](product-principles.md#what-we-are-not-solving-for).

**Open:** Reason-quality validation and narrower binding within compound inputs are listed in [R4](integration-guide.md#not-yet-settled). See the [proposed binding examples](integration-guide.md#justify-an-exceptional-call).

## Neutral output

A hook response that leaves the command subject to ordinary host permissions. It is not an explicit permission grant. See [Failure behavior](product-principles.md#failure-behavior).

## Nudge

A nudge provides model-visible advice for later commands. It names the rule, explains the preference, and gives the form to use next time. When a nudge is the only match or the highest-ranked outcome, it resolves the hook to [allow](#allow). Steering releases the command unchanged through ordinary host permissions with the advice attached to the allow response.

When a block wins, deliver nudge advice for later work alongside it where the host supports both. Omit advice that tells the requester to retry the blocked request in another form. Any redirect for later work is subject to ordinary host permissions when submitted. See [Combining matching rules](integration-guide.md#combining-matching-rules) and [Fail open / fail closed](#fail-open--fail-closed).

A warning that expects the agent to stop and reconsider is a challenge; a silent change to the command is a rewrite; a question to a person is an ask. None is a nudge.

**Proposed defaults:**

- A repeated nudge is shown occasionally, not on every matching command.
- An ignored nudge does not escalate automatically to a stronger outcome.

## Pause

An operator's temporary switch that takes steering out of the way. Steering fails loudly when it cannot confirm a decision; a pause is how the operator lets work continue while they investigate. While a pause is in effect, the shim returns [neutral output](#neutral-output) for every request without contacting an engine, so a pause works when Node or the daemon is broken. A pause lifts every rule, hard denies included.

Starting a pause is the operator's decision, not the agent's. Fail-closed messages say a pause is available and where its instructions are, so the agent can relay it, and tell the agent not to start a pause itself.

**Proposed default — operation.** Starting, ending and checking a pause each take one documented command that uses only system tools, so all three work when Node is unavailable. A pause ends on its own after a duration the operator chooses, and the operator can end it early. Pause state that is missing, unreadable or corrupt counts as not paused. The shim reports a pause's status without an engine. Starting and ending a pause are recorded when recording is possible.

**Proposed default — reach.** A pause covers one user's steering on one machine: every session, including concurrent and unattended ones. The command that starts it says so. How an operator reaches the pause where the hook runs somewhere they have no shell, such as a desktop app or remote workspace, is open. [open: H2, H5]

The operator runs the pause control outside the agent, for example in their own terminal. Steering does not try to stop an agent that runs it anyway, whether through the shell or by editing pause state: a paused shim checks no rules, so no rule could, and a rule guarding the pause while steering runs would turn every parse failure into a deny. An agent that starts a pause is circumventing steering, which is the limit named in [what we are not solving for](product-principles.md#what-we-are-not-solving-for). A pause started with the command is recorded when recording is possible; one written directly into pause state may leave no record.

> A hard deny means this plugin offers no agent-controlled exception, not that the environment makes circumvention impossible. — [Product principles](product-principles.md#what-we-are-not-solving-for)

## Rewrite

**Definition pending.**

See the [failure decision table](#fail-open--fail-closed) for the proposed direction when a standalone rewrite predicate cannot be checked.

> A rewrite supplies a canonical form, normally by declining the attempt and asking the agent to resubmit. — [Product principles](product-principles.md)

See [Resubmit a canonical form](integration-guide.md#resubmit-a-canonical-form) for candidate validation.

> Steering → agent: command-steering [gh-request-loop] block with agent-driven rewrite: — [Integration guide](integration-guide.md#rewrite-a-blocked-approach)

> Your agent replaces the reason placeholder or constructs and checks the batched query; steering does not fabricate a supposedly equivalent query. — [Integration guide: block with agent-driven rewrite](integration-guide.md#rewrite-a-blocked-approach)

## Rule

> rule (steering): a predicate and an action in command-steering's format; the predicate is CEL, authored with celscript, and matches shape only. — [Ecosystem map glossary](../AGENTS.md#glossary)

> A rule is a predicate plus an action. The predicate is a CEL expression, authored type-safely with [celscript](https://github.com/mike-north/celscript), that matches the shape of a command. The action is the response: a nudge, a canonical form to resubmit, a block with a way out, or a hard deny. — [README](../README.md#what-it-will-provide)

## Scope

**Definition pending.**

> Use project scope for shared intent and user scope for personal conventions; installation scope and rule scope are distinct. — [Integration guide](integration-guide.md#adjust-the-rules-as-you-learn)
