/** Build bounded rule contexts from shell analysis facts. */
import { toUSVString } from "node:util";
import { LangBash, ShAstError, parseSync } from "sh-ast";
import {
  DEFAULT_EMBEDDED_COMMAND_INTERPRETERS,
  DEFAULT_TRANSPARENT_WRAPPERS,
  ShAnalyzeMaxDepthError,
  ShAnalyzeResourceError,
  enumerateCommands,
  resolveArgv0,
} from "sh-analysis";
import type {
  CommandContext,
  CommandSite as AnalysisSite,
  WrapperSpec,
} from "sh-analysis";
import type {
  CommandSite,
  Construct,
  Context,
  Effective,
  Environment,
  Word,
} from "./types.js";
export type {
  CommandSite,
  Construct,
  Context,
  Effective,
  Environment,
  Uncertainty,
  Word,
  WordReason,
} from "./types.js";

/** Data fields supported for an executable wrapper. @public */
export type CustomWrapper = Pick<
  WrapperSpec,
  | "names"
  | "argFlags"
  | "noArgFlags"
  | "stopsChainFlags"
  | "unresolvableFlags"
  | "positionalOperandsBeforeCommand"
  | "assignmentOperands"
> & {
  readonly shellBuiltin?: never;
  readonly noArgFlagPattern?: never;
  readonly loneDashEndsOptions?: never;
};

/** Validate the data-only wrapper shape before passing it to sh-analysis. */
function validateWrapper(value: unknown): asserts value is CustomWrapper {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Invalid custom wrapper");
  const fields = new Set([
    "names",
    "argFlags",
    "noArgFlags",
    "stopsChainFlags",
    "unresolvableFlags",
    "positionalOperandsBeforeCommand",
    "assignmentOperands",
  ]);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Invalid custom wrapper prototype");
  if (
    Reflect.ownKeys(value).some(
      (key) => typeof key !== "string" || !fields.has(key),
    )
  )
    throw new TypeError("Unknown custom wrapper field");
  if (!Object.hasOwn(value, "names"))
    throw new TypeError("Invalid custom wrapper names");
  for (const key of [
    "names",
    "argFlags",
    "noArgFlags",
    "stopsChainFlags",
    "unresolvableFlags",
  ]) {
    const field: unknown = Reflect.get(value, key);
    if (field === undefined && key !== "names" && !Object.hasOwn(value, key))
      continue;
    if (
      !Array.isArray(field) ||
      field.length > 64 ||
      (key === "names" && field.length === 0)
    )
      throw new TypeError(`Invalid custom wrapper ${key}`);
    const seen = new Set<string>();
    for (const item of field as unknown[]) {
      if (
        typeof item !== "string" ||
        item.length === 0 ||
        Array.from(item).length > 255 ||
        /[\s\u0000]/u.test(item) ||
        seen.has(item)
      )
        throw new TypeError(`Invalid custom wrapper ${key}`);
      seen.add(item);
    }
  }
  if (Object.hasOwn(value, "positionalOperandsBeforeCommand")) {
    const count: unknown = Reflect.get(
      value,
      "positionalOperandsBeforeCommand",
    );
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > 16
    )
      throw new TypeError(
        "Invalid custom wrapper positionalOperandsBeforeCommand",
      );
  }
  if (Object.hasOwn(value, "assignmentOperands")) {
    const assignment: unknown = Reflect.get(value, "assignmentOperands");
    if (
      assignment !== "shell-identifier" &&
      assignment !== "env" &&
      assignment !== "sudo"
    )
      throw new TypeError("Invalid custom wrapper assignmentOperands");
  }
}

/** Environment and predicate properties supplied by the caller. @public */
export interface BuildOptions {
  readonly cwd: string | null;
  readonly environment: Environment;
  readonly wrappers?: readonly CustomWrapper[];
  /** Whether long static words can be supplied as prefixes. */
  readonly prefixSafe?: boolean;
  /** Zero-based windows for each word list. Omit for an ordinary predicate. */
  readonly window?: { readonly argv: number; readonly args: number };
}

/** The contexts for all sites, or an analysis failure with no contexts. @public */
export type BuildResult =
  | {
      readonly status: "ok";
      readonly contexts: readonly Context[];
      /** Full wrapper words, aligned by site index and excluded from predicate contexts. */
      readonly wrapperChains: readonly (readonly string[])[];
    }
  | {
      readonly status: "unanalyzable";
      /** Which stage refused the command. No upstream error or command text is exposed. */
      readonly category: UnanalyzableCategory;
    };

