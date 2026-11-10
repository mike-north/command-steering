/**
 * The owner alone decides when package contracts are stable. These fail-closed
 * checks reserve the 1.x boundary and deliberately expose no bypass mechanism.
 * They do not publish, tag, or change tracked release metadata.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** A shared diagnostic makes policy failures actionable in CI and local runs. */
const policy =
  "This project stays in the 0.x series until the owner declares the shape stable. There is no override flag.";

/** Generated dependencies, caches, and isolated test fixtures are not sources. */
const excluded = new Set([
  ".git",
  "node_modules",
  ".pnpm-store",
  ".cache",
  ".tmp",
]);

/** Enumerate repository source files independently of package workspace globs. */
async function* files(directory: string): AsyncGenerator<string> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (excluded.has(entry.name)) {
      continue;
    }
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      yield* files(path);
    } else if (entry.isFile()) {
      yield path;
    } else if (entry.isSymbolicLink()) {
      // Release inputs must be inspectable here rather than resolve outside the tree.
      throw new Error(`Cannot validate symbolic link: ${path}`);
    }
  }
}

/** G1 accepts ordinary Changesets mapping frontmatter; ambiguous YAML fails closed. */
async function checkChangesets(root: string): Promise<void> {
  const directory = join(root, ".changeset");
  for await (const path of files(directory)) {
    if (!path.endsWith(".md") || relative(directory, path) === "README.md") {
      continue;
    }
    const text = (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
    const frontmatter = /^---\n([\s\S]*?)^---\s*$/m.exec(text);
    if (frontmatter?.index !== 0 || frontmatter[1] === undefined) {
      throw new Error(`Invalid changeset frontmatter: ${path}`);
    }
    for (const line of frontmatter[1].split("\n")) {
      if (/^\s*(?:#.*)?$/.test(line)) {
        continue;
      }
      const declaration =
        /^\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s:'"#][^:\n]*):\s*(?:"(major|minor|patch)"|'(major|minor|patch)'|(major|minor|patch))\s*(?:#.*)?$/.exec(
          line,
        );
      if (!declaration) {
        throw new Error(
          `Unrecognized changeset declaration in ${path}: ${line}`,
        );
      }
      if (declaration.slice(1).includes("major")) {
        throw new Error(`Major changeset is forbidden: ${path}: ${line}`);
      }
    }
  }
}

/** JSON release metadata is validated at runtime rather than trusted via a cast. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reserve all nonzero major versions, including prereleases targeting 1.x. */
function assertZeroVersion(version: unknown, source: string): void {
  if (
    typeof version !== "string" ||
    !/^0\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*))*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(
      version,
    )
  ) {
    throw new Error(
      `${source} must have a valid 0.x version; found ${String(version)}`,
    );
  }
}

/**
 * G2 reserves the version boundary for every package, including the private root.
 * Privacy controls publication eligibility; it never exempts a package from the
 * owner's stability policy. The Changesets plan independently guards next versions.
 */
async function checkVersions(root: string): Promise<void> {
  for await (const path of files(root)) {
    if (!path.endsWith("/package.json")) {
      continue;
    }
    const manifest: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isRecord(manifest)) {
      throw new Error(`Invalid package manifest: ${path}`);
    }
    assertZeroVersion(manifest.version, path);
  }

  // Use the installed CLI so dependency propagation, fixed groups, and prerelease
  // semantics stay identical to the command that will apply package versions.
  const temporary = await mkdtemp(join(root, ".release-plan-"));
  try {
    const output = join(temporary, "plan.json");
    execFileSync(
      process.execPath,
      [
        fileURLToPath(import.meta.resolve("@changesets/cli/bin.js")),
        "status",
        `--output=${output}`,
      ],
      { cwd: root, stdio: "pipe" },
    );
    const plan: unknown = JSON.parse(await readFile(output, "utf8"));
    if (!isRecord(plan) || !Array.isArray(plan.releases)) {
      throw new Error("Invalid Changesets release plan");
    }
    for (const release of plan.releases) {
      if (!isRecord(release)) {
        throw new Error("Invalid Changesets release entry");
      }
      assertZeroVersion(
        release.newVersion,
        `Projected version for ${String(release.name)}`,
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

try {
  const mode = process.argv[2];
  if (process.argv.length !== 3) {
    throw new Error("Expected exactly one gate name: changesets or versions");
  }
  if (mode === "changesets") {
    await checkChangesets(process.cwd());
  } else if (mode === "versions") {
    await checkVersions(process.cwd());
  } else {
    throw new Error("Unknown gate; expected changesets or versions");
  }
  console.log(`Release gate passed: ${mode}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(policy);
  process.exitCode = 1;
}
