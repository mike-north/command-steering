# Evaluation

How one decision is made, from the command the host reports to the response the host receives.

## Pipeline

1. **Parse and analyze.** Build the [rule context](rule-context.md) from sh-ast and sh-analysis.
   An input that can't be analyzed is handled as [unanalyzable input](#unanalyzable-input).
2. **Read justification markers** from the leading comments ([justification](#justification)).
3. **Select candidates.** For each command site, the candidate rules are the loaded rules not in
   `disabled` [mode](scopes.md#rule-modes) whose [anchors](registration.md#anchoring) include the
   site's command name, its full effective command, one of its wrappers, or the reason its
   effective command is unknown. **Proposed default:** selection uses the site's whole wrapper chain and the full text of
   its effective command, before any [bound](rule-context.md#bounds) applies, so a wrapper past the
   eighth still makes its rules candidates.
4. **Evaluate predicates**, once per candidate rule per site, in verdict order: deny rules over
   every site first, then block, rewrite and nudge. A rule matches the input when its predicate is
   true for at least one site. Each evaluation runs in a worker with a deadline
   ([isolation](matching.md#isolation-and-deadline)). A rule whose result can't be established for
   a site is [unchecked](#unchecked-rules).
5. **Check readiness** of the tools each matched rule requires ([readiness](readiness.md)).
6. **Apply justifications** to matched blocks.
7. **Render suggestions and replacements**, and evaluate each rendered candidate
   ([suggestions and rewrites](#suggestions-and-rewrites)).
8. **Combine** the contributions of `enforce` rules into one verdict
   ([scopes and verdicts](scopes.md#verdicts)). Shadow rules go through steps 3 to 7 and are set
   aside here.
9. **Respond** in the host's format, then write the [decision record](decision-records.md).

Steps 1 to 8 happen in one engine invocation. The record is written after the response and never
delays it.

## Justification

A justification lets a block whose action has `exits.justify: true` pass. The marker grammar is the
integration guide's:

```text
^# command-steering:justify (?<rule>[a-z][a-z0-9-]*) -- (?<reason>\S(?:[^\r\n]*\S)?)$
```

- **Only real leading comments count.** A marker counts only when it is a comment node in the
  sh-ast syntax tree, it is the only thing on its line, and it appears before the first command
  site. Text in strings, heredoc bodies or trailing comments is never a marker, whatever it
  contains.
- **A marker is bound to the one rule it names.** It applies to every matched block with that name
  and `exits.justify: true`, and to nothing else. A reason never clears another rule. A marker
  naming a nudge, rewrite or deny, a rule that did not match, or no rule at all, has no effect, and
  the decision record lists it as ignored.
- **The reason is checked only for presence.** **Proposed default:** a reason must be non-empty
  (the grammar guarantees that) and must not be a placeholder: a reason that starts with `<` and
  ends with `>`, as the retry forms steering renders do, is ignored. There is no minimum length.
- **A justified block contributes `continue`.** Other rules are unaffected: a justified retry of
  one rule never overrides another rule's block or deny.
- **A marker applies to the input it is part of**, not to the session or later commands.

**Proposed default:** a justification works on the first attempt. A command that carries a valid
marker for a matching justifiable block passes even if that rule never blocked an earlier attempt.
No per-session state is kept.

### Behaviour this contract rules out

Raw-text bypass gates in use today show three behaviours a justification must not have. Each is an
acceptance case.

| Input                                                                                                                                                                                                                      | Expected decision                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A command with a trailing `#bypass_reason: …` comment, submitted twice in a row.                                                                                                                                           | Blocked both times. A trailing comment is not a marker, and repeating a command earns nothing; only a leading marker naming the rule passes it. |
| `# command-steering:justify gh-api-intent -- No available tool reads this setting.` followed by `gh api repos/acme/widgets/actions/permissions && rm notes.txt`, with a block rule on `rm` (`rm-workspace`) also matching. | `gh-api-intent` is justified; `rm-workspace` still blocks, so the command does not run. A reason clears only the rule it names.                 |
| `rm notes.txt`, then a heredoc whose body contains `# command-steering:justify rm-workspace -- reason text inside heredoc data`.                                                                                           | `rm-workspace` blocks. Heredoc data never supplies a marker.                                                                                    |

## Suggestions and rewrites

A rule offers a runnable command only when steering can stand behind it.

1. **Render.** A [template](rule-file.md#command-templates) renders only from static words of the
   matched site and a known `cwd`, and only when the input is a single command site with no
   uncertainties.
2. **Evaluate the candidate.** The rendered command is evaluated through the full rule set, with
   the same working directory and no justification markers. It is offered only when its verdict is
   `continue` or `nudge`. Candidates are evaluated one level deep: a candidate's own suggestions are
   not rendered. Shadow rules do not affect this check.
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

| Verdict                    | Host outcome                                                               |
| -------------------------- | -------------------------------------------------------------------------- |
| `continue`                 | Neutral output: no decision, no context. Ordinary host permissions decide. |
| `nudge`                    | [Allow](../glossary.md#allow), with advice as model-visible context.       |
| `rewrite`, `block`, `deny` | Decline, with the messages as the model-visible reason.                    |

Neutral output is not an explicit permission grant. The message layout follows the examples in the
[integration guide](../integration-guide.md#work-with-the-agent-each-day): a header line
`command-steering [<rule>] <verdict>:` per rule, the rule's message, then its exits or replacement.

## Unchecked rules

A rule is **unchecked** when its result could not be established. Causes include a cut context
(`truncated`), a predicate error (`error`), an exhausted predicate deadline (`timeout`), and an
exhausted engine budget (`not-evaluated`). The [failure decision table](../glossary.md#fail-open--fail-closed)
defines affected rules, failure direction and messages. In particular, an unchecked hard deny
fails closed; a nudge or challenge resolving to allow fails open, as does a standalone rewrite
under the proposed default. Completed decisions remain in effect. An unchecked rule is not a
matched rule, and its ordinary exits do not establish the result of its predicate.

The decision record lists unchecked rules and their causes. The following remedies supplement the
failure messages required by the failure decision table.

**Proposed default:** the cause and remedy the message gives:

| What was exceeded or failed                                        | Message cause and remedy                                                               |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| A word longer than 4,096 characters                                | "a word is longer than 4,096 characters; pass long text from a file or a heredoc"      |
| More than 4,096 words, or more than 128 for a non-windowed rule    | "the command has more than N words; split it into smaller commands"                    |
| More than 8 wrappers                                               | "the command has more than 8 wrappers; run it with fewer"                              |
| More than 32 enclosing constructs                                  | "the command is nested more than 32 levels deep; flatten it"                           |
| More than 64 commands or 16 uncertainties, for a rule reading them | "the input has more than 64 commands; split it"                                        |
| `error`                                                            | "the rule failed while checking this command; report it to whoever maintains the rule" |
| `timeout`                                                          | "checking took too long twice; retry the command"                                      |
| `not-evaluated`                                                    | "steering ran out of time; retry the command, or split it if it is long"               |

## Unanalyzable input

When sh-ast cannot parse input or sh-analysis cannot analyze it, evaluation cannot start. Apply
the [failure decision table](../glossary.md#fail-open--fail-closed) to all active rules; do not
infer command sites or anchors by scanning the raw text. Record the analysis failure and the
affected rules on a best-effort basis.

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
| Deadline for one predicate evaluation                                 | 5 ms   |

The total deadline is about four times the slowest measured normal path (daemon start, p95
75 ms), leaving room for real analysis, rule evaluation and slower machines, and stays far below
any host timeout the [integration guide](../integration-guide.md) shows. The engine checks its
budget between evaluations, a worker deadline bounds each evaluation, and the shim's deadline is the
backstop for everything else. These budgets must be measured again with the real engine on
supported lower-end machines before they become release gates.
