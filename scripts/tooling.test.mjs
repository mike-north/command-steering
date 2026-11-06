/** Tooling contracts are exercised with invalid programs rather than config snapshots. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Extractor, ExtractorConfig } from "@microsoft/api-extractor";
import { ESLint } from "eslint";

/** Use a configured source path so the real project service supplies type information. */
async function diagnostics(source) {
  const eslint = new ESLint();
  const [result] = await eslint.lintText(source, {
    filePath: "scripts/check-release.ts",
  });
  return result.messages;
}

test("explicit any and unsafe use of untyped JSON fail lint", async () => {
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

test("unsafe calls, arguments, returns, and narrowing assertions fail lint", async () => {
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

test("future workspace TypeScript extensions receive strict rules", async () => {
  const eslint = new ESLint();
  for (const extension of ["ts", "tsx", "mts", "cts"]) {
    const config = await eslint.calculateConfigForFile(
      `packages/example/src/index.${extension}`,
    );
    assert.equal(config.rules["@typescript-eslint/no-explicit-any"][0], 2);
    assert.equal(config.languageOptions.parserOptions.projectService, true);
  }
});

test("disable directives need their own descriptions and must be used", async () => {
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
          /Unused eslint-disable directive/.test(message.message)),
    ),
  );
});

test("unknown narrowed before use passes without suppression", async () => {
  assert.deepEqual(
    await diagnostics(
      'const value: unknown = JSON.parse("1");\nif (typeof value === "number") { console.log(value + 1); }\n',
    ),
    [],
  );
});

/** Temporary workspaces exercise the same compiler and CLIs that CI invokes. */
async function fixture(run) {
  await mkdir(".tmp", { recursive: true });
  const root = await mkdtemp(resolve(".tmp/tooling-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("implicit any fails type checking", async () => {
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

test("syncpack catches workspace version drift without changing range style", async () => {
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

test("the extractor base detects API drift and produces documenter input", async () => {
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
    const invoke = (localBuild) =>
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
