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

| Field           | Required | Meaning                                                                                                                                                                                |
| --------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | yes      | The rule file format version, an integer. This file defines version `1`. An engine refuses a version it does not support.                                                              |
| `name`          | yes      | The rule's name: `^[a-z][a-z0-9-]{0,63}$`. It equals the file's base name without `.json`. Justification markers, disable entries and decision records refer to the rule by this name. |
| `description`   | yes      | One or two sentences for people reading `validate` output and decision records, 1–500 characters. It is never shown to the agent.                                                      |
| `predicate`     | yes      | When the rule matches. See [predicate](#predicate).                                                                                                                                    |
| `action`        | yes      | What the rule does when it matches. See [actions](#actions).                                                                                                                           |
| `mode`          | no       | `"enforce"` or `"shadow"`. A shadow rule is evaluated and recorded but has no effect ([modes](scopes.md#rule-modes)). **Proposed default:** `"enforce"`.                               |
| `requires`      | no       | Tools the rule's advice depends on, checked at every decision. See [readiness](readiness.md).                                                                                          |
| `registeredBy`  | no       | Provenance for a rule another tool wrote: `{ "tool": "<name>", "version": "<version>" }`. Informational only.                                                                          |

No other top-level field is allowed. A field this version does not define makes the file invalid,
so a newer file is refused by an older engine rather than half-understood.

A name identifies a rule within one [scope](scopes.md). Rules with the same name in different
scopes are distinct rules; they all apply, and a disable entry or justification marker naming that
name addresses all of them. **Proposed default:** a tool that registers rules prefixes their names
with its own name (`toolfab-gh-pr-list`), to avoid colliding with names a person chooses.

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

The command proceeds, and the agent receives the message as model-visible context.

| Field        | Required | Meaning                                                                                     |
| ------------ | -------- | ------------------------------------------------------------------------------------------- |
| `message`    | yes      | The advice.                                                                                 |
| `suggestion` | no       | A runnable alternative for a later equivalent request, as a [template](#command-templates). |

### `rewrite`

The command does not run. The agent is asked to resubmit a canonical form exactly
(decline-and-resubmit).

| Field         | Required | Meaning                                                                                                                                                                                                                              |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `message`     | yes      | Why the canonical form is preferred.                                                                                                                                                                                                 |
| `replacement` | yes      | The canonical form, as a [template](#command-templates).                                                                                                                                                                             |
| `otherwise`   | no       | What the rule contributes when the replacement cannot be offered: `"nudge"` (the message, as a nudge, without a runnable form) or `"none"`. **Proposed default:** `"nudge"`. See [rewrites](evaluation.md#suggestions-and-rewrites). |

For example, a review tool's session commands must name the repository, so that notes cannot land
on another checkout's review. A rewrite appends the known working directory:

```json
{
  "type": "rewrite",
  "message": "Name the repository explicitly, so the note lands on this checkout's review.",
  "replacement": {
    "argv": ["hunk", { "argsFrom": 0 }, "--repo", { "cwd": true }]
  },
  "otherwise": "nudge"
}
```

`hunk session comment add --file a.ts --line 3 --summary x`, run in `/work/widgets`, is declined
with `hunk session comment add --file a.ts --line 3 --summary x --repo /work/widgets` to resubmit
exactly. When the host reports no working directory, the replacement cannot render, and the agent
receives the message as a nudge instead.

### `block`

The command does not run. The block names at least one way forward in `exits`.

| Field              | Required | Meaning                                                                                                                                                     |
| ------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message`          | yes      | The concrete concern.                                                                                                                                       |
| `exits.justify`    | no       | `true` when a [justification marker](evaluation.md#justification) for this rule lets the command through. The rendered block shows the complete retry form. |
| `exits.shape`      | no       | A description of the command shape the agent should rewrite into (a block with agent-driven rewrite). Steering never constructs that command itself.        |
| `exits.instead`    | no       | Prose naming another tool or approach.                                                                                                                      |
| `exits.suggestion` | no       | A runnable alternative, as a [template](#command-templates).                                                                                                |

At least one of `exits.justify: true`, `exits.shape`, `exits.instead` or `exits.suggestion` is
required: every block points somewhere.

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

A template renders only when the input is a single command site with no uncertainties, and every
word it references exists, is static, and (for `cwd`) is known. The rendered command replaces the
whole input, so this rule keeps a suggestion from silently dropping the rest of a compound command.
Otherwise it is unrenderable, and the rule offers no runnable form; see
[suggestions and rewrites](evaluation.md#suggestions-and-rewrites). Literal words contain no NUL
and no line break. Rendered words are shell-quoted by the engine; the rendered command must parse
back, through sh-ast and sh-analysis, to a single command site whose `effective` is the template's
first word and whose words equal the rendered words. A rendering that does not round-trip is
treated as unrenderable.

## Limits

**Proposed default:** a rule file is at most 64 KiB, UTF-8 without a byte order mark, with no
duplicate object keys.
