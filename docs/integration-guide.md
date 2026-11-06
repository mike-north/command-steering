# Integration guide

Command-steering helps your coding agent recover from risky or wasteful shell choices at the moment it tries to run them. It can advise, request a canonical command, or stop an attempt with a useful next step. You keep control of host permissions. Steering is a cooperative guardrail, not a sandbox.

> **Product status:** This is the intended complete customer journey for a new project, not a claim that installation or runtime behavior has shipped. Blocks marked **Open design** identify missing product interfaces. **Unverified host behavior** means researched behavior without our own live surface test. Substitute published values only when a release supplies them; placeholders below are not runnable installation instructions.

## Decide whether it fits

You might encounter command-steering when an agent repeatedly reaches for raw API calls instead of an approved tool, when a team shares shell conventions, or through a toolsmith tool that offers steering rules. Start with the [product principles](product-principles.md). Look for a demonstration in which harmless advice reaches the agent, a declined command does not run, and the agent successfully resubmits the suggested alternative.

What should convince you is that recovery works: the steer explains the concern, preserves the task, and does not require teaching the agent a hidden convention. Check the supported host/version list, measured overhead, failure behavior, and uninstall path. More blocks alone are not evidence of value.

## Prepare your environment

You need an existing Node runtime, the host's shell-hook support, and the system tools required by the shell launcher. The architecture uses a Unix socket and keeps the parser warm in a Node daemon, with cold Node fallback. No native client is installed. The launcher must resolve an actual Node executable rather than repeatedly invoke nodenv or another version-manager shim.

> **Open design — runtime and release contract:** Supported Node versions, operating systems, required system utilities, runtime-path configuration, launcher location, socket location, daemon startup/ownership, and package distribution identifiers are not yet defined. Unix-socket support on each execution environment must be established before claiming all-platform support. A desktop-managed execution environment may differ from your terminal.

Choose one installation route per surface. Do not register both bundled and manual hooks for the same engine invocation.

## Install on your surface

### Claude Code CLI

The documented marketplace route is:

1. Obtain the release's marketplace source and registered marketplace name.
2. In Claude Code, add that source and install the plugin using the command shapes below.
3. Select user scope for your own work or project scope for a shared repository installation.
4. Start a fresh session and confirm the hook appears in `/hooks`.

```text
/plugin marketplace add <published-marketplace-source>
/plugin install command-steering@<registered-marketplace-name>
```

