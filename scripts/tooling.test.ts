/** Tooling and shared-guidance contracts are exercised against maintained inputs and invalid fixtures. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Extractor, ExtractorConfig } from "@microsoft/api-extractor";
import { ESLint } from "eslint";
import type { Linter } from "eslint";

/** Tool-owned JSON and ESLint's untyped config result need runtime shape checks. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Assert the semantic policy without trusting ESLint's untyped config return. */
function assertStrictConfig(config: unknown): void {
  assert.ok(isRecord(config) && isRecord(config.rules));
  const explicitAny: unknown =
    config.rules["@typescript-eslint/no-explicit-any"];
  assert.ok(Array.isArray(explicitAny));
  assert.equal(explicitAny[0], 2);
  assert.ok(isRecord(config.languageOptions));
  assert.ok(isRecord(config.languageOptions.parserOptions));
  assert.equal(config.languageOptions.parserOptions.projectService, true);
}

/** Use a configured source path so the real project service supplies type information. */
async function diagnostics(source: string): Promise<Linter.LintMessage[]> {
  const eslint = new ESLint();
  const [result] = await eslint.lintText(source, {
    filePath: "scripts/check-release.ts",
  });
  assert.ok(result, "ESLint must return a result for the supplied source");
  return result.messages;
}

await test("explicit any and unsafe use of untyped JSON fail lint", async () => {
  const messages = await diagnostics(
    'const value: any = JSON.parse("{}");\nconsole.log(value.field);\n',
  );
  for (const rule of [
    "no-explicit-any",
    "no-unsafe-assignment",
    "no-unsafe-member-access",
  ]) {
    assert.ok(
      messages.some(
        (message) => message.ruleId === `@typescript-eslint/${rule}`,
      ),
      rule,
    );
  }
});

await test("unsafe calls, arguments, returns, and narrowing assertions fail lint", async () => {
  const messages = await diagnostics(`
const value: unknown = JSON.parse("{}");
console.log(value as { name: string });
const parsed = JSON.parse("{}");
parsed();
function read() { return JSON.parse("{}"); }
function consume(input: string) { console.log(input); }
consume(parsed);
console.log(read());
`);
  for (const rule of [
    "no-unsafe-call",
    "no-unsafe-argument",
    "no-unsafe-return",
    "no-unsafe-type-assertion",
  ]) {
    assert.ok(
      messages.some(
        (message) => message.ruleId === `@typescript-eslint/${rule}`,
      ),
      rule,
    );
  }
});

await test("future workspace TypeScript extensions receive strict rules", async () => {
  const eslint = new ESLint();
  for (const extension of ["ts", "tsx", "mts", "cts"]) {
    const config: unknown = await eslint.calculateConfigForFile(
      `packages/example/src/index.${extension}`,
    );
    assertStrictConfig(config);
  }
});

await test("disable directives need their own descriptions and must be used", async () => {
  const messages = await diagnostics(
    "// eslint-disable-next-line @typescript-eslint/no-explicit-any\nconst value: any = 1;\nconsole.log(value);\n",
  );
  assert.ok(
    messages.some(
      (message) =>
        message.ruleId ===
        "@eslint-community/eslint-comments/require-description",
    ),
  );
  const unused = await diagnostics(
    "// eslint-disable-next-line @typescript-eslint/no-explicit-any -- A deliberate unused suppression.\nconst value: unknown = 1;\nconsole.log(value);\n",
  );
  assert.ok(
    unused.some(
      (message) =>
        message.severity === 2 &&
        (message.ruleId ===
          "@eslint-community/eslint-comments/no-unused-disable" ||
          message.message.includes("Unused eslint-disable directive")),
    ),
  );
});

await test("unknown narrowed before use passes without suppression", async () => {
  assert.deepEqual(
    await diagnostics(
      'const value: unknown = JSON.parse("1");\nif (typeof value === "number") { console.log(value + 1); }\n',
    ),
    [],
  );
});

