/** Release policy tests use real files and the installed Changesets planner. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { readChangesets } from "@changesets/read";

import { isPackageManifest } from "./check-release.ts";

/** Every failure must explain the 0.x rule and the absence of a bypass. */
const policy =
  /stays in the 0\.x series until the package contracts are declared stable.*no override flag/is;
const gate = resolve("scripts/check-release.ts");
/**
 * The repository's Changesets config with the local changelog generator. The release gates concern
 * versions, and the GitHub generator would need network access and a token at `changeset version`.
 */
const repositoryConfig: unknown = JSON.parse(
  await readFile(".changeset/config.json", "utf8"),
);
assert.ok(typeof repositoryConfig === "object" && repositoryConfig !== null);
const config = JSON.stringify({
  ...repositoryConfig,
  changelog: "@changesets/cli/changelog",
});

/** Isolate fixture writes inside this worktree and remove them even on failure. */
async function fixture(
  version: string,
  bump: string | undefined,
  run: (root: string) => Promise<void> | void,
): Promise<void> {
  await mkdir(".tmp", { recursive: true });
  const root = await mkdtemp(resolve(".tmp/release-gates-"));
  try {
    await mkdir(join(root, ".changeset"));
    await mkdir(join(root, "packages/example"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "fixture", version: "0.0.0", private: true }),
    );
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
    await writeFile(join(root, ".changeset/config.json"), config);
    await writeFile(
      join(root, "packages/example/package.json"),
      JSON.stringify({ name: "example", version }),
    );
    if (bump !== undefined) {
      await writeFile(
        join(root, ".changeset/change.md"),
        `---\n"example": ${bump}\n---\nA deliberate behavior change.\n`,
      );
    }
    git(root, ["init", "-b", "main"]);
    git(root, ["add", "."]);
    git(root, ["commit", "-m", "Fixture baseline"]);
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Git history belongs to each fixture; no test may consult the enclosing worktree. */
function git(root: string, args: readonly string[]): string {
  const result = spawnSync(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Fixture Author",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Fixture Author",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

/** Installed release tooling supplies the independent oracle for fixture outcomes. */
function changeset(
  root: string,
  args: readonly string[],
  fails = false,
): string {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.resolve("@changesets/cli/bin.js")), ...args],
    { cwd: root, encoding: "utf8" },
  );
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  assert.equal(result.status, fails ? 1 : 0, output);
  return output;
}

