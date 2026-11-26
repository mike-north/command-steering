/**
 * Enforces API report wiring and validates reports for the workspace.
 *
 * The workspace `check:api-report` owns validation during aggregate `pnpm check`.
 * It verifies the manifest and config contract before running the pinned Extractor
 * directly for each eligible package. Package `check:api-report` scripts provide a
 * consistent entry point for checking a single package.
 *
 * Exemption is positive, never inferred from absence: a package is exempt only when it
 * declares `bin` (or the plugin-only marker `"commandSteering": { "pluginOnly": true }`)
 * and declares none of main, module, browser, exports, types, typings or typesVersions.
 * A package with no entry fields at all still has Node's implicit `index.js` entry, so it
 * needs wiring too.
 */
import { spawnSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getPackages } from "@manypkg/get-packages";
import { enumerateCommands, resolveArgv0 } from "sh-analysis";
import type { WordResolution } from "sh-analysis";
import { ParseError, parseSync } from "sh-ast";

/** The canonical package script keeps single-package validation in Extractor's default mode. */
const reportScript = "api-extractor run";

/** Package entry point reserved for API report validation outside the aggregate package check. */
const reportScriptName = "check:api-report";

/** The documented API documentation script runs Extractor before rendering Markdown. */
const docsScriptName = "build:docs";

/** pnpm runs these lifecycle scripts as part of a package's defined `check`. */
const packageCheckScripts = ["precheck", "check", "postcheck"] as const;

/** Local pnpm run flags that take no value and leave script selection unchanged. */
const pnpmRunFlags = new Set([
  "-s",
  "--aggregate-output",
  "--if-present",
  "--no-bail",
  "--parallel",
  "--report-summary",
  "--sequential",
  "--silent",
  "--stream",
]);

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

/** Resolve pnpm's slash-delimited selector against a named script in the manifest. */
function matchesPnpmSelector(
  selector: string,
  target: string,
  scripts: Readonly<Record<string, unknown>>,
): boolean {
  // An exact script name takes precedence over pnpm's regular expression selection.
  if (
    !selector.startsWith("/") ||
    !selector.endsWith("/") ||
    Object.hasOwn(scripts, selector) ||
    typeof scripts[target] !== "string"
  ) {
    return false;
  }
  try {
    return new RegExp(selector.slice(1, -1)).test(target);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return false;
    }
    throw error;
  }
}

/** Inspect static command names and resolved arguments using the shell analysis libraries. */
function scriptHasCommand(
  script: unknown,
  matches: (command: string, args: readonly WordResolution[]) => boolean,
): boolean {
  if (typeof script !== "string") {
    return false;
  }
  try {
    return enumerateCommands(parseSync(script)).commands.some((site) => {
      const { effective, chainIndices } = resolveArgv0(site);
      const commandIndex = chainIndices.at(-1);
      if (!effective.static || commandIndex === undefined) {
        return false;
      }
      return matches(effective.text, site.argv.slice(commandIndex + 1));
    });
  } catch (error) {
    // The package check itself reports invalid shell syntax when it runs.
    if (error instanceof ParseError) {
      return false;
    }
    throw error;
  }
}

/** Read pnpm's script operand after supported options and an optional explicit run command. */
function pnpmScriptOperand(
  args: readonly WordResolution[],
): { text: string; explicitRun: boolean } | undefined {
  let explicitRun = false;
  const remaining = args.values();
  for (const arg of remaining) {
    if (!arg.static) {
      return;
    }
    // Directory options consume one argument without changing the script name.
    if (arg.text === "-C" || arg.text === "--dir") {
      remaining.next();
      continue;
    }
    if (pnpmRunFlags.has(arg.text) || arg.text.startsWith("--dir=")) {
      continue;
    }
    if (!explicitRun && (arg.text === "run" || arg.text === "run-script")) {
      explicitRun = true;
      continue;
    }
    return { text: arg.text, explicitRun };
  }
}