/** Temporary workspaces exercise the same compiler and CLIs that CI invokes. */
async function fixture(run: (root: string) => Promise<void>): Promise<void> {
  await mkdir(".tmp", { recursive: true });
  const root = await mkdtemp(resolve(".tmp/tooling-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await test("root tests run tooling in order and propagate tooling and workspace package failures", async () => {
  await fixture(async (root) => {
    const manifest: unknown = JSON.parse(
      await readFile("package.json", "utf8"),
    );
    assert.ok(isRecord(manifest) && isRecord(manifest.scripts));
    const toolingSuites = [
      "test:release-gates",
      "test:release-workflow",
      "test:tooling",
    ];
    // Record which suites actually execute, independently of pnpm's output reporter.
    const suiteLog = join(root, "tooling.log");
    await writeFile(
      join(root, "tooling.cjs"),
      [
        "const suite = process.argv[2];",
        'require("node:fs").appendFileSync("tooling.log", `${suite}\\n`);',
        "if (suite === process.env.FIXTURE_FAILING_SUITE) process.exitCode = 1;",
        "",
      ].join("\n"),
    );
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: manifest.name,
        private: true,
        packageManager: manifest.packageManager,
        scripts: {
          ...manifest.scripts,
          ...Object.fromEntries(
            toolingSuites.map((suite) => [suite, `node tooling.cjs ${suite}`]),
          ),
        },
      }),
    );
    // Use the workspace layout with no install step, even when pnpm includes the root.
    const workspace = await readFile("pnpm-workspace.yaml", "utf8");
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      `${workspace.trimEnd()}\nverifyDepsBeforeRun: false\nincludeWorkspaceRoot: true\n`,
    );

    /** Exercise the same entrypoint as CI and publication. */
    const runTests = async (
      failingSuite = "",
    ): Promise<{ status: number | null; output: string; suites: string[] }> => {
      await writeFile(suiteLog, "");
      // The package test starts its own runner, so it must start outside this runner's context.
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        FIXTURE_FAILING_SUITE: failingSuite,
      };
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync("pnpm", ["test"], {
        cwd: root,
        encoding: "utf8",
        env,
        timeout: 30_000,
      });
      assert.ifError(result.error);
      const log = await readFile(suiteLog, "utf8");
      return {
        status: result.status,
        output: result.stdout + result.stderr,
        suites: log.split("\n").filter(Boolean),
      };
    };

    const empty = await runTests();
    assert.equal(empty.status, 0, empty.output);
    assert.deepEqual(empty.suites, toolingSuites, empty.output);

    const failedTooling = await runTests("test:release-gates");
    assert.ok(failedTooling.status, failedTooling.output);
    assert.deepEqual(
      failedTooling.suites,
      ["test:release-gates"],
      failedTooling.output,
    );

    const pkg = join(root, "packages/example");
    await mkdir(pkg, { recursive: true });
    await writeFile(
      join(pkg, "failure.test.cjs"),
      'require("node:test")("workspace package test", () => { throw new Error("fixture package test failed"); });\n',
    );
    for (const name of ["example", manifest.name]) {
      await writeFile(
        join(pkg, "package.json"),
        JSON.stringify({
          name,
          version: "0.0.0",
          scripts: {
            test: "node --test failure.test.cjs",
            "test:tooling":
              "node -e \"console.log('fixture package tooling ran')\"",
          },
        }),
      );
      const failing = await runTests();
      assert.ok(failing.status, failing.output);
      assert.match(failing.output, /fixture package test failed/);
      assert.doesNotMatch(failing.output, /fixture package tooling ran/);
    }
  });
});

await test("implicit any fails type checking", async () => {
  await fixture(async (root) => {
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        extends: resolve("tsconfig.json"),
        include: ["index.ts"],
      }),
    );
    await writeFile(
      join(root, "index.ts"),
      "export function identity(value) { return value; }\n",
    );
    const result = spawnSync(
      resolve("node_modules/.bin/tsc"),
      ["--project", root, "--noEmit"],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stdout, /implicitly has an 'any' type/);
  });
});

