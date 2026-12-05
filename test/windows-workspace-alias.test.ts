import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveGitRoot, resolveRepoDir } from "../src/utils.js";
import { canonicalWorkspacePath, workspaceMatches } from "../src/workspace.js";
import { withTempGitRepo } from "./helpers/git.js";

/**
 * Git for Windows expands the 8.3 RUNNER~1 home to runneradmin while Bun's
 * os.tmpdir() and realpathSync can preserve the short name. A Git checkout
 * must not lose its rules or scope simply because the two aliases differ.
 */
describe("Native Windows Git alias workspace identity", () => {
  test("returns the caller-visible root, not Git's different 8.3 path spelling", async () => {
    await withTempGitRepo(async (repo) => {
      const actual = await resolveGitRoot(repo);
      expect(actual).toBe(path.resolve(repo));
      expect(workspaceMatches(actual!, repo)).toBe(true);
      expect(await resolveRepoDir(repo)).toBe(path.join(repo, ".cass"));
    }, "cass-win-git-alias");
  });

  test("recovers root from nested workspace with same caller alias", async () => {
    await withTempGitRepo(async (repo) => {
      const nested = path.join(repo, "src", "feature");
      await fs.mkdir(nested, { recursive: true });
      const actual = await resolveGitRoot(nested);
      expect(actual).toBe(path.resolve(repo));
      expect(canonicalWorkspacePath(actual!)).toBe(canonicalWorkspacePath(repo));
      expect(await resolveRepoDir(nested)).toBe(path.join(repo, ".cass"));
    }, "cass-win-nested-alias");
  });
});
