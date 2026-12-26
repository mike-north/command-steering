# Registration

A rule is registered by writing a valid [rule file](rule-file.md) into a directory steering reads.
A person and another tool register rules the same way; steering never knows which wrote a file or
why the rule exists. Registration involves no hook script, no executable and no call into steering.

## Directories

Each [scope](scopes.md) has a root directory. Rule files live in its `rules/` subdirectory.

| Scope   | Root (**Proposed default**)                                                       | Rule files                 | Inside the project's working tree? |
| ------- | --------------------------------------------------------------------------------- | -------------------------- | ---------------------------------- |
| user    | `$XDG_CONFIG_HOME/command-steering/`, or `~/.config/command-steering/` when unset | `<root>/rules/<name>.json` | no                                 |
| project | `<project root>/.command-steering/`                                               | `<root>/rules/<name>.json` | yes, committed with the project    |
| local   | `<user root>/local/<project key>/`                                                | `<root>/rules/<name>.json` | no                                 |

The same locations are used on every platform. **Proposed default:** the `<project key>` is the
first 32 hexadecimal digits of the SHA-256 of the repository's git common directory, as an
absolute path with symbolic links resolved. The engine finds it without running git: when the
project root's `.git` is a directory, that directory; when it is a file (a linked worktree), the
directory its `gitdir:` line names, or, when that directory has a `commondir` file, the directory
`commondir` names, relative to it. Every linked worktree of a repository therefore shares one local
scope, and a new worktree starts with the settings the person already chose. `validate` prints each
scope's directory, so a person can find the local root of the checkout they are in.

**Proposed default:** the local scope lives outside the working tree, under the user's own
configuration directory. A repository someone clones controls everything inside its working tree,
including files its history adds. If the local scope lived there, a cloned repository could ship a
local settings file that disables a person's rules by name, or registers `git` as a custom wrapper
so that no rule about `git` matches. Keeping it outside the tree means mode entries and custom
wrappers come only from places the person controls: the user scope and their own local directory.
Project scope can register rules, including shadow-mode rules, but has no settings file, so it can
neither switch a rule off nor declare a wrapper. A local directory is keyed by the repository's
common directory, so moving or renaming the main checkout leaves its local settings behind, and
`validate` in the new place shows an empty local scope; adding or removing a linked worktree does
not.

**Proposed default:** the project root is the nearest ancestor of the host-reported working
directory, inclusive, that contains a `.git` entry (a directory, or a file in a linked worktree).
With no such ancestor, or no reported working directory, only user scope applies.

The project root is located from the working directory the host reports for the decision, not from
any `cd` inside the command.

## File naming

- A rule file is named `<name>.json`, where `<name>` matches `^[a-z][a-z0-9-]{0,63}$` and equals
  the file's `name` field.
- Entries whose names start with `.`, entries not ending in `.json`, and subdirectories are
  ignored. A registrant uses this to stage a file before publishing it.
- Any other `.json` entry is a rule file. One whose name does not match the pattern is refused.
- Symbolic links to regular files are followed; the refusal rules apply to the target's content.

## Writing and removing a rule

A registrant:

1. writes the rule file to a staging path, for example a temporary directory;
2. runs `command-steering validate --scope <scope> <staging path>` and stops unless it exits 0;
3. publishes the file atomically: copies it to `<root>/rules/.<name>.json.tmp` and renames that
   to `<root>/rules/<name>.json`.

Removing the file unregisters the rule. A registrant changes a rule by publishing a new version
under the same name. Step 2 is for the registrant's benefit: the engine validates every file again
when it loads it and trusts nothing a registrant checked.