/** Exercise the same process exit and diagnostics that CI relies on. */
function check(root: string, mode: string, fails: boolean): string {
  const result = spawnSync(process.execPath, [gate, mode], {
    cwd: root,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  assert.equal(result.status, fails ? 1 : 0, output);
  if (fails) {
    assert.match(output, policy);
  }
  return output;
}

await test("G1 rejects a major changeset", async () => {
  await fixture("0.2.0", "major", (root) => {
    check(root, "changesets", true);
  });
});

await test("G1 accepts none bumps accepted by Changesets", async () => {
  for (const bump of ["none", '"none"', "'none'"]) {
    await fixture("0.2.0", bump, async (root) => {
      const parsed = await readChangesets(root);
      assert.deepEqual(parsed[0]?.releases, [
        { name: "example", type: "none" },
      ]);
      check(root, "changesets", false);
      changeset(root, ["version"]);
    });
  }
});

for (const [description, content] of [
  ["a false scalar as empty frontmatter", "---\nfalse\n---\nFix.\n"],
  ["an explicit null scalar", "---\nnull\n---\nFix.\n"],
  ["a tilde null scalar", "---\n~\n---\nFix.\n"],
  ["a tagged null scalar", "---\n!!null null\n---\nFix.\n"],
  [
    "a fence embedded in preceding prose",
    'Release note ---\n---\n"example": patch\n---\nFix.\n',
  ],
] as const) {
  await test(`G1 rejects ${description} that Changesets silently consumes`, async () => {
    await fixture("0.2.0", undefined, async (root) => {
      const path = join(root, ".changeset/change.md");
      await writeFile(path, content);
      const parsed = await readChangesets(root);
      assert.deepEqual(parsed[0]?.releases, []);
      assert.ok(check(root, "changesets", true).includes(path));
      changeset(root, ["version"]);
      await assert.rejects(readFile(path));
      const manifest: unknown = JSON.parse(
        await readFile(join(root, "packages/example/package.json"), "utf8"),
      );
      assert.ok(isRecord(manifest));
      assert.equal(manifest.version, "0.2.0");
    });
  });
}

await test("G1 accepts an explicit empty changeset", async () => {
  for (const content of [
    "---\n---\nNote.\n",
    "\uFEFF--- \r\n # No releases\r\n \r\n---\r\nNote.\r\n",
  ]) {
    await fixture("0.2.0", undefined, async (root) => {
      await writeFile(join(root, ".changeset/change.md"), content);
      const parsed = await readChangesets(root);
      assert.deepEqual(parsed[0]?.releases, []);
      check(root, "changesets", false);
      changeset(root, ["version"]);
    });
  }
});

for (const [description, content] of [
  ["CRLF comment-only frontmatter", "---\r\n# a\r\n# b\r\n---\r\nNote.\r\n"],
  ["an empty YAML mapping", "---\n{} # No releases\n---\nNote.\n"],
] as const) {
  await test(`G1 accepts ${description} with optional leading BOM and whitespace`, async () => {
    for (const prefix of ["", "\uFEFF \r\n  "]) {
      await fixture("0.2.0", undefined, async (root) => {
        await writeFile(join(root, ".changeset/change.md"), prefix + content);
        const parsed = await readChangesets(root);
        assert.deepEqual(parsed[0]?.releases, []);
        check(root, "changesets", false);
        changeset(root, ["version"]);
      });
    }
  });
}

await test("G1 and the Changesets parser resolve the same YAML loader", async () => {
  const parserOrigin = fileURLToPath(import.meta.resolve("@changesets/parse"));
  const fromParser = createRequire(parserOrigin);
  assert.equal(
    await realpath(fromParser.resolve("yaml")),
    await realpath(fileURLToPath(import.meta.resolve("yaml"))),
  );
});

for (const [description, content] of [
  ["an unspaced comment", '---\n"example": none#note\n---\nFix.\n'],
  [
    "duplicate package keys",
    '---\n"example": patch\n"example": none\n---\nFix.\n',
  ],
  ["a whitespace-only package name", '\uFEFF---\n"   ": patch\n---\nFix.\n'],
] as const) {
  await test(`G1 rejects ${description} when the Changesets reader rejects it`, async () => {
    await fixture("0.2.0", undefined, async (root) => {
      const path = join(root, ".changeset/change.md");
      await writeFile(path, content);
      await assert.rejects(readChangesets(root));
      assert.ok(check(root, "changesets", true).includes(path));
    });
  });
}

await test("G1 accepts a BOM changeset with a spaced fence and CRLF", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    await writeFile(
      join(root, ".changeset/change.md"),
      '\uFEFF--- \r\n"example": patch\r\n---\r\nFix.\r\n',
    );
    const parsed = await readChangesets(root);
    assert.deepEqual(parsed[0]?.releases, [{ name: "example", type: "patch" }]);
    check(root, "changesets", false);
    changeset(root, ["version"]);
    const manifest: unknown = JSON.parse(
      await readFile(join(root, "packages/example/package.json"), "utf8"),
    );
    assert.ok(isRecord(manifest));
    assert.equal(manifest.version, "0.2.1");
  });
});

await test("G1 accepts a BOM changeset that Changesets versions as a patch", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    await writeFile(
      join(root, ".changeset/change.md"),
      '\uFEFF---\n"example": patch\n---\nFix.\n',
    );
    check(root, "changesets", false);
    changeset(root, ["version"]);
    const manifest: unknown = JSON.parse(
      await readFile(join(root, "packages/example/package.json"), "utf8"),
    );
    assert.ok(isRecord(manifest));
    assert.equal(manifest.version, "0.2.1");
  });
});

await test("G1 rejects a major bump in a BOM changeset", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    await writeFile(
      join(root, ".changeset/change.md"),
      '\uFEFF---\n"example": major\n---\nChange.\n',
    );
    const parsed = await readChangesets(root);
    assert.deepEqual(parsed[0]?.releases, [{ name: "example", type: "major" }]);
    assert.match(
      check(root, "changesets", true),
      /Major changeset is forbidden/,
    );
  });
});

await test("G2 rejects existing 1.0.0 and later versions, including prereleases", async () => {
  for (const version of ["1.0.0", "2.3.0", "1.0.0-beta.1"]) {
    await fixture(version, undefined, (root) => {
      check(root, "versions", true);
    });
  }
});

await test("G2 rejects the real Changesets projection from 0.x to 1.0.0", async () => {
  await fixture("0.2.0", "major", (root) => {
    assert.match(check(root, "versions", true), /1\.0\.0/);
  });
});

await test("a 0.x manifest and minor changeset pass both gates", async () => {
  await fixture("0.2.0", "minor", (root) => {
    check(root, "changesets", false);
    check(root, "versions", false);
  });
});

