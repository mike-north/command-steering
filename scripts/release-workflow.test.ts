/**
 * Release flow contract: the Release workflow, the Changesets configuration and the release scripts
 * agree with each other, and a repository with no public package releases nothing.
 *
 * Expectations come from the documented release flow, not from the files' current text.
 *
 * @see https://github.com/changesets/action
 * @see https://github.com/changesets/changesets/blob/main/docs/config-file-options.md
 * @see https://docs.github.com/en/actions/writing-workflows/workflow-syntax-for-github-actions
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

/** The repository the workflow is allowed to run in; forks and copies must do nothing. */
const REPOSITORY = "mike-north/command-steering";
const GUARD = `github.repository == '${REPOSITORY}'`;
/** changesets/action v2.1.2; a full commit SHA, because a tag can move after review. */
const ACTION_SHA = "ae32849d5ba541f9ae29e40e22a623bc13562f51";

/** Parsed YAML and JSON are untrusted until their shape is checked. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Narrow a parsed value to an object, failing the test otherwise. */
function record(value: unknown): Record<string, unknown> {
  assert.ok(isRecord(value), "expected an object");
  return value;
}

/** The steps of one workflow job. */
function steps(job: Record<string, unknown>): Record<string, unknown>[] {
  assert.ok(Array.isArray(job.steps));
  return job.steps.map((step: unknown) => record(step));
}

/** The step that uses one sub-action of changesets/action. */
function actionStep(
  job: Record<string, unknown>,
  action: string,
): Record<string, unknown> {
  const found = steps(job).filter(
    (step) =>
      typeof step.uses === "string" &&
      step.uses.startsWith(`changesets/action/${action}@`),
  );
  assert.equal(found.length, 1, `exactly one ${action} step`);
  const [step] = found;
  assert.ok(step);
  return step;
}

/** Index of the first step whose `run` equals the command, or -1. */
function runIndex(job: Record<string, unknown>, command: string): number {
  return steps(job).findIndex((step) => step.run === command);
}

const workflowText = await readFile(".github/workflows/release.yml", "utf8");
const workflow = record(parse(workflowText));
const jobs = record(workflow.jobs);
const manifest = record(JSON.parse(await readFile("package.json", "utf8")));
const scripts = record(manifest.scripts);
const changesetConfig = record(
  JSON.parse(await readFile(".changeset/config.json", "utf8")),
);

await test("the workflow runs only for pushes to main and serializes releases", () => {
  assert.deepEqual(record(workflow.on), { push: { branches: ["main"] } });
  assert.equal(record(workflow.concurrency)["cancel-in-progress"], false);
});

await test("no authority by default; every job is guarded to this repository", () => {
  assert.deepEqual(workflow.permissions, {});
  assert.deepEqual(Object.keys(jobs), ["select-mode", "version", "publish"]);
  for (const [name, value] of Object.entries(jobs)) {
    const job = record(value);
    assert.ok(
      typeof job.if === "string" && job.if.startsWith(GUARD),
      `${name} is gated on the repository`,
    );
  }
});

await test("select-mode and version never receive the OIDC token or the npm environment", () => {
  const selectMode = record(jobs["select-mode"]);
  const version = record(jobs.version);
  assert.deepEqual(selectMode.permissions, { contents: "read" });
  assert.deepEqual(version.permissions, {
    contents: "write",
    "pull-requests": "write",
  });
  assert.equal(selectMode.environment, undefined);
  assert.equal(version.environment, undefined);
  assert.equal(version.needs, "select-mode");
  assert.match(String(version.if), /outputs\.mode == 'version'$/);
});

await test("only publish has the npm environment and id-token: write", () => {
  const publish = record(jobs.publish);
  assert.equal(publish.environment, "npm");
  assert.deepEqual(publish.permissions, {
    contents: "write",
    "id-token": "write",
  });
  assert.equal(publish.needs, "select-mode");
  assert.match(String(publish.if), /outputs\.mode == 'publish'$/);
});

await test("every changesets/action use is pinned to the v2.1.2 commit", () => {
  const uses = [...workflowText.matchAll(/uses:\s*(changesets\/action\S*)/g)];
  assert.equal(uses.length, 3);
  for (const [, ref] of uses) {
    assert.match(
      String(ref),
      /^changesets\/action\/(select-mode|version|publish)@[0-9a-f]{40}$/,
    );
    assert.ok(String(ref).endsWith(`@${ACTION_SHA}`));
  }
  for (const line of workflowText.split("\n")) {
    if (line.includes("changesets/action/")) {
      assert.ok(line.trimEnd().endsWith("# v2.1.2"), "pin names its version");
    }
  }
  actionStep(record(jobs["select-mode"]), "select-mode");
  actionStep(record(jobs.version), "version");
  actionStep(record(jobs.publish), "publish");
});

await test("no npm token or registry credential appears anywhere", () => {
  assert.doesNotMatch(
    workflowText,
    /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken|secrets\.NPM/i,
  );
  assert.doesNotMatch(workflowText, /secrets\.(?!GITHUB_TOKEN)/);
});

await test("each job installs frozen and runs the 0.x gates before its action", () => {
  for (const [name, value] of Object.entries(jobs)) {
    const job = record(value);
    const install = runIndex(job, "pnpm install --frozen-lockfile");
    const gates = runIndex(job, "pnpm check:release");
    const action = steps(job).findIndex(
      (step) =>
        typeof step.uses === "string" &&
        step.uses.startsWith("changesets/action/"),
    );
    assert.ok(install >= 0, `${name} installs with a frozen lockfile`);
    assert.ok(gates > install, `${name} runs the gates after install`);
    assert.ok(action > gates, `${name} runs the gates before the action`);
  }
});

