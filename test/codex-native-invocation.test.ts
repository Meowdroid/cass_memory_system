import { describe, expect, it } from "bun:test";
import path from "node:path";
import { buildCliInvocation } from "../src/llm.js";

describe("Codex native subprocess argv", () => {
  const flags = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--ignore-user-config"];
  for (const cmd of ["codex", path.join(process.cwd(), "codex.exe")]) {
    it("uses exec and forwards model literally: " + cmd, () => {
      expect(buildCliInvocation(cmd, "model $(not-a-shell)")).toEqual([cmd, ...flags, "--model", "model $(not-a-shell)"]);
      expect(buildCliInvocation(cmd, "default")).toEqual([cmd, ...flags]);
    });
  }
  it("preserves other provider invocation patterns", () => {
    expect(buildCliInvocation("claude", "default")).toEqual(["claude", "-p", "--strict-mcp-config"]);
    expect(buildCliInvocation("gemini", "model")).toEqual(["gemini", "--model", "model"]);
    expect(buildCliInvocation("custom")).toEqual(["custom"]);
  });
});
