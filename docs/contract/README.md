# The command-steering contract

**Status: proposed.** This is the contract an engine implementation and a rule registrant build
against: what a rule is, how it is written and registered, what it is evaluated against, how
decisions are combined and recorded, and how the engine fails. Nothing here is implemented yet.

It builds on the [product principles](../product-principles.md) and the
[integration guide](../integration-guide.md), and keeps the responsibilities the
[ecosystem map](../../AGENTS.md#ecosystem-map) assigns: sh-ast parses, sh-analysis reports word and
command facts, celscript compiles predicates, toolfab owns the lifecycle of the tools it registers
rules for, and allw optionally puts a question in front of a person.

## How to read this proposal

Read this section, then the [maintainer decisions](open-questions.md#decisions-for-the-maintainer),
then any section a default below points to.

**What the contract requires.** These are not up for choice in this draft:

- **Predicates are CEL, authored in celscript.** A rule's predicate is a CEL expression over a
  typed [rule context](rule-context.md) of parsed command facts, never raw command text. Rules are
  written in celscript and compiled to CEL, or written in CEL directly
  ([matching](matching.md)).
- **Rules are registered as files and checked by `validate`.** A registrant writes one JSON
  [rule file](rule-file.md) per rule into a scope's directory. The engine loads exactly what
  [`validate`](registration.md#the-validate-command) accepts and refuses the rest, with a reason.
- **Readiness is checked within a bounded window.** A rule that points to a tool applies only while
  that tool is the file its registrant vouched for, checked by hash within a
  [freshness window](readiness.md#the-freshness-check).
- **Decisions are recorded as JSON Lines, redacted by default.** Each decision is one
  [record](decision-records.md) line, holding the command's shape and a keyed digest rather than
  its text unless full text is turned on.
- **Scopes combine, and the most restrictive verdict wins.** Rules from user, project and local
  [scope](scopes.md) apply together; `deny` outranks `block`, then `rewrite`, `nudge` and
  `continue`.

**Proposed defaults.** Each is this draft's choice where nothing has settled it yet:

- Rule files: the [`enforce` mode default and registrant name prefixes](rule-file.md#top-level-fields),
  [rewrites that always decline](rule-file.md#rewrite), [real exits on every block](rule-file.md#block),
  and [file limits](rule-file.md#limits).
- Matching: the [registered functions](matching.md#the-cel-environment),
  [limits](matching.md#limits), the [cost estimate](matching.md#cost),
  the [regular-expression subset](matching.md#regular-expressions),
  [bundled compilation](matching.md#compiling-a-rule), [hand-written CEL](matching.md#hand-written-cel),
  [the evaluator](matching.md#the-evaluator),
  [isolation, deadline and retry](matching.md#isolation-and-deadline) and the
  [rule cache](matching.md#rule-cache).
- Rule context: [keys never from the command](rule-context.md#keys-never-come-from-the-command),
  [bounds](rule-context.md#bounds), [windows](rule-context.md#windows),
  [long words](rule-context.md#long-words), [environment facts](rule-context.md#environment-facts),
  [custom wrappers](rule-context.md#custom-wrappers) and [versioning](rule-context.md#versioning).
- Registration: [scope directories, the local scope's key and the project root](registration.md#directories),
  and [the synthetic corpus](registration.md#synthetic-corpus).
- Evaluation: [candidate selection over the whole wrapper chain](evaluation.md#pipeline),
  [justification](evaluation.md#justification), [suggestions and rewrites](evaluation.md#suggestions-and-rewrites),
  [unchecked rules failing closed, and their messages](evaluation.md#unchecked-rules),
  [unanalyzable input and its lexical guard](evaluation.md#unanalyzable-input), and
  [the deadline](evaluation.md#deadline).
- Readiness: [the freshness check](readiness.md#the-freshness-check) and
  [no message when a rule is not ready](readiness.md#rendering-when-a-rule-is-not-ready).
- Records: [where records go](decision-records.md#where-records-go),
  [the digest key](decision-records.md#digest-key), [justification reasons under shape](decision-records.md#shape)
  and [settings](decision-records.md#settings).
- Scope of the contract: [parsed facts only, no allowlists, and steering owning redirects](#scope).

**Decisions left to the maintainer** are listed in
[open questions](open-questions.md#decisions-for-the-maintainer), each with options and a
recommendation. The one that most changes behavior is
[evaluation failure](open-questions.md#evaluation-failure): whether a deny that couldn't be checked
still applies.

## Conventions

- **"The contract requires"** marks a settled requirement. Unmarked normative text is a requirement
  too.
- **Proposed default** marks a value or behavior this draft chooses where nothing has settled it
  yet. Each one can change before the contract is accepted without changing anything around it.
- Open questions are collected in [open questions](open-questions.md), never left implicit in a
  section.
- Measurements are benchmark results from one machine, quoted with its hardware and Node version.
  They are evidence for a proposed default, never a guarantee.

## Sections

Each section has a stable path that other repositories can cite once the contract is accepted.

| Section                                                                | Covers                                                                                                 |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [Rule context](rule-context.md)                                        | The typed value a predicate sees: command sites, words, wrappers, environment facts, custom wrappers.  |
| [Matching](matching.md)                                                | The CEL environment and limits, authoring in celscript, compiling, hand-written CEL, the evaluator.    |
| [Rule file](rule-file.md)                                              | The JSON rule format: predicate, the four actions, command templates.                                  |
| [Registration](registration.md)                                        | Scope directories, file naming, schema versions, refusal, and the `validate` command.                  |
| [Scopes and verdicts](scopes.md)                                       | How rules from user, project and local scope combine; verdict order; rule modes; settings files.       |
| [Evaluation](evaluation.md)                                            | One decision end to end: justification, suggestions and rewrites, failure behavior, the deadline.      |
| [Readiness](readiness.md)                                              | Required tools, their states, the freshness check and its accepted window.                             |
| [Decision records](decision-records.md)                                | The JSON Lines record format, command shapes and redaction, shadow decisions, retention.               |
| [Examples](examples/README.md)                                         | Four rules as celscript sources and compiled rule files, with expected decisions.                      |
| [Appendix: evaluator measurements](appendix-evaluator-measurements.md) | Benchmark measurements of the candidate CEL evaluators.                                                |
| [Open questions](open-questions.md)                                    | Decisions this draft does not make, and what existing hooks need that the contract cannot yet express. |

## Schemas

Every file format has a JSON Schema (draft 2020-12) in [`schemas/`](schemas):

| Schema                                                                     | Validates                                                  |
| -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [`rule-file.v1.schema.json`](schemas/rule-file.v1.schema.json)             | A [rule file](rule-file.md).                               |
| [`settings.v1.schema.json`](schemas/settings.v1.schema.json)               | A user or local [settings file](scopes.md#settings-files). |
| [`rule-context.v1.schema.json`](schemas/rule-context.v1.schema.json)       | A [rule context](rule-context.md), version 1.              |
| [`decision-record.v1.schema.json`](schemas/decision-record.v1.schema.json) | One line of a [decision record](decision-records.md) file. |
| [`validate-report.v1.schema.json`](schemas/validate-report.v1.schema.json) | The output of [`validate --json`](registration.md#output). |

A schema checks structure. The checks that need the CEL compiler or the wrapper table (type
checking, anchoring, wrapper-awareness) are defined in [registration](registration.md#checks) and
performed by `validate`.

## Scope

These are outside this contract:

- **Model-backed matching.** **Proposed default:** rules match on parsed facts only. Matching with a
  model is tracked separately in
  [#15](https://github.com/mike-north/command-steering/issues/15).
- **Identity and organization allowlists.** **Proposed default:** a check such as "may this account
  write to this organization" depends on who is acting and where, not on command syntax, and stays
  with the host's permissions and allw. Steering does not grow an allowlist.
- **Tool approval and assessment.** Steering checks that a registered rule's tools are still the
  files their registrant vouched for ([readiness](readiness.md)). Staging, approving and vetting
  tools stay with the registrant, and assessing what an executable does and whether it is ready
  to run is toolprep's, which a registrant such as toolfab consumes. The boundary is at the rule
  file: `validate` checks a rule's shape (schema, predicate, anchoring, wrapper-awareness), never
  the tool a rule points to.

**Proposed default:** once the engine exists, steering owns all matching and redirect decisions for
shell commands. Tools that today run their own redirect hooks, such as toolfab, register rules
instead, and steering's records and modes apply to those rules like any other.
