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
- A line is at most 16 KiB. When a record would be longer, its `command.shape` argument lists are
  cut and `command.truncated` is `true`.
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
- a shadow rule was a candidate, whether or not it matched;
- the input carried a justification marker;
- the input could not be analyzed.

A decision in which no candidate rule matched, and nothing else above happened, is not recorded.
Rule loading writes `load` records ([below](#load-records)).

## Decision record

Digests are shortened with `…` in the examples on this page; a record carries them in full.

```json
{
  "recordVersion": 1,
  "kind": "decision",
  "time": "2026-11-11T20:00:30.123Z",
  "decision": "0b9f6c2e-5d1a-4c8e-9f7a-2e4b6d8a0c13",
  "engine": {
    "version": "0.1.0",
    "ruleFileVersion": 1,
    "contextVersion": 1,
    "wrapperTable": "sha256:3f0c…"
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
    "digest": "hmac-sha256:9d4e…",
    "shape": {
      "sites": [
        {
          "context": [],
          "assignments": 0,
          "wrappers": [],
          "command": "gh",
          "args": ["api", "<arg>"]
        }
      ],
      "uncertainties": 0
    },
    "text": null,
    "truncated": false
  },
  "analysis": "ok",
  "verdict": "block",
  "shadowVerdict": "block",
  "rules": [
    {
      "name": "gh-api-intent",
      "scope": "user",
      "mode": "enforce",
      "file": "sha256:51aa…",
      "outcome": "matched",
      "verdict": "block",
      "shown": true,
      "sites": [0],
      "readiness": [],
      "retried": false,
      "error": null
    }
  ],
  "justifications": [],
  "proposed": null,
  "timing": { "totalMs": 4.2, "evaluationMs": 0.01 }
}
```

| Field            | Meaning                                                                                                                                                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recordVersion`  | The record format version, an integer. This file defines `1`. A reader skips lines whose version it does not know.                                                                                                                                                                                    |
| `kind`           | `"decision"` or [`"load"`](#load-records).                                                                                                                                                                                                                                                            |
| `time`           | When the decision started, RFC 3339 in UTC with milliseconds.                                                                                                                                                                                                                                         |
| `decision`       | A random identifier for this decision (a UUID).                                                                                                                                                                                                                                                       |
| `engine`         | The engine version, the rule file and context versions it ran, and the digest of the [wrapper table](rule-context.md#custom-wrappers) it used.                                                                                                                                                        |
| `host`           | The host, surface, host session identifier and hook event, as the adapter reports them; `null` where unknown.                                                                                                                                                                                         |
| `cwd`            | The host-reported working directory, or `null`.                                                                                                                                                                                                                                                       |
| `environment`    | The [environment facts](rule-context.md#environment-facts) the rules saw.                                                                                                                                                                                                                             |
| `command.digest` | An HMAC-SHA-256 of the exact input text, keyed with the [digest key](#digest-key). Equal commands get equal digests on one machine, so repeats can be counted without storing the text, and the text cannot be recovered by guessing without the key. `null` when no key is available.                |
| `command.shape`  | The command's [shape](#shape), or `null` when `analysis` is not `"ok"`.                                                                                                                                                                                                                               |
| `command.text`   | The exact input text when [full text](#settings) is turned on; otherwise `null`.                                                                                                                                                                                                                      |
| `analysis`       | `"ok"`, `"parse-error"` or `"analysis-error"`. Anything but `"ok"` means no rule was evaluated, and the verdict is the one [unanalyzable input](evaluation.md#unanalyzable-input) gets.                                                                                                               |
| `verdict`        | The decision's verdict, from `enforce` rules only.                                                                                                                                                                                                                                                    |
| `shadowVerdict`  | The verdict the decision would have had with every shadow rule enforced. Equal to `verdict` when no shadow rule was a candidate.                                                                                                                                                                      |
| `rules`          | One entry per rule that was a candidate for at least one site, or was disabled while its anchors matched (below).                                                                                                                                                                                     |
| `justifications` | One entry per marker: `rule`, `status` (`"applied"` or `"ignored"`), `reasonLength` (in characters), `reasonDigest` (an HMAC-SHA-256 keyed like `command.digest`, or `null` without a key), and `reason`, the text, only when [full text](#settings) is on and otherwise `null`. See [shape](#shape). |
| `proposed`       | When a suggestion or replacement was offered: `rule`, `kind` (`"suggestion"` or `"replacement"`), its `shape`, and `text` when full text is on. Otherwise `null`.                                                                                                                                     |
| `timing`         | Total engine time and the time spent evaluating predicates, in milliseconds.                                                                                                                                                                                                                          |

Each `rules` entry has the rule's `name`, `scope`, effective `mode` and `file` digest, and:

| Field       | Meaning                                                                                                                                                                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outcome`   | `"matched"`, `"not-matched"`, `"justified"`, `"not-ready"`, `"disabled"`, or one of the [unchecked](evaluation.md#unchecked-rules) causes: `"truncated"`, `"error"`, `"timeout"` or `"not-evaluated"`. When a rule matched some sites and was unchecked for others, `"matched"`. |
| `verdict`   | The verdict the rule contributed, or would have contributed in shadow mode; `null` when it contributed none. For an unchecked rule, the verdict the unchecked policy gave it.                                                                                                    |
| `shown`     | Whether the agent saw this rule's message.                                                                                                                                                                                                                                       |
| `sites`     | The indexes of the sites the predicate was true for, or, for an unchecked outcome, the sites the rule was unchecked for.                                                                                                                                                         |
| `readiness` | For a rule with `requires`: each required file's `name` and [state](readiness.md#states).                                                                                                                                                                                        |
| `retried`   | Whether an evaluation of this rule passed its deadline and was [retried](matching.md#isolation-and-deadline).                                                                                                                                                                    |
| `error`     | For `"error"`: the evaluator's error class, never the message, which can quote command words. Otherwise `null`.                                                                                                                                                                  |

## Shadow decisions

A shadow rule is evaluated like any other and recorded with `mode: "shadow"`, its would-be
`verdict` and `shown: false`. It has no effect: it changes neither `verdict` nor the message, and it
never removes a suggestion. A shadow rule that was a candidate but did not match is recorded with
`outcome: "not-matched"`, so agreement on non-matches can be measured as well as agreement on
matches. `shadowVerdict` shows what the decision would have been with the shadow rules enforced.

## Shape

The shape records what a command looked like without recording its argument values. It is built
from the [rule context](rule-context.md), never from the raw text:

- **Sites:** one entry per command site, in order, with its `context` constructs, its number of
  `assignments`, its `wrappers` by name, its `command` and its `args`. A function construct's
  name is recorded as `"<name>"`. Wrapper flags and operands, and assignment names and values,
  are not recorded.
- **Command:** the site's `name` when its effective command has no `/`; `"<path>/"` followed by the
  `name` when it has one; `"<reason>"`, such as `"<expansion>"`, when the command is not static.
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
recorded with its rule, status, `reasonLength` and `reasonDigest`, and `reason: null`. The text is
recorded only under `command: "full"`. The digest lets repeated reasons be counted without storing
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
content:

```json
{
  "recordVersion": 1,
  "kind": "load",
  "time": "2026-11-11T20:00:29.870Z",
  "engine": {
    "version": "0.1.0",
    "ruleFileVersion": 1,
    "contextVersion": 1,
    "wrapperTable": "sha256:3f0c…"
  },
  "scope": "project",
  "path": "/work/widgets/.command-steering/rules/gh-raw.json",
  "file": "sha256:77c1…",
  "rule": "gh-raw",
  "status": "refused",
  "findings": ["anchor/missing"]
}
```

`rule` is `null` when the name could not be read. `findings` lists codes only.

## Settings

The `records` object in the user [settings file](scopes.md#settings-files). **Proposed default**
values are shown.

| Field           | Default   | Meaning                                                                                                                                              |
| --------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command`       | `"shape"` | `"shape"` records the shape only. `"full"` also records the exact input text and proposed command text. Full text is opt-in and can contain secrets. |
| `retentionDays` | `30`      | Files whose day is older than this are deleted. 1 to 365.                                                                                            |
| `maxMegabytes`  | `100`     | When the files together exceed this, the oldest are deleted until they fit. 1 to 1,024.                                                              |

Retention runs when the daemon starts and then once a day, and deletes whole files, oldest first.
Records are only in user scope: a project cannot turn on full-text recording of a person's
commands.
