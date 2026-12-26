# Worked examples

Four rules, one for each action, each as a celscript source (`<name>.ts`) and the rule file
compiled from it (`<name>.json`). Each one replaces a shell-steering hook in use today that
matches raw command text:

| Rule                                                                  | Action  | Replaces                                                                     |
| --------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------- |
| [`git-no-verify`](git-no-verify/git-no-verify.json)                   | deny    | a rule that denies skipping git hooks                                        |
| [`gh-api-intent`](gh-api-intent/gh-api-intent.json)                   | block   | a rule that redirects `gh api` to a dedicated tool, with a justified retry   |
| [`cargo-publish-check`](cargo-publish-check/cargo-publish-check.json) | nudge   | a rule that advises checking a crate before publishing it                    |
| [`hunk-session-repo`](hunk-session-repo/hunk-session-repo.json)       | rewrite | a rule that requires a review tool's session commands to name the repository |

The rule files were compiled with the celscript compiler 0.2.0 as described in
[compiling a rule](../matching.md#compiling-a-rule), and the sources share the context type in
[`rule-context.ts`](rule-context.ts). The predicates' results below were checked by evaluating
each compiled expression with the [evaluator](../matching.md#the-evaluator) over the context each
command produces.

The sources import `expr` from `@mike-north/celscript-core`. The Git rule imports `matches`
from `@mike-north/celscript-core/builtins`. The bundled compiler supplies the `matches` declaration through the
[documented compile call](../matching.md#compiling-a-rule).

Every command below runs in `/work/widgets`, the root of a git checkout, unless it says otherwise.
"Matches" means the predicate is true for at least one command site.

## `git-no-verify`

A hard deny. Where a raw-text match on `--no-verify` blocks commit messages that mention the flag
and misses `-n`, the predicate looks at the arguments of a `git` command site. It looks for
`commit` and `-n` anywhere among the arguments, so a global option before the subcommand, or a
cluster of short options, does not hide them.

| Command                                               | Matches   | Decision                                                                                                                   |
| ----------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------- |
| `git commit --no-verify -m wip`                       | yes       | `deny`                                                                                                                     |
| `git commit -n -m wip`                                | yes       | `deny`                                                                                                                     |
| `git commit -nm wip`                                  | yes       | `deny`: `-n` inside a cluster of short options                                                                             |
| `git -c core.hooksPath=/dev/null commit -n`           | yes       | `deny`: a global option before the subcommand, and a one-off hooks path                                                    |
| `git --no-pager commit -n`                            | yes       | `deny`: a global option before the subcommand                                                                              |
| `git commit -a -n`                                    | yes       | `deny`                                                                                                                     |
| `git commit --no-veri -m wip`                         | yes       | `deny`: an abbreviation git accepts for `--no-verify`                                                                      |
| `sudo git push --no-verify origin main`               | yes       | `deny`: `sudo` is a wrapper, so the site's `name` is `git`                                                                 |
| `git -c core.hooksPath=/dev/null push`                | yes       | `deny`                                                                                                                     |
| `git commit -m wip f1 f2 … f130 -n`, 135 words in all | yes       | `deny`: the predicate is [windowed](../rule-context.md#windows), so `-n` in the second window counts                       |
| `git add f1 f2 … f130`, 132 words in all              | no        | `continue`: decided over both windows, not cut                                                                             |
| `git commit -m "<a 5,000-character message>"`         | unchecked | `deny` under the failure policy: the predicate needs an unavailable [long-word observation](../rule-context.md#long-words) |
| `git commit -mn`                                      | no        | `continue`: `-m` takes a value, so `n` is the commit message                                                               |
| `git commit -m "document why --no-verify is banned"`  | no        | `continue`: the flag is inside the message word                                                                            |
| `git status && npm publish --no-verify`               | no        | `continue`: the flag belongs to the `npm` site                                                                             |
| `git push -n origin main`                             | no        | `continue`: `-n` is a dry run for `push`                                                                                   |
| `git log --grep commit -n 5`                          | yes       | `deny`: a false positive, because `commit` is an argument here; the message says what to do                                |

The agent sees, for the first command:

```text
command-steering [git-no-verify] hard deny:
Not run. Git hooks must not be bypassed. --no-verify, -n on git commit, and a one-off
core.hooksPath setting skip the checks this repository runs before a commit or push. If -n here
means something else, as in git log --grep commit -n 5, use that option's long form instead.
Do not retry through another interpreter or add a justification marker.
Report which hook failed and its output, so the operator can fix the hook or the change.
Continue with independent work.
```

For the 5,000-character message, the rule is [unchecked](../evaluation.md#unchecked-rules): its
`-n` pattern has an unbounded quantifier, so a word's first 4,096 characters don't decide it, and a
cluster such as `-aaaa…an` longer than that would otherwise get past it. Under the proposed default
the agent sees:

```text
command-steering [git-no-verify] could not be checked (a word is longer than 4,096 characters):
Not run. Steering could not check this command against this rule.
Pass long text from a file or a heredoc, then resubmit.
If that is not possible, stop this attempt and report it to the operator, who can pause steering
as the integration guide's "Pause steering" section describes; do not start a pause yourself.
You can continue independent work.
```

The rule's own message and report are not shown, because no match was established.

`git commit -F - <<'EOF'` with the message in the heredoc then passes, because the quoted delimiter makes the body literal data.

What the predicate still does not see: a hooks path set persistently with `git config`, a
`core.hooksPath` setting with different letter case, attached to `-c` in the same word, or passed
through `--config-env`, the `GIT_CONFIG_*` environment variables, and a git alias that stands for
`commit`. A rule that needs these would test more words, or anchor on `git config` as well.

## `gh-api-intent`

A project-scope block that allows a justified retry.

| Command                                                                                                                                                                          | Matches | Decision                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------- |
| `gh api repos/acme/widgets/actions/permissions`                                                                                                                                  | yes     | `block`, with the retry form                            |
| `gh api graphql -f query='{ viewer { login } }'`                                                                                                                                 | yes     | `block`                                                 |
| `# command-steering:justify project/gh-api-intent -- No available tool exposes this repository Actions permission setting.` then `gh api repos/acme/widgets/actions/permissions` | yes     | `continue`: justified on the first attempt              |
| `# command-steering:justify project/gh-api-intent -- <reason>` then `gh api repos/acme/widgets/actions/permissions`                                                              | yes     | `block`: a placeholder reason is ignored                |
| `echo "never use gh api for this"`                                                                                                                                               | no      | `continue`: the words are one argument of `echo`        |
| `cat > notes.md <<'EOF'` with a heredoc line `gh api repos/o/r/pulls/1/comments`                                                                                                 | no      | `continue`: the quoted delimiter makes the body literal |
| `gh pr view 5`                                                                                                                                                                   | no      | `continue`                                              |

The agent sees, for the first command:

```text
command-steering [gh-api-intent] block unless justified:
Not run. Raw GitHub API calls are broad and hard to allow safely for autonomous use.
Prefer a covering gh command (gh pr, gh issue, gh release, ...) or a registered narrow tool. If
none covers this request, use /toolfab to propose a narrow tool.
Or retry with a specific reason, using this complete form:
# command-steering:justify project/gh-api-intent -- <reason>
gh api repos/acme/widgets/actions/permissions
```

## `cargo-publish-check`

A nudge. The command runs, and the advice reaches the agent as model-visible context.

| Command                           | Matches | Decision                                  |
| --------------------------------- | ------- | ----------------------------------------- |
| `cargo publish`                   | yes     | `nudge`                                   |
| `cargo +nightly publish`          | yes     | `nudge`: a toolchain selector comes first |
| `cargo publish --dry-run`         | no      | `continue`                                |
| `git commit -m "cargo add serde"` | no      | `continue`                                |

## `hunk-session-repo`

A rewrite, as decline-and-resubmit. The replacement is offered only when it can be rendered from
known words, preserves the rest of the parsed input, and passes the rule set itself. The
positional tests use the first argument window. When reached, the `--repo` test scans until
it finds the option or establishes the result from all available words.
The rewrite still declines when it cannot offer a replacement.

| Command                                                                                                                   | Matches | Decision                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `hunk session comment add --file a.ts --line 3 --summary x`                                                               | yes     | `rewrite`: resubmit `hunk session comment add --file a.ts --line 3 --summary x --repo /work/widgets` |
| `hunk session comment add --file a.ts --repo /work/widgets`                                                               | no      | `continue`                                                                                           |
| `hunk session list`                                                                                                       | no      | `continue`                                                                                           |
| `cd /work/widgets && hunk session comment add --file a.ts`                                                                | yes     | `rewrite` without a replacement: the compound input is ineligible for a template                     |
| `hunk session comment add --file a.ts > result.txt`                                                                       | yes     | `rewrite` without a replacement: a template cannot discard the redirection                           |
| `MODE=local; hunk session comment add --file a.ts`                                                                        | yes     | `rewrite` without a replacement: the assignment-only statement is still part of the input            |
| `hunk session comment add` followed by enough static operands to put `--repo /work/widgets` in the second argument window | no      | `continue`: finding `--repo` in any window makes the absence test false                              |

The resubmitted command is evaluated as a new attempt. It carries `--repo`, so the rule no longer
matches it, which is also why the candidate passed the check before it was offered.

## Bounded evaluation

Each case starts with one enforcing rule and no other contributions. A proved match contributes
the rule's declared action. An unchecked result follows that action's failure direction, which is still a proposed default for a standalone rewrite and for a [block without a justification exit](../evaluation.md#unchecked-rules).

| Case               | Predicate and input                                                                                                                                                        | Expected                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Guarded operand    | `site.name == "printf" && size(site.wrappers) >= 1 && site.args.exists(a, a.static && a.text == site.wrappers[0])` on bare `printf` followed by 130 literal `x` arguments. | False. The wrapper guard is false, so no window or wrapper index is evaluated.                                                                  |
| Proved lower bound | `site.name == "printf" && size(site.args) >= 1` on `printf` followed by 4,097 literal `x` arguments.                                                                       | True. The first argument window proves the lower bound.                                                                                         |
| Unresolved suffix  | `site.name == "printf" && site.args.exists(a, a.static && a.text == "needle")` on `printf` followed by 4,096 literal `x` arguments and one final argument.                 | Unchecked with cause `truncated`. The last argument could be `needle` or another `x`. The full results differ while the retained windows agree. |

To exercise absorption across windows, evaluate this predicate on `printf bad` followed by
127 literal `x` arguments and then `hit`:

```text
site.name == "printf" &&
  site.args.exists(a, a.static &&
    (a.text == "hit" || (a.text == "bad" && 1 / (size(a.text) - 3) == 1)))
```

The first window leaves a division-by-zero error pending. The true result in the second window
absorbs it, so the predicate returns true.

### Full path anchors

Let the effective command be `/segment` repeated 600 times, followed by `/git`, and run the
input shape consisting of that path and the argument `status`. A rule checks
`site.effective.static && site.effective.text == "<full path>"`, with the complete path in
the string literal. The full anchor selects the site, the guard is true, and the exact anchor
comparison establishes a match even though the word exceeds the text bound.

### Repeated nudges

Two matching `cargo publish` requests each produce a `nudge` with the configured advice in
added context. Both requests retain their input text and ordinary permission handling.
