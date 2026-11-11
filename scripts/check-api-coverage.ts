/**
 * Guards API Extractor coverage of workspace packages.
 *
 * The root `check:api-report` runs each package's own `check:api-report` script with
 * `pnpm -r --if-present`, which silently skips a package that never defines one. This
 * check closes that gap: a workspace package that declares a programmatic entrypoint
 * must carry the report wiring, so a new package cannot pass CI unmonitored.
 *
 * A package is a programmatic surface when its manifest declares a runtime or
 * declaration route (main, module, browser, exports, types, typings, typesVersions).
 * A package that exposes only executables (`bin`) or a plugin manifest declares none of
 * these and is exempt; it states that exemption in its own README.
 *
 * The check reads manifests and files only. It does not run API Extractor, and it does
 * not decide what a package's API is.
 */
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getPackages } from "@manypkg/get-packages";

/** Manifest fields that make a package a programmatic surface rather than CLI/plugin-only. */
const surfaceFields = [
  "main",
  "module",
  "browser",
  "exports",
  "types",
  "typings",
  "typesVersions",
];

/** Manifests are untrusted JSON until their shape is known. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a JSON file as an untyped record, or fail with the path in the message. */
async function readRecord(path: string): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return parsed;
}

/**
 * Collect every wiring problem for the workspace packages under `cwd`. An empty result
 * means each programmatic package is covered by the recursive API report check.
 */
async function findProblems(cwd: string): Promise<string[]> {
  const problems: string[] = [];
  const workspace = await getPackages(cwd);
  // The root is tooling infrastructure with no product API; only workspace packages count.
  for (const pkg of workspace.packages) {
    const manifest = await readRecord(join(pkg.dir, "package.json"));
    const declared = surfaceFields.filter((field) => field in manifest);
    if (declared.length === 0) {
      continue;
    }
    const name = pkg.packageJson.name;
    const where = `${name} declares ${declared.join(", ")}`;
    const scripts = manifest.scripts;
    const report = isRecord(scripts) ? scripts["check:api-report"] : undefined;
    if (typeof report !== "string" || !/\bapi-extractor run\b/.test(report)) {
      problems.push(
        `${where} but has no check:api-report script running "api-extractor run"; CLI- or plugin-only packages declare none of these fields`,
      );
    } else if (/--local\b/.test(report)) {
      problems.push(
        `${name}: check:api-report must validate the committed report; --local would accept drift`,
      );
    }
    const configPath = join(pkg.dir, "api-extractor.json");
    try {
      await access(configPath);
    } catch {
      problems.push(`${where} but has no api-extractor.json`);
      continue;
    }
    const config = await readRecord(configPath);
    if (
      typeof config.extends !== "string" ||
      !config.extends.endsWith("api-extractor-base.json")
    ) {
      problems.push(
        `${name}: api-extractor.json must extend the shared api-extractor-base.json`,
      );
    }
  }
  return problems;
}

try {
  const problems = await findProblems(process.cwd());
  if (problems.length > 0) {
    throw new Error(
      `API report coverage gaps:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