At each decision the engine discovers the applicable rules and settings, including files
previously refused. A publish, removal, or change to any validation input is reflected in the
next decision that starts after the change completes. The engine and `validate` check the same
snapshot of the files and validation inputs. The [rule cache](matching.md#rule-cache) may reuse
a result only for that snapshot's validation key. Mode and readiness annotations come from the
current settings and readiness state.

## Enabling, disabling and shadowing

A registered rule is in one of three modes: `enforce` (it affects decisions), `shadow` (it is
evaluated after the reply for the decision record) or `disabled` (it is not evaluated). A registrant can
register a rule in shadow mode with the rule file's `mode` field, for example to compare a new rule
with an existing hook before switching that hook off. A person sets the mode of any rule, by name,
in a user or local settings file. [Rule modes](scopes.md#rule-modes) defines the precedence.

## Schema version

`schemaVersion` is the first thing the engine reads. A file whose `schemaVersion` is missing, not
an integer, or not a version the engine supports is refused before any other check. **Proposed
default:** until the first stable release an engine supports exactly one rule file version, and a
new version replaces the old without a compatibility period. A registrant that needs to support
several engine versions reads the supported versions from `command-steering validate --json`
(`engine.ruleFileVersions`) and writes one of them.

## What "refused" means

A registration that fails validation is refused. `validate` reports the file and its findings.
Refusal of a rule whose effective mode is known to be shadow affects only diagnostics and records.
When the engine cannot load or validate its enforcing configuration, the
[failure decision table](../glossary.md#fail-open--fail-closed) applies. Refused applicable settings
make that configuration unavailable until the file is corrected or removed. Loading the rest
without those settings could silently switch disabled rules back on.

## The `validate` command

```text
command-steering validate [--json] [--scope user|project|local] [<path>...]
```

With no paths, `validate` checks every rule file and settings file in every scope visible from the
current directory, exactly as the engine would load them. With paths, it checks those files as if
they were registered in the scope `--scope` names; `--scope` is required when a path is not inside
a scope's root.

### Checks

Every check is pass or fail. There are no warnings: a file either loads or is refused.

| Check             | Codes                                                                                                                                                                     | Fails when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File              | `file/unreadable`, `file/too-large`, `file/encoding`, `file/json`, `file/duplicate-key`, `file/name`                                                                      | The file can't be read, exceeds 64 KiB, isn't UTF-8 without a byte order mark, isn't one JSON value, repeats an object key, or its name doesn't match the pattern.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Schema            | `schema/version`, `schema/invalid`, `schema/name-mismatch`                                                                                                                | `schemaVersion` is unsupported; the document doesn't validate against that version's JSON Schema; `name` differs from the file name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Predicate         | `cel/context-version`, `cel/parse`, `cel/type`, `cel/result-type`, `cel/function`, `cel/limit`, `cel/cost`, `cel/pattern`, `cel/unsupported`, `cel/raises`, `cel/binding` | The context version is unsupported; the CEL doesn't parse; it fails the [context type check](#context-type-check); its result isn't `bool`; it calls a function outside the [environment](matching.md#the-cel-environment); it exceeds a [limit](matching.md#limits); its estimated [cost](matching.md#cost) is over budget; a `matches` pattern is not a literal in the [allowed subset](matching.md#regular-expressions); it uses a construct the evaluator is [known to mishandle](matching.md#known-evaluator-issues); it raises an error over the [synthetic corpus](#synthetic-corpus); or it binds a reserved context name. |
| Anchoring         | `anchor/missing`, `anchor/reason`                                                                                                                                         | The predicate can be true without fixing the command identity, or a reason anchor uses a reason unavailable to full-fact candidate selection (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Wrapper-awareness | `wrapper/argv-index`                                                                                                                                                      | The predicate reads `argv` by a constant index (`site.argv[1]`, `commands[0].argv[0]`). Use `args`, `name` or `wrappers` for a position or identity that is independent of additional wrappers. Both effective and wrapper anchors are allowed for names in the configured wrapper table.                                                                                                                                                                                                                                                                                                                                          |
| Action            | `action/template-argsfrom`, `action/template-text`, `action/block-exit`                                                                                                   | A template uses `argsFrom` more than once; a literal word contains NUL or a line break; or a block names no exit besides a `suggestion` ([block](rule-file.md#block)). The schema rejects all three too; `validate` reports them with these codes instead of `schema/invalid`.                                                                                                                                                                                                                                                                                                                                                     |
| Requirements      | `requires/path`                                                                                                                                                           | A required tool or registry path is not absolute, `~/`-relative, or (in project and local scope only) relative to the project root.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Settings          | `settings/scope`, `settings/invalid`, `settings/wrapper-default`                                                                                                          | A settings file exists in project scope; it doesn't validate against the [settings schema](schemas/settings.v1.schema.json) or its scope's allowed fields; or any custom wrapper name or basename [collides with a reserved name](#reserved-default-names).                                                                                                                                                                                                                                                                                                                                                                        |

#### Context type check

Before evaluating the synthetic corpus, check the expanded CEL syntax tree against the
declared version of the [context schema](schemas/rule-context.v1.schema.json). The validator
tracks the schema type of each context-derived receiver through field selections, list
indexes, local bindings, conditional branches, and macro element variables. It checks each
field selection, including the presence test represented by an expanded `has()` macro.
A field on a context record must be declared in an applicable schema variant. A subscript on
a context record must have a literal string key and is checked as a field selection. A
subscript on a list must have a CEL `int` index. A context-derived receiver whose schema type
cannot be established is refused at its use site.

Map schema primitives to CEL types, with `integer` as `int` and `number` as `double`.
A schema `enum` or `const` retains the CEL primitive type of each listed value.
Check operand and result types against the supported CEL overloads using these types and the
CEL types of local values. A field declared on just one variant remains subject to that
variant's discriminant and the synthetic error check. Dynamic maps at runtime do not waive
either check.

`null` has its own type in this check. It is comparable with a value of any context type through
`==` and `!=`. A conditional may have `null` in one branch and a type `T` in the other; its result
is a nullable `T`, which may be compared with `==` and `!=` against a `T` value or `null` and
supports no other operation. The predicates of the four [examples](examples/README.md) must load
under this check; celscript emits forms such as
`cel.bind(t, site.args[0], t == null ? null : t.static) == true` in them. They are must-load cases in the
[conformance gate](matching.md#conformance-gate) corpus.

For example, a rule with predicate
`site.name == "git" && has(site.typographicalError)` is refused with `cel/type` at
`/predicate/cel`. `CommandSite` has no `typographicalError` field. A string index such as
`site.args["0"]` is refused with the same code because `args` is a list.

#### Reserved default names

Reserve every name in sh-analysis's `DEFAULT_TRANSPARENT_WRAPPERS` and
`DEFAULT_EMBEDDED_COMMAND_INTERPRETERS`. Compare each custom `names` entry and its
basename against that set. The basename is the text after the last literal `/`, or the entire
name when it has no slash. Use exact, case-sensitive Bash words for bare names and both
absolute and relative paths. Do not normalize paths, resolve symlinks, fold case, or treat
backslashes as separators.

Refuse the settings file with `settings/wrapper-default` when any name collides. For example,
`env`, `/usr/bin/env`, `bash`, `/bin/bash`, and `./bash` are all reserved spellings.
Sh-analysis tries a wrapper's exact name before its absolute-path basename lookup, and checks
for embedded commands only when it finds no wrapper. Interpreter detection uses a basename
even for a relative path. These collisions are refused before the tables are passed to
sh-analysis.

**Acceptance case.** A custom `bash` wrapper that treats `-c` as an option without an
operand is refused. With default analysis, `bash -c 'printf hello'`, `/bin/bash -c 'printf hello'`,
and `./bash -c 'printf hello'` each have effective reason `embedded-command`.

#### Anchoring

A predicate is anchored when every way it can be true requires the site's command identity to be
one of a fixed set. The engine uses the anchor set to pick candidate rules for each site, and it is
what makes a predicate unable to match every command. Anchor terms are:

- `site.name == "<literal>"`, either operand order;
- `site.name in [<string literals>]`;
- `site.effective.text == "<literal>"` and `site.effective.text in [<string literals>]`, for a
  command matched by its full path;
- `site.effective.reason == "<literal>"`, for an unresolved effective command. The literal must
  be one of the full-fact reasons below;
- `"<literal>" in site.wrappers`.

Check every literal comparison of this reason-anchor form against the reasons that can occur
in the builder's v1 candidate index: `expansion`, `tilde`, `glob`, `brace`, `locale`,
`unsupported`, `unknown-flag`, `embedded-command`, and `ambiguous-assignment`.
Refuse any other literal with `anchor/reason`, even if another term could anchor the
predicate. For example, `site.effective.reason == "oversized"` names a bounded-view
placeholder. `replacement-string` is a launcher-analysis reason, outside v1's inventory.

Check the expanded CEL expression with lexical scopes, including `cel.bind` and the variables
introduced by comprehensions. The binding names `site`, `commands`, `uncertainties`, `cwd`,
`environment`, and `truncated` are reserved. Reject a local binding of any of them
(`cel/binding`). An anchor term must select fields of the original `site` context variable.
Other local names cannot stand in for that variable. For example, both
`cel.bind(site, {"name": "printf"}, site.name == "printf")` and a comprehension with `site`
as its element variable are refused.

A predicate is anchored when it is an anchor term; a conjunction (`&&`) with at least one anchored
operand; a disjunction (`||`) whose operands are all anchored; a conditional `c ? a : b` whose
branches are both anchored; a checked `cel.bind(v, init, body)` expansion with an anchored body; or the literal `false`.
Nothing else is anchored. The anchors of a rule are reported by `validate`, with its estimated
[cost](matching.md#cost) and whether the predicate reads `commands` or `uncertainties`, which
helps determine [truncation safety](rule-context.md#bounds). Anchor values can be empty strings.
For example, sh-analysis reports an empty static effective name for the input `''`, and
`site.name == ""` anchors on that name.

`site.name == "gh" && size(site.args) >= 1` is anchored on `gh`. `site.args.exists(a, a.static && a.text == "api")` is not anchored, and is refused.

#### Environment dependencies

Compute a dependency set from the checked, expanded predicate before caching its validation
result. A reference to the context variable `cwd` adds that fact. A direct field selection or
literal-key subscript on the context variable `environment` adds the named field. Any other
use of the environment object, including passing it to a binding, adds all three fields. The context type check refuses
computed-key subscripts on the object. Take the union across all branches and macro bodies. Reserved context
names keep this check independent of local bindings. This is a conservative structural check,
so the set includes any fact a predicate could read. At evaluation, the
[environment eligibility check](rule-context.md#environment-facts) uses that set before running
the predicate. No author-supplied null guard is required.

#### Synthetic corpus

An evaluation error leaves a rule [unchecked](evaluation.md#unchecked-rules), and its effect follows the [failure decision table](../glossary.md#fail-open--fail-closed). **Proposed default:** `validate` evaluates each predicate over a fixed synthetic
corpus of contexts, with every site anchored on each of the rule's anchors. Apply normal
[bounded evaluation](rule-context.md#bounded-evaluation). Refuse a surviving CEL error as
`cel/raises`. An unavailable observation follows the cut rule. The corpus covers, at least:

- non-static words of every reason, in `args`, `argv` and `effective`;
- empty `args`, `wrappers`, `context` and `uncertainties`, and a single-site `commands`;
- `null` for `name`, and both known and null values for `cwd` and each environment field.
  Apply the eligibility check before evaluating the predicate. A null dependency skips evaluation;
  a null unrelated fact leaves it eligible.
- cut sites and a cut context, at the largest sizes the [bounds](rule-context.md#bounds) allow;
- words that are empty, 4,096 characters long, or contain line breaks and non-ASCII characters.

A predicate that reads `a.text` without first testing `a.static`, for example, is refused rather
than left to decline every command with a non-static word. The corpus is versioned with the engine,
and the gate's [conformance corpus](matching.md#conformance-gate) includes it.

#### Window and prefix markers

`validate` reports whether each predicate is [windowed](rule-context.md#windows) and
[prefix-safe](rule-context.md#long-words). These markers identify available proof operations
for decisions on bounded words and lists.

### Output

Results go to standard output; usage errors go to standard error.

Text output prints one line per file, then findings indented under it:

```text
loaded   user     ~/.config/command-steering/rules/gh-curl.json  anchors: name curl
refused  project  .command-steering/rules/gh-raw.json
           anchor/missing  /predicate/cel  the predicate can match a site without fixing its command
2 files: 1 loaded, 1 refused
```

`--json` prints one JSON document that validates against
[`schemas/validate-report.v1.schema.json`](schemas/validate-report.v1.schema.json). It lists every
file with its scope, status, rule name, anchors, estimated cost, whether the predicate reads
`commands` or `uncertainties`, whether it is windowed and prefix-safe, findings (code, JSON pointer, message), the current
[readiness](readiness.md) of its required tools, and its effective [mode](scopes.md#rule-modes)
with the entry that sets it. It also names the rule file, context and settings versions the engine
supports, the digest of the wrapper table in force, and each scope's directory. Readiness and
mode are reported for information; they never change a file's status or the exit code.

If applicable settings are invalid, `engine.wrapperTable` is `null` and
`engine.wrapperTableUnavailableReason` is `"settings-invalid"`. With a valid table, include
its digest and omit the reason. An unavailable table is a configuration refusal, so
`validate` reports the refused settings and exits 1. If a rule cannot be validated without
that table, report it as refused with `settings/wrapper-table-unavailable`.

```json
{
  "reportVersion": 1,
  "engine": {
    "version": "0.1.0",
    "ruleFileVersions": [1],
    "contextVersions": [1],
    "settingsVersions": [1],
    "wrapperTable": null,
    "wrapperTableUnavailableReason": "settings-invalid"
  },
  "scopes": {
    "user": "/home/operator/.config/command-steering",
    "project": null,
    "local": null
  },
  "files": [
    {
      "path": "/home/operator/.config/command-steering/settings.json",
      "scope": "user",
      "kind": "settings",
      "status": "refused",
      "rule": null,
      "anchors": [],
      "cost": null,
      "readsCommands": null,
      "windowed": null,
      "prefixSafe": null,
      "mode": null,
      "findings": [
        {
          "code": "settings/wrapper-default",
          "pointer": "/wrappers/0/names/0",
          "message": "The name /usr/bin/env is reserved by a default table."
        }
      ],
      "readiness": []
    }
  ],
  "summary": {
    "files": 1,
    "loaded": 0,
    "refused": 1
  }
}
```

A loaded rule anchored on `site.name == ""` has this entry in `anchors`:

```json
{ "kind": "name", "value": "" }
```

### Exit codes

| Code | Meaning                                                                                      |
| ---- | -------------------------------------------------------------------------------------------- |
| 0    | Every file checked would load. Checking zero files also exits 0.                             |
| 1    | At least one file would be refused.                                                          |
| 2    | Usage error: unknown option, missing `--scope` for a path outside every scope, no such path. |
| 3    | Internal error: the validator itself could not run its checks. No file status is reported.   |
