/**
 * The rule context, version 1, as celscript rule sources import it.

 */

/**
 * Why a word has no static text. sh-analysis `WordResolutionReason`, plus `oversized` for a
 * static word longer than 4,096 characters, as a predicate that is not prefix-safe sees it.
 * @public
 */
export type WordReason =
  | "expansion"
  | "tilde"
  | "glob"
  | "brace"
  | "locale"
  | "unsupported"
  | "oversized";

/** One word of a command, as sh-analysis `WordResolution` reports it. * @public
 */
export type Word =
  | { readonly static: true; readonly text: string }
  | { readonly static: false; readonly reason: WordReason };

/** The command a wrapper chain reaches, or why it cannot be located. * @public
 */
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

/** One enclosing construct, outermost first. Copied from sh-analysis `CommandContext`. * @public
 */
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

/** One place in the input where a command runs. * @public
 */
export interface CommandSite {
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
}

/** A part of the input sh-analysis could not inventory. * @public
 */
export interface Uncertainty {
  readonly reason: "opaque-zsh-subscript";
  readonly context: readonly Construct[];
}

/** Facts about where the command runs. Each is null when unknown. * @public
 */
export interface Environment {
  readonly platform: "darwin" | "linux" | "win32" | null;
  readonly machineClass: string | null;
  readonly worktreeRoot: string | null;
}

/** What a predicate is evaluated against. * @public
 */
export interface Context {
  readonly site: CommandSite;
  readonly commands: readonly CommandSite[];
  readonly uncertainties: readonly Uncertainty[];
  readonly cwd: string | null;
  readonly environment: Environment;
  /** True when data was cut from `commands` or `uncertainties`. */
  readonly truncated: boolean;
}