await test("syncpack catches workspace version drift without changing range style", async () => {
  await fixture(async (root) => {
    await mkdir(join(root, "packages/example"), { recursive: true });
    await copyFile(".syncpackrc.json", join(root, ".syncpackrc.json"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        private: true,
        devDependencies: { typescript: "~6.0.3" },
      }),
    );
    const manifest = join(root, "packages/example/package.json");
    const lint = () =>
      spawnSync(resolve("node_modules/.bin/syncpack"), ["lint"], {
        cwd: root,
        encoding: "utf8",
      });
    await writeFile(
      manifest,
      JSON.stringify({ dependencies: { typescript: "~6.0.2" } }),
    );
    assert.equal(lint().status, 1);
    await writeFile(
      manifest,
      JSON.stringify({ dependencies: { typescript: "~6.0.3" } }),
    );
    const result = lint();
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

await test("the extractor base detects API drift and produces documenter input", async () => {
  await fixture(async (root) => {
    await mkdir(join(root, "dist"));
    await mkdir(join(root, "api-report"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "example", version: "0.1.0" }),
    );
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, noImplicitAny: true },
        include: ["dist/*.d.ts"],
      }),
    );
    const configPath = join(root, "api-extractor.json");
    await writeFile(
      configPath,
      JSON.stringify({ extends: resolve("api-extractor-base.json") }),
    );
    const declaration = join(root, "dist/index.d.ts");
    await writeFile(
      declaration,
      "/** The public greeting. @public */\nexport declare function greet(): string;\n",
    );
    const config = ExtractorConfig.loadFileAndPrepare(configPath);
    const invoke = (localBuild: boolean) =>
      Extractor.invoke(config, {
        localBuild,
        messageCallback: (message) => {
          message.handled = true;
        },
      });
    assert.equal(
      invoke(false).succeeded,
      false,
      "a missing committed report must fail",
    );
    assert.equal(invoke(true).succeeded, true);
    assert.equal(invoke(false).succeeded, true);
    const result = spawnSync(
      fileURLToPath(
        new URL(
          "./bin/api-documenter",
          import.meta.resolve("@microsoft/api-documenter/package.json"),
        ),
      ),
      ["markdown", "-i", join(root, "temp"), "-o", join(root, "docs/api")],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(
      await readFile(join(root, "docs/api/example.greet.md"), "utf8"),
      /greet/,
    );
    await writeFile(
      declaration,
      "/** The public greeting. @public */\nexport declare function greet(name: string): string;\n",
    );
    assert.equal(
      invoke(false).succeeded,
      false,
      "a changed signature must fail without updating the report",
    );
  });
});

await test("ESLint loads the strict TypeScript configuration directly", async () => {
  const eslint = new ESLint({
    overrideConfigFile: resolve("eslint.config.ts"),
  });
  const config: unknown = await eslint.calculateConfigForFile(
    "scripts/check-release.ts",
  );
  assertStrictConfig(config);
});

await test("the tooling test entrypoint is TypeScript and runs through the package script", async () => {
  const source = await readFile("scripts/tooling.test.ts", "utf8");
  assert.match(
    source,
    /ESLint loads the strict TypeScript configuration directly/,
  );
  const manifest: unknown = JSON.parse(await readFile("package.json", "utf8"));
  assert.ok(isRecord(manifest) && isRecord(manifest.scripts));
  assert.equal(
    manifest.scripts["test:tooling"],
    "node --test scripts/tooling.test.ts",
  );
  for (const legacy of ["eslint.config.js", "scripts/tooling.test.mjs"]) {
    await assert.rejects(readFile(legacy), { code: "ENOENT" });
  }
});

await test("pnpm check rejects an implicit any in its maintained test helper", async (context) => {
  await fixture(async (root) => {
    const tracked = spawnSync("git", ["ls-files", "-z"], { encoding: "utf8" });
    assert.equal(tracked.status, 0, tracked.stderr);
    // Copy maintained inputs, including pending test edits, without sharing mutable files.
    for (const path of tracked.stdout.split("\0").filter(Boolean)) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(path, target);
    }
    await cp("node_modules", join(root, "node_modules"), { recursive: true });
    // The package API check reads built declarations, which are not tracked.
    await cp(
      "packages/command-steering/dist",
      join(root, "packages/command-steering/dist"),
      { recursive: true },
    );
    await cp(
      "packages/command-steering/node_modules",
      join(root, "packages/command-steering/node_modules"),
      { recursive: true },
    );
    const path = join(root, "scripts/tooling.test.ts");
    const source = await readFile(path, "utf8");
    const typed =
      "async function fixture(run: (root: string) => Promise<void>): Promise<void>";
    assert.ok(source.includes(typed));
    await writeFile(
      path,
      source.replace(typed, "async function fixture(run): Promise<void>"),
    );
    const invoke = () =>
      spawnSync("pnpm", ["check"], { cwd: root, encoding: "utf8" });
    const invalid = invoke();
    assert.ifError(invalid.error);
    assert.notEqual(invalid.status, 0);
    assert.match(
      invalid.stdout + invalid.stderr,
      /scripts\/tooling\.test\.ts\(\d+,\d+\): error TS7006: Parameter 'run' implicitly has an 'any' type/,
    );
    context.diagnostic(
      (invalid.stdout + invalid.stderr)
        .split("\n")
        .filter((line) => line.includes("TS7006"))
        .join("\n"),
    );
    await writeFile(path, source);
    const valid = invoke();
    assert.ifError(valid.error);
    assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  });
});