await test("G1 rejects quoted major bumps in top-level changesets", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    await writeFile(
      join(root, ".changeset/major.md"),
      "---\n'example': 'major' # breaking\n---\nChange.\n",
    );
    assert.match(
      check(root, "changesets", true),
      /Major changeset is forbidden/,
    );
  });
});

for (const location of [
  "nested/fix.md",
  "nested/deeper/README.md",
  "pre/nested/fix.md",
  ".cache/fix.md",
]) {
  await test(`G1 directs ${location} to the top-level changeset directory`, async () => {
    await fixture("0.2.0", "patch", async (root) => {
      const path = join(root, ".changeset", location);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, '---\n"example": patch\n---\nFix.\n');
      const output = check(root, "changesets", true);
      assert.ok(output.includes(path), output);
      assert.match(output, /move it directly into \.changeset\//i);
    });
  });
}

await test("G1 accepts nested and reserved-name documentation without changeset frontmatter", async () => {
  await fixture("0.2.0", "patch", async (root) => {
    for (const name of [
      "AGENTS.md",
      "CLAUDE.md",
      "GEMINI.md",
      "readme.md",
      "docs/how-to.md",
      "pre/NOTES.MD",
    ]) {
      const path = join(root, ".changeset", name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "# How to write changesets\n");
    }
    check(root, "changesets", false);
  });
});

await test("G1 recognizes misplaced changesets the way the Changesets parser does", async () => {
  for (const [name, text] of [
    ["nested/fix.md", '\uFEFF---\n"example": patch\n---\nFix.\n'],
    ["AGENTS.md", '\n---\n"example": patch\n---\nFix.\n'],
    ["nested/fix.md", '--- \n"example": patch\n---\nFix.\n'],
    ["fix.MD", '\r\n---\r\n"example": patch\r\n---\r\nFix.\r\n'],
  ] as const) {
    await fixture("0.2.0", undefined, async (root) => {
      const path = join(root, ".changeset", name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
      const output = check(root, "changesets", true);
      assert.ok(output.includes(path), `${name}: ${output}`);
    });
  }
});

await test("G1 checks the changesets that prerelease versioning moves into .changeset/pre/", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    changeset(root, ["pre", "enter", "rc"]);
    await writeFile(
      join(root, ".changeset/fix.md"),
      '---\n"example": minor\n---\nFix.\n',
    );
    changeset(root, ["version"]);
    await readFile(join(root, ".changeset/pre/fix.md"), "utf8");
    check(root, "changesets", false);
    check(root, "versions", false);
    await writeFile(
      join(root, ".changeset/pre/fix.md"),
      '---\n"example": major\n---\nBreak.\n',
    );
    assert.match(
      check(root, "changesets", true),
      /Major changeset is forbidden/,
    );
  });
});

await test("G1 accepts nested files whose extension is not exactly .md", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    const path = join(root, ".changeset/.cache/LICENSE.MD");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "# License\n");
    check(root, "changesets", false);
  });
});

await test("G1 rejects a dot-prefixed changeset Markdown filename", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    const path = join(root, ".changeset/.draft.md");
    await writeFile(path, '---\n"example": patch\n---\nFix.\n');
    const output = check(root, "changesets", true);
    assert.ok(output.includes(path), output);
    assert.match(output, /rename it.*without a leading dot/i);
  });
});

await test("G1 directs authors to rename changesets with reserved filenames", async () => {
  for (const name of ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "readme.md"]) {
    await fixture("0.2.0", undefined, async (root) => {
      const directory = join(root, ".changeset");
      const path = join(directory, name);
      await writeFile(path, '---\n"example": patch\n---\nFix.\n');
      const output = check(root, "changesets", true);
      assert.ok(output.includes(path), output);
      assert.match(output, /rename/i);

      await rename(path, join(directory, "fix.md"));
      check(root, "changesets", false);
    });
  }
});

for (const name of ["README.MD", "fix.Md"]) {
  await test(`G1 directs authors to rename ${name} to use a lowercase .md extension`, async () => {
    await fixture("0.2.0", undefined, async (root) => {
      const directory = join(root, ".changeset");
      const path = join(directory, name);
      await writeFile(path, '---\n"example": patch\n---\nFix.\n');

      const output = check(root, "changesets", true);
      assert.ok(output.includes(path), output);
      assert.match(output, /rename.*lowercase \.md extension/i);

      await rename(path, join(directory, "visible-fix.md"));
      check(root, "changesets", false);
    });
  });
}

await test("G1 accepts changeset filenames that differ in case from exact reserved names", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    for (const name of ["agents.md", "claude.md", "gemini.md"]) {
      await writeFile(
        join(root, ".changeset", name),
        '---\n"example": patch\n---\nFix.\n',
      );
    }
    check(root, "changesets", false);
  });
});

