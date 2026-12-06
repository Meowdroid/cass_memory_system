import { describe, expect, it } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { outcomeCommand } from "../src/commands/outcome.js";
import { loadOutcomes } from "../src/outcome.js";
import { loadPlaybook, savePlaybook } from "../src/playbook.js";
import { createTestBullet, createTestConfig, createTestPlaybook } from "./helpers/factories.js";
import { withTempCassHome } from "./helpers/temp.js";

async function runNativeOutcome(flags: Parameters<typeof outcomeCommand>[0]) {
  const printed: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => { printed.push(args.map(String).join(" ")); };
  try {
    await outcomeCommand({ ...flags, json: true });
  } finally {
    console.log = original;
  }
  return printed.join("\n");
}

describe("native CLI retains outcome even when shown-only feedback must abstain", () => {
  it("durably records automatically backfilled SUCCESS with source exposure and no helpful vote", async () => {
    await withTempCassHome(async env => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([createTestBullet({ id: "b-shown" })]), cfg.playbookPath);
      await fs.writeFile(path.join(env.cassMemoryDir, "context-log.jsonl"), JSON.stringify({
        task: "verified original engineering task",
        session: "ses_original_success",
        workspace: env.home,
        ruleIds: ["b-shown"],
        timestamp: "2026-12-05T00:00:00.000Z",
      }) + "\n");
      const before = await fs.readFile(cfg.playbookPath, "utf8");
      const result = await runNativeOutcome({
        status: "success", session: "ses_original_success", workspace: env.home,
      });
      const stored = await loadOutcomes(cfg, 20, env.home);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        sessionId: "ses_original_success", outcome: "success", autoGraded: true,
        rulesUsed: ["b-shown"],
      });
      expect(stored[0]?.id).toBeTruthy();
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(before);
      expect((await loadPlaybook(cfg.playbookPath)).bullets[0].helpfulCount).toBe(0);
      expect(result).toContain(stored[0]!.id!);
      expect(result).toContain("feedbackRecorded");
    });
  });

  it("retains a failed original session even with zero matching briefing rules", async () => {
    await withTempCassHome(async env => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([createTestBullet({ id: "b-unrelated" })]), cfg.playbookPath);
      const before = await fs.readFile(cfg.playbookPath, "utf8");
      const result = await runNativeOutcome({
        status: "failure", session: "ses_original_failed", workspace: env.home,
        errors: 2, retries: true,
      });
      const stored = await loadOutcomes(cfg, 10, env.home);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        sessionId: "ses_original_failed", outcome: "failure", rulesUsed: [],
        errorCount: 2, hadRetries: true,
      });
      expect(stored[0]?.id).toBeTruthy();
      expect((await loadPlaybook(cfg.playbookPath)).bullets[0].harmfulCount).toBe(0);
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(before);
      expect(result).toContain(stored[0]!.id!);
    });
  });
});