/** The shared map is ratified shared content; local formatting is not a permitted variant. */
const ecosystemMapHash =
  "b343beb73d6d82beed7147f37c8252f98bc9bcafd7c25ec6305f0f82db7f0ca8";

/**
 * Standalone, unique, ordered fences delimit raw bytes, including the map's final newline.
 * Latin-1 is used only for locating ASCII fences: each character maps to exactly one byte,
 * so Unicode and newline bytes in the returned buffer are never decoded or normalized.
 */
function ecosystemMapBytes(document: Buffer): Buffer {
  const positions = document.toString("latin1");
  const begins = [
    ...positions.matchAll(/(?<=^|\n)<!-- ecosystem-map:begin -->\n/g),
  ];
  const ends = [
    ...positions.matchAll(/(?<=^|\n)<!-- ecosystem-map:end -->(?:\n|$)/g),
  ];
  assert.equal(
    begins.length,
    1,
    "exactly one standalone begin marker is required",
  );
  assert.equal(ends.length, 1, "exactly one standalone end marker is required");
  const begin = begins[0];
  const end = ends[0];
  assert.ok(begin && end);
  const start = begin.index + begin[0].length;
  assert.ok(start <= end.index, "begin marker must precede end marker");
  return document.subarray(start, end.index);
}

/** Hash the extracted bytes directly so even a one-byte local edit fails the contract. */
function assertRatifiedEcosystemMap(document: Buffer): void {
  assert.equal(
    createHash("sha256").update(ecosystemMapBytes(document)).digest("hex"),
    ecosystemMapHash,
  );
}

await test("ecosystem map matches the ratified bytes", async () => {
  assertRatifiedEcosystemMap(await readFile("AGENTS.md"));
});

await test("ecosystem map fences reject missing, duplicate, reordered, and inline markers", () => {
  const begin = "<!-- ecosystem-map:begin -->";
  const end = "<!-- ecosystem-map:end -->";
  for (const invalid of [
    "",
    `${begin}\nmap\n`,
    `map\n${end}\n`,
    `${begin}\n${begin}\nmap\n${end}\n`,
    `${begin}\nmap\n${end}\n${end}\n`,
    `${end}\nmap\n${begin}\n`,
    `prefix ${begin}\nmap\n${end}\n`,
    `${begin}\nmap\n${end} suffix\n`,
    `${begin}\r\nmap\r\n${end}\r\n`,
    `prefix\r${begin}\nmap\n${end}\n`,
  ]) {
    assert.throws(() => ecosystemMapBytes(Buffer.from(invalid)));
  }
});

await test("ecosystem map extraction preserves Unicode and terminal newline bytes", () => {
  const content = Buffer.from("café → syntax\r\nfinal\n");
  const document = Buffer.concat([
    Buffer.from("outside\n<!-- ecosystem-map:begin -->\n"),
    content,
    Buffer.from("<!-- ecosystem-map:end -->\noutside\n"),
  ]);
  assert.deepEqual(ecosystemMapBytes(document), content);
});

await test("ecosystem map rejects isolated one-byte drift and newline changes", async () => {
  const original = await readFile("AGENTS.md");
  assertRatifiedEcosystemMap(original);
  const content = ecosystemMapBytes(original);
  const changed = Buffer.from(content);
  changed[0] = changed[0] === 35 ? 36 : 35;
  for (const mutation of [
    changed,
    content.subarray(0, content.length - 1),
    Buffer.concat([content, Buffer.from("\n")]),
    Buffer.from(content.toString("utf8").replaceAll("\n", "\r\n")),
  ]) {
    const document = Buffer.concat([
      Buffer.from("<!-- ecosystem-map:begin -->\n"),
      mutation,
      Buffer.from("<!-- ecosystem-map:end -->\n"),
    ]);
    assert.throws(() => {
      assertRatifiedEcosystemMap(document);
    });
  }
});