await test("G1 allows unrelated links in excluded directories", async () => {
  await fixture("0.2.0", "patch", async (root) => {
    const directory = join(root, ".changeset/.cache");
    await mkdir(directory);
    await writeFile(join(root, "packages/README.md"), "# Workspace packages\n");
    // A junction exercises directory-link handling without Windows symlink privileges.
    symlinkSync(
      join(root, "packages"),
      join(directory, "current"),
      process.platform === "win32" ? "junction" : "dir",
    );
    check(root, "changesets", false);
  });
});

await test("G1 rejects a changeset file symlink", async (context) => {
  await fixture("0.2.0", "patch", (root) => {
    const path = join(root, ".changeset/linked.md");
    try {
      symlinkSync(join(root, ".changeset/change.md"), path, "file");
    } catch (error) {
      if (
        process.platform === "win32" &&
        error instanceof Error &&
        "code" in error &&
        error.code === "EPERM"
      ) {
        context.skip(
          "Windows file symlink creation requires additional privileges",
        );
        return;
      }
      throw error;
    }
    const output = check(root, "changesets", true);
    assert.ok(output.includes(path), output);
    assert.match(output, /cannot validate symbolic link/i);
  });
});

await test("G1 allows the top-level README without changeset frontmatter", async () => {
  await fixture("0.2.0", "patch", async (root) => {
    await writeFile(join(root, ".changeset/README.md"), "# Release notes\n");
    check(root, "changesets", false);
  });
});

await test("G1 accepts empty changesets and does not mistake prose for a bump", async () => {
  await fixture("0.2.0", "minor", async (root) => {
    await writeFile(
      join(root, ".changeset/empty.md"),
      "---\n---\nexample: major\n",
    );
    check(root, "changesets", false);
  });
});

await test("G1 fails closed on malformed frontmatter", async () => {
  await fixture("0.2.0", "unknown", (root) => {
    check(root, "changesets", true);
  });
});

await test("G2 checks publishable manifests outside workspace globs", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    await mkdir(join(root, "tools"));
    await writeFile(
      join(root, "tools/package.json"),
      '{"name":"tool","version":"1.0.0"}',
    );
    check(root, "versions", true);
  });
});

await test("G2 identifies package manifests by basename with Windows and POSIX paths", () => {
  assert.equal(
    isPackageManifest(win32.join("tools", "package.json"), win32),
    true,
  );
  assert.equal(
    isPackageManifest(win32.join("tools", "other-package.json"), win32),
    false,
  );
  assert.equal(
    isPackageManifest(posix.join("tools", "package.json"), posix),
    true,
  );
  assert.equal(
    isPackageManifest(posix.join("tools", "other\\package.json"), posix),
    false,
  );
});

/** Publication eligibility never grants an exception to the project's version boundary. */
const manifestLocations: readonly string[] = [
  "package.json",
  "packages/example/package.json",
  "tools/package.json",
];
const privacyStates: readonly boolean[] = [true, false];

for (const location of manifestLocations) {
  for (const privatePackage of privacyStates) {
    await test(`G2 rejects non-0.x or invalid versions at ${location}, private=${String(privatePackage)}`, async () => {
      for (const version of [
        "1.0.0",
        "5.0.0",
        "1.0.0-beta.1",
        "invalid",
        undefined,
      ]) {
        await fixture("0.2.0", undefined, async (root) => {
          const path = join(root, location);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(
            path,
            JSON.stringify({
              name: location === "package.json" ? "fixture" : "example",
              version,
              private: privatePackage,
            }),
          );
          const output = check(root, "versions", true);
          assert.ok(output.includes(path), output);
        });
      }
    });
  }
}

await test("G2 accepts valid 0.x private and publishable manifests, including the root", async () => {
  for (const location of manifestLocations) {
    for (const privatePackage of privacyStates) {
      await fixture("0.2.0", "minor", async (root) => {
        const path = join(root, location);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(
          path,
          JSON.stringify({
            name: location === "package.json" ? "fixture" : "example",
            version: "0.2.0",
            private: privatePackage,
          }),
        );
        check(root, "changesets", false);
        check(root, "versions", false);
      });
    }
  }
});

await test("G2 fails closed for invalid versions and planner errors", async () => {
  await fixture("invalid", undefined, (root) => {
    check(root, "versions", true);
  });
  await fixture("0.2.0", "unknown", (root) => {
    check(root, "versions", true);
  });
});

