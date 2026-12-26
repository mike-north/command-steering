import { test } from "node:test";
import assert from "node:assert/strict";
import schema from "../../../docs/contract/schemas/rule-context.v1.schema.json" with { type: "json" };
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  DEFAULT_EMBEDDED_COMMAND_INTERPRETERS,
  DEFAULT_TRANSPARENT_WRAPPERS,
} from "sh-analysis";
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

await test("custom wrappers cannot replace interpreter or wrapper defaults", () => {
  const embedded = first("bash -c 'printf hello'").site;
  assert.deepEqual(embedded.effective, {
    static: false,
    reason: "embedded-command",
  });
  assert.equal(embedded.name, null);
  const defaults = [
    ...DEFAULT_TRANSPARENT_WRAPPERS,
    ...DEFAULT_EMBEDDED_COMMAND_INTERPRETERS,
  ].flatMap((entry) => entry.names);
  for (const name of defaults.flatMap((entry) => [
    entry,
    `/bin/${entry}`,
    `./${entry}`,
    `../bin/${entry}`,
  ])) {
    assert.throws(
      () => contexts("", { wrappers: [{ names: [name] }] }),
      /default/,
    );
  }
  for (const name of [
    "bash",
    "/bin/bash",
    "./bash",
    "/bin/command",
    "/usr/bin/env",
    "./env",
    "../bin/sudo",
    "bin/command",
  ]) {
    assert.throws(
      () =>
        contexts("echo", { wrappers: [{ names: [name], noArgFlags: ["-c"] }] }),
      /default/,
    );
  }
});

await test("reserved names use exact slash-delimited basenames", () => {
  const valid = [{ names: ["Env", "./custom-env", "bin\\env", "env/"] }];
  assert.equal(first("echo", { wrappers: valid }).site.name, "echo");
});

await test("unknown and malformed host facts are represented as null", () => {
  const unknown = first("echo", {
    cwd: null,
    environment: { platform: null, machineClass: null, worktreeRoot: null },
  });
  assert.equal(unknown.cwd, null);
  assert.deepEqual(unknown.environment, {
    platform: null,
    machineClass: null,
    worktreeRoot: null,
  });
  const invalid = first("echo", {
    cwd: "/work/\ud800",
    environment: {
      platform: "linux",
      machineClass: "work\udfff",
      worktreeRoot: "/work/\ud800",
    },
  });
  assert.equal(invalid.cwd, null);
  assert.deepEqual(invalid.environment, {
    platform: "linux",
    machineClass: null,
    worktreeRoot: null,
  });
  const partial = first("echo", {
    cwd: "/work",
    environment: {
      platform: "linux",
      machineClass: "bad\ud800",
      worktreeRoot: "/work",
    },
  });
  assert.equal(partial.cwd, "/work");
  assert.deepEqual(partial.environment, {
    platform: "linux",
    machineClass: null,
    worktreeRoot: "/work",
  });
  const valid = first("echo", {
    cwd: "/work/😀",
    environment: {
      platform: "darwin",
      machineClass: "work😀",
      worktreeRoot: "/work/😀",
    },
  });
  assert.equal(valid.cwd, "/work/😀");
  assert.deepEqual(valid.environment, {
    platform: "darwin",
    machineClass: "work😀",
    worktreeRoot: "/work/😀",
  });
  const validate = new Ajv2020().compile(schema);
  for (const context of [unknown, invalid, partial, valid])
    assert.equal(validate(context), true, JSON.stringify(validate.errors));
});

