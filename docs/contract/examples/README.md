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

Every command below runs in `/work/widgets`, the root of a git checkout, unless it says otherwise.
"Matches" means the predicate is true for at least one command site.

## `git-no-verify`

A hard deny. Where a raw-text match on `--no-verify` blocks commit messages that mention the flag
and misses `-n`, the predicate looks at the arguments of a `git` command site.

| Command                                              | Matches | Decision                                                   |
| ---------------------------------------------------- | ------- | ---------------------------------------------------------- |
| `git commit --no-verify -m wip`                      | yes     | `deny`                                                     |
| `git commit -n -m wip`                               | yes     | `deny`                                                     |
| `sudo git push --no-verify origin main`              | yes     | `deny`: `sudo` is a wrapper, so the site's `name` is `git` |
| `git commit -m "document why --no-verify is banned"` | no      | `continue`: the flag is inside the message word            |
| `git status && npm publish --no-verify`              | no      | `continue`: the flag belongs to the `npm` site             |
| `git push -n origin main`                            | no      | `continue`: `-n` is a dry run for `push`                   |

The agent sees, for the first command:

```text
command-steering [git-no-verify] hard deny:
Not run. Git hooks must not be bypassed. --no-verify, and -n on git commit, skip the checks this
repository runs before a commit or push.
Do not retry through another interpreter or add a justification marker.
Report which hook failed and its output, so the operator can fix the hook or the change.
Continue with independent work.
```

## `gh-api-intent`

A block that allows a justified retry.

| Command                                                                                                                                                                  | Matches | Decision                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ------------------------------------------------ |
| `gh api repos/acme/widgets/actions/permissions`                                                                                                                          | yes     | `block`, with the retry form                     |
| `gh api graphql -f query='{ viewer { login } }'`                                                                                                                         | yes     | `block`                                          |
| `# command-steering:justify gh-api-intent -- No available tool exposes this repository Actions permission setting.` then `gh api repos/acme/widgets/actions/permissions` | yes     | `continue`: justified on the first attempt       |
| `# command-steering:justify gh-api-intent -- <reason>` then `gh api repos/acme/widgets/actions/permissions`                                                              | yes     | `block`: a placeholder reason is ignored         |
| `echo "never use gh api for this"`                                                                                                                                       | no      | `continue`: the words are one argument of `echo` |
| `cat > notes.md <<'EOF'` with a heredoc line `gh api repos/o/r/pulls/1/comments`                                                                                         | no      | `continue`: heredoc data is not a command site   |
| `gh pr view 5`                                                                                                                                                           | no      | `continue`                                       |

The agent sees, for the first command:

```text
command-steering [gh-api-intent] block unless justified:
Not run. Raw GitHub API calls are broad and hard to allow safely for autonomous use.
Prefer a covering gh command (gh pr, gh issue, gh release, ...) or a registered narrow tool. If
none covers this request, use /toolfab to propose a narrow tool.
Or retry with a specific reason, using this complete form:
# command-steering:justify gh-api-intent -- <reason>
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
known words and passes the rule set itself.

| Command                                                     | Matches | Decision                                                                                                     |
| ----------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `hunk session comment add --file a.ts --line 3 --summary x` | yes     | `rewrite`: resubmit `hunk session comment add --file a.ts --line 3 --summary x --repo /work/widgets`         |
| `hunk session comment add --file a.ts --repo /work/widgets` | no      | `continue`                                                                                                   |
| `hunk session list`                                         | no      | `continue`                                                                                                   |
| `cd /work/widgets && hunk session comment add --file a.ts`  | yes     | `nudge`: two command sites, so no single replacement can stand for the input; the message is shown as advice |

The resubmitted command is evaluated as a new attempt. It carries `--repo`, so the rule no longer
matches it, which is also why the candidate passed the check before it was offered.
