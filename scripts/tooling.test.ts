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

await test("pnpm check validates a package API report once, fails on drift, and produces documenter input", async () => {
  await fixture(async (workspace) => {
    // Use the workspace's actual check routing and isolate it from unrelated tooling checks.
    const scripts = await rootSection("scripts");
    await writeFile(
      join(workspace, "package.json"),
      JSON.stringify({
        name: "command-steering",
        version: "0.0.0",
        private: true,
        type: "module",
        scripts: {
          check: scripts.check,
          "check:packages": scripts["check:packages"],
          "check:workspace": scripts["check:workspace"],
          "check:api-report": scripts["check:api-report"],
        },
      }),
    );
    await writeFile(
      join(workspace, "pnpm-workspace.yaml"),
      "packages:\n  - tools/*\n",
    );
    await mkdir(join(workspace, "scripts"));
    await copyFile(
      "scripts/check-api-coverage.ts",
      join(workspace, "scripts/check-api-coverage.ts"),
    );
    await copyFile(
      "api-extractor-base.json",
      join(workspace, "api-extractor-base.json"),
    );

    const root = join(workspace, "tools/example");
    await mkdir(root, { recursive: true });
    await mkdir(join(root, "dist"));
    await mkdir(join(root, "api-report"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "example",
        version: "0.1.0",
        types: "./dist/index.d.ts",
        scripts: {
          check: "pnpm run check:api-report-format",
          "check:api-report-format": "echo report format check ran",
          "check:api-report": "api-extractor run",
        },
      }),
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
      JSON.stringify({ extends: "../../api-extractor-base.json" }),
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

    const check = () =>
      spawnSync("pnpm", ["check"], { cwd: workspace, encoding: "utf8" });
    const valid = check();
    assert.ifError(valid.error);
    const output = valid.stdout + valid.stderr;
    assert.equal(valid.status, 0, output);
    assert.match(output, /check:packages: report format check ran/);
    assert.equal(
      output.match(/API Extractor completed successfully/g)?.length,
      1,
      output,
    );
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
    const reportPath = join(root, "api-report/example.api.md");
    const committedReport = await readFile(reportPath, "utf8");
    await writeFile(
      declaration,
      "/** The public greeting. @public */\nexport declare function greet(name: string): string;\n",
    );
    const drifted = check();
    assert.ifError(drifted.error);
    assert.equal(drifted.status, 1, drifted.stdout + drifted.stderr);
    assert.match(
      drifted.stdout + drifted.stderr,
      /You have changed the API signature for this project/,
    );
    assert.equal(await readFile(reportPath, "utf8"), committedReport);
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

await test("CI runs the API report check, which covers package discovery and every workspace package", async () => {
  const scripts = await rootSection("scripts");
  assert.match(String(scripts["check:api-report"]), /check-api-coverage\.ts/);
  assert.match(String(scripts["check:workspace"]), /api-report/);
  const workflow = await readFile(".github/workflows/ci.yml", "utf8");
  assert.match(workflow, /run: pnpm check:api-report/);
  assert.match(await readFile("pnpm-workspace.yaml", "utf8"), /packages\/\*/);
});

/** Where the fixture package lives, so a workspace glob other than packages/* can be covered. */
interface CoverageLayout {
  readonly dir?: string;
  readonly globs?: readonly string[];
}

/** Run the coverage guard in a temporary workspace holding one fixture package. */
async function coverage(
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>>,
  layout: CoverageLayout = {},
): Promise<{ status: number | null; output: string }> {
  let result = { status: null as number | null, output: "" };
  await fixture(async (root) => {
    const pkg = join(root, layout.dir ?? "packages/example");
    await mkdir(pkg, { recursive: true });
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
      await writeFile(join(pkg, name), text);
    }
    const run = spawnSync(
      process.execPath,
      [resolve("scripts/check-api-coverage.ts")],
      { cwd: root, encoding: "utf8" },
    );
    result = { status: run.status, output: run.stdout + run.stderr };
  });
  return result;
}

const wired = {
  scripts: { "check:api-report": "api-extractor run" },
  types: "./dist/index.d.ts",
};
const baseConfig = JSON.stringify({
  extends: "../../api-extractor-base.json",
});
const wiredFiles = { "api-extractor.json": baseConfig };

await test("a package with a programmatic entrypoint but no check:api-report script fails the coverage guard", async () => {
  const result = await coverage({ types: "./dist/index.d.ts" }, wiredFiles);
  assert.notEqual(result.status, 0);
  assert.match(result.output, /example declares types.*check:api-report/);
});

await test("a package with a runtime entrypoint but no api-extractor.json fails the coverage guard", async () => {
  const result = await coverage(
    { main: "./dist/index.js", scripts: wired.scripts },
    {},
  );
  assert.notEqual(result.status, 0);
  assert.match(result.output, /has no api-extractor\.json/);
});

await test("a package with no entry fields and no bin has an implicit index.js entry and needs wiring", async () => {
  const result = await coverage({ files: ["index.js"] }, {});
  assert.notEqual(result.status, 0);
  assert.match(result.output, /not marked executable-only/);
});

await test("a bin-only package is exempt from the coverage guard", async () => {
  const result = await coverage({ bin: { example: "./cli.js" } }, {});
  assert.equal(result.status, 0, result.output);
});

await test("a package marked plugin-only with no entry fields is exempt from the coverage guard", async () => {
  const result = await coverage({ commandSteering: { pluginOnly: true } }, {});
  assert.equal(result.status, 0, result.output);
});

await test("a package with bin and exports still needs report wiring", async () => {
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

await test("a check:api-report script using --local or -l fails the coverage guard", async () => {
  for (const flag of ["--local", "-l"]) {
    const result = await coverage(
      {
        types: wired.types,
        scripts: { "check:api-report": `api-extractor run ${flag}` },
      },
      wiredFiles,
    );
    assert.notEqual(result.status, 0, flag);
    assert.match(
      result.output,
      /check:api-report must be exactly "api-extractor run"/,
    );
  }
});

await test("check:api-report requires the exact validation command", async () => {
  for (const script of [
    "api-extractor run; echo done",
    "tsc --noEmit && api-extractor run",
    "echo api-extractor run",
    "# api-extractor run",
    "api-extractor runx",
    "tsc",
    "api-extractor run || true",
    "api-extractor run | tee report.log",
    "api-extractor run\necho done",
    "api-extractor run &",
    'api-extractor run "--local"',
    "api-extractor run --config alternate.json",
    "api-extractor run --verbose",
    "api-extractor  run",
  ]) {
    const result = await coverage(
      { types: wired.types, scripts: { "check:api-report": script } },
      wiredFiles,
    );
    assert.notEqual(result.status, 0, script);
    assert.match(
      result.output,
      /check:api-report must be exactly "api-extractor run"/,
    );
  }
});

await test("the coverage guard rejects check:api-report in any package's check script", async () => {
  for (const manifest of [wired, { bin: { example: "./cli.js" } }]) {
    const result = await coverage(
      {
        ...manifest,
        scripts: {
          ...wired.scripts,
          check: "tsc --noEmit && pnpm run 'check:api-report'",
        },
      },
      wiredFiles,
    );
    assert.equal(result.status, 1, result.output);
    assert.match(
      result.output,
      /example.*remove check:api-report from the package check script/,
    );
  }
});

await test("the coverage guard rejects a pnpm selector that includes check:api-report", async () => {
  for (const check of [
    "pnpm run '/^check:/'",
    'tsc && pnpm run "/^check:/"',
    "pnpm --silent run --if-present '/^check:/'",
  ]) {
    const result = await coverage(
      { ...wired, scripts: { ...wired.scripts, check } },
      wiredFiles,
    );
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /example.*remove check:api-report/);
  }
});

await test("a pnpm directory option still selects the package report script", async () => {
  for (const check of [
    "pnpm -C . run check:api-report",
    "pnpm run -C . check:api-report",
    "pnpm --dir=. run check:api-report",
  ]) {
    const result = await coverage(
      { ...wired, scripts: { ...wired.scripts, check } },
      wiredFiles,
    );
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /example.*remove check:api-report/, check);
  }
});

await test("package check lifecycle scripts leave report validation to the workspace", async () => {
  for (const hook of ["precheck", "postcheck"]) {
    const result = await coverage(
      {
        ...wired,
        scripts: {
          ...wired.scripts,
          check: "tsc --noEmit",
          [hook]: "pnpm run check:api-report",
        },
      },
      wiredFiles,
    );
    assert.equal(result.status, 1, result.output);
    assert.match(
      result.output,
      new RegExp(
        `example.*remove check:api-report from the package ${hook} script`,
      ),
    );
  }
});

await test("the aggregate skips lifecycle scripts in a package without check", async () => {
  const result = await coverage(
    {
      bin: { example: "./cli.js" },
      scripts: { ...wired.scripts, precheck: "pnpm run check:api-report" },
    },
    {},
  );
  assert.equal(result.status, 0, result.output);
});

await test("package check cannot run build:docs when it also runs API Extractor", async () => {
  for (const check of ["pnpm run build:docs", "pnpm run '/^build:/'"]) {
    const result = await coverage(
      {
        ...wired,
        scripts: {
          ...wired.scripts,
          check,
          "build:docs":
            "api-extractor run && api-documenter markdown -i temp -o ../../docs/api/example",
        },
      },
      wiredFiles,
    );
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /example.*remove build:docs/, check);
  }
});

await test("package check can run build:docs that only renders Markdown", async () => {
  const result = await coverage(
    {
      bin: { example: "./cli.js" },
      scripts: {
        check: "pnpm run build:docs",
        "build:docs": "api-documenter markdown -i temp -o docs/api",
      },
    },
    {},
  );
  assert.equal(result.status, 0, result.output);
});

await test("the coverage guard accepts formatting scripts with a similar name", async () => {
  for (const check of [
    "pnpm run check:api-report-format",
    "pnpm run '/^check:api-report-format$/'",
  ]) {
    const result = await coverage(
      {
        bin: { example: "./cli.js" },
        scripts: {
          ...wired.scripts,
          check,
          "check:api-report-format": "prettier --check api-report",
        },
      },
      {},
    );
    assert.equal(result.status, 0, result.output);
  }
});

await test("the coverage guard respects literal script names before pnpm selectors", async () => {
  const result = await coverage(
    {
      bin: { example: "./cli.js" },
      scripts: {
        ...wired.scripts,
        check: "pnpm run '/^check:/'",
        "/^check:/": "tsc --noEmit",
      },
    },
    {},
  );
  assert.equal(result.status, 0, result.output);
});

await test("an api-extractor.json extending a different base file fails the coverage guard", async () => {
  for (const extendsPath of [
    undefined,
    "../../elsewhere/api-extractor-base.json",
  ]) {
    const result = await coverage(wired, {
      "api-extractor.json": JSON.stringify({ extends: extendsPath }),
    });
    assert.notEqual(result.status, 0, String(extendsPath));
    assert.match(result.output, /must extend the root api-extractor-base/);
  }
});

await test("a package under a workspace glob other than packages/* is covered", async () => {
  const layout = { dir: "tools/example", globs: ["packages/*", "tools/*"] };
  const missing = await coverage({ main: "./dist/index.js" }, {}, layout);
  assert.notEqual(missing.status, 0);
  assert.match(missing.output, /example declares main/);
});