/**
 * Read a top-level section of the root manifest without trusting its shape.
 */
async function rootSection(key: string): Promise<Record<string, unknown>> {
  const manifest: unknown = JSON.parse(await readFile("package.json", "utf8"));
  assert.ok(isRecord(manifest));
  const section = manifest[key];
  assert.ok(isRecord(section), `package.json must define ${key}`);
  return section;
}

await test("engines.node allows Node 24 or later with no upper bound, and .nvmrc meets the floor", async () => {
  assert.equal((await rootSection("engines")).node, ">=24");
  const nvmrc = /^v?(\d+)(\.\d+){0,2}$/.exec(
    (await readFile(".nvmrc", "utf8")).trim(),
  );
  assert.ok(nvmrc?.[1], ".nvmrc must name a Node version");
  assert.ok(Number(nvmrc[1]) >= 24, ".nvmrc must satisfy the engines floor");
});

await test("the root runs API Extractor itself, and CI runs that check", async () => {
  const scripts = await rootSection("scripts");
  assert.equal(
    scripts["check:api-report"],
    "node scripts/check-api-coverage.ts",
  );
  assert.equal(
    scripts["fix:api-report"],
    "node scripts/check-api-coverage.ts --local",
  );
  assert.match(String(scripts["check:workspace"]), /api-report/);
  const workflow = await readFile(".github/workflows/ci.yml", "utf8");
  assert.match(workflow, /run: pnpm check:api-report/);
  assert.match(await readFile("pnpm-workspace.yaml", "utf8"), /packages\/\*/);
});

await test("Knip checks nested scripts and starts from the root check commands and test files", async () => {
  const config: unknown = JSON.parse(await readFile("knip.json", "utf8"));
  assert.ok(isRecord(config) && isRecord(config.workspaces));
  const root = config.workspaces["."];
  assert.ok(isRecord(root));
  assert.deepEqual(root.project, ["scripts/**/*.ts"]);
  assert.ok(Array.isArray(root.entry));
  assert.deepEqual(root.entry.slice().sort(), [
    "scripts/*.test.ts",
    "scripts/check-api-coverage.ts",
    "scripts/check-release.ts",
  ]);
});

/** Where the fixture package lives, so a workspace glob other than packages/* can be covered. */
interface CoverageLayout {
  readonly dir?: string;
  readonly globs?: readonly string[];
}

/** Outcome of one run of the root report check. */
interface CoverageRun {
  readonly status: number | null;
  readonly output: string;
}

/**
 * Build a temporary workspace holding one fixture package and the root Extractor base, then
 * hand the caller a runner for the root report check (optionally in `--local` mode).
 */
async function coverageWorkspace(
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>>,
  use: (
    run: (local?: boolean) => CoverageRun,
    pkg: string,
  ) => Promise<void> | void,
  layout: CoverageLayout = {},
): Promise<void> {
  await fixture(async (root) => {
    const pkg = join(root, layout.dir ?? "packages/example");
    await mkdir(pkg, { recursive: true });
    await copyFile(
      "api-extractor-base.json",
      join(root, "api-extractor-base.json"),
    );
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "fixture-root", version: "0.0.0", private: true }),
    );
    const globs = layout.globs ?? ["packages/*"];
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      `packages:\n${globs.map((glob) => `  - ${glob}`).join("\n")}\n`,
    );
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({ name: "example", version: "0.1.0", ...manifest }),
    );
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(pkg, name)), { recursive: true });
      await writeFile(join(pkg, name), text);
    }
    const run = (local = false): CoverageRun => {
      const result = spawnSync(
        process.execPath,
        [
          resolve("scripts/check-api-coverage.ts"),
          ...(local ? ["--local"] : []),
        ],
        { cwd: root, encoding: "utf8" },
      );
      return { status: result.status, output: result.stdout + result.stderr };
    };
    await use(run, pkg);
  });
}

/** Run the root report check once in a fresh fixture workspace. */
async function coverage(
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>>,
  layout: CoverageLayout = {},
): Promise<CoverageRun> {
  let outcome: CoverageRun = { status: null, output: "" };
  await coverageWorkspace(
    manifest,
    files,
    (run) => {
      outcome = run();
    },
    layout,
  );
  return outcome;
}

