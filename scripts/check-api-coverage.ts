/**
 * Guards API Extractor coverage of workspace packages.
 *
 * The root `check:api-report` runs each package's own `check:api-report` script with
 * `pnpm -r --if-present`, which silently skips a package that never defines one. This
 * check closes that gap: every workspace package must carry the report wiring unless it
 * is explicitly executable-only, so a new package cannot pass CI unmonitored.
 *
 * Exemption is positive, never inferred from absence: a package is exempt only when it
 * declares `bin` (or the plugin-only marker `"commandSteering": { "pluginOnly": true }`)
 * and declares none of main, module, browser, exports, types, typings or typesVersions.
 * A package with no entry fields at all still has Node's implicit `index.js` entry, so it
 * needs wiring too.
 *
 * The check reads manifests and files only. It does not run API Extractor, and it does
 * not decide what a package's API is. It assumes a cooperative author.
 */
import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getPackages } from "@manypkg/get-packages";

/** Manifest fields that declare a programmatic entrypoint, which executable-only packages must not have. */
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

/** Whether the manifest explicitly declares itself executable-only (CLI or plugin). */
function declaresExecutableOnly(manifest: Record<string, unknown>): boolean {
  const marker = manifest.commandSteering;
  return "bin" in manifest || (isRecord(marker) && marker.pluginOnly === true);
}

/**
 * Whether one command segment of the script (split on `&&` and `;`) is
 * `api-extractor run` that validates rather than rewrites the committed report.
 */
function runsValidatingExtractor(script: string): "ok" | "local" | "absent" {
  let result: "ok" | "local" | "absent" = "absent";
  for (const segment of script.split(/&&|;/)) {
    const words = segment.trim().split(/\s+/);
    if (words[0] !== "api-extractor" || words[1] !== "run") {
      continue;
    }
    result = words.some((word) => word === "--local" || word === "-l")
      ? "local"
      : "ok";
    if (result === "ok") {
      return result;
    }
  }
  return result;
}

/**
 * Collect every wiring problem for the workspace packages under `cwd`. An empty result
 * means each package that is not explicitly executable-only is covered by the recursive
 * API report check.
 */
async function findProblems(cwd: string): Promise<string[]> {
  const problems: string[] = [];
  const workspace = await getPackages(cwd);
  const base = resolve(workspace.rootDir, "api-extractor-base.json");
  // The root is tooling infrastructure with no product API; only workspace packages count.
  for (const pkg of workspace.packages) {
    const manifest = await readRecord(join(pkg.dir, "package.json"));
    const declared = surfaceFields.filter((field) => field in manifest);
    if (declared.length === 0 && declaresExecutableOnly(manifest)) {
      continue;
    }
    const name = pkg.packageJson.name;
    const where =
      declared.length > 0
        ? `${name} declares ${declared.join(", ")}`
        : `${name} is not marked executable-only (no bin or plugin-only marker) and so has an implicit entrypoint`;
    const scripts = manifest.scripts;
    const report = isRecord(scripts) ? scripts["check:api-report"] : undefined;
    const run =
      typeof report === "string" ? runsValidatingExtractor(report) : "absent";
    if (run === "absent") {
      problems.push(
        `${where} but has no check:api-report script with an "api-extractor run" command`,
      );
    } else if (run === "local") {
      problems.push(
        `${name}: check:api-report must validate the committed report; --local (-l) would accept drift`,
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
      resolve(pkg.dir, config.extends) !== base
    ) {
      problems.push(
        `${name}: api-extractor.json must extend the root api-extractor-base.json`,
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
