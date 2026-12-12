import { describe, expect, it } from "bun:test";
import path from "node:path";
import { buildCliInvocation } from "../src/llm.js";
import { ConfigSchema } from "../src/types.js";

describe("Codex native subprocess argv", () => {
  const flags = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--ignore-user-config"];
  for (const cmd of ["codex", path.join(process.cwd(), "codex.exe")]) {
    it("uses exec and forwards model literally: " + cmd, () => {
      expect(buildCliInvocation(cmd, "model $(not-a-shell)")).toEqual([cmd, ...flags, "--model", "model $(not-a-shell)"]);
      expect(buildCliInvocation(cmd, "default")).toEqual([cmd, ...flags]);
    });
  }
  it("passes medium effort through native Codex as one literal, non-shell config argument", () => {
    for (const cmd of ["codex", path.join(process.cwd(), "codex.exe")]) {
      expect(buildCliInvocation(cmd, "gpt-6-luna", "medium")).toEqual([
        cmd, ...flags, "--model", "gpt-6-luna", "-c", 'model_reasoning_effort="medium"',
      ]);
      expect(buildCliInvocation(cmd, "default", "high")).toEqual([
        cmd, ...flags, "-c", 'model_reasoning_effort="high"',
      ]);
    }
  });
  it("fails closed for unsupported CLI and invalid effort", () => {
    for (const cmd of ["claude", "gemini", "custom"]) {
      expect(() => buildCliInvocation(cmd, "default", "medium")).toThrow("requires the native Codex");
    }
    expect(() => buildCliInvocation("codex", "default", 'medium" --unsafe')).toThrow("Invalid cliReasoningEffort");
    expect(() => ConfigSchema.parse({ provider: "cli", cliReasoningEffort: "medium" })).not.toThrow();
    expect(() => ConfigSchema.parse({ provider: "cli", cliReasoningEffort: 'medium" --unsafe' })).toThrow();
  });
  it("preserves other provider invocation patterns", () => {
    expect(buildCliInvocation("claude", "default")).toEqual(["claude", "-p", "--strict-mcp-config"]);
    expect(buildCliInvocation("gemini", "model")).toEqual(["gemini", "--model", "model"]);
    expect(buildCliInvocation("custom")).toEqual(["custom"]);
  });
});
