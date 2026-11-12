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
| `nudge`                    | Continue, with the messages as model-visible context.                      |
| `rewrite`, `block`, `deny` | Decline, with the messages as the model-visible reason.                    |

Neutral output is not an explicit permission grant. The message layout follows the examples in the
[integration guide](../integration-guide.md#work-with-the-agent-each-day): a header line
`command-steering [<rule>] <verdict>:` per rule, the rule's message, then its exits or replacement.

## Unchecked rules

**The contract requires:** an input being too large, too complex or malformed is never a cheaper
way past a deny rule than satisfying it.

A rule is **unchecked** for a site when its anchor matched the site, so the rule was a candidate,
but its result for that site was not established:

| Cause           | When                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `truncated`     | The predicate was false, and the site is [cut](rule-context.md#bounds) for it, or the context has `truncated: true` and the predicate reads `commands` or `uncertainties`. |
| `error`         | The predicate raised an [evaluation error](matching.md#failure-surface).                                                                                                   |
| `timeout`       | The evaluation passed its [deadline](matching.md#isolation-and-deadline), and so did its retry.                                                                            |
| `not-evaluated` | The [engine budget](#deadline) ran out before the evaluation, or before the readiness check of a rule that matched.                                                        |

**Proposed default, pending a [maintainer decision](open-questions.md#decisions-for-the-maintainer):
unchecked rules fail closed.** An unchecked `deny`, `block` or `rewrite` contributes its own
verdict, as if it had matched. An unchecked `nudge` contributes nothing, because a nudge never
stops a command. The alternative, fail open, is one change to this paragraph: an unchecked rule
contributes a `nudge` instead of its own verdict.

Whichever answer applies:

- the agent-facing message names the rule and says it could not be checked, with the specific
  cause and what makes the command checkable (table below), for example
  `command-steering [git-no-verify] could not be checked (a word is longer than 4,096 characters); pass long text from a file or a heredoc`,
  followed by the rule's own message;
- an unchecked block keeps its exits, so a justified retry still passes it;
- an unchecked rewrite offers no replacement;
- the decision record lists the rule with its cause as `outcome` and the verdict it contributed.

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

A rule is a candidate only when its anchor matched, so failing closed applies only where the
program the rule is about is present in the input. Failures of the engine itself, such as a daemon
that can't be reached, are not about any rule and stay fail-open (below).

[Windows](rule-context.md#windows), [long words](rule-context.md#long-words), the
[timeout retry](matching.md#isolation-and-deadline) and `validate`'s
[synthetic corpus](registration.md#checks) narrow how often an ordinary command is unchecked. The
cases that remain are listed in the [maintainer decision](open-questions.md#decisions-for-the-maintainer).

## Unanalyzable input

When sh-ast can't parse the input, or sh-analysis can't analyze it (`ShAnalyzeMaxDepthError`,
`ShAnalyzeResourceError`), there are no command sites, so no anchor can be matched and no rule is
a candidate. Treating that as `continue` would let a construct the analyzer rejects, such as deep
nesting, carry any command past every rule.

**Proposed default, under the same maintainer decision:** an unanalyzable input is scanned
lexically for the anchors of the `deny` and `block` rules loaded in `enforce` mode. The scan works
on the raw text, the one place the engine reads it (predicates never do), so that the guard keeps
the anchored property of [unchecked rules](#unchecked-rules) without a syntax tree:

- the text is scanned after deleting each backslash that is followed by a newline, together with
  that newline, and then removing every other `'`, `"` and `\`, so that `g''it`, `g\it` and `g\`
  followed by a newline and `it` are all seen as `git`, as the shell would join and resolve them.
  The guard's tests include each of these three forms;
- an anchor is found when its value appears as a whole token: preceded by the start of the text,
  white space or one of ``/ ; & | ( ) < > ` $ { } =``, and followed by the end of the text, white
  space or one of those characters other than `/`;
- text containing `$'` or `$"`, whose quoting can spell a name in escapes, counts as containing
  every anchor;
- a rule anchored on the reason its effective command is unknown counts as found in every
  unanalyzable input.

When the scan finds an anchor, the input gets the verdict `block`, with the engine's own message
`command-steering could not analyze this command (<cause>), so [<rule>] could not be checked. Rewrite it as simpler commands in Bash syntax.`
and no justification exit, because the marker itself can't be read. When it finds none, the input
gets `continue`, since no rule is about any program it could name. Under fail open, the block is a
`nudge`. The decision record has `analysis` set to the cause and lists each found rule with outcome
`not-evaluated`.

The parser is the Bash variant, so zsh-only forms (`for f (a b) cmd`, `=(cmd)`, glob qualifiers)
are the likeliest innocent inputs here. How often agents' commands fail to parse is not yet
measured. Shadow mode records `analysis` for every decision, and that rate should be measured
there before the [maintainer decision](open-questions.md#decisions-for-the-maintainer) is made.

## Failure behavior

Engine failures fail open. A rule file that can't be read or is invalid, a required tool that is
not ready, a daemon that can't be reached, or a decision record that can't be written at most
removes steering's contribution, and the command goes on to the host's ordinary permissions.
Failures shaped by the input are [unchecked rules](#unchecked-rules) or
[unanalyzable input](#unanalyzable-input), above.

| Failure                                                       | Effect                                                                                                                                             |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| sh-ast parse error, or a sh-analysis error                    | [Unanalyzable input](#unanalyzable-input).                                                                                                         |
| A site exceeds the [context bounds](rule-context.md#bounds)   | Where windows and long words don't cover it, the site is cut; a rule false over it is [unchecked](#unchecked-rules) (`truncated`).                 |
| A predicate raises an evaluation error for a site             | That rule is [unchecked](#unchecked-rules) for that site (`error`).                                                                                |
| An evaluation passes its 5 ms deadline                        | The worker is replaced and the evaluation retried once; a second timeout leaves that rule [unchecked](#unchecked-rules) for that site (`timeout`). |
| The engine budget runs out                                    | Candidates not yet evaluated are [unchecked](#unchecked-rules) (`not-evaluated`).                                                                  |
| A rule file can't be read or fails validation                 | The file is [refused](registration.md#what-refused-means). Other rules apply.                                                                      |
| A required tool is missing, changed or unverified             | That rule contributes nothing ([readiness](readiness.md)). Other rules apply.                                                                      |
| The daemon can't be reached                                   | The shim falls back to a cold engine process within the deadline; past the deadline, neutral output.                                               |
| The daemon's reply is malformed or arrives after the deadline | The shim discards it and emits neutral output. Unvalidated bytes are never forwarded.                                                              |
| Node can't be started                                         | The shim emits neutral output.                                                                                                                     |
| A decision record can't be written                            | No effect on the verdict.                                                                                                                          |

A tool that is not ready is not an input-shaped failure: the rule's advice depends on a tool that
is gone, and readiness exists so that steering stops pointing at it. A readiness check cut short by
the engine budget is `not-evaluated` instead.

Deny rules are evaluated over every site first, so when the budget runs out the rules left
unevaluated are the least restrictive ones, and those that are left are unchecked, never dropped.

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

| Budget                                                                        | Value  |
| ----------------------------------------------------------------------------- | ------ |
| Total deadline, from the shim starting to its output being written            | 300 ms |
| The shim stops waiting for an answer, leaving the rest for neutral output, at | 250 ms |
| Engine budget, from receiving a request to sending its reply                  | 100 ms |
| Deadline for one predicate evaluation                                         | 5 ms   |

The total deadline is about four times the slowest measured normal path (daemon start, p95
75 ms), leaving room for real analysis, rule evaluation and slower machines, and stays far below
any host timeout the [integration guide](../integration-guide.md) shows. The engine checks its
budget between evaluations, a worker deadline bounds each evaluation, and the shim's deadline is the
backstop for everything else. These budgets must be measured again with the real engine on
supported lower-end machines before they become release gates.