const typed = { types: "./dist/index.d.ts" };
const baseConfig = JSON.stringify({
  extends: "../../api-extractor-base.json",
});
const declaration =
  "/** The public greeting. @public */\nexport declare function greet(): string;\n";
const wiredFiles = {
  "api-extractor.json": baseConfig,
  "tsconfig.json": JSON.stringify({ include: ["dist/*.d.ts"] }),
  "dist/index.d.ts": declaration,
};

await test("a package with a programmatic entrypoint but no api-extractor.json fails", async () => {
  const result = await coverage({ main: "./dist/index.js" }, {});
  assert.notEqual(result.status, 0);
  assert.match(
    result.output,
    /example declares main but has no api-extractor\.json/,
  );
});

await test("a package with no entry fields and no bin has an implicit index.js entry and needs a report", async () => {
  const result = await coverage({ files: ["index.js"] }, {});
  assert.notEqual(result.status, 0);
  assert.match(result.output, /not marked executable-only/);
});

await test("a bin-only package is exempt from the report check", async () => {
  const result = await coverage({ bin: { example: "./cli.js" } }, {});
  assert.equal(result.status, 0, result.output);
});

await test("a package marked plugin-only with no entry fields is exempt from the report check", async () => {
  const result = await coverage({ commandSteering: { pluginOnly: true } }, {});
  assert.equal(result.status, 0, result.output);
});

await test("a package with bin and exports still needs a report", async () => {
  const result = await coverage(
    { bin: { example: "./cli.js" }, exports: "./dist/index.js" },
    {},
  );
  assert.notEqual(result.status, 0);
  assert.match(result.output, /example declares exports/);
});

