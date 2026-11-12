import { expr } from "@mike-north/celscript-core";
import type { Context } from "../rule-context.ts";

export type { Context };

/**
 * A git command that skips the repository's hooks: `--no-verify` on any subcommand, or the
 * short `-n` on `git commit`, where it means the same thing. On other subcommands `-n` means
 * something else (a dry run for `git push`), so it only counts after `commit`.
 */
export default expr<Context>(
  (ctx) =>
    ctx.site.name === "git" &&
    (ctx.site.args.some((a) => a.static && a.text === "--no-verify") ||
      (ctx.site.args.length >= 1 &&
        ctx.site.args[0]?.static === true &&
        ctx.site.args[0].text === "commit" &&
        ctx.site.args.some((a) => a.static && a.text === "-n"))),
);
