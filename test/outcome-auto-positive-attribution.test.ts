import { describe, expect, it } from "bun:test";
import fs from "node:fs/promises";
import { applyOutcomeFeedback, loadOutcomes, recordOutcome, scoreImplicitFeedback, type OutcomeRecord } from "../src/outcome.js";
import { loadPlaybook, savePlaybook } from "../src/playbook.js";
import { createTestBullet, createTestConfig, createTestPlaybook } from "./helpers/factories.js";
import { withTempCassHome } from "./helpers/temp.js";

// Preregistered before editing production source: success after seeing a
// suggested rule is not evidence that this particular rule caused success.
describe("automatic shown-only success cannot manufacture positive rule credit", () => {
  it("abstains from helpful AND harmful auto scoring irrespective of outcome, count or exposure keys", () => {
    const exposure = [{ ruleId: "b-shown", recordKeys: [`te1:${"a".repeat(64)}`] }];
    for (const outcome of ["success", "failure", "mixed", "partial"] as const) {
      for (const transcriptEvidence of [undefined, exposure]) {
        expect(scoreImplicitFeedback({
          sessionId: "original-native-task", outcome,
          rulesUsed: ["b-shown"], autoGraded: true, transcriptEvidence,
          durationSec: 100, sentiment: "positive", errorCount: 0,
        })).toBeNull();
      }
    }
    expect(scoreImplicitFeedback({
      sessionId: "native-task", outcome: "success", rulesUsed: ["b-shown"],
      autoGraded: false,
    })?.type).toBe("helpful");
    expect(scoreImplicitFeedback({
      sessionId: "native-task", outcome: "failure", rulesUsed: ["b-shown"],
      autoGraded: false,
    })?.type).toBe("harmful");
  });

  it("retains original automatic session outcome and exposure evidence for future reflection", async () => {
    await withTempCassHome(async env => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([createTestBullet({ id: "b-shown" })]), cfg.playbookPath);
      const before = await fs.readFile(cfg.playbookPath, "utf8");
      const input = {
        sessionId: "original-native-session-1",
        outcome: "success" as const,
        rulesUsed: ["b-shown"],
        autoGraded: true,
        workspace: env.home,
        transcriptEvidence: [{ ruleId: "b-shown", recordKeys: [`te1:${"c".repeat(64)}`] }],
      };
      const saved = await recordOutcome(input, cfg);
      const stored = await loadOutcomes(cfg, 10, env.home);
      expect(stored).toHaveLength(1);
      expect(stored[0]?.id).toBe(saved.id);
      expect(stored[0]?.autoGraded).toBe(true);
      expect(stored[0]?.transcriptEvidence).toEqual(input.transcriptEvidence);
      expect((await applyOutcomeFeedback(stored, cfg)).applied).toBe(0);
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(before);
    });
  });

  it("records no fabricated positive vote on a real playbook while explicit feedback still works", async () => {
    await withTempCassHome(async env => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([
        createTestBullet({ id: "b-shown" }),
        createTestBullet({ id: "b-unrelated" }),
      ]), cfg.playbookPath);
      const before = await fs.readFile(cfg.playbookPath, "utf8");
      const automatic: OutcomeRecord = {
        sessionId: "native-original-task", outcome: "success",
        rulesUsed: ["b-shown", "b-unrelated"], autoGraded: true,
        transcriptEvidence: [{ ruleId: "b-shown", recordKeys: [`te1:${"b".repeat(64)}`] }],
        workspace: env.home, recordedAt: "2026-12-06T00:00:00Z", path: env.playbookPath,
      };
      expect(await applyOutcomeFeedback(automatic, cfg, env.home)).toEqual({ applied: 0, missing: [] });
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(before);
      const explicit: OutcomeRecord = {
        ...automatic, sessionId: "reviewed-applied-rule", autoGraded: false,
        transcriptEvidence: undefined, rulesUsed: ["b-shown"],
      };
      expect(await applyOutcomeFeedback(explicit, cfg, env.home)).toEqual({ applied: 1, missing: [] });
      const [shown, unrelated] = (await loadPlaybook(cfg.playbookPath)).bullets;
      expect(shown.helpfulCount).toBe(1);
      expect(unrelated.helpfulCount).toBe(0);
      expect(unrelated.feedbackEvents).toHaveLength(0);
    });
  });
});
