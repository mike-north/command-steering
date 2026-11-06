/** Release policy tests use real files and the installed Changesets planner. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

/** Every failure must explain the owner's authority and the absence of a bypass. */
const policy =
  /stays in the 0\.x series until the owner declares the shape stable.*no override flag/is;
const gate = resolve("scripts/check-release.ts");
const config = await readFile(".changeset/config.json", "utf8");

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
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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

await test("G1 checks nested changesets and quoted bumps", async () => {
  await fixture("0.2.0", undefined, async (root) => {
    await mkdir(join(root, ".changeset/nested"));
    await writeFile(
      join(root, ".changeset/nested/major.md"),
      "---\n'example': 'major' # breaking\n---\nChange.\n",
    );
    check(root, "changesets", true);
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

/** Publication eligibility never grants an exception to the owner's version boundary. */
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
      [
        new URL(import.meta.resolve("@changesets/cli/bin.js")).pathname,
        "version",
      ],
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