These are [documented Claude plugin commands](https://code.claude.com/docs/en/discover-plugins); this project's marketplace values remain **Open design**. No extra hook configuration should be needed for a correctly bundled release.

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

> **Unverified host behavior:** This configuration shape is documented; plugin installation, timeout behavior, and visible delivery have not been tested by us in a live Claude CLI session.

### Claude Desktop and Cowork

1. Open plugin management in the specific Desktop surface you use.
2. If that surface offers the release's source, install and enable command-steering there.
3. Start a new session and perform the first-run check below inside that surface.

> **Unverified host behavior:** Exact Desktop and Cowork plugin controls, local hook support, settings locations, and access to the Node/socket environment need separate verification. Do not copy CLI settings into guessed Desktop paths or assume a plugin visible in one surface intercepts commands in another. If hook installation is unavailable, coverage on that surface is unavailable; use a verified surface until the release documents a supported route.

### Codex CLI

1. Obtain the release's Codex package and documented installation route.
2. Enable its bundled hooks, or use one manual hook source as below.
3. Review and trust the hook through the host's supported review flow.
4. Start a new session in the intended project and perform the first-run check.

> **Open design:** Package discovery/install commands and the minimum supported Codex version are not published. Do not infer that a Claude marketplace install installs the Codex plugin.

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

> **Unverified host behavior — researched November 2026, unverified by us:** The [Codex hook reference](https://learn.chatgpt.com/docs/hooks) documents these locations, hooks enabled by default, concurrent matching hooks, and fail-open errors/timeouts. It documents nonblocking `additionalContext`, deny responses, and allow plus `updatedInput`. PreToolUse `ask` is unsupported and can fail open; PermissionRequest only runs when approval is already needed. Trust review is required for non-managed hooks. None establishes live command-steering coverage.

### Codex desktop

Install through the desktop's available plugin route once the release identifies it. Open **Settings > Hooks** or **Review hooks**, review the installed hook, and trust it. Start a fresh thread and perform the first-run check. These controls are [documented by Codex](https://learn.chatgpt.com/docs/hooks).

> **Unverified host behavior:** Plugin discovery, configuration sharing with CLI, execution location, restart requirements, and nudge delivery need desktop tests. A trusted CLI configuration is not a desktop receipt. Whether one package serves both hosts remains open; Codex documents compatibility root variables, but that does not prove package equivalence. See [plugin packaging](https://developers.openai.com/plugins/build/plugins).

### IDE extensions

For each Claude Code or Codex extension, identify the actual agent execution environment, enable the release there through its documented plugin/configuration route, start a new extension session, and run the first-run check there.

> **Unverified host behavior:** Exact IDE setup, CLI configuration inheritance, tool aliases, remote workspace behavior, and shell-hook coverage are not established. Record extension name/version and local versus remote execution. There is no verified universal IDE snippet; a successful terminal test covers only that terminal session.

## Confirm steering is live

The release must include an installation-check nudge matching this harmless command, without network access or credentials:

```sh
printf '%s\n' command-steering-check
```

Ask the agent to run it and report the steering context it receives. The intended transcript is:

```text
Agent → shell: printf '%s\n' command-steering-check
Steering → agent: command-steering [installation-check] nudge:
Steering is active for this shell call. The command may proceed.
Shell → agent: command-steering-check
```

Both the normal output and the model-visible advice matter. Successful command execution alone could mean the hook was absent or failed open. Record host/version, surface, engine version, active rule, and the observed advice. Repeat on every surface you use.

> **Open design:** The release must supply this check rule and explain its activation. Its rule-file serialization and diagnostic interface remain undefined. This transcript is the acceptance target, not an observed run.

If the advice is absent, check hook enablement/trust, rule activation, launcher path, and runtime availability in the host environment. Inspect diagnostics without placing them on hook stdout. Do not interpret a missing log entry alone as proof of failure: logging is best-effort.

## Work with the agent each day

The following transcripts define the intended message shape. Repository names and paths are examples. Native permissions still apply to every command that steering lets proceed.

### Receive a nudge

```text
Agent → shell: curl https://api.github.com/repos/acme/widgets
Steering → agent: command-steering [gh-curl] nudge:
This is a GitHub API request. Prefer gh api for its authentication support.
For a later equivalent request: gh api repos/acme/widgets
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
If none covers this read, propose a narrow tool with toolsmith, or retry with
a specific reason using this complete form:
# command-steering:justify gh-api-intent -- No available tool exposes this repository Actions permission setting.
gh api repos/acme/widgets/actions/permissions
```

The agent checks available alternatives before using that retry. It submits the comment and command together as one shell-tool input. A reason must explain the actual gap, rather than merely copying an irrelevant example.

The chosen convention is a leading, standalone shell comment:

```sh
# command-steering:justify gh-api-intent -- No available tool exposes this repository Actions permission setting.
gh api repos/acme/widgets/actions/permissions
```

Only actual full-line comments before executable content count. The marker names one rule; its nonempty, single-line reason applies to the submitted input, not the session or later commands. Multiple eligible rules require separate leading comment lines. Strings and heredoc bodies cannot supply markers. Hard denies remain effective. This is a fresh convention; existing dotfiles markers are not its contract.

> **Open design:** Reason-quality validation, whether an earlier blocked attempt is required, and whether compound inputs need narrower site-specific justification binding require specification and tests. The syntax does not claim to authenticate intent.

### Rewrite a blocked approach

```text
Agent → shell: for n in 1 2 3; do gh api repos/acme/widgets/issues/$n; done
Steering → agent: command-steering [gh-request-loop] block with agent-driven rewrite:
Not run. This request loop repeats per-item API calls.
Use one batched query that preserves the requested fields and pagination.
If batching cannot preserve the result, explain the concrete limitation and retry:
# command-steering:justify gh-request-loop -- <replace with the concrete batching limitation>
for n in 1 2 3; do gh api repos/acme/widgets/issues/$n; done
Alternatively, propose a narrow tool with toolsmith.
```

The agent replaces the reason placeholder or constructs and checks the batched query; steering does not fabricate a supposedly equivalent query. Matcher depth and any model-backed classification remain open design choices.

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

> **Open design:** Rule serialization, editor/validation commands, file locations, user/project/local precedence, conflict resolution, disabling inherited rules, and reload behavior are unresolved. No invented YAML keys or override order are installation requirements. Choose project scope for shared intent and user scope for personal conventions once those semantics are defined; installation scope and rule scope are distinct.

Review steering events by rule and outcome, including original/canonical/proposed command, host/surface/session, cwd and unknown facts, and justification. These records describe decisions, not proof of execution. Writes must be best-effort and independent of verdicts.

> **Open design:** Log location, versioned format, viewing command, retention, and command-secret handling remain unspecified. Do not assume older dotfiles log paths are used.

When one exception repeats, give toolsmith the narrow task and relevant justification examples. Review the proposed tool and its permitted invocation through your normal approval process. Toolsmith registers a rule instance in steering's schema; steering must distinguish full coverage from partial help. Frequent redirects after registration suggest a discovery problem: improve how the agent finds the tool rather than celebrating more blocks.

## Upgrade and uninstall

Upgrade through the host's installation route, read compatibility changes, preserve local rules, complete required hook trust review, and start a new session. Repeat the installation check on each surface. Engine/schema/plugin versions must agree; the daemon must not keep serving an obsolete engine unnoticed. Executable changes remain executable updates even behind an unchanged launcher. Codex's [packaging reference](https://developers.openai.com/plugins/build/plugins) describes bundled-hook trust requirements.

To uninstall, disable/remove the plugin in every host and scope where installed. Remove only manual hook entries you added. Stop the daemon through the release's documented lifecycle control, then choose whether to retain rules and logs. Start fresh sessions and verify the installation-check command runs without steering advice and the hook registration is absent.

> **Open design:** Exact upgrade commands, daemon stop command, state cleanup paths, migration/rollback behavior, and log-retention choices must accompany packaging. Removing a host registration alone does not establish that the resident service stopped.

## Journey steps that imply MVP scope

- Installable packaging, runtime discovery, and documented setup/trust steps per claimed surface.
- A warm Node daemon, system-tool shell transport, cold Node fallback, and bounded valid neutral failure output.
- Host adapters with demonstrated command interception and model-visible nudge delivery.
- A harmless installation-check rule and a way to identify the active engine and rules.
- A versioned data rule format, command analysis through sh-analysis, and outcome/non-match corpus.
- Nudges, canonical resubmission, justified blocks, agent-driven rewrite blocks, and hard denies with actionable exits.
- Parser-aware justification handling and policy evaluation of rewrite candidates and retries.
- Defined rule scopes, validation, conflict handling, and reload behavior.
- Best-effort decision records readable for tuning and toolsmith proposals, plus external rule registration.
- Upgrade compatibility, daemon lifecycle/version handling, and complete uninstall instructions.
