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
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmod,
  copyFile,
  cp,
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

await test("the version commit is pushed with the git CLI; publish does not need it", () => {
  // The version step may rewrite executable files, which the GitHub API commit path cannot write.
  // Tags carry no file modes, so publish keeps creating them through the API.
  const version = record(actionStep(record(jobs.version), "version").with);
  const publish = record(actionStep(record(jobs.publish), "publish").with);
  assert.equal(version["push-with-git-cli"], true);
  assert.equal(publish["push-with-git-cli"], undefined);
});

await test("publish uses the release script and creates git tags and GitHub Releases", () => {
  const input = record(actionStep(record(jobs.publish), "publish").with);
  assert.equal(input.script, "pnpm release");
  assert.equal(input["create-github-releases"], true);
  assert.equal(input["push-git-tags"], true);
});

/**
 * Keep the caller's Git environment out of a fixture: repository-local variables would redirect
 * commands to another repository, and global or system configuration (such as a global ignore
 * file) would change which files the fixture's clean-tree check sees. Git reads its default
 * global ignore and attributes files (under `$XDG_CONFIG_HOME/git/` or `~/.config/git/`) even
 * without a global config, so `core.excludesFile` and `core.attributesFile` are overridden, system
 * attributes are disabled, and `GIT_TEMPLATE_DIR` is cleared so `git init` copies no exclude file.
 * `GIT_CONFIG_COUNT` is itself a repository-local variable, so it is set after the filter.
 */
function fixtureEnvironment(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const variables = execFileSync("git", ["rev-parse", "--local-env-vars"], {
    encoding: "utf8",
  });
  const repositoryVariables = new Set(variables.trim().split("\n"));
  return {
    ...Object.fromEntries(
      Object.entries(inherited).filter(
        ([name]) => !repositoryVariables.has(name),
      ),
    ),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TEMPLATE_DIR: "",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.excludesFile",
    GIT_CONFIG_VALUE_0: "/dev/null",
    GIT_CONFIG_KEY_1: "core.attributesFile",
    GIT_CONFIG_VALUE_1: "/dev/null",
  };
}

/** Write Git state using the same isolated environment as the fixture's release command. */
function fixtureGit(
  root: string,
  env: NodeJS.ProcessEnv,
  args: readonly string[],
): void {
  const result = spawnSync(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...env,
        GIT_AUTHOR_NAME: "Fixture Author",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Fixture Author",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

/** Run the real release command with isolated validation and a local publication stub. */
await test("publication requires a clean Git tree after validation", async (context) => {
  for (const state of ["clean", "unstaged", "staged", "untracked", "ignored"]) {
    await context.test(state, async (scenario) => {
      await mkdir(".tmp", { recursive: true });
      const root = await mkdtemp(resolve(".tmp/publish-tree-"));
      scenario.after(async () => {
        await rm(root, { recursive: true, force: true });
      });
      await copyFile(".gitignore", join(root, ".gitignore"));
      // Keep the fixture independent of installed dependencies or a registry.
      const workspace = await readFile("pnpm-workspace.yaml", "utf8");
      await writeFile(
        join(root, "pnpm-workspace.yaml"),
        `${workspace.trimEnd()}\nverifyDepsBeforeRun: false\n`,
      );
      await cp("scripts", join(root, "scripts"), { recursive: true });
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: manifest.name,
          private: true,
          packageManager: manifest.packageManager,
          scripts: {
            ...scripts,
            build: "node validate.cjs build",
            check: "node validate.cjs check",
            test: "node validate.cjs test",
            "check:release": "node validate.cjs check:release",
          },
        }),
      );
      // Validation can leave a new release input behind before the cleanliness check runs.
      await writeFile(
        join(root, "validate.cjs"),
        [
          "const stage = process.argv[2];",
          'console.log("fixture validated " + stage);',
          'if (stage === "check:release" && process.env.FIXTURE_WRITE_RELEASE_INPUT === "1") {',
          '  require("node:fs").writeFileSync("new-input.txt", "release input");',
          "}",
          "",
        ].join("\n"),
      );
      const publisher = join(root, "node_modules/.bin/changeset");
      await mkdir(join(root, "node_modules/.bin"), { recursive: true });
      await writeFile(
        publisher,
        '#!/bin/sh\n[ "$1" = publish ] || exit 2\nprintf "%s\\n" "fixture publication reached"\n',
        { mode: 0o755 },
      );
      const tracked = join(root, "tracked.txt");
      await writeFile(tracked, "committed content\n");
      // An absolute index path models Git's repository-local environment during a hook.
      const inheritedIndex = join(root, ".tmp/caller-index");
      await mkdir(join(root, ".tmp"));
      const env = fixtureEnvironment({
        ...process.env,
        GIT_INDEX_FILE: inheritedIndex,
      });
      fixtureGit(root, env, ["init", "-b", "main"]);
      fixtureGit(root, env, ["add", "."]);
      fixtureGit(root, env, ["commit", "-m", "Fixture baseline"]);
      await assert.rejects(readFile(inheritedIndex), { code: "ENOENT" });

      if (state === "unstaged" || state === "staged") {
        await writeFile(tracked, "modified content\n");
      }
      if (state === "staged") {
        fixtureGit(root, env, ["add", "tracked.txt"]);
      }
      if (state === "untracked") {
        fixtureGit(root, env, ["config", "status.showUntrackedFiles", "no"]);
      }
      if (state === "ignored") {
        const dist = join(root, "packages/example/dist");
        await mkdir(dist, { recursive: true });
        await writeFile(join(dist, "index.js"), "generated output\n");
      }

      const result = spawnSync("pnpm", ["release"], {
        cwd: root,
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...env,
          FIXTURE_WRITE_RELEASE_INPUT: state === "untracked" ? "1" : "0",
        },
      });
      assert.ifError(result.error);
      const output = result.stdout + result.stderr;
      assert.deepEqual(
        [...output.matchAll(/^fixture validated (.+)$/gm)].map(
          ([, stage]) => stage,
        ),
        ["build", "check", "test", "check:release"],
        output,
      );
      if (state === "clean" || state === "ignored") {
        assert.equal(result.status, 0, output);
        assert.match(output, /^fixture publication reached$/m);
      } else {
        assert.ok(result.status, output);
        assert.match(
          output,
          /Publication requires a clean Git working tree\./,
          output,
        );
        assert.doesNotMatch(output, /^fixture publication reached$/m);
      }
    });
  }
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

// Fixture with only a private root package: Changesets has nothing to publish or version, and its
// CLI makes no registry or git client call. This shows the CLI's behavior, not this repository's
// manifests.
await test("changeset publish and version are inert in a workspace with only a private root", async () => {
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
