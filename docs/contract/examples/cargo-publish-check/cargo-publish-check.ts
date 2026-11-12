import { expr } from "@mike-north/celscript-core";
import type { Context } from "../rule-context.ts";

export type { Context };

/**
 * A real `cargo publish`, with or without a `+toolchain` selector in front of the subcommand,
 * and not a `--dry-run`.
 */
export default expr<Context>((ctx) => {
  const args = ctx.site.args;
  const publishFirst =
    args.length >= 1 && args[0]?.static === true && args[0].text === "publish";
  const publishAfterToolchain =
    args.length >= 2 &&
    args[0]?.static === true &&
    args[0].text.startsWith("+") &&
    args[1]?.static === true &&
    args[1].text === "publish";
  return (
    ctx.site.name === "cargo" &&
    (publishFirst || publishAfterToolchain) &&
    !args.some((a) => a.static && a.text === "--dry-run")
  );
});
