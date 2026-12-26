import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

/** Recognize a lockfile mapping before reading its keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

await test("the lockfile contains one sh-ast version", () => {
  const lock: unknown = parse(
    readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8"),
  );
  assert.ok(isRecord(lock) && isRecord(lock.packages));
  const versions = Object.keys(lock.packages).filter((key) =>
    key.startsWith("sh-ast@"),
  );
  assert.equal(versions.length, 1);
});
