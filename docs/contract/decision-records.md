# Decision records

The engine records its decisions so a person can see what was steered and why, tune rules, and
compare a rule with what it replaces. Records describe decisions, not proof that a command ran.
Recording is best-effort: a record that cannot be written never changes a verdict.

Records are append-only JSON Lines, one record per line. Each line validates against
[`schemas/decision-record.v1.schema.json`](schemas/decision-record.v1.schema.json).

## Where records go

**Proposed default:**

- Directory: `$XDG_STATE_HOME/command-steering/records/`, or
  `~/.local/state/command-steering/records/` when `XDG_STATE_HOME` is unset, on every platform.
- One file per UTC day: `decisions-YYYY-MM-DD.jsonl`. Records are only ever appended; a file is
  never rewritten, only deleted whole by retention.
- The directory is created with mode `0700` and files with mode `0600`.
- A line is at most 16 KiB of serialized UTF-8, excluding its terminating newline. Apply
  [record size limits](#record-size-limits) before appending.
- Each record is written with a single `write` call on a file opened with `O_APPEND`, so records
  from the daemon and from a cold engine process never interleave within a line.
- A reader skips a line that is not valid JSON or does not validate, the same way it skips a line
  whose `recordVersion` it does not know.

### Digest key

**Proposed default:** the key for `command.digest` and `reasonDigest` is 32 bytes from the
operating system's cryptographically secure random source. It lives at
`<state root>/records.key`, where the state root is the parent of the records directory, with mode
`0600`: outside `records/`, so that a person who shares the records directory, for example in a bug
report, does not share the key with it. Without the key, the digest of a short or guessable command
or reason can be recovered by trying candidates.

- A process that finds no key creates one under a temporary name in the same directory with
  `O_CREAT | O_EXCL`, writes the 32 bytes, and closes it. It then publishes the key with `link()`
  to `records.key`, which fails when `records.key` already exists, and removes the temporary file
  either way. It then reads `records.key` and uses what it holds. `records.key` therefore never
  exists partly written, and the daemon and a cold engine process that start together end with one
  key.
- A process that reads fewer than 32 bytes from `records.key` treats the key as absent and retries
  once; if it still has no complete key, it writes `null` digests.
- A key that is missing is created again. Digests made with the new key don't equal earlier ones,
  so repeats are counted only within one key's lifetime; nothing else changes. Deleting the key is
  how a person rotates it.
- When the key can't be read or created, digests are `null` and the record is still written. A
  missing key never drops a record.
- [Retention](#settings) deletes day files only, never the key.

## Which decisions are recorded

A decision is recorded when any of these holds:

- a rule matched, in any mode;
- a rule was not ready or [unchecked](evaluation.md#unchecked-rules);
- an otherwise matching command anchor was skipped because a rule's environment dependency
  was unknown;
- a shadow rule was a candidate, whether or not it matched;
- the input carried a justification marker;
- the input could not be analyzed.

A decision in which no candidate rule matched, and nothing else above happened, is not recorded.
Rule loading writes `load` records ([below](#load-records)).

## Decision record

The examples use illustrative digests.

```json
{
  "recordVersion": 1,
  "kind": "decision",
  "truncated": false,
  "time": "2026-11-11T20:00:30.123Z",
  "decision": "0b9f6c2e-5d1a-4c8e-9f7a-2e4b6d8a0c13",
  "engine": {
    "version": "0.1.0",
    "ruleFileVersion": 1,
    "contextVersion": 1,
    "wrapperTable": "sha256:3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c3f0c"
  },
  "host": {
    "name": "claude-code",
    "surface": "cli",
    "session": "c0ffee12",
    "event": "PreToolUse"
  },
  "cwd": "/work/widgets",
  "environment": {
    "platform": "darwin",
    "machineClass": null,
    "worktreeRoot": "/work/widgets"
  },
  "command": {
    "digest": "hmac-sha256:9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e9d4e",
    "shape": {
      "sites": [
        {
          "context": [],
          "assignments": 0,
          "wrappers": [],
          "command": "gh",
          "args": ["api", "<arg>"]
        },
        {
          "context": [{ "kind": "and", "side": "right" }],
          "assignments": 0,
          "wrappers": [],
          "command": "gh",
          "args": ["api", "<expansion>"]
        }
      ],
      "uncertainties": 0
    },
    "text": null,
    "textBytes": null,
    "textTruncated": false,
    "truncated": false
  },
  "analysis": "ok",
  "verdict": "continue",
  "shadowVerdict": "continue",
  "rules": [
    {
      "name": "gh-api-intent",
      "scope": "project",
      "mode": "enforce",
      "file": "sha256:51aa51aa51aa51aa51aa51aa51aa51aa51aa51aa51aa51aa51aa51aa51aa51aa",
      "outcome": "justified",
      "verdict": "continue",
      "shown": false,
      "sites": [0],
      "unchecked": [
        { "site": 1, "cause": "error", "error": "EvaluationError" }
      ],
      "modeReason": null,
      "readiness": [],
      "retried": false
    }
  ],
  "justifications": [
    {
      "scope": "project",
      "rule": "gh-api-intent",
      "status": "applied",
      "reasonLength": 69,
      "reasonDigest": "hmac-sha256:64a264a264a264a264a264a264a264a264a264a264a264a264a264a264a264a2",
      "reason": null
    }
  ],
  "proposed": [],
  "timing": { "totalMs": 4.2, "evaluationMs": 0.01 }
}
```

| Field                                        | Meaning                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recordVersion`                              | The record format version, an integer. This file defines `1`. A reader skips lines whose version it does not know.                                                                                                                                                                                  |
| `kind`                                       | `"decision"` or [`"load"`](#load-records).                                                                                                                                                                                                                                                          |
| `truncated`                                  | Whether the writer dropped or shortened record detail to meet the [line limit](#record-size-limits).                                                                                                                                                                                                |
| `time`                                       | When the decision started, RFC 3339 in UTC with milliseconds.                                                                                                                                                                                                                                       |
| `decision`                                   | A random identifier for this decision (a UUID).                                                                                                                                                                                                                                                     |
| `engine`                                     | The engine version, the rule file and context versions it ran, and the digest of the [wrapper table](rule-context.md#custom-wrappers) it used.                                                                                                                                                      |
| `host`                                       | The host, surface, host session identifier and hook event, as the adapter reports them; `null` where unknown.                                                                                                                                                                                       |
| `cwd`                                        | The host-reported working directory, or `null`.                                                                                                                                                                                                                                                     |
| `environment`                                | The [environment facts](rule-context.md#environment-facts) the rules saw.                                                                                                                                                                                                                           |
| `command.digest`                             | An HMAC-SHA-256 of the exact input text, keyed with the [digest key](#digest-key). Equal commands get equal digests on one machine, so repeats can be counted without storing the text, and the text cannot be recovered by guessing without the key. `null` when no key is available.              |
| `command.shape`                              | The command's [shape](#shape), or `null` when `analysis` is not `"ok"`.                                                                                                                                                                                                                             |
| `command.text`                               | The input text or its retained prefix in [full-text mode](#settings). Otherwise `null`.                                                                                                                                                                                                             |
| `command.textBytes`, `command.textTruncated` | The original UTF-8 byte length and whether the text field is a prefix. In shape mode these are `null` and `false`.                                                                                                                                                                                  |
| `command.truncated`                          | Whether the command shape lost detail at a context bound or during record size limiting.                                                                                                                                                                                                            |
| `analysis`                                   | `"ok"`, `"parse-error"` or `"analysis-error"`. Anything but `"ok"` means no rule was evaluated, and the verdict is the one [unanalyzable input](evaluation.md#unanalyzable-input) gets.                                                                                                             |
| `verdict`                                    | The decision's verdict, from `enforce` rules only.                                                                                                                                                                                                                                                  |
| `shadowVerdict`                              | The combined verdict with shadow rules also enforced. Equal to `verdict` when there is no applicable shadow work. `null` when shadow work was skipped or was incomplete.                                                                                                                            |
| `rules`                                      | One entry per candidate rule, per rule affected by a rule-level failure, or per disabled or environment-ineligible rule whose anchors matched.                                                                                                                                                      |
| `justifications`                             | Each marker has `scope` and `rule` for its [rule identity](rule-file.md#rule-identity), `status`, `reasonLength` in Unicode code points, `reasonDigest` keyed like `command.digest` or `null`, and `reason`. Store the reason text only in full-text mode and only within the 500-code-point limit. |
| `proposed`                                   | Each offered suggestion or replacement has `scope` and `rule` for its rule identity, `kind`, `shape`, and the same text fields as `command`. An empty list means no runnable form was offered.                                                                                                      |
| `timing`                                     | Total engine time and the time spent evaluating enforcing predicates, in milliseconds. Both stop accumulating when the reply is released.                                                                                                                                                           |

The example records a justified project block and an error at a second site. The block
contributes `continue`, the error fails open, and the neutral reply carries the required
explanation. An `unknown-environment` entry carries `verdict: null`, empty `sites` and
`unchecked` lists, and `shown: false`, because its predicate did not run.

Each `rules` entry has the rule's `name`, `scope`, effective `mode` and `file` digest, and:

| Field        | Meaning                                                                                                                                                                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `outcome`    | `"matched"`, `"not-matched"`, `"justified"`, `"not-ready"`, `"disabled"`, `"unknown-environment"`, or `"unchecked"`. A rule with both matched and unchecked sites keeps its matched outcome, with `"justified"` or `"not-ready"` when applicable.                                                      |
| `verdict`    | The rule's contribution, or its would-be contribution in shadow mode. A justified block contributes `continue`; `null` represents no contribution. If unchecked sites also contribute a failure verdict, record the most restrictive contribution.                                                     |
| `shown`      | Whether the host reply included this rule's message.                                                                                                                                                                                                                                                   |
| `sites`      | The indexes of the sites with an accepted true predicate result.                                                                                                                                                                                                                                       |
| `unchecked`  | Each unchecked site has its index in `site`, or `null` for a rule-level failure, and a `cause` of `"truncated"`, `"error"`, `"timeout"`, or `"not-evaluated"`. For `"error"`, `error` is the evaluator error class. For other causes it is `null`. A match on another site does not remove this entry. |
| `modeReason` | The applicable settings entry reason, or `null` if the mode came from the rule file or the default.                                                                                                                                                                                                    |
| `readiness`  | For a rule with `requires`: each required file's `name` and [state](readiness.md#states). The registry's entry has the reserved name `registry`, which no tool may use.                                                                                                                                |
| `retried`    | Whether an evaluation of this rule passed its deadline and was [retried](matching.md#isolation-and-deadline).                                                                                                                                                                                          |

## Shadow decisions

Shadow work runs in a separate budget after reply release ([pipeline](evaluation.md#pipeline)).
Record its would-be contribution with `mode: "shadow"` and `shown: false`. A completed false
predicate has `outcome: "not-matched"`. For an evaluation skipped or left unfinished by the shadow
budget, use `not-evaluated` in `unchecked` and set `shadowVerdict` to `null`. If shadow work
was complete, combine its would-be contributions and failures with the enforcing contributions for
`shadowVerdict`. The live verdict, messages and suggestions remain those released to the host.

## Record size limits

Measure serialized JSON bytes, including escapes. Apply these steps when a record exceeds the line
limit, stopping as soon as it fits:

1. Shorten shape argument lists from the end. Set `command.truncated` if the command shape lost
   detail.
2. Shorten full-text fields from the end at Unicode code point boundaries. Preserve
   `textBytes` and set `textTruncated: true` on each shortened field. A retained prefix can be
   empty. For example, the representation of a 17,007-byte input can be:

   ```json
   {
     "text": "printf ",
     "textBytes": 17007,
     "textTruncated": true
   }
   ```

3. If needed, remove remaining detail from the ends of the shape site lists, proposed forms,
   justification entries, and rule entries, in that order. Keep the verdicts, decision identity,
   digests, and analysis status. If needed, replace nullable host, directory, and environment
   strings with `null`. A load record can shorten its path at a code point boundary.

Set the record's top-level `truncated` flag for any of these steps and include the flag in the
size check. This keeps a bounded summary even when the detailed representation alone exceeds the
line limit.

## Shape

The shape records what a command looked like without recording its argument values. It is built
from the [rule context](rule-context.md), never from the raw text:

- **Sites:** one entry per command site, in order, with its `context` constructs, its number of
  `assignments`, its `wrappers` by name, its `command` and its `args`. A function frame stores
  one `"<name>"` placeholder per projected name, including unknown names. Omit flags and operands consumed by peeled wrappers, as well as assignment names
  and values.
- **Command:** the site's `name` when the effective command has no `/`, or `"<path>/"` followed
  by `name` otherwise. An unknown or empty static name uses `"<unknown>"`. A non-static command
  uses its reason in angle brackets, such as `"<expansion>"`.
- **Arguments:** each word of `args` becomes one token, by the first rule that applies:

  | Word                                                                                    | Token                                 |
  | --------------------------------------------------------------------------------------- | ------------------------------------- |
  | not static                                                                              | `<reason>`, for example `<expansion>` |
  | equal to a string literal in the predicate of a rule that was a candidate for this site | the word                              |
  | `--`                                                                                    | `--`                                  |
  | a long option without a value, `--name` (lowercase letters, digits and `-`)             | the word                              |
  | a long option with a value, `--name=value`                                              | `--name=<arg>`                        |
  | a single short option, `-x`                                                             | the word                              |
  | anything else starting with `-`                                                         | `<opt>`                               |
  | anything else                                                                           | `<arg>`                               |

A word is kept only if it is option vocabulary or a rule already names it: a rule's literal is
part of the rule file, not something the command revealed. A non-static word is never printed,
including the name of the variable it expands.

**Justification reasons** are free text the agent writes, and they often quote the targets and
values the command uses. **Proposed default:** under `command: "shape"` a justification is
recorded with its rule identity, status, `reasonLength` and `reasonDigest`, and `reason: null`. The text is
recorded only under `command: "full"` and only for reasons up to 500 Unicode code points. The digest lets repeated reasons be counted without storing
them.

| Command                                                           | Rules that were candidates  | `command` and `args`                                                 |
| ----------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------- |
| `gh api repos/acme/widgets/actions/permissions`                   | one with literal `"api"`    | `gh` `["api", "<arg>"]`                                              |
| `curl -fsSL -H "Authorization: token abc123" https://example.com` | none with these literals    | `curl` `["<opt>", "-H", "<arg>", "<arg>"]`                           |
| `sudo -u deploy rm -rf /work/widgets`                             | none with these literals    | `rm` `["<opt>", "<arg>"]`, `wrappers` `["sudo"]`                     |
| `TOKEN=abc123 ./deploy.sh --env=prod "$TARGET"`                   | none                        | `<path>/deploy.sh` `["--env=<arg>", "<expansion>"]`, `assignments` 1 |
| `git commit -n -m "wip"`                                          | one with `"commit"`, `"-n"` | `git` `["commit", "-n", "-m", "<arg>"]`                              |

## Load records

The engine writes a `load` record when it refuses a rule or settings file, once per distinct file
content. If the bytes could not be read, record the path and findings once while that refusal
persists.

```json
{
  "recordVersion": 1,
  "kind": "load",
  "truncated": false,
  "time": "2026-11-11T20:00:29.870Z",
  "engine": {
    "version": "0.1.0",
    "ruleFileVersion": 1,
    "contextVersion": 1,
    "wrapperTable": null,
    "wrapperTableUnavailableReason": "settings-invalid"
  },
  "scope": "user",
  "path": "/home/operator/.config/command-steering/settings.json",
  "file": "sha256:77c177c177c177c177c177c177c177c177c177c177c177c177c177c177c177c1",
  "rule": null,
  "status": "refused",
  "findings": ["settings/wrapper-default"]
}
```

`file` is `null` when the bytes could not be read. `rule` is `null` when the name could not be
read or the file is settings. `findings` lists distinct finding codes. Invalid applicable
settings leave `engine.wrapperTable` null and supply the same reason as the
[validation report](registration.md#output). A load record with an available table includes
its digest and omits that reason. A decision record always uses an available table.

## Settings

The `records` object in the user [settings file](scopes.md#settings-files). **Proposed default**
values are shown.

| Field           | Default   | Meaning                                                                                                                                                              |
| --------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command`       | `"shape"` | `"shape"` records the shape only. `"full"` also records input text and offered command text, subject to the line limit. Full text is opt-in and can contain secrets. |
| `retentionDays` | `30`      | Files whose day is older than this are deleted. 1 to 365.                                                                                                            |
| `maxMegabytes`  | `100`     | When the files together exceed this, the oldest are deleted until they fit. 1 to 1,024.                                                                              |

Retention runs when the daemon starts and then once a day, and deletes whole files, oldest first.
Records are only in user scope: a project cannot turn on full-text recording of a person's
commands.

## Design rationale

- **Shadow execution follows reply release.** Separate capacity keeps comparison work out of
  live latency and failure handling. An incomplete comparison leaves the counterfactual
  verdict unknown.
- **Templates replace a plain call and verify the surrounding tree.** A command-site count
  cannot account for redirections, assignments or other shell operations. Keeping v1 templates
  within a single call avoids defining a compound-command editing language. Comparing the outer
  argument vector allows a template to name a wrapper explicitly.
- **Only observations CEL needs affect a bounded decision.** Lazy windows keep one CEL
  accumulator and preserve short-circuiting, including absorption of an earlier error.
  An omitted suffix leaves the rule unchecked only when the accumulator still needs it.
  This allows a lower bound proved in the first window to settle immediately.
- **Anchors refer to the original context binding.** Reserving its names keeps candidate
  indexing sound without requiring validation to prove that arbitrary aliases preserve identity.
- **Function name lists preserve source order and position.** Strict UTF-8 decoding with an
  unknown slot retains valid names and list shape without inventing replacement names. The
  bounded list keeps predicate cost finite.
- **Wrapper identity follows resolution.** Allowing both effective and wrapper anchors covers
  operations where wrapper processing stops as well as operations that reach another command.
- **Validation reuse follows input identity.** A content and configuration key keeps one set
  of checks for cold and warm loading. Refusing invalid settings as an unavailable configuration
  avoids re-enabling a disabled rule and avoids dependence on a daemon's history.
- **Regex syntax uses the engines' shared forms.** Limiting counted repeats and spelling out
  bracket syntax keeps validation and the parity check on the same language.
- **Records keep verdicts and bounded detail.** A separate unchecked list preserves mixed
  site outcomes. Explicit text length and truncation keep large inputs diagnosable within the
  append limit. The same reason limit applies at evaluation and serialization.

- **CEL keeps its string semantics in both evaluators.** The runtime supplies code-point
  indexing and corrects the case, whitespace, and split overloads with different JavaScript
  behavior. The conformance gate exercises the bundled evaluator configuration.
- **Both default tables reserve their names and path basenames.** Sh-analysis prefers an exact
  wrapper path match and resolves wrappers before checking embedded-command interpreters.
  Reserving the basename protects both defaults, including interpreter lookup on relative paths.
- **A marker names one scoped identity and precedes the first statement.** The explicit scope
  keeps a project exception from clearing a same-named user rule. Statement positions preserve
  the boundary even when the prefix produces no command site.
- **Environment eligibility uses structural dependencies.** Checking the set before evaluation
  keeps unknown facts out of both matching and failure handling. Tracking whole-object reads
  conservatively keeps that guarantee independent of short-circuiting and author guards.
- **Neutral replies carry required failure explanations.** A fail-open verdict preserves
  ordinary permissions while the context explains which checks were incomplete. A recorded
  `continue` contribution distinguishes a justified block from an absent contribution.

- **Inventory follows the parsed Bash program.** Passing the same dialect to both analysis
  calls preserves locale and expansion uncertainty. Project every inventoried site before
  bounding the predicate view so substitutions are eligible within quoted arguments and
  expanding heredocs.
- **Context references have structural types.** Schema-based selection and overload checks
  reject misspelled fields even inside presence tests. The oracle requires a typed input path
  so that context integers match production before a predicate runs.
- **Each attempt gets its own timer.** An attempt starts only with a full interval remaining
  in the decision budget. Transferring context and waiting for a worker consume the decision
  budget without cutting an attempt short.
- **Compilation supplies the supported builtins declaration.** A virtual declaration lets
  the bundled compiler type-check the same Git rule source used in the examples without
  requiring a separate package installation.
- **Reports describe unavailable tables explicitly.** A null digest with a reason preserves
  the settings refusal without implying a table was built. Empty anchor strings preserve
  sh-analysis's static empty command word.

- **The builder retains facts independently of predicate limits.** The complete inventory and
  parser snapshot serve indexing, rendering and justification. The evaluator can recreate
  bounded views from those facts and resolve exact anchor tests without a repeat parse.
  Reason anchors use only the reasons available in the full inventory.
- **Nudge advice is part of every winning nudge outcome.** Delivering repeated advice keeps
  that outcome independent of session history and gives the host an explanation each time.
- **Arguments follow the effective command word.** Chain indices distinguish consumed wrapper
  operands from arguments of a wrapper that runs as the effective command.
