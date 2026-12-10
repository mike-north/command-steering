/**
 * Package contracts stay in the 0.x series until they are declared stable. These fail-closed
 * checks reserve the 1.x boundary and deliberately expose no bypass mechanism.
 * They do not publish, tag, or change tracked release metadata.
 */
import type { Dirent } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import nodePath, { join, relative, sep } from "node:path";

import { assembleReleasePlan } from "@changesets/assemble-release-plan";
import { readConfig } from "@changesets/config";
import { parseChangesetFile } from "@changesets/parse";
import { readPreState } from "@changesets/pre";
import { readChangesets } from "@changesets/read";
import { getPackages } from "@manypkg/get-packages";
import { parse as parseYaml, parseDocument } from "yaml";

/** A shared diagnostic makes policy failures actionable in CI and local runs. */
const policy =
  "This project stays in the 0.x series until the package contracts are declared stable. There is no override flag.";

/** The Changesets reader skips these exact basenames when building the release plan. */
const reservedChangesetNames: ReadonlySet<string> = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
]);

/** Generated dependencies, caches, and isolated fixtures are outside the source scan. */
const sourceScanExclusions: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".pnpm-store",
  ".cache",
  ".tmp",
]);

/** Enumerate files and links without following links or consulting workspace globs. */
async function* files(
  directory: string,
  excludedNames?: ReadonlySet<string>,
): AsyncGenerator<Dirent> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (excludedNames?.has(entry.name)) {
      continue;
    }
    if (entry.isDirectory()) {
      yield* files(join(directory, entry.name), excludedNames);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      yield entry;
    }
  }
}

/** Whether a file opens with changeset frontmatter, which marks it as intended release input. */
async function looksLikeChangeset(path: string): Promise<boolean> {
  // Match the Changesets parser, which allows leading whitespace (including a BOM) before the fence.
  return /^\s*---/.test(await readFile(path, "utf8"));
}

/**
 * G1 requires every changeset to sit where the release planner reads it: directly in
 * `.changeset/`, or in `.changeset/pre/`, where `changeset version` moves consumed changesets
 * in prerelease mode. Documentation the planner skips may sit anywhere, but a file that opens
 * with changeset frontmatter in a place or under a name the planner skips fails, so it cannot
 * be dropped silently. Every changeset the planner reads must be valid and avoid major bumps.
 */
async function checkChangesets(root: string): Promise<void> {
  const directory = join(root, ".changeset");
  const pre = join(directory, "pre");
  // Changeset placement applies even in directories excluded from the source scan.
  for await (const entry of files(directory)) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) {
      // Ignore links outside the source scan without inspecting their targets.
      const excluded = relative(directory, path)
        .split(sep)
        .some((name) => sourceScanExclusions.has(name));
      if (!excluded) {
        throw new Error(`Cannot validate symbolic link: ${path}`);
      }
      continue;
    }
    if (!entry.name.toLowerCase().endsWith(".md")) {
      continue;
    }
    const read = entry.parentPath === directory || entry.parentPath === pre;
    // The reader keeps only the exact lowercase suffix and skips dotfiles and reserved names.
    const skipped =
      !entry.name.endsWith(".md") ||
      entry.name.startsWith(".") ||
      /^README\.md$/i.test(entry.name) ||
      reservedChangesetNames.has(entry.name);
    if (read && !skipped) {
      await checkChangeset(path);
      continue;
    }
    if (!(await looksLikeChangeset(path))) {
      // Documentation that the planner skips is allowed.
      continue;
    }
    if (!read) {
      throw new Error(
        `Nested changeset at ${path} is never read by Changesets. Move it directly into .changeset/.`,
      );
    }
    if (!entry.name.endsWith(".md")) {
      throw new Error(
        `Changesets ignores the Markdown extension at ${path}. Rename it to a changeset filename with a lowercase .md extension, such as describe-the-fix.md.`,
      );
    }
    if (entry.name.startsWith(".")) {
      throw new Error(
        `Changesets ignores dot-prefixed Markdown at ${path}. Rename it without a leading dot.`,
      );
    }
    throw new Error(
      `Changesets ignores the reserved Markdown filename at ${path}. Rename it to a different .md filename.`,
    );
  }
}

