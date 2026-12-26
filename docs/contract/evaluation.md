# Evaluation

How one decision is made, from the command the host reports to the response the host receives.

## Pipeline

1. **Resolve environment facts, then parse and analyze.** Establish the request's
   [environment facts](rule-context.md#environment-facts) and rule eligibility before shell
   analysis. Build the [full facts and initial bounded contexts](rule-context.md#builder-api)
   from one parse and analysis. Handle failures as [unanalyzable input](#unanalyzable-input).
2. **Read justification markers** from the builder's parse snapshot ([justification](#justification)).
3. **Select enforcing candidates.** For each site, select eligible rules in `enforce` [mode](scopes.md#rule-modes)
   whose [anchors](registration.md#anchoring) include its command name, full effective command,
   a wrapper, or the reason its effective command is unknown. Read these values from the
   builder's full facts, including the entire wrapper chain.
4. **Evaluate predicates** for those candidates in verdict order: deny over every site first,
   then block, rewrite and nudge. Each evaluation runs in a worker with a
   [deadline](matching.md#isolation-and-deadline). Use [bounded evaluation](rule-context.md#bounded-evaluation)
   to establish the same result as CEL on the full context, projecting any requested window from
   the same builder result. Unavailable results and errors are [unchecked](#unchecked-rules) for
   that site. A rule matches when its predicate has an accepted true result for at least one site.
5. **Check readiness** of the tools each matched rule requires ([readiness](readiness.md)).
6. **Apply justifications** to matched blocks.
7. **Render suggestions and replacements**, and evaluate each rendered candidate using enforcing
   rules only ([suggestions and rewrites](#suggestions-and-rewrites)).
8. **Combine** enforcing contributions and enforcing evaluation failures
   ([scopes and verdicts](scopes.md#verdicts)).
9. **Respond** in the host's format. After releasing the reply, schedule best-effort shadow work
   and write the [decision record](decision-records.md).

Live evaluation ends when the reply is released. Shadow validation, candidate selection,
context transfer, evaluation, and record writing use separate, best-effort capacity after reply
release. Shadow work never uses a live worker or delays a reply, including replies to later
requests. Skip unfinished shadow work if its capacity is unavailable or its
[budget](#deadline) expires. A skipped shadow check has no live failure effect.
The [record](decision-records.md#shadow-decisions) describes the result available for comparison.

**Acceptance case.** With an enforcing rewrite and a shadow deny that exhausts its budget, the
live reply must offer the same rewrite as with shadow disabled. The record reports the unfinished
shadow evaluation. A parse failure with only a shadow deny must use the enforcing failure policy
for an empty rule set.

## Justification

A justification clears one matched block whose action has `exits.justify: true`. The marker
names its [rule identity](rule-file.md#rule-identity) using this grammar:

```text
^# command-steering:justify (?<scope>user|project|local)/(?<rule>[a-z][a-z0-9-]{0,63}) -- (?<reason>\S(?:[^\r\n]*\S)?)$
```

- **Only leading top-level comments count.** Accept a standalone sh-ast `Comment` only before
  the start of the first top-level `Stmt`. Compare the comment's hash position with the first
  statement's start position as supplied by sh-ast. The comment must be on an earlier line.
  Assignment-only and redirection-only statements delimit the prefix even when sh-analysis
  emits no command site for them. Ignore comments in later statements or nested constructs.
  When there are no statements, leading file comments can be recorded but cannot clear a block.
- **A marker addresses one rule identity.** Both the scope and the name must match. A second
  block with the same name in a different scope needs its own marker. A syntactically valid
  marker targeting a missing rule, a nonmatching rule, or an action without a justification exit
  is recorded as ignored. An unqualified name does not form a marker.
- **Reason limits.** A reason has 1–500 Unicode code points. The grammar requires a non-empty
  reason. A longer reason or a placeholder that starts with `<` and ends with `>` is ignored.
  The record retains its length and digest when available.
- **A justified block contributes `continue`.** Other rules are unaffected: a justified retry of
  one rule never overrides another rule's block or deny.
- **A marker applies to the input it is part of**, not to the session or later commands.

**Acceptance case.** With a justifiable project block `gh-api-intent`, the input

```text
# command-steering:justify project/gh-api-intent -- No available tool reads this setting.
gh api repos/acme/widgets/actions/permissions && echo "$(gh api repos/acme/widgets/topics)"
```

matches the rule at two sites, one of them inside a command substitution. The one marker clears
the rule at every site it matched in the submission, so `gh-api-intent` contributes `continue`.
Every other rule still applies to both sites.

**Proposed default:** a justification works on the first attempt. A command that carries a valid
marker for a matching justifiable block clears that contribution on the first attempt, even if the
rule has no earlier decision for the input.
No per-session state is kept.

### Behaviour this contract rules out

These cases define the boundary of a justification.

| Input                                                                                                                                                                                                                              | Expected decision                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| A command with a well-formed qualified marker after the command on the same line, submitted twice.                                                                                                                                 | The block stands both times. The trailing comment is outside the leading prefix.                                                |
| `# command-steering:justify project/gh-api-intent -- No available tool reads this setting.` followed by `gh api repos/acme/widgets/actions/permissions && rm notes.txt`, with a block rule on `rm` (`rm-workspace`) also matching. | `gh-api-intent` is justified; `rm-workspace` still blocks, so the command does not run. A reason clears only the rule it names. |
| `rm notes.txt`, then a heredoc whose body contains `# command-steering:justify project/rm-workspace -- reason text inside heredoc data`.                                                                                           | `rm-workspace` blocks. Heredoc data never supplies a marker.                                                                    |
| User and project instances of `gh-api-intent` both match, with only a leading `project/gh-api-intent` marker.                                                                                                                      | The project instance contributes `continue`. The user instance still blocks.                                                    |
| `MODE=local` on the first line, a well-formed project marker on the next, then the matching command.                                                                                                                               | The block stands. The assignment is the first statement.                                                                        |

## Suggestions and rewrites

A rule offers a runnable command only when steering can stand behind it.

1. **Render.** Apply the [template's whole-input checks](rule-file.md#command-templates). Use
   the builder's full static facts, source and positions. Require a known `cwd` when the
   template uses it. A distinct rendered candidate receives its own builder result.
2. **Evaluate the candidate.** Evaluate the rendered command against enforcing rules in the same
   working directory. Apply no justification markers during this check. Offer it only when its
   verdict is `continue` or `nudge`. Evaluate one level deep, with candidate suggestions suppressed.
3. **Fall back when it can't be offered.** A fallback never lowers the verdict a rule contributes:
   whether a runnable form can be offered depends on the shape of the input, which the command
   controls, so it must not decide whether the command runs.
   - A nudge's suggestion is omitted; the nudge's message is still shown.
   - A block's suggestion exit is omitted. The block keeps its message and its other exits, and at
     least one remains, because a [block](rule-file.md#block) must name an exit besides a
     suggestion.
   - A rewrite still declines the command. The agent sees the message without a replacement and
     writes the canonical form itself. **Proposed default.**

A rewrite is always decline-and-resubmit: the command does not run, and the agent resubmits a
canonical form, which passes through every hook again as a new attempt. Steering never reports the
original command as what executed, and never changes the command in place. A rewrite enforces its
canonical form: a command a rewrite rule matches does not run until it no longer matches.

## Host response

The engine produces a host-neutral outcome, and the host adapter renders it:

| Verdict                    | Host outcome                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `continue`                 | Neutral output that leaves ordinary host permissions in force. When evaluation requires a failure explanation, carry it as added context. Otherwise omit context. |
| `nudge`                    | [Allow](../glossary.md#allow), with advice as model-visible context.                                                                                              |
| `rewrite`, `block`, `deny` | Decline, with the messages as the model-visible reason.                                                                                                           |

Deliver every required failure explanation through the same model-visible channel as the
decision's message. For `continue` and `nudge`, use added context. For a decline, include the
explanation in the reason. Fail-open explanations remain visible alongside completed rule
messages.

**Acceptance case.** When analysis fails with only an eligible nudge rule, the adapter sends
neutral output. The host exposes the explanation as added context and applies its ordinary
permission handling.

Neutral output is not an explicit permission grant. The message layout follows the examples in the
[integration guide](../integration-guide.md#work-with-the-agent-each-day): a header line
`command-steering [<name>] <label>:` per rule, the rule's message, then its exits or replacement.
A retry form carries the rule's qualified identity in the marker.

The label names the rule's action and the exits it declares:

| Action and exits                                            | Label                             |
| ----------------------------------------------------------- | --------------------------------- |
| `deny`                                                      | `hard deny`                       |
| `block` with a `shape` exit, whatever its other exits       | `block with agent-driven rewrite` |
| `block` with `justify` and no `shape` exit                  | `block unless justified`          |
| `block` with neither `shape` nor `justify` (only `instead`) | `block`                           |
| `rewrite`                                                   | `rewrite`                         |
| `nudge`                                                     | `nudge`                           |

The plain `block` label is a **proposed default**; no example uses it yet. An
[unchecked rule](#unchecked-rules) uses its own header instead.

## Unchecked rules

A rule is **unchecked** when its result could not be established. Causes include a cut context
(`truncated`), a predicate error (`error`), an exhausted predicate deadline (`timeout`), and an
exhausted engine budget (`not-evaluated`). The [failure decision table](../glossary.md#fail-open--fail-closed)
defines affected rules, failure direction and messages. In particular, an unchecked hard deny
fails closed; a nudge or challenge resolving to allow fails open, as does a standalone rewrite
under the proposed default. Apply this policy to unchecked enforcing sites even when the same rule
matches another site. Completed decisions remain in effect. A rule excluded by its environment dependencies is
ineligible rather than unchecked, including on analysis failure and when the engine budget
expires. An unchecked evaluation establishes
neither a match nor a non-match, and its ordinary exits cannot clear the failure. Unchecked shadow
work contributes only to the record.

**Proposed default:** an unchecked `block` whose exits do not include `justify`, only `instead` or
`shape`, fails closed, like a challenge that resolves to ask or deny. The failure decision table
does not settle this case; it is [decision 6](open-questions.md#decisions-for-the-maintainer).

**Proposed default:** an unchecked rule that fails closed renders the header
`command-steering [<name>] could not be checked (<cause>):`, with the cause from the table below,
followed by the failure decision table's fail-closed text: stop this attempt, report it to the
operator, and continue independent work; the operator can [pause](../glossary.md#pause) steering,
the message points to the pause instructions, and it tells the agent not to start a pause itself.
For malformed or oversized input, the text first says what to fix before resubmitting, using the
remedy below. It does not
render the rule's own `message` or `report`, because no match was established.

The decision record lists unchecked rules and their causes. The following remedies supplement the
failure messages required by the failure decision table.

**Proposed default:** the cause and remedy the message gives:

| What was exceeded or failed                                                       | Message cause and remedy                                                               |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A word longer than 4,096 characters                                               | "a word is longer than 4,096 characters; pass long text from a file or a heredoc"      |
| A demanded word beyond the 4,096-word window limit or the ordinary 128-word limit | "the command has more than N words; split it into smaller commands"                    |
| More than 8 wrappers                                                              | "the command has more than 8 wrappers; run it with fewer"                              |
| More than 32 enclosing constructs                                                 | "the command is nested more than 32 levels deep; flatten it"                           |
| More than 64 commands or 16 uncertainties, for a rule reading them                | "the input has more than 64 commands; split it"                                        |
| `error`                                                                           | "the rule failed while checking this command; report it to whoever maintains the rule" |
| `timeout`                                                                         | "checking took too long twice; retry the command"                                      |
| `not-evaluated`                                                                   | "steering ran out of time; retry the command, or split it if it is long"               |

## Unanalyzable input

When sh-ast cannot parse input or sh-analysis cannot analyze it, evaluation cannot start. Apply
the [failure decision table](../glossary.md#fail-open--fail-closed) to all eligible enforcing rules. Use only syntax facts to identify sites and anchors. Record the analysis failure and affected
rules on a best-effort basis. When shadow comparison runs, apply the same failure table to its
rules for the counterfactual only.

## Failure behavior

The [failure decision table](../glossary.md#fail-open--fail-closed) governs transport, engine and
evaluation failures, including the cold-fallback boundary. The [pause definition](../glossary.md#pause)
governs the operator's self-expiring pause. Rule loading and validation failures are reported
according to that table. Decision-record write failures do not change the decision.

A required tool that is not ready is addressed in [readiness](readiness.md); a readiness check
cut short by the engine budget leaves the rule unchecked.

## Deadline

The latency figures below are benchmark measurements from one run on an Apple M5 Max under macOS
27.2 with Node 24.14.0, described in the [latency report](../reference/latency-spike.md). They
measured process-to-response cost with a probe, not full analysis or host dispatch. The
[evaluator measurements](appendix-evaluator-measurements.md) come from separate runs on the same
hardware model, under a later macOS release. The transport
here is the shell hook with `nc`, since the product ships no native client.

| Path, measured                                   | p50          | p95          |
| ------------------------------------------------ | ------------ | ------------ |
| Resident daemon, shell hook with startup wrapper | 10.6–11.0 ms | 11.8–12.5 ms |
| Daemon absent, shell hook starts it              | 72.0–72.9 ms | 74.2–75.3 ms |
| Fresh Node process with WASM, no daemon          | 50.9–53.7 ms | 55.2–56.9 ms |
| Daemon unreachable, auto-start disabled          | 9.2–9.4 ms   | 9.7–10.3 ms  |

The same report recorded one fault test in which a shell wrapper without a total deadline took
1,198 ms to give up on a missing Node. A total deadline is therefore part of the contract, not an
implementation detail. Predicate evaluation itself is small next to these figures: the
[evaluator measurements](appendix-evaluator-measurements.md) put five warm evaluations at about a
microsecond, and a cold process with the evaluator at about 51 ms median.

**Proposed default:**

| Budget                                                                | Value  |
| --------------------------------------------------------------------- | ------ |
| Total deadline, from the shim starting to its output being written    | 300 ms |
| The shim stops waiting for an answer, leaving the rest for output, at | 250 ms |
| Engine budget, from receiving a request to sending its reply          | 100 ms |
| Deadline from the start of one predicate attempt, window or retry     | 5 ms   |
| Separate shadow budget, starting after reply release                  | 100 ms |

The total deadline is about four times the slowest measured normal path (daemon start, p95
75 ms), leaving room for real analysis, rule evaluation and slower machines, and stays far below
any host timeout the [integration guide](../integration-guide.md) shows. The engine checks its
budget before each attempt. A [worker attempt](matching.md#isolation-and-deadline) gets
its full interval or is left `not-evaluated`. A full scan of 32 [windows](rule-context.md#windows),
each running to its 5 ms deadline, takes 160 ms and exceeds the engine budget, so a predicate over a
very long word list can end `not-evaluated` and then follows its rule's failure direction. The shim deadline bounds the live reply. Shadow work uses its own deadline and may be skipped if running it
would compete with live work. These budgets must be measured again with the real engine on
supported lower-end machines before they become release gates.
