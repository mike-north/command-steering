import { expr } from "@mike-north/celscript-core";
import type { Context } from "../rule-context.ts";

export type { Context };

/**
 * A review-session command of the hunk diff viewer that does not name its repository. Every
 * `hunk session` subcommand except `list` acts on one review, and without `--repo` it can act on
 * another checkout's review.
 */
export default expr<Context>((ctx) => {
  const args = ctx.site.args;
  return (
    ctx.site.name === "hunk" &&
    args.length >= 2 &&
    args[0]?.static === true &&
    args[0].text === "session" &&
    !(args[1]?.static === true && args[1].text === "list") &&
    !args.some(
      (a) => a.static && (a.text === "--repo" || a.text.startsWith("--repo=")),
    )
  );
});