/** Apply the 0.x policy to the same parsed releases that the planner reads. */
async function checkChangeset(path: string): Promise<void> {
  const text = await readFile(path, "utf8");
  let parsed: ReturnType<typeof parseChangesetFile>;
  try {
    parsed = parseChangesetFile(text);
  } catch (error) {
    throw new Error(`Invalid changeset at ${path}: ${String(error)}`, {
      cause: error,
    });
  }
  // Mirror the parser's fence boundaries, but require its opening fence at the start.
  const frontmatter = /^\s*---([^]*?)\r?\n\s*---(\s*(?:\n|$)[^]*)/.exec(text);
  if (frontmatter?.[1] === undefined) {
    throw new Error(`Changeset must open with frontmatter: ${path}`);
  }
  // Changesets treats falsy YAML scalars as no releases; only empty YAML is safe.
  if (parsed.releases.length === 0) {
    const value: unknown = parseYaml(frontmatter[1]);
    // The loader returns null for both an absent document and an explicit null scalar.
    const emptyDocument =
      value === undefined ||
      (value === null && parseDocument(frontmatter[1]).contents === null);
    if (
      !emptyDocument &&
      !(
        isRecord(value) &&
        Object.getPrototypeOf(value) === Object.prototype &&
        Object.keys(value).length === 0
      )
    ) {
      throw new Error(`Empty changeset has nonempty frontmatter: ${path}`);
    }
  }
  for (const release of parsed.releases) {
    if (release.type === "major") {
      throw new Error(`Major changeset is forbidden: ${path}: ${release.name}`);
    }
  }
}

/** JSON release metadata is validated at runtime rather than trusted via a cast. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep manifest and projected versions in the 0.x series with a stable publication identity. */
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
  // pnpm drops build metadata on pack, but Changesets uses the literal version for lookup and tagging.
  if (version.includes("+")) {
    throw new Error(
      `Build metadata is forbidden in ${source} version ${version}. Remove the + suffix.`,
    );
  }
}

/**
 * Match the exact manifest filename using the path conventions of the source filesystem.
 * @internal
 */
export function isPackageManifest(
  path: string,
  pathFlavor: Pick<typeof nodePath, "basename"> = nodePath,
): boolean {
  return pathFlavor.basename(path) === "package.json";
}

/**
 * G2 reserves the version boundary for every package, including the private root.
 * Privacy controls publication eligibility; it never exempts a package from the
 * project's stability policy. The Changesets plan independently guards next versions.
 */
async function checkVersions(root: string): Promise<void> {
  for await (const entry of files(root, sourceScanExclusions)) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) {
      // Release inputs must be inspectable without following links out of the source tree.
      throw new Error(`Cannot validate symbolic link: ${path}`);
    }
    if (!isPackageManifest(path)) {
      continue;
    }
    const manifest: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isRecord(manifest)) {
      throw new Error(`Invalid package manifest: ${path}`);
    }
    assertZeroVersion(manifest.version, path);
  }

  // Workspace discovery can include packages outside the source scan, even with an empty plan.
  const packages = await getPackages(root);
  if (packages.rootPackage !== undefined) {
    assertZeroVersion(
      packages.rootPackage.packageJson.version,
      join(packages.rootPackage.dir, "package.json"),
    );
  }
  for (const { dir, packageJson } of packages.packages) {
    assertZeroVersion(packageJson.version, join(dir, "package.json"));
  }

  // Use the same supported planner and inputs as Changesets version/status.
  // Status also enforces changed-package eligibility against Git history, which
  // is unrelated to the version boundary and rejects consumed-changeset states.
  // An empty next plan is valid; config, dependency, and prerelease errors are not.
  const result = await readConfig(packages.rootDir, packages);
  if (result.errors !== undefined) {
    throw new Error(`Invalid Changesets config: ${result.errors.join("; ")}`);
  }
  for (const warning of result.warnings) {
    console.warn(warning);
  }
  const [changesets, preState] = await Promise.all([
    readChangesets(packages.rootDir),
    readPreState(packages.rootDir),
  ]);
  const plan = assembleReleasePlan(
    changesets,
    packages,
    result.config,
    preState,
  );
  for (const release of plan.releases) {
    assertZeroVersion(
      release.newVersion,
      `Projected version for ${release.name}`,
    );
  }
}

/** Report the selected gate's result through the release check's CLI contract. */
async function main(): Promise<void> {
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
}

if (import.meta.main || process.argv[1] === import.meta.filename) {
  await main();
}