await test("the version command produces a 0.x version and changelog", async () => {
  await fixture("0.2.0", "minor", async (root) => {
    check(root, "changesets", false);
    check(root, "versions", false);
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.resolve("@changesets/cli/bin.js")), "version"],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    // Parsed metadata is untrusted until its structure has been checked.
    const manifest: unknown = JSON.parse(
      await readFile(join(root, "packages/example/package.json"), "utf8"),
    );
    assert.ok(
      typeof manifest === "object" &&
        manifest !== null &&
        "version" in manifest,
    );
    assert.equal(manifest.version, "0.3.0");
    assert.match(
      await readFile(join(root, "packages/example/CHANGELOG.md"), "utf8"),
      /0\.3\.0/,
    );
    check(root, "versions", false);
  });
});

await test("G1 accepts the installed CLI empty changeset and major prose", async () => {
  await fixture("0.8.0", undefined, async (root) => {
    changeset(root, ["add", "--empty"]);
    const name = (await readdir(join(root, ".changeset"))).find((name) =>
      name.endsWith(".md"),
    );
    assert.ok(name);
    const path = join(root, ".changeset", name);
    assert.equal(await readFile(path, "utf8"), "---\n---\n");
    check(root, "changesets", false);
    await writeFile(path, "---\n---\nexample: major\n");
    check(root, "changesets", false);
    await writeFile(path, '---\n"example": major\n---\n');
    assert.match(
      check(root, "changesets", true),
      /Major changeset is forbidden/,
    );
  });
});

await test("G2 validates complete SemVer independently of the major boundary", async () => {
  for (const version of [
    "0.8.0-rc..1",
    "0.8.0-01",
    "0.08.0",
    "0.8.00",
    "0.8.0-",
    "0.8.0+",
    "0.8.0+a..b",
    "0.8.0-rc_1",
  ]) {
    await fixture(version, undefined, (root) => {
      assert.match(
        check(root, "versions", true),
        /must have a valid 0.x version/,
      );
    });
  }
  for (const version of ["0.8.0-rc.1", "0.8.0-0", "0.8.0-01a"]) {
    await fixture(version, undefined, (root) => {
      changeset(root, ["status", "--output=plan.json"]);
      check(root, "versions", false);
    });
  }
});

for (const version of ["0.8.0+01.build", "0.8.0-rc.1+build.2"]) {
  await test(`G2 rejects build metadata in ${version}`, async () => {
    await fixture(version, undefined, (root) => {
      const output = check(root, "versions", true);
      assert.match(output, /build metadata is forbidden/i);
      assert.ok(output.includes(version), output);
    });
  });
}

await test("G2 checks workspace packages in excluded directories with an empty release plan", async () => {
  await fixture("0.8.0", undefined, async (root) => {
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n  - .tmp\n",
    );
    await mkdir(join(root, ".tmp"));
    const path = join(root, ".tmp/package.json");
    const version = "0.8.0+01.build";
    await writeFile(path, JSON.stringify({ name: "additional", version }));
    changeset(root, ["status", "--output=plan.json"]);
    const plan: unknown = JSON.parse(
      await readFile(join(root, "plan.json"), "utf8"),
    );
    assert.ok(isRecord(plan));
    assert.deepEqual(plan.releases, []);

    const output = check(root, "versions", true);
    assert.match(output, /build metadata is forbidden/i);
    assert.ok(output.includes(path), output);
    assert.ok(output.includes(version), output);

    await writeFile(
      path,
      JSON.stringify({ name: "additional", version: "0.8.0" }),
    );
    check(root, "versions", false);
  });
});

await test("G2 accepts a shallow detached checkout without main history", async () => {
  await fixture("0.8.0", undefined, (root) => {
    const clone = join(root, "checkout");
    git(root, ["clone", "--depth=1", "--no-local", `file://${root}`, clone]);
    git(clone, ["checkout", "--detach"]);
    git(clone, ["update-ref", "-d", "refs/heads/main"]);
    git(clone, ["update-ref", "-d", "refs/remotes/origin/main"]);
    assert.equal(
      git(clone, ["rev-parse", "--is-shallow-repository"]).trim(),
      "true",
    );
    assert.match(
      changeset(clone, ["status", "--output=plan.json"], true),
      /main|diverged/i,
    );
    check(clone, "versions", false);
  });
});