await test("custom wrappers accept only contract data", () => {
  const pattern = { names: ["custom"], noArgFlagPattern: /.*/ };
  const builtin = { names: ["custom"], shellBuiltin: true };
  const extra = { names: ["custom"], loneDashEndsOptions: true };
  class InheritedWrapper {
    readonly names = ["custom"];
    get shellBuiltin(): boolean {
      return this.names.length > 0;
    }
  }
  for (const wrapper of [pattern, builtin, extra, new InheritedWrapper()]) {
    assert.throws(
      // @ts-expect-error These invalid fields must also be refused at runtime.
      () => contexts("echo", { wrappers: [wrapper] }),
      /custom wrapper/,
    );
  }
  assert.throws(
    () => contexts("", { wrappers: [{ names: [] }] }),
    /custom wrapper/,
  );
  assert.throws(
    () => contexts("", { wrappers: [{ names: ["custom", "custom"] }] }),
    /custom wrapper/,
  );
  assert.throws(
    () =>
      contexts("", {
        wrappers: [{ names: ["custom"], positionalOperandsBeforeCommand: 17 }],
      }),
    /custom wrapper/,
  );
});

await test("the full wrapper chain remains available for candidate selection", () => {
  const result = buildRuleContexts(`${"sudo ".repeat(9)}git status`, options);
  assert.equal(result.status, "ok");
  assert.deepEqual(result.wrapperChains, [
    Array.from({ length: 9 }, () => "sudo"),
  ]);
  const context = result.contexts[0];
  assert.ok(context);
  assert.equal(context.site.wrappers.length, 8);
  assert.equal(context.site.truncated, true);
  const path = `/${"x".repeat(4100)}/sudo`;
  const long = buildRuleContexts(`${path} git`, options);
  assert.equal(long.status, "ok");
  assert.deepEqual(long.wrapperChains, [[path]]);
});

await test("arithmetic and nested command substitutions are analyzable", () => {
  const arithmetic = first("echo $((1+2))").site;
  assert.equal(arithmetic.name, "echo");
  assert.deepEqual(arithmetic.args, [{ static: false, reason: "expansion" }]);
  const nested = contexts('printf "$(echo hi > file)"');
  assert.deepEqual(
    nested.map((context) => context.site.name),
    ["printf", "echo"],
  );
  assert.deepEqual(nested[1]?.site.context, [{ kind: "cmdSubst" }]);
});

await test("quoted and heredoc command substitutions remain command sites", () => {
  const input = `printf '%s\\n' "$(uname)"
cat <<EOF_EXPANDING
$(date)
EOF_EXPANDING
cat <<'EOF_LITERAL'
$(date)
EOF_LITERAL`;
  const found = contexts(input);
  assert.deepEqual(
    found.map(({ site }) => site.name),
    ["printf", "uname", "cat", "date", "cat"],
  );
  assert.deepEqual(
    found.map(({ site }) => site.context),
    [[], [{ kind: "cmdSubst" }], [], [{ kind: "cmdSubst" }], []],
  );
  assert.deepEqual(
    found.map(({ site }) => site.index),
    [0, 1, 2, 3, 4],
  );
  const validate = new Ajv2020().compile(schema);
  for (const context of found)
    assert.equal(validate(context), true, JSON.stringify(validate.errors));
});

await test("Bash locale-dependent words retain their uncertainty", () => {
  const context = first("printf '%s\\n' $'é'");
  assert.deepEqual(context.site.argv, [
    s("printf"),
    s("%s\\n"),
    { static: false, reason: "locale" },
  ]);
  assert.deepEqual(context.site.args, [
    s("%s\\n"),
    { static: false, reason: "locale" },
  ]);
  const validate = new Ajv2020().compile(schema);
  assert.equal(validate(context), true, JSON.stringify(validate.errors));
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
  const wrapperName = `/${"w".repeat(4100)}/sudo`;
  const wrapped = first(`${wrapperName} cmd`).site;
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
  assert.deepEqual(result, { status: "unanalyzable", category: "parse-error" });
  const dialect = buildRuleContexts("print -l ${(@f)lines}", options);
  assert.deepEqual(dialect, {
    status: "unanalyzable",
    category: "parse-error",
  });
});

await test("an unanalyzable result exposes no command text", () => {
  const result = buildRuleContexts("echo secret-token-abc; if then", options);
  assert.deepEqual(result, { status: "unanalyzable", category: "parse-error" });
  assert.deepEqual(Reflect.ownKeys(result), ["status", "category"]);
  assert.equal(JSON.stringify(result).includes("secret-token-abc"), false);
  for (const key of Reflect.ownKeys(result))
    assert.equal(
      String(Reflect.get(result, key)).includes("secret-token-abc"),
      false,
    );
});