/**
 * Why a command produced no contexts, in the vocabulary of the decision record's `analysis`
 * field: `"parse-error"` when sh-ast could not parse the command as Bash (a syntax error, a
 * construct of another dialect, invalid input, or nesting past the parser's depth limit), and
 * `"analysis-error"` when sh-analysis could not enumerate the parsed program (its depth or
 * resource limits, or a syntax tree it rejects).
 * @public
 */
export type UnanalyzableCategory = "parse-error" | "analysis-error";

/** Freeze a result and everything reachable from it, visiting shared objects once. */
function deepFreeze<T>(value: T, seen = new WeakSet()): T {
  if (typeof value !== "object" || value === null || seen.has(value))
    return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value))
    deepFreeze(Reflect.get(value, key) as unknown, seen);
  return Object.freeze(value);
}

/** Reject options whose shape would otherwise fail later with an accidental error. */
function validateOptions(options: BuildOptions): void {
  const value: unknown = options;
  if (typeof value !== "object" || value === null)
    throw new TypeError("Invalid options: expected an object");
  const fact = (name: string, item: unknown): void => {
    if (item !== null && typeof item !== "string")
      throw new TypeError(`Invalid option ${name}: expected a string or null`);
  };
  fact("cwd", options.cwd);
  const environment: unknown = options.environment;
  if (typeof environment !== "object" || environment === null)
    throw new TypeError("Invalid option environment: expected an object");
  for (const key of ["platform", "machineClass", "worktreeRoot"] as const)
    fact(`environment.${key}`, options.environment[key]);
  const window: unknown = options.window;
  if (window !== undefined && (typeof window !== "object" || window === null))
    throw new TypeError("Invalid option window: expected an object");
  if (options.wrappers !== undefined && !Array.isArray(options.wrappers))
    throw new TypeError("Invalid option wrappers: expected an array");
}

/** Only the platforms the contract names are exposed; any other is unknown. */
function platform(value: string | null): Environment["platform"] {
  return value === "darwin" || value === "linux" || value === "win32"
    ? value
    : null;
}

/** A host string with unpaired surrogates cannot be exposed as a Unicode scalar value. */
function scalar<T extends string>(value: T | null): T | null {
  return value === null || toUSVString(value) !== value ? null : value;
}

/** Long text is cut without splitting a UTF-16 surrogate pair. */
function prefix(text: string): string {
  if (text.length <= 4096) return text;
  const last = text.charCodeAt(4095);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? 4095 : 4096);
}

/** Apply the word bound and record whether it loses information for this predicate. */
function word<T extends Effective>(
  value: T,
  prefixSafe: boolean,
  cut: { value: boolean },
): T | { static: false; reason: "oversized" } | { static: true; text: string } {
  if (!value.static || value.text.length <= 4096) return value;
  cut.value = true;
  if (prefixSafe) return { static: true, text: prefix(value.text) };
  return { static: false, reason: "oversized" };
}

/** Project analysis frames into the fixed context shape. */
function constructs(
  frames: readonly CommandContext[],
  cut: { value: boolean },
): Construct[] {
  if (frames.length > 32) cut.value = true;
  return frames.slice(0, 32).map((frame): Construct => {
    if (frame.kind !== "function") return frame;
    if (frame.names.length > 8) cut.value = true;
    const names = frame.names.slice(0, 8).map((value) => {
      let name: string;
      if (typeof value === "string") name = value;
      else {
        try {
          name = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(value);
        } catch {
          return null;
        }
      }
      if (name.length > 4096) cut.value = true;
      return prefix(name);
    });
    return { kind: "function", names };
  });
}

/** Project one site without resolving facts outside sh-analysis. */
function project(
  site: AnalysisSite,
  index: number,
  options: BuildOptions,
  wrappers: readonly WrapperSpec[],
): { readonly site: CommandSite; readonly wrapperChain: readonly string[] } {
  const resolution = resolveArgv0(site, {
    dialect: "bash",
    transparentWrappers: wrappers,
    embeddedCommandInterpreters: DEFAULT_EMBEDDED_COMMAND_INTERPRETERS,
  });
  const cut = { value: false };
  const fullEffective = resolution.effective;

  let name = fullEffective.static
    ? fullEffective.text.slice(fullEffective.text.lastIndexOf("/") + 1)
    : null;
  // A command ending in a slash has no basename, so it has no name.
  if (name === "") name = null;
  const lastIndex = resolution.chainIndices[resolution.chainIndices.length - 1];
  if (lastIndex === undefined)
    throw new Error("Missing effective command index");
  const max = options.window === undefined ? 128 : 4096;
  if (site.argv.length > max) cut.value = true;
  const start = (options.window?.argv ?? 0) * 128;
  const end = Math.min(start + 128, max);
  const argsStart = (options.window?.args ?? 0) * 128;
  const argv = site.argv
    .slice(start, end)
    .map((item): Word => word(item, options.prefixSafe === true, cut));
  const args = fullEffective.static
    ? site.argv
        .slice(
          options.window === undefined
            ? lastIndex + 1
            : lastIndex + 1 + argsStart,
          options.window === undefined
            ? end
            : Math.min(lastIndex + 1 + argsStart + 128, max),
        )
        .map((item): Word => word(item, options.prefixSafe === true, cut))
    : [];
  const chain = resolution.chain.slice(0, -1);
  if (chain.length > 8) cut.value = true;
  const wrapperChain = chain.map((item) => {
    if (!item.static) throw new Error("A wrapper is not static");
    return item.text;
  });
  const projectedWrappers = wrapperChain.slice(0, 8).map((text) => {
    if (text.length > 4096) cut.value = true;
    return prefix(text);
  });
  const context = constructs(site.context, cut);
  const effective = word(fullEffective, options.prefixSafe === true, cut);
  if (name !== null && Array.from(name).length > 255) cut.value = true;
  return {
    wrapperChain,
    site: {
      index,
      effective,
      name: name !== null && Array.from(name).length <= 255 ? name : null,
      wrappers: projectedWrappers,
      args,
      argv,
      assignments: resolution.assignmentsSkipped,
      context,
      truncated: cut.value,
    },
  };
}