await test("G2 accepts an empty next plan after Version Packages consumes changesets", async () => {
  await fixture("0.8.0", "minor", async (root) => {
    git(root, ["checkout", "-b", "version-packages"]);
    changeset(root, ["status", "--output=before.json"]);
    changeset(root, ["version"]);
    git(root, ["add", "packages", ".changeset"]);
    git(root, ["commit", "-m", "Apply package versions"]);
    assert.match(
      changeset(root, ["status", "--output=after.json"], true),
      /no changesets were found/,
    );
    const manifest: unknown = JSON.parse(
      await readFile(join(root, "packages/example/package.json"), "utf8"),
    );
    assert.ok(
      typeof manifest === "object" &&
        manifest !== null &&
        "version" in manifest,
    );
    assert.equal(manifest.version, "0.9.0");
    check(root, "versions", false);
  });
});

await test("G2 agrees with installed status and version for fixed, dependency, and prerelease plans", async () => {
  for (const prerelease of [false, true]) {
    await fixture("0.8.0", "minor", async (root) => {
      await mkdir(join(root, "packages/dependent"));
      await writeFile(
        join(root, "packages/dependent/package.json"),
        JSON.stringify({
          name: "dependent",
          version: "0.7.0",
          dependencies: { example: "workspace:^" },
        }),
      );
      const settings: unknown = JSON.parse(config);
      assert.ok(typeof settings === "object" && settings !== null);
      await writeFile(
        join(root, ".changeset/config.json"),
        JSON.stringify({ ...settings, fixed: [["example", "dependent"]] }),
      );
      if (prerelease) {
        changeset(root, ["pre", "enter", "next"]);
      }
      changeset(root, ["status", "--output=oracle.json"]);
      const plan: unknown = JSON.parse(
        await readFile(join(root, "oracle.json"), "utf8"),
      );
      assert.ok(
        typeof plan === "object" &&
          plan !== null &&
          "releases" in plan &&
          Array.isArray(plan.releases),
      );
      assert.equal(plan.releases.length, 2);
      for (const entry of plan.releases) {
        const release: unknown = entry;
        assert.ok(
          typeof release === "object" &&
            release !== null &&
            "newVersion" in release,
        );
        assert.equal(release.newVersion, prerelease ? "0.9.0-next.0" : "0.9.0");
      }
      check(root, "versions", false);
      changeset(root, ["version"]);
      for (const name of ["example", "dependent"]) {
        const manifest: unknown = JSON.parse(
          await readFile(join(root, "packages", name, "package.json"), "utf8"),
        );
        assert.ok(
          typeof manifest === "object" &&
            manifest !== null &&
            "version" in manifest,
        );
        assert.equal(manifest.version, prerelease ? "0.9.0-next.0" : "0.9.0");
      }
    });
  }
});

await test("G2 preserves dependency-only propagation and fails closed on invalid config", async () => {
  await fixture("0.8.0", "minor", async (root) => {
    await mkdir(join(root, "packages/dependent"));
    await writeFile(
      join(root, "packages/dependent/package.json"),
      JSON.stringify({
        name: "dependent",
        version: "0.7.0",
        dependencies: { example: "0.8.0" },
      }),
    );
    changeset(root, ["status", "--output=oracle.json"]);
    const plan: unknown = JSON.parse(
      await readFile(join(root, "oracle.json"), "utf8"),
    );
    assert.ok(
      typeof plan === "object" &&
        plan !== null &&
        "releases" in plan &&
        Array.isArray(plan.releases),
    );
    assert.equal(plan.releases.length, 2);
    for (const entry of plan.releases) {
      const release: unknown = entry;
      assert.ok(
        typeof release === "object" &&
          release !== null &&
          "name" in release &&
          "newVersion" in release,
      );
      assert.equal(
        release.newVersion,
        release.name === "example" ? "0.9.0" : "0.7.1",
      );
    }
    check(root, "versions", false);
    await writeFile(
      join(root, ".changeset/config.json"),
      '{"fixed": "invalid"}',
    );
    assert.match(check(root, "versions", true), /Invalid Changesets config/);
  });
});

