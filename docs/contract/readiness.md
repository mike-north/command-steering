# Readiness

**Open boundary:** The file-hash and registry checks proposed here conflict with the
[ecosystem map](../../AGENTS.md#command-steering), which assigns tool assessment, fingerprints
and approval to other layers. Their replacement requires a design decision; this section is not
a settled implementation contract.

A rule that redirects the agent to a tool is only useful while that tool is usable. A rule names
the tools its advice depends on in `requires`, and the engine checks them at every decision in
which the rule matches. When a required tool is missing, changed or unverified, the rule contributes
nothing: no redirect, no block, no nudge and no runnable form. The original command goes on to the
host's ordinary permissions. Other rules' contributions, including denials, still apply.

The guarantee is bounded, not absolute. At each decision the engine does a cheap freshness check,
and a small, documented window is accepted (below).

Steering does not stage, hash for approval, approve or vet tools. It checks only that the files a
registrant vouched for are still the files it vouched for. Approval, revocation and drift remain
the registrant's responsibility, and a tool invoked directly still goes through the registrant's own
checks; steering's fallback never waives them.

## `requires`

```json
{
  "requires": {
    "registry": {
      "path": "~/.local/share/toolbox/registry.json",
      "sha256": "6f1ed002ab5595859014ebf0951522d9c35c0e4a57e2e8ebd4f6ea6f1c8b2a10"
    },
    "tools": [
      {
        "name": "gh-pr-checks",
        "path": "~/.local/share/toolbox/bin/gh-pr-checks",
        "sha256": "9b2c7e4f0a3d1c58e6b7a29f4d03c1e8b5a6f7d2c9e0b1a4f3d6c8e7b2a5f0d1"
      }
    ]
  }
}
```

| Field             | Required          | Meaning                                                                                                                                            |
| ----------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools`           | yes, at least one | The tools the rule's advice depends on.                                                                                                            |
| `tools[].name`    | yes               | A label for records and `validate` output, unique within the rule and never `registry`.                                                            |
| `tools[].path`    | yes               | The tool's file: absolute, `~/`-relative, or (project and local scope only) relative to the project root.                                          |
| `tools[].sha256`  | yes               | The SHA-256 of the file's content the registrant verified, lowercase hex.                                                                          |
| `registry`        | no                | The registrant's record of approved tools. When present, the rule is ready only while that file's content is unchanged since the rule was written. |
| `registry.path`   | with `registry`   | As for `tools[].path`.                                                                                                                             |
| `registry.sha256` | with `registry`   | The SHA-256 of the registry file's content when the registrant wrote the rule.                                                                     |

Records and `validate` reports name each required file. The registry's entry uses the reserved
name `registry`. A `tools[].name` must be unique within its rule and must not be `registry`;
`validate` reports a finding otherwise.

A registrant that changes its registry (an approval, a revocation, a retirement) republishes every
rule that names that registry, with the new digest, or removes it. Until it does, those rules are
unverified and contribute nothing. Steering never reads the registry's contents, so it does not
depend on the registrant's format.

## States

The engine keeps one state per required file:

| State        | Meaning                                                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `verified`   | The file exists and its content hash equals the recorded `sha256`, established within the freshness window.                      |
| `missing`    | The file does not exist.                                                                                                         |
| `changed`    | The file exists and its content hash differs from the recorded `sha256`.                                                         |
| `unverified` | Readiness could not be established: the file is unreadable, larger than the hashing limit, or the check failed or was cut short. |

A rule is ready only when its registry, if named, and every required tool are `verified`. Any other
state makes the rule contribute nothing for this decision. A proven failure (`missing`, `changed`)
is recorded as such, never flattened into `unverified`.

## The freshness check

**Proposed default:** for each required file of a matched rule, at each decision:

1. `stat` the file (following symbolic links). If it does not exist, the state is `missing`.
2. If the device, inode, size, modification time and change time equal those recorded when the
   engine last hashed the file, and that hash was taken less than **60 seconds** ago, the previous
   state stands.
3. Otherwise hash the file now. Files up to 1 MiB are hashed within the decision; a larger file is
   `unverified`. The new hash and `stat` values replace the recorded ones.

A file is hashed at most once per decision, however many rules require it. Readiness checks run
inside the [engine budget](evaluation.md#deadline); a check the budget cuts short leaves the file
`unverified`, and the rule is then [unchecked](evaluation.md#unchecked-rules) (`not-evaluated`),
not "not ready", because a large command can spend the budget. The
[rule cache](matching.md#rule-cache) has a separate validation key.

## The accepted window

A change to a required file is seen by the first decision that starts after it, except:

- **A change `stat` cannot see.** A rewrite that leaves device, inode, size, modification time and
  change time all equal is detected at the next re-hash, at most 60 seconds later. On filesystems
  with nanosecond timestamps, any content write moves the change time, so in practice this window
  is the filesystem's timestamp granularity.
- **A change after the decision.** A decision is advice about the command in front of it. A file
  changed between a decision and the agent's next command is checked again when that command
  arrives; the tool's own invocation is a new command, and the registrant's checks still apply to it.

Steering offers no reservation or lease on a tool's content; a check is a point in time.

## Rendering when a rule is not ready

A rule that is not ready contributes nothing, so when no other rule matches, the host receives
neutral output. **Proposed default:** no message is shown to the agent about the unavailable tool.
The decision record lists the rule with its readiness states, so the registrant and the person can
see why the redirect did not happen.

## Replacement coverage

The predicate defines the commands a rule covers. A registrant registers a blocking redirect only
for command shapes its tool fully covers. Where a tool covers part of what the command does, the
rule is a nudge whose message states the covered part and the gap, and it offers no replacement for
the whole command.