await test("an unrecognized platform is unknown", () => {
  const context = first("echo x", {
    environment: {
      ...options.environment,
      // @ts-expect-error A host can report a platform outside the contract.
      platform: "freebsd",
    },
  });
  assert.equal(context.environment.platform, null);
  const validate = new Ajv2020().compile(schema);
  assert.equal(validate(context), true, JSON.stringify(validate.errors));
});

await test("missing or malformed options name the option", () => {
  const build = (value: unknown) => () =>
    // @ts-expect-error These invalid options must be refused at runtime.
    buildRuleContexts("echo x", value);
  assert.throws(build({ cwd: "/x" }), {
    name: "TypeError",
    message: "Invalid option environment: expected an object",
  });
  assert.throws(build({ ...options, window: null }), {
    name: "TypeError",
    message: "Invalid option window: expected an object",
  });
  assert.throws(build({ ...options, cwd: 1 }), {
    name: "TypeError",
    message: "Invalid option cwd: expected a string or null",
  });
  assert.throws(build({ cwd: null, environment: { platform: "linux" } }), {
    name: "TypeError",
    message:
      "Invalid option environment.machineClass: expected a string or null",
  });
});

await test("custom wrappers cannot repeat a name or disagree about a flag", () => {
  assert.throws(
    () =>
      buildRuleContexts("echo x", {
        ...options,
        wrappers: [
          { names: ["with-token"] },
          { names: ["other", "with-token"] },
        ],
      }),
    { name: "TypeError", message: "Duplicate custom wrapper name: with-token" },
  );
  assert.throws(
    () =>
      buildRuleContexts("echo x", {
        ...options,
        wrappers: [
          { names: ["with-token"], argFlags: ["-u", "-k"], noArgFlags: ["-k"] },
        ],
      }),
    {
      name: "TypeError",
      message: "Custom wrapper flag is in both argFlags and noArgFlags: -k",
    },
  );
});

await test("a command with an empty basename has no name", () => {
  const { site } = first("/usr/bin/");
  assert.deepEqual(site.effective, s("/usr/bin/"));
  assert.equal(site.name, null);
  assert.equal(site.truncated, false);
});

await test("the returned structure is deeply frozen", () => {
  const result = buildRuleContexts("sudo gh api; f() { echo $x; }", options);
  assert.equal(result.status, "ok");
  const context = result.contexts[0];
  assert.ok(context);
  for (const value of [
    result,
    result.contexts,
    result.wrapperChains,
    result.wrapperChains[0],
    context,
    context.site,
    context.site.argv,
    context.site.argv[0],
    context.site.args,
    context.site.wrappers,
    context.site.context,
    context.commands,
    context.commands[1],
    context.commands[1]?.context[0],
    context.uncertainties,
    context.environment,
  ]) {
    assert.ok(value);
    assert.equal(Object.isFrozen(value), true);
  }
  assert.throws(() => {
    Object.defineProperty(context.commands, "length", { value: 0 });
  }, TypeError);
  assert.throws(() => {
    // @ts-expect-error A consumer cannot rewrite a shared site.
    context.site.name = "rm";
  }, TypeError);
  assert.equal(Object.isFrozen(buildRuleContexts("echo '", options)), true);
});

await test("built contexts satisfy the v1 schema", () => {
  const ajv = new Ajv2020();
  const validate = ajv.compile(schema);
  const environment = { ...options.environment, extra: "not a context fact" };
  for (const command of [
    "echo $((1+2))",
    'printf "$(echo hi > file)"',
    "sudo -u deploy gh api user",
    "printf '%s\\n' 'sudo rm -rf /'",
    "/usr/bin/git",
    "command -v printf",
    "setup() { echo $x; }",
  ]) {
    for (const context of contexts(command, { environment })) {
      assert.equal(validate(context), true, JSON.stringify(validate.errors));
      assert.deepEqual(context.environment, options.environment);
    }
  }
});