/** Persisted fixture metadata is untrusted until its object shape is established. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

await test("the CLI and direct dependency resolve the identical installed planner source", async (context) => {
  const cliPackagePath = fileURLToPath(
    import.meta.resolve("@changesets/cli/package.json"),
  );
  const cliOrigin = join(dirname(cliPackagePath), "dist/status.mjs");
  // Resolve from the actual status module's origin, rather than assuming root hoisting.
  const fromCli = createRequire(cliOrigin);
  const cliPlanner = await realpath(
    fromCli.resolve("@changesets/assemble-release-plan"),
  );
  const directPlanner = await realpath(
    fileURLToPath(import.meta.resolve("@changesets/assemble-release-plan")),
  );
  assert.equal(cliPlanner, directPlanner);
  const cliPlannerPackagePath = await realpath(
    fromCli.resolve("@changesets/assemble-release-plan/package.json"),
  );
  const directPlannerPackagePath = await realpath(
    fileURLToPath(
      import.meta.resolve("@changesets/assemble-release-plan/package.json"),
    ),
  );
  assert.equal(cliPlannerPackagePath, directPlannerPackagePath);
  const cliManifest: unknown = JSON.parse(
    await readFile(cliPackagePath, "utf8"),
  );
  const plannerManifest: unknown = JSON.parse(
    await readFile(cliPlannerPackagePath, "utf8"),
  );
  assert.ok(isRecord(cliManifest) && isRecord(plannerManifest));
  assert.equal(cliManifest.version, "3.0.3");
  assert.equal(plannerManifest.version, "7.0.0");
  const cliSource = await readFile(cliPlanner);
  const directSource = await readFile(directPlanner);
  const cliHash = createHash("sha256").update(cliSource).digest("hex");
  const directHash = createHash("sha256").update(directSource).digest("hex");
  assert.equal(cliHash, directHash);
  assert.match(
    await readFile(cliOrigin, "utf8"),
    /import \{ assembleReleasePlan \} from "@changesets\/assemble-release-plan"/,
  );
  const lines = cliSource.toString("utf8").split("\n");
  const patchCases = lines
    .slice(94, 100)
    .map((line, index) => `${String(index + 95)}: ${line}`)
    .join("\n");
  assert.match(
    patchCases,
    /case "dependencies":[\s\S]*case "optionalDependencies":[\s\S]*case "peerDependencies":[\s\S]*type = "patch"/,
  );
  context.diagnostic(
    `Planner identity: ${JSON.stringify({ cliPackagePath, cliVersion: cliManifest.version, cliOrigin, cliPlanner, directPlanner, cliPlannerPackagePath, directPlannerPackagePath, plannerVersion: plannerManifest.version, cliHash, directHash })}`,
  );
  context.diagnostic(`Installed planner source lines 95-100:\n${patchCases}`);
});

/** Group constraints must be observed from the CLI, never inferred from intent alone. */
const dependencyGroups = ["plain", "fixed", "linked"] as const;

