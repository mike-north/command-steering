/** Only a clean Git checkout may reach publication. Reproducible ignored output is allowed. */
import { execFileSync } from "node:child_process";

try {
  // Force untracked reporting so local Git configuration cannot hide new release inputs.
  const status = execFileSync(
    "git",
    ["status", "--porcelain=v1", "--untracked-files=normal"],
    { encoding: "utf8" },
  );
  if (status !== "") {
    console.error(
      `Publication requires a clean Git working tree.\n${status.trimEnd()}`,
    );
    process.exitCode = 1;
  }
} catch (error) {
  console.error(
    "Cannot check the Git working tree for publication.",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
}