await test("the version job runs version-packages with the 0.x gates around changeset version", () => {
  const input = record(actionStep(record(jobs.version), "version").with);
  assert.equal(input.script, "pnpm version-packages");
  const parts = String(scripts["version-packages"]).split(" && ");
  assert.equal(parts[0], "pnpm check:release");
  assert.ok(parts.includes("changeset version"));
  assert.equal(parts.at(-1), "pnpm check:release");
  assert.ok(parts.indexOf("changeset version") < parts.length - 1);
  assert.equal(
    scripts["version:packages"],
    undefined,
    "one name for the version script",
  );
});

await test("the version commit writes no executable file, so the API commit path suffices", () => {
  // changesets/action's GitHub API commit path cannot write executable files; the version script
  // only touches manifests, changelogs, changesets and the lockfile.
  const parts = String(scripts["version-packages"]).split(" && ");
  assert.deepEqual(parts, [
    "pnpm check:release",
    "changeset version",
    "pnpm install --lockfile-only --ignore-scripts --no-frozen-lockfile",
    "pnpm check:release",
  ]);
  const listing = spawnSync("git", ["ls-files", "-s"], { encoding: "utf8" });
  assert.equal(listing.status, 0);
  const writable =
    /(^|\/)(package\.json|CHANGELOG\.md|pnpm-lock\.yaml)$|^\.changeset\//;
  const executable = listing.stdout
    .split("\n")
    .filter((line) => line.startsWith("100755 "))
    .map((line) => line.split("\t")[1] ?? "")
    .filter((path) => writable.test(path));
  assert.deepEqual(executable, []);
  const input = record(actionStep(record(jobs.version), "version").with);
  assert.equal(input["push-with-git-cli"], undefined);
});

await test("publish runs the release guard and creates git tags and GitHub Releases", () => {
  const input = record(actionStep(record(jobs.publish), "publish").with);
  assert.equal(input.script, "pnpm release");
  assert.equal(input["create-github-releases"], true);
  assert.equal(input["push-git-tags"], true);
  const guard = String(scripts.release).split(" && ");
  assert.deepEqual(guard, [
    "pnpm build",
    "pnpm check",
    "pnpm test",
    "pnpm check:release",
    "git diff --exit-code",
    "changeset publish",
  ]);
});

await test("changeset config: GitHub changelog for this repository, private packages neither versioned nor tagged", () => {
  assert.deepEqual(changesetConfig.changelog, [
    "@changesets/changelog-github",
    { repo: REPOSITORY },
  ]);
  assert.deepEqual(changesetConfig.privatePackages, {
    version: false,
    tag: false,
  });
  assert.equal(changesetConfig.access, "restricted");
  assert.equal(changesetConfig.baseBranch, "main");
  const devDependencies = record(manifest.devDependencies);
  assert.equal(devDependencies["@changesets/changelog-github"], "0.7.0");
  assert.equal(devDependencies["@changesets/cli"], "3.0.3");
});

await test("no public package: version plans nothing and publish reaches neither registry nor tags", async () => {
  await mkdir(".tmp", { recursive: true });
  const root = await mkdtemp(resolve(".tmp/release-workflow-"));
  try {
    await mkdir(join(root, ".changeset"));
    await mkdir(join(root, "bin"));
    await writeFile(
      join(root, ".changeset/config.json"),
      await readFile(".changeset/config.json"),
    );
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "fixture", version: "0.0.0", private: true }),
    );
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
    // Fake clients record any call, so a registry or tag operation would be visible.
    const log = join(root, "calls.log");
    for (const client of ["npm", "pnpm", "git"]) {
      const shim = join(root, "bin", client);
      await writeFile(
        shim,
        `#!/bin/sh\necho "${client} $*" >> "${log}"\nexit 0\n`,
      );
      await chmod(shim, 0o755);
    }
    const env = {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
    };
    const cli = fileURLToPath(import.meta.resolve("@changesets/cli/bin.js"));
    const run = (args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: "utf8",
        env,
      });

    // select-mode keys on pending changesets and unpublished packages; with neither it selects none.
    assert.deepEqual(await readdir(join(root, ".changeset")), ["config.json"]);
    const publish = run(["publish"]);
    assert.equal(publish.status, 0, publish.stdout + publish.stderr);
    assert.match(
      publish.stdout + publish.stderr,
      /No unpublished projects to publish/,
    );
    const version = run(["version"]);
    // Versioning with nothing pending is refused rather than inventing a release; the workflow
    // never reaches it because select-mode selects no mode.
    assert.notEqual(version.status, 0);
    assert.match(version.stdout + version.stderr, /No unreleased changesets/);
    assert.deepEqual(await readdir(join(root, ".changeset")), ["config.json"]);
    const manifestAfter = record(
      JSON.parse(await readFile(join(root, "package.json"), "utf8")),
    );
    assert.equal(manifestAfter.version, "0.0.0");
    let calls = "";
    try {
      calls = await readFile(log, "utf8");
    } catch {
      // No client was invoked at all.
    }
    assert.doesNotMatch(calls, /publish|tag|push|info/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
