import { expr } from "@mike-north/celscript-core";
import type { Context } from "../rule-context.ts";

export type { Context };

/** Require the repository argument for repository-specific hunk session commands. */
export default expr<Context>(
  (ctx) =>
    ctx.site.name === "hunk" &&
    ctx.site.args.length >= 2 &&
    ctx.site.args[0]?.static === true &&
    ctx.site.args[0].text === "session" &&
    !(ctx.site.args[1]?.static === true && ctx.site.args[1].text === "list") &&
    !ctx.site.args.some(
      (a) => a.static && (a.text === "--repo" || a.text.startsWith("--repo=")),
    ),
);
