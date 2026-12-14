/**
 * The rule context, version 1, as celscript rule sources import it.
 *
 * This mirrors the type in ../rule-context.md so the example sources compile on their own. It
 * describes what a predicate is evaluated against: command sites built from sh-analysis facts,
 * plus the host-reported working directory and three environment facts. Every field is always
 * present; an unknown fact is null. Lists and words are bounded, and `truncated` says when a site
 * or the context is cut for the predicate being evaluated.
 */

/**
 * Why a word has no static text. sh-analysis `WordResolutionReason`, plus `oversized` for a
 * static word longer than 4,096 characters, as a predicate that is not prefix-safe sees it.
 */
export type WordReason =
  | "expansion"
  | "tilde"
  | "glob"
  | "brace"
  | "locale"
  | "unsupported"
  | "oversized";

/** One word of a command, as sh-analysis `WordResolution` reports it. */
export type Word =
  | { readonly static: true; readonly text: string }
  | { readonly static: false; readonly reason: WordReason };

/** The command a wrapper chain reaches, or why it cannot be located. */
export type Effective =
  | { readonly static: true; readonly text: string }
  | {
      readonly static: false;
      readonly reason:
        | WordReason
        | "unknown-flag"
        | "embedded-command"
        | "ambiguous-assignment"
        | "replacement-string";
    };

/** One enclosing construct, outermost first. Projected from sh-analysis `CommandContext`. */
export type Construct =
  | { readonly kind: "and"; readonly side: "right" }
  | { readonly kind: "or"; readonly side: "right" }
  | { readonly kind: "pipeline"; readonly stage: number }
  | { readonly kind: "subshell" }
  | { readonly kind: "cmdSubst" }
  | { readonly kind: "procSubst" }
  | { readonly kind: "if"; readonly branch: "then" | "else" | "cond" }
  | { readonly kind: "case" }
  | { readonly kind: "loop"; readonly role: "body" | "cond" }
  | { readonly kind: "function"; readonly names: readonly (string | null)[] }
  | { readonly kind: "background" }
  | { readonly kind: "negated" }
  | { readonly kind: "coproc" };

/** One place in the input where a command runs. */
export type CommandSite = {
  readonly index: number;
  readonly effective: Effective;
  readonly name: string | null;
  readonly wrappers: readonly string[];
  readonly args: readonly Word[];
  readonly argv: readonly Word[];
  readonly assignments: number;
  readonly context: readonly Construct[];
  /** True when this site is cut for the predicate being evaluated (rule-context.md#bounds). */
  readonly truncated: boolean;
};

/** A part of the input sh-analysis could not inventory. */
export type Uncertainty = {
  readonly reason: "opaque-zsh-subscript";
  readonly context: readonly Construct[];
};

/** Facts about where the command runs. Each is null when unknown. */
export type Environment = {
  readonly platform: "darwin" | "linux" | "win32" | null;
  readonly machineClass: string | null;
  readonly worktreeRoot: string | null;
};

/** What a predicate is evaluated against. */
export type Context = {
  readonly site: CommandSite;
  readonly commands: readonly CommandSite[];
  readonly uncertainties: readonly Uncertainty[];
  readonly cwd: string | null;
  readonly environment: Environment;
  /** True when data was cut from `commands` or `uncertainties`. */
  readonly truncated: boolean;
};
