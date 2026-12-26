import { expr } from "@mike-north/celscript-core";
import { matches } from "@mike-north/celscript-core/builtins";
import type { Context } from "../rule-context.ts";

export type { Context };

/**
 * A git command that skips the repository's hooks:
 *
 * - `--no-verify` on any subcommand, or an abbreviation git accepts for it (`--no-veri`,
 *   `--no-verif`);
 * - `-n` on `git commit`, alone or inside a cluster of short options (`-nm`, `-an`). In a cluster,
 *   only options that take no value may come before `n`; in `-mn`, `n` is the commit message.
 *   On other subcommands `-n` means something else (a dry run for `git push`), so it counts only
 *   when `commit` is one of the arguments;
 * - a one-off `core.hooksPath` setting given with `-c`.
 *
 * `commit` and `-n` are looked for anywhere among the arguments, so global options before the
 * subcommand (`git -c x=y commit -n`, `git --no-pager commit -n`) do not hide them.
 */
export default expr<Context>(
  (ctx) =>
    ctx.site.name === "git" &&
    (ctx.site.args.some(
      (a) => a.static && matches(a.text, "^--no-verif?y?$"),
    ) ||
      ctx.site.args.some(
        (a) => a.static && a.text.startsWith("core.hooksPath="),
      ) ||
      (ctx.site.args.some((a) => a.static && a.text === "commit") &&
        ctx.site.args.some(
          (a) => a.static && matches(a.text, "^-[aeiopqsvz]*n"),
        ))),
);
