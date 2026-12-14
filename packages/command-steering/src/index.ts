/** Build bounded rule contexts from shell analysis facts. */
import {
  InputError,
  LangBash,
  ParseError,
  ShParseMaxDepthError,
  parseSync,
} from "sh-ast";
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
>;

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
  | { readonly status: "ok"; readonly contexts: readonly Context[] }
  | { readonly status: "unanalyzable"; readonly error: Error };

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
): CommandSite {
  const resolution = resolveArgv0(site, {
    transparentWrappers: wrappers,
    embeddedCommandInterpreters: DEFAULT_EMBEDDED_COMMAND_INTERPRETERS,
  });
  const cut = { value: false };
  const fullEffective = resolution.effective;

  const name = fullEffective.static
    ? fullEffective.text.slice(fullEffective.text.lastIndexOf("/") + 1)
    : null;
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
  const projectedWrappers = chain.slice(0, 8).map((item) => {
    if (!item.static) throw new Error("A wrapper is not static");
    if (item.text.length > 4096) cut.value = true;
    return prefix(item.text);
  });
  const context = constructs(site.context, cut);
  const effective = word(fullEffective, options.prefixSafe === true, cut);
  if (name !== null && Array.from(name).length > 255) cut.value = true;
  return {
    index,
    effective,
    name: name !== null && Array.from(name).length <= 255 ? name : null,
    wrappers: projectedWrappers,
    args,
    argv,
    assignments: resolution.assignmentsSkipped,
    context,
    truncated: cut.value,
  };
}

/** Parse and analyze a command, returning one context per site. Configuration errors throw. @public */
export function buildRuleContexts(
  command: string,
  options: BuildOptions,
): BuildResult {
  if (options.window !== undefined) {
    for (const window of [options.window.argv, options.window.args]) {
      if (!Number.isSafeInteger(window) || window < 0 || window >= 32)
        throw new RangeError("Window must be an integer from 0 to 31");
    }
  }
  const defaults = new Set(
    DEFAULT_TRANSPARENT_WRAPPERS.flatMap((spec) => spec.names),
  );
  const executableDefaults = new Set(
    DEFAULT_TRANSPARENT_WRAPPERS.filter((spec) => !spec.shellBuiltin).flatMap(
      (spec) => spec.names,
    ),
  );
  for (const wrapper of options.wrappers ?? []) {
    for (const name of wrapper.names) {
      const pathAlias =
        name.startsWith("/") &&
        executableDefaults.has(name.slice(name.lastIndexOf("/") + 1));
      if (defaults.has(name) || pathAlias)
        throw new Error(`Custom wrapper names a default: ${name}`);
    }
  }
  const wrappers = [
    ...DEFAULT_TRANSPARENT_WRAPPERS,
    ...(options.wrappers ?? []),
  ];
  try {
    const tree = parseSync(command, { Variant: LangBash, KeepComments: true });
    const inventory = enumerateCommands(tree);
    const sites = inventory.commands.map((site, index) =>
      project(site, index, options, wrappers),
    );
    const commands =
      options.window === undefined
        ? sites.slice(0, 64)
        : inventory.commands.slice(0, 64).map((site, index) => {
            const { window: _window, ...ordinary } = options;
            return project(site, index, ordinary, wrappers);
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
    return {
      status: "ok",
      contexts: sites.map((site) => ({
        site,
        commands,
        uncertainties,
        cwd: options.cwd,
        environment: options.environment,
        truncated,
      })),
    };
  } catch (error: unknown) {
    if (
      error instanceof InputError ||
      error instanceof ParseError ||
      error instanceof ShParseMaxDepthError ||
      error instanceof ShAnalyzeMaxDepthError ||
      error instanceof ShAnalyzeResourceError
    )
      return { status: "unanalyzable", error };
    throw error;
  }
}
