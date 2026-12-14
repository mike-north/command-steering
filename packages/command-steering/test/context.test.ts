import { test } from "node:test";
import assert from "node:assert/strict";
import schema from "../../../docs/contract/schemas/rule-context.v1.schema.json" with { type: "json" };
import { Ajv2020 } from "ajv/dist/2020.js";
import { buildRuleContexts } from "../dist/index.js";
import type { BuildOptions, Context } from "../dist/index.js";

const options: BuildOptions = {
  cwd: "/work",
  environment: {
    platform: "linux",
    machineClass: "work",
    worktreeRoot: "/work",
  },
};
/** Require a successful inventory in examples whose syntax is valid. */
function contexts(
  command: string,
  overrides: Partial<BuildOptions> = {},
): readonly Context[] {
  const result = buildRuleContexts(command, { ...options, ...overrides });
  assert.equal(result.status, "ok");
  return result.contexts;
}
/** Select a represented site from an example. */
function first(
  command: string,
  overrides: Partial<BuildOptions> = {},
): Context {
  const value = contexts(command, overrides)[0];
  assert.ok(value);
  return value;
}
const s = (text: string) => ({ static: true, text });

await test("field projections preserve wrapper positions and words", () => {
  const { site, cwd, environment } = first("sudo -u deploy gh api user");
  assert.deepEqual(site, {
    index: 0,
    effective: s("gh"),
    name: "gh",
    wrappers: ["sudo"],
    args: [s("api"), s("user")],
    argv: [s("sudo"), s("-u"), s("deploy"), s("gh"), s("api"), s("user")],
    assignments: 0,
    context: [],
    truncated: false,
  });
  assert.equal(cwd, "/work");
  assert.deepEqual(environment, options.environment);
  assert.equal(first("/usr/bin/git").site.name, "git");
  assert.equal(contexts("printf '%s\\n' 'sudo rm -rf /'").length, 1);
  assert.equal(first("printf '%s\\n' 'sudo rm -rf /'").site.name, "printf");
  assert.equal(first("A=1 git status").site.assignments, 1);
});

await test("non-static words and opaque wrapper resolutions stay distinct", () => {
  const site = first("echo '$x' $x *.ts ~/x").site;
  assert.deepEqual(site.args, [
    s("$x"),
    { static: false, reason: "expansion" },
    { static: false, reason: "glob" },
    { static: false, reason: "tilde" },
  ]);
  assert.deepEqual(first("sudo --unrecognized cmd").site.effective, {
    static: false,
    reason: "unknown-flag",
  });
  assert.deepEqual(first("bash -c 'echo x'").site.effective, {
    static: false,
    reason: "embedded-command",
  });
  assert.deepEqual(first("env =value cmd").site.effective, {
    static: false,
    reason: "ambiguous-assignment",
  });
  assert.deepEqual(first("$cmd arg").site.args, []);
});

await test("custom wrappers follow defaults and default names are refused", () => {
  const wrappers = [{ names: ["with-token"], argFlags: ["--profile"] }];
  const site = first("sudo with-token --profile work gh api", {
    wrappers,
  }).site;
  assert.deepEqual(site.wrappers, ["sudo", "with-token"]);
  assert.deepEqual(site.args, [s("api")]);
  assert.throws(
    () => contexts("echo x", { wrappers: [{ names: ["sudo"] }] }),
    /default/,
  );
  assert.throws(
    () => contexts("echo x", { wrappers: [{ names: ["/usr/bin/sudo"] }] }),
    /default/,
  );
});

await test("the final wrapper in the chain remains effective", () => {
  const site = first("command -v printf").site;
  assert.deepEqual(site.effective, s("command"));
  assert.equal(site.name, "command");
  assert.deepEqual(site.wrappers, []);
  assert.deepEqual(site.args, [s("-v"), s("printf")]);
  const wrapped = first("sudo command -v printf").site;
  assert.equal(wrapped.name, "command");
  assert.deepEqual(wrapped.wrappers, ["sudo"]);
  const custom = first("with-token --check printf", {
    wrappers: [{ names: ["with-token"], stopsChainFlags: ["--check"] }],
  }).site;
  assert.equal(custom.name, "with-token");
  assert.deepEqual(custom.wrappers, []);
});

