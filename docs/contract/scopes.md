# Scopes and verdicts

## Scopes

Rules come from three scopes. Their directories are defined in [registration](registration.md).

| Scope   | Holds                                                          | Applies to                                                 |
| ------- | -------------------------------------------------------------- | ---------------------------------------------------------- |
| user    | A person's own conventions, and rules tools register for them. | Every decision for that user.                              |
| project | Shared conventions, committed with the project.                | Decisions whose project root is that project.              |
| local   | Private adjustments shared by worktrees of one repository.     | Decisions whose worktree shares that Git common directory. |

Rule scope is separate from installation scope. Installing command-steering for a user or for a
project decides which sessions run the engine; it does not decide which rules apply.

All rules from all applicable scopes apply together. No scope overrides another scope's rules by
defining a rule with the same name: both rules apply. The only way to switch a rule off is an
explicit [mode entry](#rule-modes).

## Verdicts

Each matched rule contributes one verdict. The verdicts, from most to least restrictive:

| Order | Verdict    | From action                              | The command                                                                     |
| ----- | ---------- | ---------------------------------------- | ------------------------------------------------------------------------------- |
| 1     | `deny`     | `deny`                                   | does not run; no agent-controlled way through                                   |
| 2     | `block`    | `block`                                  | does not run; the block names its exits                                         |
| 3     | `rewrite`  | `rewrite`                                | does not run; the agent resubmits a canonical form, given exactly when possible |
| 4     | `nudge`    | `nudge`                                  | runs; the agent receives advice                                                 |
| 5     | `continue` | a justified block or no rule contributes | runs; ordinary host permissions decide                                          |

The most restrictive verdict among all contributions is the decision's verdict. A nudge never
overrides a block, and a justified retry of one rule never overrides another rule's block or deny.
A matched rule retains its verdict when its suggestion or replacement cannot be offered.
[Unchecked rules](evaluation.md#unchecked-rules) follow the failure decision table.

## Combining contributions

Render rule messages at the winning verdict. Keep lower contributions in the
[decision record](decision-records.md). Deliver any required failure explanation with the
[host response](evaluation.md#host-response).

- **`deny`:** every matching deny is shown.
- **`block`:** every matching block is shown with its exits. When several blocks allow
  justification, the retry form carries one marker line per [rule identity](rule-file.md#rule-identity). When any shown block does not
  allow justification, the message says that a justification alone will not let the command
  through.
- **`rewrite`:** a decision can offer only one replacement. When exactly one rewrite contributes
  and its replacement can be offered, it is shown. When two or more contribute, every rewrite's
  message is shown and no replacement is offered; the command is still declined. **Proposed
  default.**
- **`nudge`:** deliver every matching enforcing nudge's advice on each such decision, as
  described in the [glossary](../glossary.md#nudge).

Contributions are shown in a fixed order: by scope (local, project, user), then by rule name.

## Rule modes

Every rule is in one of three modes:

| Mode       | Effect                                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enforce`  | The rule is evaluated and its contribution counts.                                                                                                                                                                  |
| `shadow`   | Best-effort [evaluation after the reply](evaluation.md#pipeline) for the [record](decision-records.md#shadow-decisions). It uses separate capacity and has no effect on the live decision, message, or suggestions. |
| `disabled` | The rule is not evaluated. It still loads and is still validated.                                                                                                                                                   |

A rule's mode comes from the first of these that names it:

1. an entry in the **local** settings file, for decisions in any worktree with that Git common directory;
2. an entry in the **user** settings file;
3. the rule file's own `mode` field;
4. otherwise `enforce`.

A settings entry names a rule by name and applies to every rule with that name, in every scope.
Switching a rule off is explicit and by name only: there is no pattern, wildcard or "all rules"
form. **Project** scope has no settings file, so a project can ship a rule in shadow mode but
cannot disable or shadow anyone's rules. `validate` shows which entry sets each rule's mode. An
entry naming a rule that does not exist is not an error, so a rule can be disabled before a tool
registers it.

## Settings files

User and local scope each have one settings file, `<root>/settings.json`. The JSON Schema is
[`schemas/settings.v1.schema.json`](schemas/settings.v1.schema.json).

```json
{
  "schemaVersion": 1,
  "rules": [
    {
      "name": "gh-api-intent",
      "mode": "disabled",
      "reason": "This checkout mirrors GitHub API fixtures and calls gh api deliberately."
    },
    {
      "name": "rm-workspace",
      "mode": "shadow",
      "reason": "Comparing with the existing rm hook before switching it off."
    }
  ],
  "wrappers": [{ "names": ["with-gh-token"], "noArgFlags": ["-q"] }],
  "environment": { "machineClass": "work" },
  "records": { "command": "shape" }
}
```

| Field         | User | Local | Meaning                                                                                                                                                                                      |
| ------------- | ---- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rules`       | yes  | yes   | Mode entries: `name`, `mode` (`enforce`, `shadow` or `disabled`) and a `reason` of 1–500 characters, recorded with every decision it affects.                                                |
| `wrappers`    | yes  | yes   | [Custom wrappers](rule-context.md#custom-wrappers). Local entries are added to user entries. Default wrapper and interpreter names are reserved in both scopes, including as path basenames. |
| `environment` | yes  | no    | `machineClass`, the label behind the [environment fact](rule-context.md#environment-facts).                                                                                                  |
| `records`     | yes  | no    | [Decision record settings](decision-records.md#settings).                                                                                                                                    |

A settings file that names a field its scope does not allow is refused. The
[configuration fails to load](registration.md#what-refused-means) until the settings file is
corrected or removed.
