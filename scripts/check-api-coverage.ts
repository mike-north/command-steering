/**
 * Runs API Extractor for every workspace package that has a programmatic API.
 *
 * The root owns API report validation. It does not delegate to package scripts and does not
 * read shell text: for each workspace package that is not explicitly executable-only, it loads
 * the package's `api-extractor.json`, checks that it extends the root base and keeps API
 * reports enabled, and invokes Extractor itself. A package with drift, a missing committed
 * report, or no configuration fails. Pass `--local` to accept the current surface and rewrite
 * the committed reports instead.
 *
 * Exemption is positive, never inferred from absence: a package is exempt only when it
 * declares `bin` (or the plugin-only marker `"commandSteering": { "pluginOnly": true }`)
 * and declares none of main, module, browser, exports, types, typings or typesVersions.
 * A package with no entry fields at all still has Node's implicit `index.js` entry, so it
 * needs a report too.
 *
 * It assumes a cooperative author and that declarations were built first (`pnpm build`).
 */
import { access, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  Extractor,
  ExtractorConfig,
  ExtractorLogLevel,
  type ExtractorResult,
} from "@microsoft/api-extractor";
import { getPackages } from "@manypkg/get-packages";
import ts from "typescript";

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

/** Manifests and configs are untrusted JSON until their shape is known. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a package manifest as strict JSON, or fail with the path in the message. */
async function readManifest(path: string): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return parsed;
}

/** Read an Extractor config, which, like the configs `api-extractor init` writes, may have comments. */
async function readConfig(path: string): Promise<Record<string, unknown>> {
  const parsed: { config?: unknown; error?: ts.Diagnostic } =
    ts.parseConfigFileTextToJson(path, await readFile(path, "utf8"));
  const { config, error } = parsed;
  if (error !== undefined || !isRecord(config)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return config;
}

/** Whether the manifest explicitly declares itself executable-only (CLI or plugin). */
function declaresExecutableOnly(manifest: Record<string, unknown>): boolean {
  const marker = manifest.commandSteering;
  return "bin" in manifest || (isRecord(marker) && marker.pluginOnly === true);
}

/** Check and run Extractor for every covered package under `cwd`, returning the failures. */
async function checkReports(cwd: string, local: boolean): Promise<string[]> {
  const problems: string[] = [];
  const workspace = await getPackages(cwd);
  const base = resolve(workspace.rootDir, "api-extractor-base.json");
  // The root is tooling infrastructure with no product API; only workspace packages count.
  for (const pkg of workspace.packages) {
    const manifest = await readManifest(join(pkg.dir, "package.json"));
    const declared = surfaceFields.filter((field) => field in manifest);
    if (declared.length === 0 && declaresExecutableOnly(manifest)) {
      continue;
    }
    const name = pkg.packageJson.name;
    const where =
      declared.length > 0
        ? `${name} declares ${declared.join(", ")}`
        : `${name} is not marked executable-only (no bin or plugin-only marker) and so has an implicit entrypoint`;
    const configPath = join(pkg.dir, "api-extractor.json");
    try {
      await access(configPath);
    } catch {
      problems.push(`${where} but has no api-extractor.json`);
      continue;
    }
    const raw = await readConfig(configPath);
    if (
      typeof raw.extends !== "string" ||
      resolve(pkg.dir, raw.extends) !== base
    ) {
      problems.push(
        `${name}: api-extractor.json must extend the root api-extractor-base.json`,
      );
      continue;
    }
    try {
      // Extractor's <lookup> would otherwise climb to the root tsconfig and resolve from there.
      await access(join(pkg.dir, "tsconfig.json"));
    } catch {
      problems.push(
        `${name}: keep a tsconfig.json next to api-extractor.json so Extractor analyzes this package`,
      );
      continue;
    }
    let config: ExtractorConfig;
    let result: ExtractorResult;
    // Report-state messages are warnings too; count only the ones accepting a report cannot clear.
    let analysisWarnings = 0;
    try {
      config = ExtractorConfig.loadFileAndPrepare(configPath);
      if (!config.apiReportEnabled) {
        problems.push(
          `${name}: api-extractor.json must keep apiReport enabled so drift fails`,
        );
        continue;
      }
      if (local) {
        // Accepting a first report needs its folder; validation never creates it.
        await mkdir(config.reportFolder, { recursive: true });
      }
      result = Extractor.invoke(config, {
        localBuild: local,
        messageCallback: (message) => {
          if (
            message.logLevel === ExtractorLogLevel.Warning &&
            !message.messageId.startsWith("console-api-report-")
          ) {
            analysisWarnings += 1;
          }
        },
      });
    } catch (error) {
      // Keep checking later packages; a missing declaration usually means no build ran.
      problems.push(
        `${name}: API Extractor could not run (did \`pnpm build\` run first?): ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (result.errorCount > 0 || analysisWarnings > 0) {
      problems.push(
        `${name}: API Extractor reported ${String(result.errorCount)} error(s) and ${String(analysisWarnings)} analysis warning(s); fix them in the source, since accepting the report does not clear them`,
      );
    } else if (!result.succeeded) {
      problems.push(
        `${name}: API report is out of date; if the change is intended, run \`pnpm fix:api-report\` and commit the report`,
      );
    }
  }
  return problems;
}

try {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--local")) {
    throw new Error("Usage: check-api-coverage.ts [--local]");
  }
  const problems = await checkReports(process.cwd(), args[0] === "--local");
  if (problems.length > 0) {
    throw new Error(
      `API report problems:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
