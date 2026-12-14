# Rule file

A rule file is one JSON document holding exactly one rule: a name, a predicate, an action and,
optionally, the tools the rule depends on. Users write rule files by hand or compile them from
celscript; other tools register rules by writing rule files (see [registration](registration.md)).
The JSON Schema is [`schemas/rule-file.v1.schema.json`](schemas/rule-file.v1.schema.json).

```json
{
  "schemaVersion": 1,
  "name": "gh-curl",
  "description": "Suggest gh api for requests to the GitHub REST API made with curl.",
  "predicate": {
    "cel": "site.name == \"curl\" && site.args.exists(a, a.static && a.text.contains(\"api.github.com/\"))",
    "context": 1,
    "source": { "language": "cel" }
  },
  "action": {
    "type": "nudge",
    "message": "This is a GitHub API request. Prefer gh api for its authentication support."
  }
}
```

## Top-level fields

| Field           | Required | Meaning                                                                                                                                                          |
| --------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | yes      | The rule file format version, an integer. This file defines version `1`. An engine refuses a version it does not support.                                        |
| `name`          | yes      | The rule's name: `^[a-z][a-z0-9-]{0,63}$`. It equals the file's base name without `.json`. This is the name component of its [rule identity](#rule-identity).    |
| `description`   | yes      | One or two sentences for people reading `validate` output and decision records, 1–500 characters. It is never shown to the agent.                                |
| `predicate`     | yes      | When the rule matches. See [predicate](#predicate).                                                                                                              |
| `action`        | yes      | What the rule does when it matches. See [actions](#actions).                                                                                                     |
| `mode`          | no       | `"enforce"` or `"shadow"`. Shadow mode schedules best-effort evaluation after the live reply ([modes](scopes.md#rule-modes)). **Proposed default:** `"enforce"`. |
| `requires`      | no       | Provisional v1 field for tools a matched rule depends on. See [readiness](readiness.md).                                                                         |
| `registeredBy`  | no       | Provenance for a rule another tool wrote: `{ "tool": "<name>", "version": "<version>" }`. Informational only.                                                    |

No other top-level field is allowed. A field this version does not define makes the file invalid,
so a newer file is refused by an older engine rather than half-understood.

### Rule identity

A rule's identity is its [scope](scopes.md) and name in the configuration applicable to the
request, written `<scope>/<name>`, for example `project/gh-api-intent`. The scope comes from
the registered location. Rules with the same name in different scopes have distinct identities. A [justification marker](evaluation.md#justification)
addresses one identity. [Mode entries](scopes.md#rule-modes) use the unqualified name and apply
across applicable scopes. **Proposed default:** a registrant prefixes its rule names with its own
name (`toolfab-gh-pr-list`) to avoid collisions.

## Predicate

| Field     | Required | Meaning                                                                                                                                                                                |
| --------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cel`     | yes      | The CEL expression, evaluated once per candidate command site. See [matching](matching.md) for the environment and limits.                                                             |
| `context` | yes      | The [rule context](rule-context.md) version the expression was checked against.                                                                                                        |
| `source`  | yes      | Provenance: `{ "language": "cel" }` for hand-written CEL, or `{ "language": "celscript", "file", "sha256", "compiler" }` for compiled CEL ([compiling](matching.md#compiling-a-rule)). |

## Actions

`action.type` selects one of four actions. Each has a `message` (1–1,000 characters) that states
the concern in terms the agent can act on. The engine adds the rule name and the action's standard
wording; the message does not repeat them.

### `nudge`

A [nudge](../glossary.md#nudge) resolves to allow and delivers model-visible advice for later
commands while the request proceeds unchanged under ordinary host permissions. It never holds or
blocks the request and grants no permission. Repeated matches contribute on every request.
When `nudge` wins, the host reply includes each matched enforcing nudge's advice.

| Field        | Required | Meaning                                                                                     |
| ------------ | -------- | ------------------------------------------------------------------------------------------- |
| `message`    | yes      | The advice.                                                                                 |
| `suggestion` | no       | A runnable alternative for a later equivalent request, as a [template](#command-templates). |

### `rewrite`

The command does not run. The agent is asked to resubmit a canonical form exactly
(decline-and-resubmit). When the replacement can't be offered, the command is still declined, and
the agent writes the canonical form from the message. See
[rewrites](evaluation.md#suggestions-and-rewrites).

| Field         | Required | Meaning                                                                                          |
| ------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `message`     | yes      | Why the canonical form is preferred, worded so the agent can produce it without the replacement. |
| `replacement` | yes      | The canonical form, as a [template](#command-templates).                                         |

A rewrite enforces its canonical form. **Proposed default:** a rule that should only advise a
canonical form, and let the command run when it can't be offered, is a `nudge` with a
`suggestion`.

For example, Hunk session commands can require an explicit repository. A rewrite appends the
known working directory:

```json
{
  "type": "rewrite",
  "message": "Name the repository explicitly with --repo.",
  "replacement": {
    "argv": ["hunk", { "argsFrom": 0 }, "--repo", { "cwd": true }]
  }
}
```

`hunk session comment add --file a.ts --line 3 --summary x`, run in `/work/widgets`, is declined
with `hunk session comment add --file a.ts --line 3 --summary x --repo /work/widgets` to resubmit
exactly. When the host reports no working directory, or the input contains a compound command or a redirection,
the replacement cannot render: the command is declined with the message alone, and the agent adds
`--repo` itself.

### `block`

The command does not run. The block names at least one way forward in `exits`.

| Field              | Required | Meaning                                                                                                                                                                        |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `message`          | yes      | The concrete concern.                                                                                                                                                          |
| `exits.justify`    | no       | `true` when a [justification marker](evaluation.md#justification) for this rule identity can clear the block's contribution. The rendered block shows the complete retry form. |
| `exits.shape`      | no       | A description of the command shape the agent should rewrite into (a block with agent-driven rewrite). Steering never constructs that command itself.                           |
| `exits.instead`    | no       | Prose naming another tool or approach.                                                                                                                                         |
| `exits.suggestion` | no       | A runnable alternative, as a [template](#command-templates).                                                                                                                   |

At least one of `exits.justify: true`, `exits.shape` or `exits.instead` is required: every block
points somewhere. A `suggestion` does not count on its own, because it renders only for a plain
simple call, and adding `&& true` to the command would otherwise leave the block with no exit.
**Proposed default.**

### `deny`

A hard deny. The command does not run, and no marker or retry form lets it through.

| Field     | Required | Meaning                                                         |
| --------- | -------- | --------------------------------------------------------------- |
| `message` | yes      | Why this is outside autonomous work.                            |
| `report`  | yes      | What the agent should report to the operator, 1–500 characters. |

The engine adds that the agent must not retry through another interpreter or add a justification
marker, and that it may continue independent work.

## Command templates

A template describes a runnable command built from literal words and words of the matched command
site. Templates are how a rule offers a suggestion or a replacement without fabricating values it
does not know.

```json
{ "argv": ["gh", "api", { "arg": 1 }] }
```

`argv` is a list of parts. The first part is a literal string, so a template always names the
command it runs. Each later part is one of:

| Part                | Renders as                                                                |
| ------------------- | ------------------------------------------------------------------------- |
| `"text"`            | That literal word.                                                        |
| `{ "arg": n }`      | `site.args[n]` of the matched site.                                       |
| `{ "argsFrom": n }` | `site.args[n]` and every later argument, as separate words. At most once. |
| `{ "cwd": true }`   | The context's `cwd`.                                                      |

Template references use the matched site's full words from the
[builder result](rule-context.md#builder-api).

A template may replace one plain, top-level simple call. The sh-ast tree must contain exactly one
statement with that call and no other shell operations. Reject compound constructs, redirects,
assignments, negation, backgrounding, and expansions within the call. Sh-analysis must report exactly one
site, no uncertainties, full static words, and no peeled wrappers. A known `cwd` is required when
the template uses it. Every referenced argument must exist and be static.

Render the words with shell quoting and replace the call's source span using the builder's
sh-ast positions. Keep all bytes outside that span. Parse the **whole candidate** with sh-ast
and compare its tree with the original builder's tree
without source positions, treating only the replaced call as a hole. Everything outside that call,
including comments, must agree. Reanalyze the candidate with sh-analysis. The replacement must
still be one plain call, and its resolved outer `argv` must equal the rendered words exactly.
A template may explicitly name a wrapper as its first word. If any check fails, omit the runnable
form and apply the [fallback](evaluation.md#suggestions-and-rewrites). Literal template words
contain no NUL or line break.

## Limits

**Proposed default:** a rule file is at most 64 KiB, UTF-8 without a byte order mark, with no
duplicate object keys.