/** Parse and analyze a command, returning one context per site. Configuration errors throw. @public */
export function buildRuleContexts(
  command: string,
  options: BuildOptions,
): BuildResult {
  validateOptions(options);
  if (options.window !== undefined) {
    for (const window of [options.window.argv, options.window.args]) {
      if (!Number.isSafeInteger(window) || window < 0 || window >= 32)
        throw new RangeError("Window must be an integer from 0 to 31");
    }
  }
  const defaults = new Set([
    ...DEFAULT_TRANSPARENT_WRAPPERS.flatMap((spec) => spec.names),
    ...DEFAULT_EMBEDDED_COMMAND_INTERPRETERS.flatMap((spec) => spec.names),
  ]);
  const customNames = new Set<string>();
  for (const wrapper of options.wrappers ?? []) {
    validateWrapper(wrapper);
    const argFlags = new Set(wrapper.argFlags);
    for (const flag of wrapper.noArgFlags ?? []) {
      if (argFlags.has(flag))
        throw new TypeError(
          `Custom wrapper flag is in both argFlags and noArgFlags: ${flag}`,
        );
    }
    for (const name of wrapper.names) {
      if (customNames.has(name))
        throw new TypeError(`Duplicate custom wrapper name: ${name}`);
      customNames.add(name);
      const basename = name.slice(name.lastIndexOf("/") + 1);
      if (defaults.has(name) || defaults.has(basename))
        throw new Error(`Custom wrapper names a default: ${name}`);
    }
  }
  const wrappers = [
    ...DEFAULT_TRANSPARENT_WRAPPERS,
    ...(options.wrappers ?? []),
  ];
  let tree: ReturnType<typeof parseSync>;
  try {
    tree = parseSync(command, { Variant: LangBash, KeepComments: true });
  } catch (error: unknown) {
    if (error instanceof ShAstError)
      return deepFreeze({ status: "unanalyzable", category: "parse-error" });
    throw error;
  }
  try {
    const inventory = enumerateCommands(tree, { dialect: "bash" });
    const sites = inventory.commands.map((site, index) =>
      project(site, index, options, wrappers),
    );
    const commands =
      options.window === undefined
        ? sites.slice(0, 64).map((item) => item.site)
        : inventory.commands.slice(0, 64).map((site, index) => {
            const { window: _window, ...ordinary } = options;
            return project(site, index, ordinary, wrappers).site;
          });
    const uncertaintyCut = { value: false };
    const uncertainties = inventory.uncertainties.slice(0, 16).map((item) => ({
      reason: item.reason,
      context: constructs(item.context, uncertaintyCut),
    }));
    const truncated =
      sites.length > 64 ||
      inventory.uncertainties.length > 16 ||
      uncertaintyCut.value;
    return deepFreeze({
      status: "ok",
      wrapperChains: sites.map((item) => item.wrapperChain),
      contexts: sites.map((item) => ({
        site: item.site,
        commands,
        uncertainties,
        cwd: scalar(options.cwd),
        environment: {
          platform: platform(options.environment.platform),
          machineClass: scalar(options.environment.machineClass),
          worktreeRoot: scalar(options.environment.worktreeRoot),
        },
        truncated,
      })),
    });
  } catch (error: unknown) {
    if (
      error instanceof ShAstError ||
      error instanceof ShAnalyzeMaxDepthError ||
      error instanceof ShAnalyzeResourceError
    )
      return deepFreeze({ status: "unanalyzable", category: "analysis-error" });
    throw error;
  }
}
