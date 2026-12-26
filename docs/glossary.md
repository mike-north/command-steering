# Steering glossary

This glossary covers command-steering's rule outcomes and the terms around them. For ecosystem-wide terms, see the [ecosystem map's glossary](../AGENTS.md#glossary).

**Proposed default** marks a default that is not settled. **Open** marks a question that is not defined. **Definition pending** marks a term whose current source wording is quoted without a settled definition here.

A rule resolves the hook to a steering outcome for its PreToolUse response: [allow](#allow), [ask](#ask) or [deny](#deny). Each outcome is delivered through a host mapping.

## Allow

A PreToolUse response action that permits the tool use request to proceed unaltered. Unaltered separates allow from a [rewrite](#rewrite), which changes the request. Steering's allow is the hook stepping aside: the request goes through normal host permission handling, which may still ask the person or refuse. Command-steering never loosens a restriction in the host's permissions: its hook can tighten what the host allows and never loosen it. Steering's ask and deny add restriction. A request that the host's permissions would ask about is still asked about, and one they would refuse is still refused.

**Host mapping:** On Claude Code, steering's allow is delivered as a hook response that makes no permission decision, with advice as added context for a nudge. The hook reference says “Exit code 0 with no output means the hook has no decision to report, so the tool call continues through the normal permission flow.” ([How a hook resolves](https://code.claude.com/docs/en/hooks#how-a-hook-resolves)). Steering never returns a response that would loosen a host permission restriction: it does not use `permissionDecision: "allow"`, which the reference says “skips the permission prompt” with exceptions ([PreToolUse decision control](https://code.claude.com/docs/en/hooks#pretooluse-decision-control)).

## Ask

A steering outcome for a PreToolUse response, not a host field.

**Host mapping — Proposed default:** On Claude Code, steering's ask is delivered as `permissionDecision: "ask"`; the [hook reference](https://code.claude.com/docs/en/hooks#pretooluse-decision-control) says “\"ask\" prompts the user to confirm.”

**Definition pending.**

> An "ask" action can be delivered through [allw](https://github.com/mike-north/allw), so a person can answer with more than yes or no. Steering works without allw, and works best with it. — [README](../README.md#what-it-will-provide)

## Block

**Definition pending.**

> A block stops the attempt and supplies an exit: another tool, a justified retry, a different command shape, or a decision reserved for the human. — [Product principles](product-principles.md)

## Canonical form

**Definition pending.**

> A rewrite supplies a canonical form, normally by declining the attempt and asking the agent to resubmit. — [Product principles](product-principles.md)

> Policy checks the candidate before recommending it; the new attempt passes through all hooks again. — [Integration guide](integration-guide.md#resubmit-a-canonical-form)

## Challenge

A challenge is the requirement that the agent give a justification for why it reached for a command. It is the requirement itself, separate from what happens once the justification is given. Once justified, the challenge resolves the hook to allow, ask or deny, as the rule's author chooses:

| Outcome | What happens once justified                    |
| ------- | ---------------------------------------------- |
| Allow   | The command proceeds under normal permissions. |
| Ask     | The justified command is put to a person.      |
| Deny    | The command still does not run.                |

See the [failure decision table](#fail-open--fail-closed) for the direction of each outcome when evaluation fails.

A challenge that resolves to deny exists to obtain the explanation: the record of why agents reach for the command is the point. A missing or empty justification is not a failure; the command is declined and the agent is shown how to retry.

A challenge reads the same to the agent whatever it resolves to: the agent is asked for a justification and is not told the outcome in advance. When a justified command is denied, the denial says so plainly and says that denial is a rare outcome for a challenge, so the agent does not conclude that justifying is pointless. It also says what to stop, what to report, and whether independent work can continue, following the rule that [every block points somewhere](product-principles.md#every-block-points-somewhere). The justification is recorded either way.

The integration guide's “block unless justified” example and the founding docs' “justified block” are challenges that resolve to allow. See [product principles](product-principles.md) and the [integration guide](integration-guide.md#justify-an-exceptional-call).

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

- **Transport or engine failure.** The shim has no validated decision from any engine, or an engine answers that it could not load or validate its enforcing configuration, or the hook payload from the host is unreadable, whichever component finds that. Steering cannot know which rules are active, so it fails closed whatever they are, even when only nudges are active.
- **Evaluation failure in a running engine.** An engine with a loaded rule set cannot parse the command or finish a rule's predicate within its evaluation budget. The engine knows which enforcing rules are affected, so each affected rule's outcome sets the direction.

For an evaluation failure:

- Nudges and challenges that resolve to allow fail open.
- Hard denies and challenges that resolve to ask fail closed.
- **Proposed default:** a challenge that resolves to deny fails closed.
- **Proposed default:** a direct `ask` rule fails closed. (Ask is still [definition pending](#ask).)
- **Proposed default:** a fail-closed `ask` rule or ask-resolving challenge is delivered as deny, not as an approval prompt.
- **Proposed default:** a standalone rewrite fails open, because an unchecked predicate supplies no basis for proposing a replacement; the original command stays subject to ordinary host permissions and other steering decisions.
- When a block offers a rewrite as an exit, the block's outcome governs its failure direction.
- A block whose exits do not include a justification resolves to none of these outcomes, so its direction is not settled here. The contract [proposes fail closed](contract/evaluation.md#unchecked-rules) and lists it as an [open decision](contract/open-questions.md#decisions-for-the-maintainer).

**Proposed default — evaluation budget.** An engine stops evaluating when its evaluation budget ends, which leaves time inside the shim's internal deadline for the engine to reply and the shim to emit. A request still unfinished at that point is an evaluation failure, reported by the engine. A shim deadline that passes with no reply is a transport or engine failure.

**Proposed default — incomplete evaluation.** The affected rules are all eligible enforcing rules if evaluation cannot start, the unfinished eligible enforcing rules if evaluation stops partway through, or the rule whose predicate failed if evaluation can continue. For example, if the evaluation budget ends after a nudge finishes and before a hard-deny predicate starts, the hard-deny rule is still unfinished.

**Proposed default — definite connection failure.** Before writing any request byte, the shim establishes that the socket path does not exist. Every other transport failure, including a refused connection on a stale socket, means the daemon may have received the request. A Bash and `nc` shim cannot reliably tell a refused connection from a later failure, so the definition stays at what it can check. A crashed daemon that leaves a stale socket therefore ends in a deny.

**Proposed default — daemon recovery.** After a missing socket, a refused or reset connection, or no reply by the internal deadline, the shim starts a background recovery for later requests. Only one recovery runs at a time per user per machine. It first probes the daemon; it stops the daemon only if the daemon does not answer the probe, then replaces a stale socket and starts a fresh daemon. An enforcing configuration that fails to load does not trigger a restart; it clears through rule reload. [open: R6] Whether a malformed reply, such as one from a daemon left over from an older version, triggers a restart belongs with daemon version handling, along with locking and probe details. [open: R1] The recovery process detaches fully from the hook, with its own session and stdio redirected away from the host's pipes, so it never holds the hook open. The shim never sends the current request to a daemon it has just started; the current request gets at most the one cold evaluation. A crashed daemon therefore denies the request that found it and, once recovery succeeds, stops denying later ones.

**Validated reply.** A reply is validated when it arrives complete under the shim protocol's framing and is one of the responses the protocol allows. The exact checks a system-tool shim performs belong to the runtime contract. [open: R1]

| Failure or condition                                                                                                                                                                        | Host-neutral decision                                                                                                                                                                                                                                                                                                                  | Message                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A definite connection failure (proposed default above), with at least the [time reserved for fallback](product-principles.md#failure-behavior) left, where the cold engine loads its rules. | Evaluate once in cold Node and use the validated result. If the cold engine reports incomplete evaluation, apply the evaluation rows below.                                                                                                                                                                                            | Use the cold evaluation's message, if any.                                                                                                                                                                                                                                                                                                                                                                                   |
| Any other transport or engine failure: no validated decision from the daemon or a cold engine within the internal deadline, or an engine that cannot load its rules.                        | Deny (fail closed) within the internal deadline, without a resend, a second evaluation or a new steering prompt.                                                                                                                                                                                                                       | The **unconfirmed-decision message**: say steering could not confirm a decision and what failed. Tell the agent to stop this attempt, report it to the operator, and continue independent work. Say the operator can pause steering, point to the pause instructions, and tell the agent not to start a pause itself.                                                                                                        |
| An evaluation failure in which all affected rules fail open.                                                                                                                                | Skip the affected rules. Keep completed rule decisions in effect. If no other rule decides the request, return neutral output carrying the failure explanation as added context. If a completed rule decides, carry the explanation with its model-visible message. This row also covers an evaluation failure with no affected rules. | State the cause and which rules could not be checked.                                                                                                                                                                                                                                                                                                                                                                        |
| An evaluation failure in which any affected rule fails closed.                                                                                                                              | Deny (fail closed).                                                                                                                                                                                                                                                                                                                    | State the cause and name the fail-closed rules that could not be checked. If the agent's command text is malformed or exceeds a limit, first say what to fix and resubmit. Then tell the agent to stop this attempt if that is not possible, report it to the operator, and continue independent work. Say the operator can pause steering, point to the pause instructions, and tell the agent not to start a pause itself. |

The second row covers every transport or engine failure that is not a definite connection failure with time left: a definite connection failure with no time left, a cold engine that cannot start or returns no result, a daemon reply that is lost, late or malformed, an engine whose enforcing configuration failed to load or validate, and an unreadable hook payload. A lost reply can carry a refusal, so the shim never resends it or evaluates again.

These decisions hold only while the shim itself emits valid output before the host timeout. If the host kills the shim, times it out, or cannot run it, the host's own hook-failure behavior applies, and both supported hosts let the command proceed [unverified: H1, H3]. Bounding the shim's work inside the internal deadline exists to keep that from happening.

**Worked example — malformed input.** The running engine receives `grep "` with the `prefer-rg` nudge and the `deny-direct-deploy` hard deny active. The unclosed quote prevents parsing, so neither predicate can be evaluated. The engine returns deny because the active hard deny could not be checked. The response says “Steering could not parse the command because a quote was left open, so the required `deny-direct-deploy` check could not run. If the open quote was a mistake, close it and resubmit. Otherwise stop this attempt and report it to the operator, who can pause steering as the integration guide's “Pause steering” section describes; do not start a pause yourself. You can continue independent work.”

**Worked example — lost reply.** Only the `installation-check` nudge is active. The daemon crashes after receiving the request. The shim has no validated reply, so it denies. The response says “Steering could not confirm a decision because its daemon did not reply. Stop this attempt and report it to the operator. The operator can pause steering while they investigate, as the integration guide's “Pause steering” section describes; do not start a pause yourself. You can continue independent work.”

## Hard deny

A hard deny is a rule outcome that resolves the hook to deny whatever justification comment the command carries. No justification is requested or considered; a marker naming the rule changes nothing. A [challenge](#challenge) that resolves to deny instead asks for the justification first, in order to record it.

Following [every block points somewhere](product-principles.md#every-block-points-somewhere), a hard deny's message says what to stop, what to report to the operator, and whether independent work can continue. The integration guide's [Respect a hard deny](integration-guide.md#respect-a-hard-deny) example shows this.

When a running engine cannot evaluate a hard deny, it fails closed according to the [failure decision table](#fail-open--fail-closed).

> A hard deny means this plugin offers no agent-controlled exception, not that the environment makes circumvention impossible. — [Product principles](product-principles.md#what-we-are-not-solving-for)

> The exit is a human decision, not a bypass token. Deny avoids leaving an unattended run waiting on an approval dialog. — [Integration guide](integration-guide.md#respect-a-hard-deny)

## Host adapter

**Definition pending.**

> The core produces host-neutral decisions. Thin adapters handle event envelopes and model-visible delivery. — [Product principles](product-principles.md#host-neutrality)

## Justification

A justification is a leading standalone comment that names one
[rule identity](contract/rule-file.md#rule-identity), for example
`# command-steering:justify project/gh-api-intent -- <reason>`. Both scope and name must match.
The reason has 1–500 Unicode code points and applies to this command input. A separate
marker is required for each identity, including rules that share a name across scopes.

The comment must occur on a line before the first top-level shell statement identified by
sh-ast. An assignment-only or redirection-only statement ends this prefix. A justification
clears only the matched block that enables this exit. Host permissions and any other rule's
decision still apply. See [the marker grammar and evaluation](contract/evaluation.md#justification).

**Open:** Reason-quality validation and related questions are listed in [R4](integration-guide.md#not-yet-settled).

## Neutral output

A hook response that leaves the command subject to ordinary host permissions. Required failure
explanations travel as added context on this response. See
[Host response](contract/evaluation.md#host-response).

## Nudge

A nudge is a [rule](../AGENTS.md#glossary) outcome that resolves the hook to [allow](#allow), with advice: the request proceeds unaltered and the agent is told what would have been better. It never blocks, delays or changes the command; a changed command is a rewrite. It carries advice, not a verdict: it names the rule, says what is preferred and why, and gives the form to use next time.

The advice must reach the model. On Claude Code that means added context, since an allow reason is not model-visible there. If the host cannot deliver it, no nudge happened. It grants nothing: host permissions still apply. It never outranks a block. It concerns later commands, since the agent reads it alongside the result of that request. A nudge is a rule whose failure to fire harms nothing, so when a running engine cannot evaluate it, it fails open. Transport and engine failures follow [fail open / fail closed](#fail-open--fail-closed).

A warning that expects the agent to stop and reconsider is a challenge; a silent change to the command is a rewrite; a question to a person is an ask. None is a nudge.

A matched enforcing nudge contributes `nudge` every time. When `nudge` wins, the host reply
includes the advice of each contributing nudge, including on repeated inputs. Earlier
decisions and replies do not change the contribution or escalate it.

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

> This uses decline-and-resubmit. Policy checks the candidate before recommending it; the new attempt passes through all hooks again. — [Integration guide](integration-guide.md#resubmit-a-canonical-form)

> Steering → agent: command-steering [gh-request-loop] block with agent-driven rewrite: — [Integration guide](integration-guide.md#rewrite-a-blocked-approach)

> Your agent replaces the reason placeholder or constructs and checks the batched query; steering does not fabricate a supposedly equivalent query. — [Integration guide: block with agent-driven rewrite](integration-guide.md#rewrite-a-blocked-approach)

## Rule

> rule (steering): a predicate and an action in command-steering's format; the predicate is CEL, authored with celscript, and matches shape only. — [Ecosystem map glossary](../AGENTS.md#glossary)

> A rule is a predicate plus an action. The predicate is a CEL expression, authored type-safely with [celscript](https://github.com/mike-north/celscript), that matches the shape of a command. The action is the response: a nudge, a canonical form to resubmit, a block with a way out, or a hard deny. — [README](../README.md#what-it-will-provide)

## Scope

**Definition pending.**

> Use project scope for shared intent and user scope for personal conventions; installation scope and rule scope are distinct. — [Integration guide](integration-guide.md#adjust-the-rules-as-you-learn)