await test("word and site bounds apply to ordinary and windowed predicates", () => {
  const command = `cmd ${Array.from({ length: 130 }, (_, i) => `a${String(i)}`).join(" ")}`;
  const site = first(command).site;
  assert.equal(site.argv.length, 128);
  assert.equal(site.args.length, 127);
  assert.equal(site.truncated, true);
  const window = first(command, { window: { argv: 1, args: 1 } }).site;
  assert.deepEqual(window.argv, [s("a127"), s("a128"), s("a129")]);
  assert.equal(window.truncated, false);
  const wrapped = `sudo -u deploy gh ${Array.from({ length: 130 }, (_, i) => `a${String(i)}`).join(" ")}`;
  const wrappedFirst = first(wrapped, { window: { argv: 0, args: 0 } });
  assert.equal(wrappedFirst.site.args.length, 128);
  assert.deepEqual(wrappedFirst.site.args[0], s("a0"));
  const bounded = wrappedFirst.commands[0];
  assert.ok(bounded);
  assert.equal(bounded.args.length, 124);
  assert.equal(bounded.truncated, true);
  const wrappedSecond = first(wrapped, { window: { argv: 1, args: 1 } });
  assert.deepEqual(wrappedSecond.site.args, [s("a128"), s("a129")]);
  assert.deepEqual(wrappedSecond.commands[0]?.args[0], s("a0"));
  const independent = first(wrapped, { window: { argv: 1, args: 0 } });
  assert.deepEqual(independent.site.argv[0], s("a124"));
  assert.deepEqual(independent.site.args[0], s("a0"));
  assert.equal(
    first(`cmd ${"x ".repeat(4096)}`, { window: { argv: 0, args: 0 } }).site
      .truncated,
    true,
  );
  assert.equal(first(`${"sudo ".repeat(9)}cmd`).site.wrappers.length, 8);
  assert.equal(first(`${"sudo ".repeat(9)}cmd`).site.truncated, true);
  const many = contexts(Array.from({ length: 65 }, () => "echo").join(";"));
  assert.equal(many.length, 65);
  const last = many[64];
  assert.ok(last);
  assert.equal(last.commands.length, 64);
  assert.equal(last.site.index, 64);
  assert.equal(last.truncated, true);
  const nested = first(`${"( ".repeat(33)}echo${" )".repeat(33)}`).site;
  assert.equal(nested.context.length, 32);
  assert.equal(nested.truncated, true);
});

await test("long words cut at a code point boundary and full names use the uncut word", () => {
  const long = `${"a".repeat(4095)}😀z`;
  const site = first(`cmd '${long}'`).site;
  assert.deepEqual(site.args, [{ static: false, reason: "oversized" }]);
  assert.equal(site.truncated, true);
  const safe = first(`cmd '${long}'`, { prefixSafe: true }).site;
  assert.deepEqual(safe.args, [s("a".repeat(4095))]);
  assert.equal(safe.truncated, true);
  assert.equal(
    first(`/${"a".repeat(4100)}/git`, { prefixSafe: true }).site.name,
    "git",
  );
  assert.equal(first("a".repeat(256)).site.name, null);
  assert.equal(first("a".repeat(256)).site.truncated, true);
  assert.equal(first("😀".repeat(255)).site.name, "😀".repeat(255));
  assert.equal(first("😀".repeat(256)).site.name, null);
  const wrapperName = `/${"w".repeat(4100)}`;
  const wrapped = first(`${wrapperName} cmd`, {
    wrappers: [{ names: [wrapperName] }],
  }).site;
  assert.equal(wrapped.wrappers[0]?.length, 4096);
  assert.equal(wrapped.truncated, true);
  const functionName = `f${"x".repeat(4100)}`;
  const body = first(`${functionName}() { echo; }`).site;
  assert.deepEqual(body.context, [
    { kind: "function", names: [functionName.slice(0, 4096)] },
  ]);
  assert.equal(body.truncated, true);
});

await test("parse failures produce no context", () => {
  const result = buildRuleContexts("echo '", options);
  assert.equal(result.status, "unanalyzable");
  assert.equal("contexts" in result, false);
});

await test("built contexts satisfy the v1 schema", () => {
  const ajv = new Ajv2020();
  const validate = ajv.compile(schema);
  for (const command of [
    "sudo -u deploy gh api user",
    "printf '%s\\n' 'sudo rm -rf /'",
    "/usr/bin/git",
    "command -v printf",
    "setup() { echo $x; }",
  ]) {
    for (const context of contexts(command)) {
      assert.equal(validate(context), true, JSON.stringify(validate.errors));
    }
  }
});
