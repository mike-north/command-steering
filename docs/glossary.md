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

| Outcome | What happens once justified                    | Failure direction                |
| ------- | ---------------------------------------------- | -------------------------------- |
| Allow   | The command proceeds under normal permissions. | Fails open.                      |
| Ask     | The justified command is put to a person.      | Fails closed.                    |
| Deny    | The command still does not run.                | Fails closed (proposed default). |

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

These describe what happens when the engine is running but cannot decide at all, for example because input is too large, evaluation timed out, or input could not be parsed. Fail open means the command proceeds under normal host permissions. The hook steps aside, as in [allow](#allow). Fail closed means the command does not proceed on the agent's say-so. Neither is silent: the agent is told the rule could not be checked, and the event is recorded, on the same [best-effort basis](integration-guide.md#adjust-the-rules-as-you-learn) as every decision record.

| Outcome                          | Failure direction                |
| -------------------------------- | -------------------------------- |
| Nudge                            | Fails open.                      |
| Challenge that resolves to allow | Fails open.                      |
| Challenge that resolves to ask   | Fails closed.                    |
| Challenge that resolves to deny  | Fails closed (proposed default). |
| Hard deny                        | Fails closed.                    |

**Open:** In a total engine outage, the shim cannot know which rules exist; it returns [neutral output](product-principles.md#failure-behavior) and can tell the agent nothing. What steering should do in that case is not settled. The [product principles](product-principles.md#failure-behavior) say “Engine failure must fail open”; for a running engine, that conflicts with hard denies and challenges that resolve to ask, which fail closed. The principles will be reconciled separately.

**Proposed default:** When failing closed and no person is present to answer, the command is refused and the agent is told to report it.

## Hard deny

A hard deny is a rule outcome that resolves the hook to deny whatever justification comment the command carries. No justification is requested or considered; a marker naming the rule changes nothing. A [challenge](#challenge) that resolves to deny instead asks for the justification first, in order to record it.

Following [every block points somewhere](product-principles.md#every-block-points-somewhere), a hard deny's message says what to stop, what to report to the operator, and whether independent work can continue. The integration guide's [Respect a hard deny](integration-guide.md#respect-a-hard-deny) example shows this.

When a hard deny rule cannot be evaluated because input is too large, evaluation timed out, input could not be parsed, or its predicate errored, the command does not proceed: a hard deny fails closed.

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

It names one rule; its reason applies to the submitted input only, not the session or later commands. Only actual full-line comments before executable content count, so strings and heredoc bodies cannot supply one. Multiple rules need separate leading comment lines. A justification removes only the named steering objection and grants no host permission; it never overrides a hard deny. See [product principles](product-principles.md#what-we-are-not-solving-for).

**Open:** Reason-quality validation and related questions are listed in [R4](integration-guide.md#not-yet-settled).

## Neutral output

**Definition pending.**

> Neutral output resumes ordinary host permissions; it is not an explicit permission grant. — [Product principles](product-principles.md#failure-behavior)

## Nudge

A nudge is a [rule](../AGENTS.md#glossary) outcome that resolves the hook to [allow](#allow) with advice. The request proceeds unaltered through normal host permission handling. A nudge never blocks, delays or changes the command; a changed command is a rewrite. The advice names the rule and explains what to prefer next time and why. A redirect stays pointer-only unless the registered rule supplies the exact invocation and evidence of an operator grant covering it in the current execution context.

The advice must reach the model. On Claude Code that means added context, since an allow reason is not model-visible there. If the host cannot deliver it, no nudge happened. It grants nothing: host permissions still apply. It never outranks a block. It concerns later commands, since the agent reads it alongside the result of that request. A nudge is a rule whose failure to fire harms nothing, so it fails open.

A warning that expects the agent to stop and reconsider is a challenge; a silent change to the command is a rewrite; a question to a person is an ask. None is a nudge.

**Proposed defaults:**

- A repeated nudge is shown occasionally, not on every matching command.
- An ignored nudge does not escalate automatically to a stronger outcome.

## Rewrite

**Definition pending.**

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