await test("conditional and subpath exports are detected as a programmatic entrypoint", async () => {
  for (const exports of [
    { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    { "./extra": "./dist/extra.js" },
  ]) {
    const result = await coverage({ exports }, {});
    assert.notEqual(result.status, 0, JSON.stringify(exports));
    assert.match(result.output, /declares exports/);
  }
});

await test("an api-extractor.json extending a different base file fails", async () => {
  for (const extendsPath of [
    undefined,
    "../../elsewhere/api-extractor-base.json",
  ]) {
    const result = await coverage(typed, {
      ...wiredFiles,
      "api-extractor.json": JSON.stringify({ extends: extendsPath }),
    });
    assert.notEqual(result.status, 0, String(extendsPath));
    assert.match(result.output, /must extend the root api-extractor-base/);
  }
});

await test("an api-extractor.json that disables API reports fails", async () => {
  const result = await coverage(typed, {
    ...wiredFiles,
    "api-extractor.json": JSON.stringify({
      extends: "../../api-extractor-base.json",
      apiReport: { enabled: false },
    }),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /must keep apiReport enabled/);
});

await test("a missing committed report fails, and --local writes one that then passes", async () => {
  await coverageWorkspace(typed, wiredFiles, async (run, pkg) => {
    const missing = run();
    assert.notEqual(missing.status, 0, missing.output);
    assert.match(missing.output, /example: API report is out of date/);
    const fixed = run(true);
    assert.equal(fixed.status, 0, fixed.output);
    assert.match(
      await readFile(join(pkg, "api-report/example.api.md"), "utf8"),
      /greet\(\): string/,
    );
    const clean = run();
    assert.equal(clean.status, 0, clean.output);
  });
});

await test("a changed declaration fails until the report is accepted", async () => {
  await coverageWorkspace(typed, wiredFiles, async (run, pkg) => {
    assert.equal(run(true).status, 0);
    await writeFile(
      join(pkg, "dist/index.d.ts"),
      "/** The public greeting. @public */\nexport declare function greet(name: string): string;\n",
    );
    const drift = run();
    assert.notEqual(drift.status, 0, drift.output);
    assert.match(drift.output, /pnpm fix:api-report/);
  });
});

await test("an analysis warning fails in both modes instead of pointing at fix:api-report", async () => {
  await coverageWorkspace(
    typed,
    {
      ...wiredFiles,
      "dist/index.d.ts":
        "/** The public greeting. @public @notATsdocTag */\nexport declare function greet(): string;\n",
    },
    (run) => {
      for (const local of [true, false]) {
        const result = run(local);
        assert.notEqual(result.status, 0, result.output);
        assert.match(result.output, /0 error\(s\) and 1 analysis warning/);
        assert.doesNotMatch(result.output, /fix:api-report/);
      }
    },
  );
});

await test("an export without a release tag is an error in both modes", async () => {
  await coverageWorkspace(
    typed,
    {
      ...wiredFiles,
      "dist/index.d.ts": "export declare function greet(): string;\n",
    },
    (run) => {
      for (const local of [true, false]) {
        const result = run(local);
        assert.notEqual(result.status, 0, result.output);
        assert.match(result.output, /ae-missing-release-tag/);
        assert.match(result.output, /1 error\(s\)/);
        assert.doesNotMatch(result.output, /fix:api-report/);
      }
    },
  );
});

await test("an @internal export without a leading underscore is an error, not a report comment", async () => {
  await coverageWorkspace(
    typed,
    {
      ...wiredFiles,
      "dist/index.d.ts":
        "/** The internal greeting. @internal */\nexport declare function greet(): string;\n",
    },
    (run) => {
      for (const local of [true, false]) {
        const result = run(local);
        assert.notEqual(result.status, 0, result.output);
        assert.match(result.output, /ae-internal-missing-underscore/);
        assert.match(result.output, /1 error\(s\)/);
        assert.doesNotMatch(result.output, /fix:api-report/);
      }
    },
  );
  await coverageWorkspace(
    typed,
    {
      ...wiredFiles,
      "dist/index.d.ts":
        "/** The internal greeting. @internal */\nexport declare function _greet(): string;\n",
    },
    (run) => {
      const result = run(true);
      assert.equal(result.status, 0, result.output);
    },
  );
});

await test("a package without its own tsconfig.json fails with a clear message", async () => {
  const { "tsconfig.json": _omitted, ...files } = wiredFiles;
  const result = await coverage(typed, files);
  assert.notEqual(result.status, 0);
  assert.match(
    result.output,
    /keep a tsconfig\.json next to api-extractor\.json/,
  );
});

await test("missing declarations are reported per package with a build hint", async () => {
  await coverageWorkspace(
    typed,
    { ...wiredFiles, "dist/index.d.ts": "" },
    async (run, pkg) => {
      await rm(join(pkg, "dist"), { recursive: true });
      const result = run();
      assert.notEqual(result.status, 0);
      assert.match(
        result.output,
        /example: API Extractor could not run \(did `pnpm build` run first\?\)/,
      );
    },
  );
});

await test("a commented api-extractor.json is read like API Extractor reads it", async () => {
  await coverageWorkspace(
    typed,
    {
      ...wiredFiles,
      "api-extractor.json": `// Generated by api-extractor init, then trimmed.\n{\n  /* The shared base. */\n  "extends": "../../api-extractor-base.json"\n}\n`,
    },
    (run) => {
      const result = run(true);
      assert.equal(result.status, 0, result.output);
    },
  );
});

await test("package scripts play no part: a package report script cannot mask drift", async () => {
  await coverageWorkspace(
    { ...typed, scripts: { "check:api-report": "true", check: "true" } },
    wiredFiles,
    (run) => {
      const result = run();
      assert.notEqual(result.status, 0, result.output);
      assert.match(result.output, /example: API report is out of date/);
    },
  );
});

await test("a package under a workspace glob other than packages/* is covered", async () => {
  const layout = { dir: "tools/example", globs: ["packages/*", "tools/*"] };
  const missing = await coverage({ main: "./dist/index.js" }, {}, layout);
  assert.notEqual(missing.status, 0);
  assert.match(missing.output, /example declares main/);
  await coverageWorkspace(
    typed,
    wiredFiles,
    (run) => {
      assert.notEqual(run().status, 0);
      assert.equal(run(true).status, 0);
      const clean = run();
      assert.equal(clean.status, 0, clean.output);
    },
    layout,
  );
});

await test("the check rejects unknown arguments", async () => {
  await coverageWorkspace({ bin: { example: "./cli.js" } }, {}, () => {
    const result = spawnSync(
      process.execPath,
      [resolve("scripts/check-api-coverage.ts"), "--force"],
      { encoding: "utf8" },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Usage/);
  });
});
