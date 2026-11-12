# Open questions

Questions this contract does not settle. Most come from mapping the shell-steering hooks in use
today onto rules: what they do that a rule under this contract cannot yet express, and where
that mapping and the toolfab migration disagree.

## Decisions for the maintainer

1. **Silent append-stage rewrites.** An output-format hook appends a pipe to a formatter
   (`… | toon`) by rewriting the command in place, without telling the agent. Options: accept it as
   a documented exception to decline-and-resubmit; keep it a separate hook outside steering; or
   replace it with the advice-only rule the
   [seed list](../reference/brainstorm-2026-11.md#7-seed-rules-acceptance-corpus) describes.
   Recommendation: keep it a separate
   hook for now, since steering's rewrites are always visible decline-and-resubmit and the contract
   has no append-stage template.
2. **Two stale hooks.** A hook that redirects `find` to `rg` rests on a premise that no longer holds
   (`find` no longer needs approval), and a hook that redirects agent launches to a dedicated
   launcher carries outdated launch instructions. Options: retire each; or migrate each with
   refreshed text. Recommendation: retire the `find` redirect (at most an advice-only rule), and
   migrate the launch redirect with refreshed text once [custom wrappers](rule-context.md#custom-wrappers)
   exist.
3. **Replaying local history for the agreement check.** Options: replay commands from local
   session transcripts through the old hooks and the new engine, kept on the machine and recorded
   as shapes only; or rely on live [shadow mode](scopes.md#rule-modes) alone. Recommendation:
   replay on the machine, then shadow mode for anything replay cannot cover.
4. **The first delivery slice.** Options: a first slice on Claude Code CLI only, with shadow mode
   and decision records, hard denies before justified blocks, the registration format pulled
   forward, and model-backed matching last or cut; or the existing step order. Recommendation: the
   smaller slice, because shadow mode and records are what let each existing hook be retired
   safely.
5. **The evaluator's maintenance.** cel-js had 10 open issues when this draft was written, 9 of them
   with no maintainer response, including eight conformance bugs filed in the previous six weeks.
   No issue had a maintainer response after the 8.0.0 release, so fixes the engine needs will
   likely be carried locally. Options: accept it, with the exact version pin and the
   [conformance gate](matching.md#conformance-gate), carrying shims or patches locally; or vendor a
   fork. Recommendation: accept it with the pin and the gate, and carry shims or patches locally.
6. **Evaluation failure for deny rules.** For hard-deny rules, on evaluation failure (oversized
   input, timeout, error): fail open, as the
   [founding principle](../product-principles.md) says for engine failure, or fail closed? The
   options, what each does to ordinary commands, and the recommendation are set out in
   [evaluation failure](#evaluation-failure).

### Evaluation failure

An [unchecked rule](evaluation.md#unchecked-rules) is one whose anchor matched a site but whose
result was not established; [unanalyzable input](evaluation.md#unanalyzable-input) is input the
analyzer rejected. Engine failures, such as a daemon that can't be reached, fail open under every
option. The options:

- **A. Fail open.** An unchecked rule, and unanalyzable input, contribute a `nudge` saying the rule
  could not be checked.
- **B. Fail closed where the anchor matched.** An unchecked `deny`, `block` or `rewrite` contributes
  its own verdict (a block keeps its exits). Unanalyzable input whose text names an anchor of an
  enforced `deny` or `block` rule gets a `block`.
- **C. Fail closed for hard denies only.** As B for `deny` rules; unchecked blocks and rewrites, and
  unanalyzable input that names only their anchors, are treated as in A.

What each does to ordinary commands, with [`git-no-verify`](examples/README.md#git-no-verify) as
the deny anchored on `git`, after [windows](rule-context.md#windows),
[long words](rule-context.md#long-words), the [timeout retry](matching.md#isolation-and-deadline)
and the [lexical guard](evaluation.md#unanalyzable-input) have narrowed what is unchecked:

| Ordinary command                                                         | A. Fail open       | B. Fail closed where anchored                                                                                  | C. Hard denies only                    |
| ------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| A git command with more than 127 paths (`git add f1 … f130`)             | Runs               | Runs: the rule is windowed and decides it. Refused only under a rule that is not windowed, or past 4,096 words | As B                                   |
| A commit message over 4,096 characters (`git commit -m "<5,000 chars>"`) | Runs, with a nudge | Refused once; the message says to pass the text from a file or a heredoc, and `git commit -F - <<'EOF'` runs   | As B                                   |
| An evaluation that times out twice on a loaded machine                   | Runs, with a nudge | Refused; the message says to retry                                                                             | Refused only when the rule is a `deny` |
| Unparseable zsh-only input that names `git` (`for f (*.ts) git add $f`)  | Runs, with a nudge | Refused; the message says to use Bash syntax                                                                   | As B for a deny anchor                 |
| Unparseable zsh-only input that names no anchor                          | Runs               | Runs                                                                                                           | Runs                                   |

The cost of each, side by side:

- **Failing closed (B, C)** costs ordinary commands the refusals in the table: one extra step for a
  long inline message or a zsh-only loop that names an anchored program, and a retry after two
  timeouts in a row. How often agents' commands fail to parse is not measured yet; shadow mode
  records it, and it should be measured before this decision.
- **Failing open (A)** costs the guarantee that a deny holds. Each of these runs a command the deny
  forbids, with only a nudge: `git commit -aaaa…an` with a cluster longer than 4,096 characters;
  `git commit f1 … f4100 -n`, with `-n` past the last window; `for f (x) git commit -n`, which the
  Bash parser rejects; and any command evaluated while the machine is loaded enough to time out
  twice. C keeps that guarantee for hard denies but not for blocks, so the same shapes skip a
  block's justification.

**Recommendation, written into the contract as the proposed default: B.** The evidence still
supports it, and changed in its favor: windows remove the many-paths refusal for windowed rules,
the retry removes single slow runs, and the lexical guard limits unanalyzable refusals to input
that names a guarded program. What is left costs one rewritten command; failing open would leave
cheap shapes past every deny. Either answer changes one paragraph in each of the two evaluation
sections.

## Which existing hooks this contract can express

| Hook, by what it does                                                                     | Under this contract                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Denies skipping git hooks                                                                 | Yes: [`git-no-verify`](examples/git-no-verify/git-no-verify.json).                                                                                                                            |
| Denies ripgrep's preprocessor and hostname-program flags                                  | Yes: a `deny` anchored on `rg`, testing `args` for the flags and their `=` forms. Its message must not call steering a security boundary.                                                     |
| Advises before risky cargo commands (publish, install, add, update, bench, nightly)       | Yes: one nudge per command, like [`cargo-publish-check`](examples/cargo-publish-check/cargo-publish-check.json). Several can match one command; all are shown.                                |
| Blocks `gh api` unless justified                                                          | Yes: [`gh-api-intent`](examples/gh-api-intent/gh-api-intent.json).                                                                                                                            |
| Denies launching a diff-review tool's interface, or opening a review, which the user owns | Yes when the tool is invoked by name or absolute path. Not when it is invoked through `~` or `$HOME`: see [tilde and `$HOME`](#facts-the-fact-model-does-not-provide-yet).                    |
| Requires that review-session commands name the repository                                 | Yes: [`hunk-session-repo`](examples/hunk-session-repo/hunk-session-repo.json), with the same `~` caveat.                                                                                      |
| Picks the review tool's binary by platform, except on another machine                     | The platform is an [environment fact](rule-context.md#environment-facts). "Runs on another machine" is not a fact; see below.                                                                 |
| Blocks `rm` unless justified, pointing to narrow deletion tools                           | The literal rule, yes, including `rm` in command substitutions; `xargs rm` through a custom wrapper. Classifying targets as build output, workspace or temporary needs path facts; see below. |
| Redirects agent launches from a generic terminal runner to a dedicated launcher           | Yes, once the runner is a [custom wrapper](rule-context.md#custom-wrappers) (`positionalOperandsBeforeCommand: 1` for its `run` word), so the launched program is the site's `name`.          |
| Rewrites `gh` to a machine-specific wrapper command                                       | Yes for a single command: a `rewrite` gated on `environment.machineClass`. Not for compound input; see below.                                                                                 |
| Redirects a raw command to an approved narrow tool that covers it                         | Yes: a rule another tool registers, with `requires` for [readiness](readiness.md) and a `block` with a suggestion. Precedence over a generic block is open; see below.                        |
| Appends a formatter to JSON-producing commands                                            | No: see decision 1.                                                                                                                                                                           |
| Denies an agent's committing tool-promotion run, so promotion stays a human act           | Yes: a `deny` its registrant [registers](registration.md), anchored on its command line, testing the verb and the absence of `--dry-run` and `--help`. Where it lives is open; see below.     |
| Host permission denies for `sudo rm`, `dd`, `mkfs`, `fdisk`, `parted` and the like        | Yes: one `deny` per program, anchored on its name; `sudo` is a wrapper, so `sudo rm` is a site named `rm` with `sudo` in `wrappers`. The host deny stays the stop; the rule adds an exit.     |
| No hook: a convention against an untagged `git stash` and `git stash pop`                 | Yes: a `block` anchored on `git`, testing `args` for `stash` alone, `push` without `-m`, or `pop`, with an `exits.shape` naming `git stash push -u -m <tag>` and `git stash apply <sha>`.     |

## Facts the fact model does not provide yet

Each of these is a fact some existing hook relies on and the rule context does not carry. None is
added here, because the [ecosystem map](../../AGENTS.md#ecosystem-map) puts word and path facts in
sh-analysis.

- **Tilde and `$HOME`.** A command invoked as `~/tools/bin/hunk diff` has an effective command that
  is not static (reason `tilde`), so no rule can anchor on it. Should sh-analysis, or the engine,
  expand `~` and `$HOME` from the environment, as the
  [founding design](../reference/brainstorm-2026-11.md#4-canonicalization-decided-step-3)'s
  canonicalization step proposes?
- **Working directory through `cd`.** `cwd` is the host-reported directory. Should a fact track it
  through `cd`, `pushd` and `popd` within the input, and mark it unknown when it is not static?
- **Path resolution.** Should argument paths be resolved against the working directory, with
  symbolic links, so a rule can tell a build output from a workspace file from a temporary file?
- **Pipelines.** A site knows its stage number but not which pipeline it belongs to or whether it is
  the last stage. Should sh-analysis identify pipelines, for rules about a command's final stage?
- **Assignments.** Only the number of `NAME=value` prefixes is known. Should their names (and
  static values) be facts, for rules such as one that pins a runtime version through an
  environment variable? If so, they are a list of `{ name, value }` entries, never a map keyed by
  name ([keys never come from the command](rule-context.md#keys-never-come-from-the-command)).
- **Embedded programs.** For `bash -c '…'` the effective command is unknown (`embedded-command`).
  Should the embedded program be parsed and analyzed as its own input, and in which layer?
- **Unparsed input.** When sh-ast cannot parse the input, no rule runs, and the input is
  [unanalyzable](evaluation.md#unanalyzable-input): the agent gets the engine's own message.
  Should rules instead see a "could not analyze" fact, so a rule can give its own feedback about
  limited visibility?
- **Remote execution.** A custom wrapper makes the command behind `ssh host …` visible, but not that
  it runs on another machine. Should wrapper entries be able to mark a wrapper as remote?
- **Programs run by arguments.** `find … -exec rm {} \;` runs `rm`, but `rm` is an argument of
  `find`, not a command site. Should sh-analysis report such programs?
- **Default wrappers.** `xargs` is not one of sh-analysis's default wrappers, so `ls | xargs rm`
  needs a custom wrapper. Should it be a default?

## Rules and actions

- **Precedence of a specific redirect over a generic block.** When an approved tool's redirect and a
  generic `gh api` block both match, both are shown today. Should a ready, fully covering redirect
  suppress a generic block of the same command?
- **Rewriting one part of a compound command.** A replacement replaces the whole input, so rewrites
  are offered only for single commands. Should templates be able to replace one command site and
  keep the rest of the input?
- **More template kinds.** Should templates support appending a pipeline stage, or replacing only
  the command word? Both appear in existing hooks.
- **An `ask` action.** Identity and organization allowlists stay outside steering (see
  [scope](README.md#scope)). Does any rule still need an `ask` action, delivered through allw with a
  bounded wait, or does deny with a useful exit cover every case? An `ask` action would also add a
  verdict to decision records, which a registrant's analysis of asked commands would read.
- **The `git -C` rewrite.** The
  [founding design](../reference/brainstorm-2026-11.md#7-seed-rules-acceptance-corpus)'s seed rule
  rewrites `git <args>` to
  `git -C <repository> <args>`. A common steering rule forbids `git -C`, because it stops commands
  from matching pre-approved permission patterns such as `git status`. Should the seed rule be
  kept, inverted (rewrite `git -C <cwd> …` to `git …`), or dropped, and which example should the
  integration guide's canonical resubmission use?
- **Rationale and review date.** Two existing hooks carry stale explanations. Should a rule file
  carry a rationale for maintainers, separate from the agent's message, and a review date?
- **A separate watch list.** An existing redirect needs both a watch list and a per-tool cover
  pattern. Under this contract a rule's predicate is the watch, and modes replace the add and
  remove layers. Does any registrant still need a separate watch list?

## Readiness and registration

- **Pointer when a tool is not ready.** A rule whose tool is not ready contributes nothing and shows
  nothing. Should the agent instead see a short pointer such as "use /toolfab to repair or propose
  a tool", and only where that entry is installed?
- **Host grants.** A runnable redirect should match a form the operator has granted, but steering
  does not read host permission settings. Should readiness include evidence of a grant, and who
  would supply it?
- **The exit pointer's wording.** The toolfab migration points agents to `/toolfab:list` and its
  curator skill; this contract and the integration guide use bare `/toolfab`. Which pointer should
  rules use during the migration, so agents learn one?
- **Redirects to drifted tools during the migration.** The existing redirect checks a tool's
  registry status but not its content, so it offers a drifted tool and then the tool's own check
  denies it. The toolfab migration keeps that logic until steering takes over. Should the interim
  gate skip redirects to unapproved or drifted tools now, or wait for this contract's readiness?
- **Mixed temporary and workspace targets.** `rm -rf /tmp/x dist` passes both the existing `rm`
  block, which defers whenever a temporary path is present, and the temporary-file redirect, which
  needs every target to be temporary. Should the interim `rm` block defer only when every target is
  temporary, or should the gap wait for steering's aggregation?
- **Three denials during the overlap.** While old and new gates run together, one raw command can
  get three denials with different exits. Is that acceptable for a short overlap, or should the
  migration order avoid it?
- **Where the promotion guard lives.** A tool fabricator's guard against an agent promoting its own
  tools is pure command shape, so it could be a hard deny the fabricator registers. It also protects
  the fabricator's own lifecycle, and the fabricator keeps it in its own gate today. Should it move
  to a registered rule, or stay in the fabricator's gate beside its hash pin?
- **A refused settings file at startup.** A refused settings file keeps its last loaded version.
  When there is none, because the engine has just started, its disable entries are lost and those
  rules apply. Is that acceptable, or should rules a refused file might have disabled be held back?

## Records and migration

- **Comparison with existing hooks.** Shadow mode records what a new rule would have done. Should a
  decision record also carry the name and decision of the existing hook it is compared with, when a
  comparison run produces them?
- **A switch that needs no file edit.** Existing hooks can be switched off with an environment
  variable. Is a per-rule or global switch needed beyond settings files, or does that belong to
  lifecycle controls?
- **Host coverage during migration.** Most existing hooks run on one host only. Should each rule's
  migration be accepted on every supported host at once, or host by host?
- **Nudge delivery.** One existing hook prints advice on standard output, which may never reach the
  model. The integration guide's open host items decide how each adapter delivers a nudge; this
  contract assumes model-visible context.

## Known limits

Limits of this draft's design that are accepted for now, with what each costs.

- **Windowed classification is conservative.** `validate` recognizes `args` and `argv` only when a
  predicate uses them directly. It does not see through a `cel.bind` alias, which celscript emits
  for every `const`, or accept `size(site.args)` outside a comprehension. Such a predicate is not
  [windowed](rule-context.md#windows), so it is cut at 128 words and unchecked on longer commands.
  Two of the examples, `cargo-publish-check` and `hunk-session-repo`, bind `args` this way.
- **Errors across windows.** A window whose evaluation raises an error makes the rule `error` for
  that site, as any evaluation error does, even where CEL's `exists` over the whole list would have
  been true. That is more restrictive than the whole-list answer, so it never lets a command past a
  rule.
- **Transfer cost near the largest context.** Copying the largest context the bounds allow took a
  median of 12 ms and a 99th percentile of 98 ms in the
  [measurements](appendix-evaluator-measurements.md#iteration-cost), so a pathological input can
  spend most of the [engine budget](evaluation.md#deadline) before any rule runs and leave
  candidates `not-evaluated`. Ordinary contexts copy in about 2 to 3 ms.
- **The unanalyzable-input guard is lexical.** It finds anchor names that are spelled out. A name
  produced by a variable, a glob, brace expansion, `eval` or command substitution is not found,
  the same limit analyzable input has. An anchor mentioned in heredoc text or in quotes is found,
  and costs one rewritten command.
- **`git-no-verify` is not prefix-safe.** Its cluster test has an unbounded quantifier, so one word
  longer than 4,096 characters, such as a long inline commit message, leaves the rule unchecked and
  costs one rewritten command under the proposed default. A bounded cluster test would make it
  prefix-safe but miss very long clusters.
- **The cost estimate is typical-case.** Single runs above the deadline happen (28 ms in the
  measurements). The one retry absorbs an isolated one; two in a row decline the command under the
  proposed default.
- **The synthetic corpus is finite.** `cel/raises` can't prove that a predicate never raises. An
  input shape outside the corpus can still make a rule `error` and, under the proposed default,
  decline the command until the rule is fixed.

## Follow-up

- The release workflow's build will need read access to GitHub Packages to fetch celscript at build
  time.