/** Identify a literal script call or pnpm selector for a report-writing target. */
function callsReportScript(
  script: unknown,
  target: string,
  scripts: Readonly<Record<string, unknown>>,
): boolean {
  return scriptHasCommand(script, (command, args) => {
    if (command === "pnpm") {
      const operand = pnpmScriptOperand(args);
      return (
        operand !== undefined &&
        (operand.text === target ||
          (operand.explicitRun &&
            matchesPnpmSelector(operand.text, target, scripts)))
      );
    }
    const [action, operand] = args;
    return (
      command === "npm" &&
      action?.static === true &&
      (action.text === "run" || action.text === "run-script") &&
      operand?.static === true &&
      operand.text === target
    );
  });
}

/** Find report-writing script calls in the lifecycle entered by aggregate package checks. */
function packageCheckReportCalls(
  name: string,
  scripts: Readonly<Record<string, unknown>>,
): string[] {
  if (typeof scripts.check !== "string") {
    return [];
  }
  const targets = [reportScriptName];
  if (
    scriptHasCommand(
      scripts[docsScriptName],
      (command, [action]) =>
        command === "api-extractor" &&
        action?.static === true &&
        action.text === "run",
    )
  ) {
    targets.push(docsScriptName);
  }
  const problems: string[] = [];
  for (const checkScript of packageCheckScripts) {
    for (const target of targets) {
      if (callsReportScript(scripts[checkScript], target, scripts)) {
        problems.push(
          `${name}: remove ${target} from the package ${checkScript} script. The workspace check:api-report validates reports during pnpm check.`,
        );
      }
    }
  }
  return problems;
}

/** Identifies an eligible package and the config selected for its validation. */
interface ReportTarget {
  readonly name: string;
  readonly configPath: string;
}

/**
 * Collect workspace wiring problems before running Extractor, so incomplete wiring fails
 * with package-specific instructions before validation writes any report artifacts.
 */
async function inspectWorkspace(
  cwd: string,
): Promise<{ problems: string[]; reports: ReportTarget[] }> {
  const problems: string[] = [];
  const reports: ReportTarget[] = [];
  const workspace = await getPackages(cwd);
  const base = resolve(workspace.rootDir, "api-extractor-base.json");
  // The root is tooling infrastructure with no product API; only workspace packages count.
  for (const pkg of workspace.packages) {
    const manifest = await readRecord(join(pkg.dir, "package.json"));
    const name = pkg.packageJson.name;
    const scripts = isRecord(manifest.scripts) ? manifest.scripts : {};
    problems.push(...packageCheckReportCalls(name, scripts));
    const declared = surfaceFields.filter((field) => field in manifest);
    if (declared.length === 0 && declaresExecutableOnly(manifest)) {
      continue;
    }
    const where =
      declared.length > 0
        ? `${name} declares ${declared.join(", ")}`
        : `${name} is not marked executable-only (no bin or plugin-only marker) and so has an implicit entrypoint`;
    if (scripts[reportScriptName] !== reportScript) {
      problems.push(
        `${where}. Its check:api-report must be exactly "${reportScript}" to validate the committed report.`,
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
      continue;
    }
    reports.push({ name, configPath });
  }
  return { problems, reports };
}

/** Run the workspace's pinned CLI once per package and preserve its first failing exit status. */
function validateReports(reports: readonly ReportTarget[]): number {
  const executable = fileURLToPath(
    new URL(
      "./bin/api-extractor",
      import.meta.resolve("@microsoft/api-extractor/package.json"),
    ),
  );
  let exitCode = 0;
  for (const { name, configPath } of reports) {
    console.log(`Checking API report for ${name}`);
    const result = spawnSync(
      process.execPath,
      [executable, "run", "--config", configPath],
      {
        cwd: dirname(configPath),
        stdio: "inherit",
      },
    );
    if (result.error) {
      throw new Error(
        `Unable to run API Extractor for ${name}: ${result.error.message}`,
      );
    }
    if (result.signal) {
      throw new Error(
        `API Extractor for ${name} was terminated by ${result.signal}`,
      );
    }
    exitCode ||= result.status ?? 1;
  }
  return exitCode;
}

try {
  const { problems, reports } = await inspectWorkspace(process.cwd());
  if (problems.length > 0) {
    throw new Error(
      `API report coverage gaps:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
  process.exitCode = validateReports(reports);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
