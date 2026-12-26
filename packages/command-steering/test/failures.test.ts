import { test } from "node:test";
import assert from "node:assert/strict";
import schema from "../../../docs/contract/schemas/rule-context.v1.schema.json" with { type: "json" };
import { Ajv2020 } from "ajv/dist/2020.js";
import * as analysis from "sh-analysis";
import { InputError } from "sh-ast";
import type { BuildOptions } from "../dist/index.js";

const options: BuildOptions = {
  cwd: null,
  environment: { platform: null, machineClass: null, worktreeRoot: null },
};

await test("analysis refusals produce no context", async (t) => {
  const failures = [
    new InputError("Invalid syntax node"),
    new analysis.ShAnalyzeMaxDepthError(100),
    new analysis.ShAnalyzeResourceError(
      "brace-observation-copy",
      new RangeError("stack"),
    ),
  ];
  for (const [index, failure] of failures.entries()) {
    const mocked = t.mock.module("sh-analysis", {
      namedExports: {
        ...analysis,
        enumerateCommands: () => {
          throw failure;
        },
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- The query selects a fresh instance of this known module.
    const { buildRuleContexts }: typeof import("../dist/index.js") =
      await import(`../dist/index.js?failure=${String(index)}`);
    const result = buildRuleContexts("echo x", options);
    assert.equal(result.status, "unanalyzable");
    assert.equal("contexts" in result, false);
    assert.deepEqual(result, {
      status: "unanalyzable",
      category: "analysis-error",
    });
    mocked.restore();
  }
});

await test("uncertainty inventory is bounded independently of sites", async (t) => {
  const original = analysis.enumerateCommands;
  const mocked = t.mock.module("sh-analysis", {
    namedExports: {
      ...analysis,
      enumerateCommands: (...args: Parameters<typeof original>) => ({
        ...original(...args),
        uncertainties: Array.from({ length: 17 }, () => ({
          reason: "opaque-zsh-subscript",
          context: Array.from({ length: 33 }, () => ({ kind: "subshell" })),
        })),
      }),
    },
  });
  const query = "uncertainties";
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- The query selects a fresh instance of this known module.
  const { buildRuleContexts }: typeof import("../dist/index.js") = await import(
    `../dist/index.js?${query}`
  );
  const result = buildRuleContexts("echo x", options);
  assert.equal(result.status, "ok");
  const context = result.contexts[0];
  assert.ok(context);
  assert.equal(context.uncertainties.length, 16);
  assert.equal(context.uncertainties[0]?.context.length, 32);
  assert.equal(context.truncated, true);
  mocked.restore();
});

await test("function names preserve order, invalid bytes, bounds, and uncertainty cuts", async (t) => {
  const original = analysis.enumerateCommands;
  const mocked = t.mock.module("sh-analysis", {
    namedExports: {
      ...analysis,
      enumerateCommands: (...args: Parameters<typeof original>) => {
        const inventory = original(...args);
        return {
          ...inventory,
          commands: inventory.commands.map((site, index) => ({
            ...site,
            context: [
              {
                kind: "function",
                names:
                  index === 0
                    ? [
                        "setup",
                        "setup-alias",
                        new Uint8Array([255]),
                        new Uint8Array([0xef, 0xbb, 0xbf, 65]),
                      ]
                    : index === 1
                      ? []
                      : ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
              },
            ],
          })),
          uncertainties: [
            {
              reason: "opaque-zsh-subscript",
              context: [
                {
                  kind: "function",
                  names: ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
                },
              ],
            },
          ],
        };
      },
    },
  });
  const query = "functions";
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- The query selects a fresh instance of this known module.
  const { buildRuleContexts }: typeof import("../dist/index.js") = await import(
    `../dist/index.js?${query}`
  );
  const result = buildRuleContexts("echo one; echo two; echo three", options);
  assert.equal(result.status, "ok");
  const first = result.contexts[0];
  const second = result.contexts[1];
  const third = result.contexts[2];
  assert.ok(first && second && third);
  assert.deepEqual(first.site.context, [
    { kind: "function", names: ["setup", "setup-alias", null, "\ufeffA"] },
  ]);
  assert.equal(first.site.truncated, false);
  assert.deepEqual(second.site.context, [{ kind: "function", names: [] }]);
  assert.deepEqual(third.site.context, [
    { kind: "function", names: ["a", "b", "c", "d", "e", "f", "g", "h"] },
  ]);
  assert.equal(third.site.truncated, true);
  const validate = new Ajv2020().compile(schema);
  for (const context of result.contexts)
    assert.equal(validate(context), true, JSON.stringify(validate.errors));
  assert.deepEqual(first.uncertainties, [
    {
      reason: "opaque-zsh-subscript",
      context: [
        { kind: "function", names: ["a", "b", "c", "d", "e", "f", "g", "h"] },
      ],
    },
  ]);
  assert.equal(first.truncated, true);
  mocked.restore();
});

await test("all analyzer effective reasons fit the context", async (t) => {
  const original = analysis.resolveArgv0;
  const mocked = t.mock.module("sh-analysis", {
    namedExports: {
      ...analysis,
      resolveArgv0: (...args: Parameters<typeof original>) => ({
        ...original(...args),
        effective: { static: false, reason: "replacement-string" },
        chain: [{ static: false, reason: "replacement-string" }],
      }),
    },
  });
  const query = "reason";
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- The query selects a fresh instance of this known module.
  const { buildRuleContexts }: typeof import("../dist/index.js") = await import(
    `../dist/index.js?${query}`
  );
  const result = buildRuleContexts("echo x", options);
  assert.equal(result.status, "ok");
  const context = result.contexts[0];
  assert.ok(context);
  assert.deepEqual(context.site.effective, {
    static: false,
    reason: "replacement-string",
  });
  assert.deepEqual(context.site.args, []);
  const validate = new Ajv2020().compile(schema);
  assert.equal(validate(context), true, JSON.stringify(validate.errors));
  mocked.restore();
});
