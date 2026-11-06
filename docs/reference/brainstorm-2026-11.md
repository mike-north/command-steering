Provenance: Original command-steering handoff supplied November 2026; retained verbatim below as brainstorming, not specification.

# Command Steering — Handoff for Implementing Agent

Status: design discussion complete through Milestone 1 scoping. No code exists yet.
Owner: Mike. Date of discussion: Nov 4–5, 2026.

## 1. What this is
Command steering is a plugin for AI coding agents (Anthropic and OpenAI hosts only) that intercepts shell commands before they run and redirects agents toward better patterns. Responses range from soft suggestions to hard blocks or rewrites.
Core premise (decided): agents share the user's environment; there is always a way around any rule. Goal is to prevent/mitigate accidents by well-meaning agents, not contain adversaries. Depends on agents being receptive. Cheap check catching the literal obvious form is the right tradeoff.
Non-goals: not a sandbox/security boundary; not chasing obfuscated forms (eval, encoded) — opaque execution gets steering feedback not analysis; not building/vetting narrow autonomous scripts (that's §9); not resolving rule precedence across config layers until M6.
Design principle: Every block points somewhere (better tool, justification path, propose-narrow-tool path, or stop-and-ask-human).

## 2. Core model
Rule = matcher × action, independent axes.
Matchers: deterministic command match (name + arg patterns after canonicalization) [decided]; deterministic path/reference match (what the command touches, e.g. ~/.ssh/id_ed25519) [decided]; model-backed (cheap decision model, always behind deterministic pre-filter; model never writes code) [decided, M5].
Actions: Nudge (runs, agent gets advice); Rewrite (transformed before execution, runs BEFORE policy evaluation, agent always told what actually ran); Block = family (block + set of exits).
Block family: Hard deny (stop, note for human, continue other work); Block unless justified (retry with justification comment §5); Block with agent-driven rewrite (rewrite into target shape OR bypass with justification).
Why hard deny over ask for unattended runs: overnight agents; ask stalls for hours; deny fails fast. Deny is for things agents don't need autonomously.
Rewrite modes: true rewrite (updatedInput) vs decline-and-resubmit (soft-decline + tell canonical form; agent resubmits through every hook from scratch). Reason: other hooks may rewrite; Codex runs matching hooks concurrently. Proposed default: decline-and-resubmit; true rewrite only where steering is the only Bash hook.

## 3. Evaluation pipeline (decided)
Single invocable entrypoint for every hook event; host + event passed in; internal dispatch; thin host adapters; host-neutral core; no host JSON in rule format.
Order: 1 parse+canonicalize; 2 apply rewrites (or compute decline guidance); 3 evaluate policy against rewritten canonical command; 4 respond in host format + write log record. Steps 2–3 must be in one invocation (Codex concurrency).

## 4. Canonicalization (decided; M3)
Parse to AST (pipelines, && ; subshells, command substitution). Strip prefixes sudo/env/command but retain prefix facts as match attributes (sudo rm is denied, rm is not). Track cwd from hook cwd through cd/pushd/popd; mark unknown when not static. Resolve path-like args against cwd, expand ~ and $HOME, resolve real paths (existing symlinks). Script execution: ./foo.sh / bash foo.sh child process (cd doesn't propagate); only source/. does; when target is a file on disk, read it and run same checks. Opaque (eval, bash -c "$var", curl|bash) → steering feedback. Accepted gap: anything invisible statically.

## 5. Justification comments (decided concept; syntax open)
Agents opt out of justified-block rules via bash comment in the command. Purposes: opt-out with friction (enough to prevent habit); human-readable ask prompts; mining trail for narrow scripts (§9). Lives in command text so visible to every hook/prompt surface. Syntax open: e.g. `# steer-justify(gh-api-intent): ...`; decide per-rule IDs vs generic marker, placement, multi-line parsing.

## 6. Logging (decided)
Structured record per rule firing: timestamp, host, surface, session id; original/canonical/rewritten command; cwd (+unknown flag); rule id, matcher kind, action+subtype, outcome (allowed/nudged/rewritten/declined/denied); justification text. Location/format open (append-only JSONL under user state dir default).

## 7. Seed rules (acceptance corpus)
Nudges: gh-curl (curl to api.github.com → the gh CLI's api subcommand) M1; toon-json (JSON output for agent reading → pipe through toon) M1 nudge / M2 justified block.
Block unless justified: toon-json M2; gh-api-intent (any raw gh API call → porcelain gh, or justify, or propose narrow tool) M2.
Hard deny (decided list): sudo rm, sudo dd, sudo mkfs, sudo fdisk, git filter-branch, parted, fdisk, mkfs, dd; disk formatting generally (diskutil eraseDisk); 1Password bulk export (loop over op item list + op item get → model-backed M5; deterministic obvious forms earlier); private SSH key reference (literal path first, canonical paths M3; message "Danger. Whatever you're doing, stop.").
Rewrites (M4): git-dash-C (git → git -C <abs repo path>; only when cwd statically known, else nudge); find-to-rg (name-matching subset of find → rg --files -uuu glob; rg lists no dirs; leave non-name find alone/nudge); nodenv-pin (prepend NODENV_VERSION=<ver>; canonical local-scope rule).
Block with agent-driven rewrite (M5): gh-n-plus-1 (loops of nested raw gh API calls → single GraphQL query; deterministic pre-filter + decision model). Standard message: why stopped, target shape, how to bypass with justification.

## 8. Host integration
First wave: Claude Code and Codex, all surfaces: Claude Code CLI, IDE extensions, Claude Desktop (incl. Cowork, settings location unverified), Codex CLI, Codex desktop, Codex IDE extension. Caution: Codex desktop has hooks + Settings>Hooks trust UI; don't assume same config files as CLI; verify each surface.
Codex facts (Nov 2026, re-verify): hooks enabled by default; PreToolUse on Bash: deny (decision or exit 2) → block; non-blocking additionalContext → nudge; allow+updatedInput → rewrite. PreToolUse "ask" parsed but unsupported (hook marked failed, tool runs anyway). PermissionRequest fires only when Codex was already going to prompt; allow/deny/pass; any deny wins; rewrite fields reserved, fail closed; input sometimes has reason. Fails open on errors/timeouts/malformed output. Matching hooks run concurrently. Default timeout 600s. Plugins bundle hooks; Codex sets CLAUDE_PLUGIN_ROOT for compat (one plugin for both hosts? verify). Updating bundled hook script triggers new trust review → ship rule changes as data. Native approval = execpolicy .rules prefix_rule allow/prompt/forbidden, strictest wins, `codex execpolicy check`, no canonicalization. Steering could generate these (open).
Claude Code (verify): PreToolUse allow/deny/ask + updatedInput. OPEN: non-blocking model-visible context on allow (nudge delivery)? Settings layering user/project/local is model for M6 scopes.
Blocking ask via ALLW (near-term, decided): Codex can't return ask → hook holds open while human decides in ALLW (Mike's macOS HITL approval app). Contract: hook→ALLW {command canonical+original, justification, host, surface, cwd, rule id}; ALLW→hook approve|deny. Hook self-denies shortly before timeout. Transport open.

## 9. Interfaces
9.1 Narrow-script component (external, = toolsmith): mines justification logs into narrow scripts and owns their safety. Steering owes it: structured log; denial feedback mentioning "propose a narrow tool" (configurable); THE RULE FORMAT (steering owns schema for "when you see X suggest narrow tool Y"). It owes steering: rule instances. Rule store must accept externally registered rules (M6).
9.2 ALLW (§8.4).
9.3 Async approval layer: future idea, NOT on roadmap. Execution tokens bound to command hash, minted via hardware key / 1Password key; steering only verifies tokens. Hardware variant is a real guarantee.

## 10. Roadmap
M1 Skeleton: single entrypoint; host-neutral core + Claude Code & Codex adapters; surface inventory; LATENCY SPIKE EARLY (tens of ms target; Node cold start may eat budget; candidates: Go/Rust binary, Bun, daemon+tiny client; may decide stack); rule format v0 single file; deterministic command matching; nudge. Steel thread: gh-curl nudge via rule format via single entrypoint on Claude Code CLI, Claude Desktop, Codex CLI, Codex desktop. Sequencing: CLIs first, then desktops. Done criteria: 1 installs as plugin on both with PreToolUse Bash hook; 2 rule file with schema; 3 matchers name+simple args; 4 nudge runs + agent visibly receives advice on each host; 5 gh-curl + toon-json nudge e2e via test harness (sample commands → expected decisions per adapter); 6 latency within budget; 7 surface inventory; 8 never invalid output, always responds before timeout.
M2 Blocks: hard deny; justified; justification parsing; logging; configurable denial text w/ remediation menu; seeds hard-deny list, toon-json justified, gh-api-intent; ALLW blocking-ask here or adjacent (open).
M3 Canonicalization (§4): unlocks SSH-key and sudo-aware denies.
M4 Rewrites: before policy; agent informed; modes; seeds git-dash-C, find-to-rg, nodenv-pin.
M5 Decision model: model-backed matchers; agent-driven rewrite subtype; seeds gh-n-plus-1, looped 1Password export.
M6 Layering/registry: scopes user/project/local; resolution; external registration.

## 11. Rule format sketch (proposed)
```yaml
- id: gh-curl
  match: { kind: command, command: curl, args_any: ["*api.github.com*"] }
  action: { type: nudge }
  message: { why: "...", instead: "Use the gh CLI api subcommand; it handles auth, base URL and pagination." }
- id: git-filter-branch
  match: { kind: command, command: git, subcommand: filter-branch }
  action: { type: block, subtype: hard_deny }
- id: ssh-private-key
  match: { kind: path, paths: ["~/.ssh/id_ed25519"] }
  action: { type: block, subtype: hard_deny }
- id: toon-json
  match: { kind: command, produces: json }
  action: { type: block, subtype: justified, exits: [better_tool, justify] }
```
Requirements: matcher/action independent; block = block+exits; stable IDs; externally registrable (M6); scope-aware (M6); model matchers = pre-filter + decision prompt (M5); prefix facts matchable after stripping.

## 12. Open questions
1 stack (pending latency spike); 2 Claude Code non-blocking context on allow; 3 per-surface hook config locations; 4 one plugin for both hosts; 5 justification syntax; 6 log location/format; 7 hook↔ALLW transport and M2 placement; 8 generate Codex execpolicy .rules?; 9 expressing "JSON for agent consumption" matcher; 10 default rewrite mode + detecting "only hook touching Bash".