for (const group of dependencyGroups) {
  for (const dependencyKind of ["dependencies", "peerDependencies"] as const) {
    // The exact peer range isolates range spelling from toolchain-version behavior.
    for (const range of group === "plain" &&
    dependencyKind === "peerDependencies"
      ? ["^0.8.0", "0.8.0"]
      : ["^0.8.0"]) {
      await test(`G2 follows the real ${group} ${dependencyKind} ${range} minor-only plan`, async (context) => {
        await fixture("0.8.0", "minor", async (root) => {
          await mkdir(join(root, "packages/dependent"));
          await writeFile(
            join(root, "packages/dependent/package.json"),
            JSON.stringify({
              name: "dependent",
              version: "0.3.0",
              // Both ranges admit the current source but cannot absorb its 0.9.0 release.
              [dependencyKind]: { example: range },
            }),
          );
          const settings: unknown = JSON.parse(config);
          assert.ok(typeof settings === "object" && settings !== null);
          await writeFile(
            join(root, ".changeset/config.json"),
            JSON.stringify({
              ...settings,
              ...(group === "plain"
                ? {}
                : { [group]: [["example", "dependent"]] }),
            }),
          );
          // Read the actual CLI inputs back from disk so object construction cannot mask
          // an accidental runtime dependency edge or peer-policy override in the fixture.
          const manifestText = await readFile(
            join(root, "packages/dependent/package.json"),
            "utf8",
          );
          const configText = await readFile(
            join(root, ".changeset/config.json"),
            "utf8",
          );
          const persistedManifest: unknown = JSON.parse(manifestText);
          const persistedConfig: unknown = JSON.parse(configText);
          assert.ok(isRecord(persistedManifest) && isRecord(persistedConfig));
          assert.deepEqual(persistedManifest, {
            name: "dependent",
            version: "0.3.0",
            [dependencyKind]: { example: range },
          });
          assert.deepEqual(persistedManifest[dependencyKind], {
            example: range,
          });
          for (const edge of [
            "dependencies",
            "devDependencies",
            "optionalDependencies",
            "peerDependencies",
          ]) {
            if (edge !== dependencyKind) {
              assert.equal(
                Object.hasOwn(persistedManifest, edge),
                false,
                `Unexpected fallback edge: ${edge}`,
              );
            }
          }
          assert.deepEqual(
            persistedConfig.fixed,
            group === "fixed" ? [["example", "dependent"]] : [],
          );
          assert.deepEqual(
            persistedConfig.linked,
            group === "linked" ? [["example", "dependent"]] : [],
          );
          assert.ok(
            persistedConfig.onlyUpdatePeerDependentsWhenOutOfRange ===
              undefined ||
              persistedConfig.onlyUpdatePeerDependentsWhenOutOfRange === false,
          );
          const experimental =
            persistedConfig.___experimentalUnsafeOptions_WILL_CHANGE_IN_PATCH;
          if (experimental !== undefined) {
            assert.ok(isRecord(experimental));
            assert.ok(
              experimental.onlyUpdatePeerDependentsWhenOutOfRange ===
                undefined ||
                experimental.onlyUpdatePeerDependentsWhenOutOfRange === false,
            );
          }
          context.diagnostic(
            `Persisted ${group} ${dependencyKind} ${range} inputs: ${JSON.stringify({ manifestText, configText })}`,
          );
          changeset(root, ["status", "--output=oracle.json"]);
          const plan: unknown = JSON.parse(
            await readFile(join(root, "oracle.json"), "utf8"),
          );
          assert.ok(
            typeof plan === "object" &&
              plan !== null &&
              "releases" in plan &&
              Array.isArray(plan.releases),
          );
          assert.equal(plan.releases.length, 2);
          const expected = new Map([
            ["example", "0.9.0"],
            ["dependent", group === "plain" ? "0.3.1" : "0.9.0"],
          ]);
          for (const entry of plan.releases) {
            const release: unknown = entry;
            assert.ok(
              typeof release === "object" &&
                release !== null &&
                "name" in release &&
                typeof release.name === "string" &&
                "newVersion" in release &&
                "type" in release &&
                "changesets" in release,
            );
            assert.ok(expected.has(release.name));
            assert.equal(release.newVersion, expected.get(release.name));
            assert.equal(
              release.type,
              release.name === "example" || group !== "plain"
                ? "minor"
                : "patch",
            );
            if (release.name === "dependent") {
              assert.deepEqual(
                release.changesets,
                [],
                "the dependent has no explicit release intent",
              );
            }
            expected.delete(release.name);
          }
          assert.equal(expected.size, 0);
          context.diagnostic(
            `${group} ${dependencyKind} ${range} CLI oracle: ${JSON.stringify(plan)}`,
          );
          check(root, "changesets", false);
          check(root, "versions", false);
          changeset(root, ["version"]);
          for (const [name, version] of [
            ["example", "0.9.0"],
            ["dependent", group === "plain" ? "0.3.1" : "0.9.0"],
          ]) {
            assert.ok(name);
            const manifest: unknown = JSON.parse(
              await readFile(
                join(root, "packages", name, "package.json"),
                "utf8",
              ),
            );
            assert.ok(
              typeof manifest === "object" &&
                manifest !== null &&
                "version" in manifest,
            );
            assert.equal(manifest.version, version);
          }
        });
      });
    }
  }
}

await test("G2 names a dependent reaching 1.0.0 through an explicit major intent", async (context) => {
  await fixture("0.8.0", "minor", async (root) => {
    await mkdir(join(root, "packages/dependent"));
    await writeFile(
      join(root, "packages/dependent/package.json"),
      JSON.stringify({
        name: "dependent",
        version: "0.3.0",
        peerDependencies: { example: "^0.8.0" },
      }),
    );
    // This is a distinct boundary case: the major is explicit, not dependency-inferred.
    await writeFile(
      join(root, ".changeset/change.md"),
      '---\n"example": minor\n"dependent": major\n---\nChange both contracts.\n',
    );
    changeset(root, ["status", "--output=oracle.json"]);
    const plan: unknown = JSON.parse(
      await readFile(join(root, "oracle.json"), "utf8"),
    );
    assert.ok(
      typeof plan === "object" &&
        plan !== null &&
        "releases" in plan &&
        Array.isArray(plan.releases),
    );
    assert.equal(plan.releases.length, 2);
    const releases: readonly unknown[] = plan.releases;
    const [source, dependent] = releases;
    assert.ok(
      typeof source === "object" &&
        source !== null &&
        "name" in source &&
        "newVersion" in source,
    );
    assert.equal(source.name, "example");
    assert.equal(source.newVersion, "0.9.0");
    assert.ok(
      typeof dependent === "object" &&
        dependent !== null &&
        "name" in dependent &&
        "newVersion" in dependent,
    );
    assert.equal(dependent.name, "dependent");
    assert.equal(dependent.newVersion, "1.0.0");
    context.diagnostic(`Explicit-major CLI oracle: ${JSON.stringify(plan)}`);
    check(root, "changesets", true);
    assert.match(
      check(root, "versions", true),
      /Projected version for dependent must have a valid 0\.x version; found 1\.0\.0/,
    );
  });
});
