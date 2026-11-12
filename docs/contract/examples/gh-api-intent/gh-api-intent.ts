import { expr } from "@mike-north/celscript-core";
import type { Context } from "../rule-context.ts";

export type { Context };

/** A raw GitHub API call through the gh CLI: `gh api …`, including `gh api graphql`. */
export default expr<Context>(
  (ctx) =>
    ctx.site.name === "gh" &&
    ctx.site.args.length >= 1 &&
    ctx.site.args[0]?.static === true &&
    ctx.site.args[0].text === "api",
);
