# Integration guide

Command-steering helps your coding agent recover from risky or wasteful shell choices at the moment it tries to run them. It can advise, request a canonical command, or stop an attempt with a useful next step. You keep control of host permissions. Steering is a cooperative guardrail, not a sandbox.

This guide describes your complete journey with command-steering. Items marked [open: R…] or [unverified: H…] are collected in [Not yet settled](#not-yet-settled), with the evidence or decision needed to close each one.

## Decide whether it fits

You might encounter command-steering when an agent repeatedly reaches for raw API calls instead of an approved tool, when a team shares shell conventions, or through a toolfab tool that offers steering rules. Start with the [product principles](product-principles.md). Look for a demonstration in which harmless advice reaches the agent, a declined command does not run, and the agent successfully resubmits the suggested alternative.

You judge the product by whether recovery works: the steer explains the concern, preserves the task, and does not require teaching the agent a hidden convention. Check the supported host/version list, measured overhead, [failure behavior](product-principles.md#failure-behavior), and uninstall path. When no engine can confirm a decision, steering stops the command and says so; you can [pause steering](#pause-steering) to get it out of the way. More blocks alone are not evidence of value.

## Prepare your environment

You need an existing Node runtime, the host's shell-hook support, and the system tools required by the shell launcher. The architecture uses a Unix socket and keeps the parser warm in a Node daemon, with a cold Node fallback whose conditions are a proposed default in [Failure behavior](product-principles.md#failure-behavior). No native client is installed. The launcher must resolve an actual Node executable rather than repeatedly invoke nodenv or another version-manager shim.

[open: R1]

Choose one installation route per surface. Do not register both bundled and manual hooks for the same engine invocation.

## Install on your surface

### Claude Code CLI

Install through a marketplace:

1. Obtain the release's marketplace source and registered marketplace name.
2. In Claude Code, add that source and install the plugin using the command shapes below.
3. Select user scope for your own work or project scope for a shared repository installation.
4. Start a fresh session and confirm the hook appears in `/hooks`.

```text
/plugin marketplace add <published-marketplace-source>
/plugin install command-steering@<registered-marketplace-name>
```

Use these [Claude plugin commands](https://code.claude.com/docs/en/discover-plugins) with your release’s marketplace values; bundled hooks need no extra manual registration. [open: R2]

For a manual integration, merge the following template into `~/.claude/settings.json` for user scope or `.claude/settings.json` for project scope. Replace the command with the release's absolute, shell-quoted launcher invocation, including any required adapter arguments. Preserve existing hooks:

```json
{
  "hooks": {
    "PreToolUse": [{
      "matcher": "Bash",
      "hooks": [{
        "type": "command",
        "command": "<absolute launcher invocation for Claude Code>",
        "timeout": 5
      }]
    }]
  }
}
```

The five-second timeout is an example host ceiling, not the internal steering budget. The launcher must finish sooner, including failure handling. Claude documents `allow`, `deny`, `ask`, `defer`, `updatedInput`, and `additionalContext`, with a configurable default timeout of 600 seconds. Nudges use `additionalContext`; `permissionDecisionReason` on allow does not teach the model. `PermissionRequest` separately supports allow/deny. See the [hook reference](https://code.claude.com/docs/en/hooks).

[unverified: H1]

### Claude Desktop and Cowork

1. Open plugin management in the specific Desktop surface you use.
2. If that surface offers the release's source, install and enable command-steering there.
3. Start a new session and perform the first-run check below inside that surface.

[unverified: H2]

### Codex CLI

1. Obtain the release's Codex package and documented installation route.
2. Enable its bundled hooks, or use one manual hook source as below.
3. Review and trust the hook through the host's supported review flow.
4. Start a new session in the intended project and perform the first-run check.

[open: R2]

For manual wiring, merge this template into `~/.codex/hooks.json` or a trusted project's `.codex/hooks.json`, replacing the command as for Claude:

```json
{
  "hooks": {
    "PreToolUse": [{
      "matcher": "^Bash$",
      "hooks": [{
        "type": "command",
        "command": "<absolute launcher invocation for Codex>",
        "timeout": 5
      }]
    }]
  }
}
```

The [Codex hook reference](https://developers.openai.com/codex/hooks) describes hooks enabled by default, concurrent matching hooks, and fail-open errors/timeouts. Nudges use `additionalContext`; blocks use deny; direct rewriting uses allow plus `updatedInput`. PreToolUse `ask` is unsupported and can fail open; PermissionRequest only runs when approval is already needed. You review and trust non-managed hooks. [unverified: H3]

For a winning ask on this surface without a configured approval integration, see the [proposed default for unsupported ask](glossary.md#ask).

### Codex desktop

Install and enable command-steering through the desktop’s plugin route. Open **Settings > Hooks** or **Review hooks**, review the installed hook, and trust it. Start a fresh thread and perform the first-run check. These controls are [documented by Codex](https://developers.openai.com/codex/hooks).

[unverified: H4] [open: R2]

### IDE extensions

In your Claude Code or Codex extension, identify the agent execution environment, enable command-steering there through its plugin/configuration route, start a new extension session, and run the first-run check there. Record the extension name/version and local versus remote execution; a terminal check covers only its own session.

[unverified: H5]

## Confirm steering is live

Activate the installation-check rule and ask your agent to run this harmless command, which needs no network access or credentials:

```sh
printf '%s\n' command-steering-check
```

Ask your agent to report the steering context it receives. You see:

```text
Agent → shell: printf '%s\n' command-steering-check
Steering → agent: command-steering [installation-check] nudge:
Steering is active for this shell call.
Shell → agent: command-steering-check
```

Both the normal output and the model-visible advice matter. Successful command execution alone could mean the hook was absent, the host ignored a failed hook, or steering is paused. Record host/version, surface, engine version, active rule, and the observed advice. Repeat on every surface you use.

[open: R3]

If the advice is absent, check whether steering is paused, then hook enablement/trust, rule activation and launcher path in the host environment. A missing runtime normally produces a deny with an unconfirmed-decision message, not missing advice. Inspect diagnostics without placing them on hook stdout. Do not interpret a missing log entry alone as proof of failure: logging is best-effort.

## Work with the agent each day

You and your agent receive the following messages. Repository names and paths are examples. Native permissions still apply to every command that steering lets proceed.

A block stops any submission it matches, including the first. Steering decides each submission from the current invocation and the active rules. A justification can accompany the first submission.

### Receive a nudge

```text
Agent → shell: curl https://api.github.com/repos/octocat/Hello-World
Steering → agent: command-steering [gh-curl] nudge:
This is a GitHub API request. Prefer gh api for its authentication support.
For a later equivalent request: gh api repos/octocat/Hello-World
```

When the nudge wins, the original command proceeds unchanged under ordinary host permissions and the advice reaches the model with the allow response. When a block wins, deliver advice for later work alongside it where the host supports both. Omit advice that tells the requester to retry the blocked request in another form. A suggested command for later work goes through the host's usual permission checks when submitted.

### Resubmit a canonical form

```text
Agent → shell: git status --short
Steering → agent: command-steering [git-explicit-directory] rewrite:
Not run. Make the known repository directory explicit. Resubmit exactly:
git -C /work/widgets status --short
Agent → shell: git -C /work/widgets status --short
```

Steering evaluates the candidate as a fresh submission against all active rules. It computes that decision without executing the candidate, opening approval prompts, or following further rewrites. It offers the candidate only if every rule can be evaluated and steering would let the candidate proceed unchanged, with any nudges treated as advice.

A candidate fails validation if any rule cannot be evaluated against it or if it would produce an ask, deny, or another rewrite. Incomplete candidate validation only disqualifies the candidate. Use the [failure decision table](glossary.md#fail-open--fail-closed) for any failure affecting the original submission.

#### Rewrite exits

Every rewrite implicitly allows the fallback “Revise the command or report the block.” When rewrite wins and there is no candidate to offer, decline the original command and give that fallback. This includes the case where its only candidate fails validation.

A deny that matches only the original command blocks that submission. A validated candidate accompanies a denial only if every winning deny permits resubmission of that candidate. A hard deny whose only exit is stop and report suppresses the candidate even if it passes validation. The actual resubmission goes through all hooks and ordinary host permissions. Steering can fill in the repository directory only when it is known. Decline-and-resubmit is the default. Direct `updatedInput` rewriting is an optional mode needing host and co-hook validation.

### Justify an exceptional call

```text
Agent → shell: gh api repos/acme/widgets/actions/permissions
Steering → agent: command-steering [gh-api-intent] justification required:
Not run. Prefer a covering porcelain command or registered narrow tool.
If none covers this read, consider proposing a narrow tool with /toolfab.
To submit the request with a specific reason, use this form:
# command-steering:justify gh-api-intent -- No available tool exposes this repository Actions permission setting.
gh api repos/acme/widgets/actions/permissions
```

Check available alternatives before submitting the command with a justification. Submit the comment and command together as one shell-tool input, with a reason that explains the actual gap.

Your agent uses a leading, standalone shell comment:

```sh
# command-steering:justify gh-api-intent -- No available tool exposes this repository Actions permission setting.
gh api repos/acme/widgets/actions/permissions
```

A leading full-line comment stays unambiguous in multi-line input and survives pasting without merging into a preceding command.

Exact line grammar: `^# command-steering:justify (?<rule>[a-z][a-z0-9-]*) -- (?<reason>\S(?:[^\r\n]*\S)?)$`.

Only actual full-line comments before executable content count. The marker names one rule, and its nonempty, single-line reason applies only to the current submission. Multiple eligible rules require separate leading comment lines. Strings and heredoc bodies cannot supply markers. Hard denies remain effective.

**Proposed default — binding within compound input.** One marker supplies a justification to every command site that sh-analysis identifies in the submission and that matches the named rule. Narrower binding remains open. [open: R4]

Under this proposal, submit the marker below with either of the two `git status` inputs. Assume `git-status-reason` challenges every `git status` site.

```sh
# command-steering:justify git-status-reason -- Both status formats are needed for comparison.
```

- Consecutive commands in `git status --short; git status --porcelain` both receive the justification.
- In `git status --short; printf '%s\n' "$(git status --porcelain)"`, both `git status` sites receive the justification, including the one inside the substitution. The `printf` site is outside the marker's scope because it does not match the rule.

In this pipeline, a rule named `sed-filter-reason` challenges both `sed` stages. Both receive the justification in the leading comment.

```sh
# command-steering:justify sed-filter-reason -- Strip the source and mirror prefixes to output only the values.
printf '%s\n' 'source: widgets' 'mirror: gadgets' | sed 's/^source: //' | sed 's/^mirror: //'
```

### Rewrite a blocked approach

```text
Agent → shell: for n in 1 2 3; do gh api repos/acme/widgets/issues/$n; done
Steering → agent: command-steering [gh-request-loop] block with agent-driven rewrite:
Not run. This request loop repeats per-item API calls.
Use one batched query that preserves the requested fields and pagination.
If batching cannot preserve the result, submit the request with the concrete limitation:
# command-steering:justify gh-request-loop -- <replace with the concrete batching limitation>
for n in 1 2 3; do gh api repos/acme/widgets/issues/$n; done
Alternatively, use /toolfab to propose a narrow tool.
```

Your agent replaces the reason placeholder or constructs and checks the batched query; steering does not fabricate a supposedly equivalent query. [open: R5]

### Respect a hard deny

```text
Agent → shell: sudo rm -rf /work/widgets
Steering → agent: command-steering [sudo-rm] hard deny:
Not run. Elevated recursive deletion is outside autonomous work.
Do not retry through another interpreter or add a justification marker.
Report the blocked cleanup to the operator; continue independent work.
```

The exit is a human decision, not a bypass token. Deny avoids leaving an unattended run waiting on an approval dialog.

### Combining matching rules

**Proposed default**

For one invocation, command-steering combines the outcomes of all active rules that match the submission. The order is **deny > rewrite > ask > nudge > allow**, independent of registration order. See the [steering glossary](glossary.md) for the individual outcomes and [R6](#not-yet-settled) for open configuration questions.

When rules tie for the highest rank, combine their guidance in ascending order by rule ID, subject to the limits below. Deliver a rewrite candidate and its `Resubmit exactly` instructions only if the matching rewrite rules agree on one candidate and it [passes validation](#resubmit-a-canonical-form). This applies whether one rule proposes the candidate or several propose the same one. When tied rewrite rules disagree, explain the conflict and use the [rewrite fallback](#rewrite-exits) in place of their individual resubmission instructions. A deny suppresses steering approval prompts for the submission.

A challenge with a missing or empty justification contributes deny. The [`gh-request-loop` example](#rewrite-a-blocked-approach) is a challenge whose block message also gives batching guidance. A block that requires a revised command contributes deny as well.

When a hard deny wins, its stated exits limit every next action offered for the blocked request. Give the hard deny's own guidance and offer only exits it permits. If a challenge also matches, omit its justification retry form for the original command. A marker leaves the hard deny in effect.

If the denial offers a validated candidate, use it as the resubmission guidance without requesting markers. For any other retry the denial permits, request missing justifications together, with a separate marker for each challenge that still matches the resubmitted command. A revision that matches none of the challenges needs no markers.

Rewrite takes precedence over ask because a canonical resubmission gives unattended work a route forward without an approval prompt for the original command. If deny wins on the original, offer a validated candidate only when every winning deny permits that resubmission. When a stop-and-report hard deny wins, give its guidance and omit the candidate.

When ask wins and the host supports an approval path, combine all winning asks into one prompt that identifies every requesting rule and lists every reason in rule ID order. Approval covers only this invocation and ordinary host permissions still apply.

**Proposed default — unsupported ask.** When evaluation succeeds with ask and the host lacks a supported approval path, deny the invocation. Explain that the host cannot prompt for approval and tell the requester to report the blocked request to the operator so they can handle it separately. Pause guidance is reserved for failure responses.

Allow from a justified challenge clears only that challenge. A winning nudge attaches advice to the allow response. Where the host supports advice alongside a block, deliver nudge advice for later work in rule ID order. Omit advice that tells the requester to retry the blocked request in another form.

| Matching outcomes (in any registration order)                                | Invocation decision                                                                                                                    |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Nudge about later work and hard deny                                         | Deny. Deliver the advice alongside the block where the host supports both.                                                             |
| Nudge that suggests retrying the blocked request in another form             | Keep the block and omit the nudge.                                                                                                     |
| Ask from a justified challenge and hard deny                                 | Deny without prompting for approval.                                                                                                   |
| Ask from a justified challenge and a challenge missing its marker            | Deny without prompting for approval. Explain how to supply the missing justification.                                                  |
| Two challenges missing their markers                                         | Deny. Request both justifications in one response, in rule ID order.                                                                   |
| Hard deny and a challenge missing its marker                                 | Deny. Omit the justification retry form for the original command and give only exits the hard deny permits.                            |
| Ask and the `gh-request-loop` block without a marker                         | Deny without prompting for approval. Explain how to batch the request or submit a justification.                                       |
| Two asks and no stronger match                                               | Use one supported approval prompt with both reasons in rule ID order. Approval covers this invocation only.                            |
| Winning ask and no supported approval path                                   | Deny. Explain that the host cannot prompt and direct the requester to report the blocked request to the operator to handle separately. |
| Ask and a rewrite whose candidate passes                                     | Decline the original command and offer the canonical resubmission without prompting for approval.                                      |
| Allow from a justified challenge and a nudge                                 | Allow the original command with advice, subject to ordinary host permissions.                                                          |
| Allow from a justified challenge and a rewrite whose candidate passes        | Decline the original command and offer the canonical resubmission.                                                                     |
| A rewrite candidate passes, and every winning deny permits that resubmission | Deny the original command and offer the candidate as resubmission guidance without requesting markers.                                 |
| A rewrite candidate passes, and a stop-and-report hard deny wins             | Deny. Give the stop-and-report guidance and omit the candidate.                                                                        |
| Rewrite to `git status -s` and rewrite to `git status --short`               | Decline. Explain the conflict and give the [rewrite fallback](#rewrite-exits) in place of exact resubmission instructions.             |
| Rewrite wins and its only candidate fails validation                         | Decline and give the [rewrite fallback](#rewrite-exits).                                                                               |

## Adjust the rules as you learn

Add a rule by naming the behavior, choosing its command/path matcher independently of its action, writing the advice and exits, and supplying match/non-match outcomes. For example, start a project-specific raw-API rule as a nudge, then move it to justified blocking only after observing useful alternatives. Test executable command sites against quoted prose and heredoc data before enabling it.

Use project scope for shared intent and user scope for personal conventions; installation scope and rule scope are distinct. [open: R6]

Review steering events by rule and outcome, including original/canonical/proposed command, host/surface/session, cwd and unknown facts, and justification. These records describe decisions, not proof of execution. Logging is best-effort and independent of verdicts.

[open: R7]

When one exception repeats, use `/toolfab` to give toolfab the narrow task and relevant justification examples. Review the proposed tool and its permitted invocation through your normal approval process. See the fenced [ecosystem map](../AGENTS.md#ecosystem-map) for the registration boundary. Steering must distinguish full coverage from partial help. Frequent redirects after registration suggest a discovery problem: improve how the agent finds the tool rather than celebrating more blocks.

## Pause steering

When no engine can confirm a decision, for example because its daemon crashed or Node is missing, steering stops the command and tells the agent to report it to you. To keep working while you investigate, run the release's documented [pause](glossary.md#pause) command yourself, outside the agent. Under the [proposed defaults](glossary.md#pause), it needs only system tools, lifts every rule for all of your sessions on that machine, and ends on its own. Steering cannot stop an agent from running the pause command, so tell your agent to report failures rather than pause. Pauses started with the command are recorded when recording is possible. Uninstalling is the permanent route.

[open: R8]

## Upgrade and uninstall

Upgrade through the host's installation route, read compatibility changes, preserve local rules, complete required hook trust review, and start a new session. Repeat the installation check on each surface. Engine/schema/plugin versions must agree; the daemon must not keep serving an obsolete engine unnoticed. Executable changes remain executable updates even behind an unchanged launcher. Codex's [packaging reference](https://developers.openai.com/plugins/build/plugins) describes bundled-hook trust requirements.

To uninstall, disable/remove the plugin in every host and scope where installed. Remove only manual hook entries you added. Stop the daemon through the release's documented lifecycle control, then choose whether to retain rules and logs. Start fresh sessions and verify the installation-check command runs without steering advice and the hook registration is absent.

[open: R8]

## Journey steps that imply MVP scope

- Installable packaging, runtime discovery, and documented setup/trust steps per claimed surface.
- A warm Node daemon, system-tool shell transport, [bounded failure responses and cold fallback](product-principles.md#failure-behavior), and a pause control that works without an engine.
- Host adapters with demonstrated command interception and model-visible nudge delivery.
- A harmless installation-check rule and a way to identify the active engine and rules.
- A versioned data rule format, command analysis through sh-analysis, and outcome/non-match corpus.
- Nudges, canonical resubmission, justified blocks, agent-driven rewrite blocks, and hard denies with actionable exits.
- Parser-aware justification handling and policy evaluation of rewrite candidates and retries.
- A defined combination rule for matching outcomes, plus rule scopes, validation, configuration precedence, and reload behavior.
- Best-effort decision records readable for tuning and toolfab proposals, plus external rule registration.
- Upgrade compatibility, daemon lifecycle/version handling, and complete uninstall instructions.

## Not yet settled

1. **R1 — Runtime:** Node versions, platforms, system utilities, runtime-path configuration, launcher/socket locations, daemon startup/ownership, and desktop execution environments remain open; a published runtime contract and platform fault tests settle them.
2. **R2 — Packaging:** Marketplace identifiers, Codex install commands/minimum version, one-package compatibility, and adapter invocations remain open; release packaging plus installation tests on both hosts settle them, including Codex’s documented compatibility root variables.
3. **H1 — Claude CLI:** Settings, installation, deadlines, and model-visible delivery are documented but unverified by us; a live CLI installation-check and failure test settle them.
4. **H2 — Claude Desktop/Cowork:** Plugin controls, hook/settings support, and runtime/socket access, and how an operator reaches the pause control, are unverified; separate live tests settle setup and coverage without guessing CLI inheritance.
5. **H3 — Codex CLI:** Hook locations, enablement, concurrency, fail-open behavior, context/decision fields, PermissionRequest, and trust were researched November 2026 but remain unverified by us; live contract and installation tests settle them.
6. **H4 — Codex desktop:** Discovery, CLI configuration sharing, execution location, restart requirements, trust, and visible delivery are unverified; desktop installation and transcript tests settle them.
7. **H5 — IDEs:** Exact setup, CLI inheritance, tool aliases, remote workspaces, shell coverage, and pause access from remote workspaces are unverified; tests per extension/version and execution environment settle them.
8. **R3 — Installation check:** Rule serialization, activation, and diagnostic interfaces remain open; a packaged check rule with documented activation and a visible transcript settles them.
9. **R4 — Justification:** Reason-quality validation and narrower binding within compound inputs remain open. A grammar and semantics specification with outcome tests settles them.
10. **R5 — Analysis:** Matcher depth and any model-backed classification remain open; accepted coverage boundaries and bounded-cost outcome tests settle them.
11. **R6 — Rules:** Serialization, authoring and validation commands, file locations, user/project/local precedence, inherited-rule disabling, and reload remain open. A schema, scope specification, and tested authoring journey settle them. See the [proposed order for matching outcomes](#combining-matching-rules).
12. **R7 — Logs:** Location, versioned format, viewing command, retention, and command-secret handling remain open; a documented writer/reader contract and failure tests settle them without inheriting old dotfiles paths.
13. **R8 — Lifecycle:** Upgrade/stop/pause commands, pause duration limits, cleanup paths, migration, rollback, and log-retention choices remain open; packaged lifecycle controls and upgrade/uninstall tests settle them, including proof that the resident service stops.
