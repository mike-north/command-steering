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
Steering is active for this shell call. The command may proceed.
Shell → agent: command-steering-check
```

Both the normal output and the model-visible advice matter. Successful command execution alone could mean the hook was absent, the host ignored a failed hook, or steering is paused. Record host/version, surface, engine version, active rule, and the observed advice. Repeat on every surface you use.

[open: R3]

If the advice is absent, check whether steering is paused, then hook enablement/trust, rule activation and launcher path in the host environment. A missing runtime normally produces a deny with an unconfirmed-decision message, not missing advice. Inspect diagnostics without placing them on hook stdout. Do not interpret a missing log entry alone as proof of failure: logging is best-effort.

## Work with the agent each day

You and your agent receive the following messages. Repository names and paths are examples. Native permissions still apply to every command that steering lets proceed.

### Receive a nudge

```text
Agent → shell: curl https://api.github.com/repos/octocat/Hello-World
Steering → agent: command-steering [gh-curl] nudge:
This is a GitHub API request. Prefer gh api for its authentication support.
For a later equivalent request, pass the path after the host to gh api.
The current command may proceed.
```

The command is not retried automatically. Advice is delivered as model context, not hidden in an allow reason. Another active rule can still block the call; a nudge never overrides it.

### Resubmit a canonical form

```text
Agent → shell: git status --short
Steering → agent: command-steering [git-explicit-directory] rewrite:
Not run. Make the known repository directory explicit. Resubmit exactly:
git -C /work/widgets status --short
Agent → shell: git -C /work/widgets status --short
```

This uses decline-and-resubmit. Policy checks the candidate before recommending it; the new attempt passes through all hooks again. If the directory is unknown, steering must not invent one. Direct `updatedInput` rewriting is an optional mode needing host/co-hook validation, not the default.

### Justify an exceptional call

```text
Agent → shell: gh api repos/acme/widgets/actions/permissions
Steering → agent: command-steering [gh-api-intent] block unless justified:
Not run. Prefer a covering porcelain command or registered narrow tool.
If none covers this read, use /toolfab to propose a narrow tool, or retry with
a specific reason using this complete form:
# command-steering:justify project/gh-api-intent -- No available tool exposes this repository Actions permission setting.
gh api repos/acme/widgets/actions/permissions
```

Your agent checks available alternatives before using that retry. It submits the comment and command together as one shell-tool input. A reason must explain the actual gap, rather than merely copying an irrelevant example.

Your agent uses a leading, standalone shell comment:

```sh
# command-steering:justify project/gh-api-intent -- No available tool exposes this repository Actions permission setting.
gh api repos/acme/widgets/actions/permissions
```

A marker is a standalone comment on a line before the first top-level shell statement.
sh-ast supplies that boundary. Assignment-only and redirection-only statements count. For
example, a marker after `MODE=local` is too late even though that assignment has no command site.

Exact line grammar: `^# command-steering:justify (?<scope>user|project|local)/(?<rule>[a-z][a-z0-9-]{0,63}) -- (?<reason>\S(?:[^\r\n]*\S)?)$`.

The scope and name identify one rule in the applicable configuration. This example addresses
the project rule. A user rule of the same name needs a separate `user/gh-api-intent` marker.
Each 1–500-code-point reason applies to the submitted input. A marker must be parsed as a
comment, so strings and heredoc data cannot supply one. Hard denies remain effective.

[open: R4]

### Rewrite a blocked approach

```text
Agent → shell: for n in 1 2 3; do gh api repos/acme/widgets/issues/$n; done
Steering → agent: command-steering [gh-request-loop] block with agent-driven rewrite:
Not run. This request loop repeats per-item API calls.
Use one batched query that preserves the requested fields and pagination.
If batching cannot preserve the result, explain the concrete limitation and retry:
# command-steering:justify project/gh-request-loop -- <replace with the concrete batching limitation>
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
- Defined rule scopes, validation, conflict handling, and reload behavior.
- Best-effort decision records readable for tuning and toolfab proposals, plus external rule registration.
- Upgrade compatibility, daemon lifecycle/version handling, and complete uninstall instructions.

## Not yet settled

The [proposed contract](contract/README.md) drafts answers for R4, R6 and R7 and part of R5. Each
item stays open until that contract is accepted.

1. **R1 — Runtime:** Node versions, platforms, system utilities, runtime-path configuration, launcher/socket locations, daemon startup/ownership, and desktop execution environments remain open; a published runtime contract and platform fault tests settle them.
2. **R2 — Packaging:** Marketplace identifiers, Codex install commands/minimum version, one-package compatibility, and adapter invocations remain open; release packaging plus installation tests on both hosts settle them, including Codex’s documented compatibility root variables.
3. **H1 — Claude CLI:** Settings, installation, deadlines, and model-visible delivery are documented but unverified by us; a live CLI installation-check and failure test settle them.
4. **H2 — Claude Desktop/Cowork:** Plugin controls, hook/settings support, and runtime/socket access, and how an operator reaches the pause control, are unverified; separate live tests settle setup and coverage without guessing CLI inheritance.
5. **H3 — Codex CLI:** Hook locations, enablement, concurrency, fail-open behavior, context/decision fields, PermissionRequest, and trust were researched November 2026 but remain unverified by us; live contract and installation tests settle them.
6. **H4 — Codex desktop:** Discovery, CLI configuration sharing, execution location, restart requirements, trust, and visible delivery are unverified; desktop installation and transcript tests settle them.
7. **H5 — IDEs:** Exact setup, CLI inheritance, tool aliases, remote workspaces, shell coverage, and pause access from remote workspaces are unverified; tests per extension/version and execution environment settle them.
8. **R3 — Installation check:** Rule serialization, activation, and diagnostic interfaces remain open; a packaged check rule with documented activation and a visible transcript settles them.
9. **R4 — Justification:** Reason-quality validation, prior-block requirements, and narrower binding within compound inputs remain open; an accepted grammar/semantics specification and outcome tests settle them without claiming authenticated intent.
10. **R5 — Analysis:** Matcher depth and any model-backed classification remain open; accepted coverage boundaries and bounded-cost outcome tests settle them.
11. **R6 — Rules:** Serialization, editor/validation commands, file locations, user/project/local precedence, conflicts, inherited-rule disabling, and reload remain open; a schema, scope specification, and tested authoring journey settle them, keeping install scope distinct from rule scope.
12. **R7 — Logs:** Location, versioned format, viewing command, retention, and command-secret handling remain open; a documented writer/reader contract and failure tests settle them without inheriting old dotfiles paths.
13. **R8 — Lifecycle:** Upgrade/stop/pause commands, pause duration limits, cleanup paths, migration, rollback, and log-retention choices remain open; packaged lifecycle controls and upgrade/uninstall tests settle them, including proof that the resident service stops.
