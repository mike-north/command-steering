# The command-steering contract

**Status: proposed.** This is the contract an engine implementation and a rule registrant build
against: what a rule is, how it is written and registered, what it is evaluated against, how
decisions are combined and recorded, and how the engine fails. Nothing here is implemented yet.

It builds on the [product principles](../product-principles.md) and the
[integration guide](../integration-guide.md), and keeps the responsibilities the
[ecosystem map](../../AGENTS.md#ecosystem-map) assigns: sh-ast parses, sh-analysis reports word and
command facts, celscript compiles predicates, toolfab owns the lifecycle of the tools it registers
rules for, and allw optionally puts a question in front of a person.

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
