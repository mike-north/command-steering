# Security policy

command-steering inspects the shell commands an AI coding agent is about to run and nudges,
rewrites, or denies them, so reports about it are taken seriously.

command-steering is guardrails for cooperative agents, not a sandbox or a permission system. It
catches the literal, obvious form of a command; it does not try to contain an adversary.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub private vulnerability reporting: open the
repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue or
pull request for a suspected vulnerability.

Include the affected version, the Node.js version, the host (for example Claude Code or Codex), a
minimal command or input that reproduces the problem, and what you observed.

## What counts as a security issue

Examples of problems worth reporting privately:

- A rule that should match a command but is bypassed by the literal, obvious form of that command.
- A fail-open path that lets a command through, or leaks information, when steering should have
  responded, such as a malformed hook payload or a daemon error that skips the rule.
- Input that crashes the process, hangs, or exhausts memory instead of producing a documented
  response before the host's hook timeout.
- Tooling in this repository that could be made to execute untrusted input or leak credentials.

## What does not count

Evading steering through obfuscation (for example `eval`, encoded commands, or assembling a
command at run time) is out of scope as a vulnerability. Opaque execution receives steering
feedback rather than analysis, by design.

Bugs in the shell parser or in command and word analysis usually belong to
[sh-ast](https://github.com/mike-north/sh-ast) or
[sh-analysis](https://github.com/mike-north/sh-analysis); tell us too if command-steering is
affected.

## Supported versions

The project is in the 0.x series and has no published packages yet. Once there are, fixes land in
the latest 0.x release only.

## What to expect

This is a volunteer-maintained project. We will acknowledge a report, assess it, and keep you
informed of progress. We credit reporters in the release notes unless you prefer otherwise. Please
allow a reasonable period to publish a fix before disclosing details publicly.
