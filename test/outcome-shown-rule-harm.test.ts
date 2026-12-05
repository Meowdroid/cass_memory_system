import { describe, expect, it } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canonicalStoragePath } from "../src/utils.js";
import { applyOutcomeFeedback, scoreImplicitFeedback, type OutcomeRecord } from "../src/outcome.js";
import { loadPlaybook, savePlaybook } from "../src/playbook.js";
import { createTestBullet, createTestConfig, createTestPlaybook } from "./helpers/factories.js";
import { withTempCassHome } from "./helpers/temp.js";

describe("Native learning cannot blame a rule merely shown in a failed task", () => {
  it("refuses implicit harmful feedback for one displayed rule on actual failure", () => {
    expect(scoreImplicitFeedback({
      sessionId: "original-agent-failed-after-retrieval",
      outcome: "failure",
      rulesUsed: ["b-owner-diagnostics"],
      autoGraded: true,
    })).toBeNull();
  });

  it("refuses implicit harmful feedback for two displayed rules even with source-exposure evidence", () => {
    expect(scoreImplicitFeedback({
      sessionId: "native-recovery-failed",
      outcome: "failure",
      rulesUsed: ["b-owner-diagnostics", "b-provenance"],
      transcriptEvidence: [{
        ruleId: "b-owner-diagnostics",
        recordKeys: [`te1:${"a".repeat(64)}`],
      }],
      autoGraded: true,
      errorCount: 4,
      hadRetries: true,
    })).toBeNull();
  });

  it("refuses implicit harmful feedback for non-failure with noisy observed errors", () => {
    expect(scoreImplicitFeedback({
      sessionId: "mixed-cass-context",
      outcome: "mixed",
      rulesUsed: ["b-one"],
      autoGraded: true,
      errorCount: 4,
      hadRetries: true,
      sentiment: "negative",
    })).toBeNull();
  });

  it("retains explicitly supplied manual negative feedback with small-N rules", () => {
    expect(scoreImplicitFeedback({
      sessionId: "explicit-manual-review",
      outcome: "failure",
      rulesUsed: ["b-explicit-bug"],
    })?.type).toBe("harmful");
  });

  it("does not falsely credit displayed rules after automatic success", () => {
    expect(scoreImplicitFeedback({
      sessionId: "automatic-success",
      outcome: "success",
      rulesUsed: ["b-one"],
      autoGraded: true,
    })).toBeNull();
    expect(scoreImplicitFeedback({
      sessionId: "explicit-accepted-rule",
      outcome: "success",
      rulesUsed: ["b-one"],
    })?.type).toBe("helpful");
  });
});

describe("Durable native negative feedback must be explicitly attributed", () => {
  it("preserves the playbook for an automatically shown failed rule while manual review still records harm", async () => {
    await withTempCassHome(async (env) => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([createTestBullet({ id: "b-shown" })]), cfg.playbookPath);
      const before = await fs.readFile(cfg.playbookPath, "utf8");

      const outcome: OutcomeRecord = {
        sessionId: "failed-original-native-task",
        outcome: "failure",
        rulesUsed: ["b-shown"],
        autoGraded: true,
        workspace: env.home,
        recordedAt: "2026-12-05T19:30:00.000Z",
        path: env.playbookPath,
      };
      expect(await applyOutcomeFeedback(outcome, cfg, env.home)).toEqual({
        applied: 0,
        missing: [],
      });
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(before);

      const reviewed: OutcomeRecord = {
        ...outcome,
        autoGraded: undefined,
        sessionId: "confirmed-harmful-rule-reviewed",
      };
      expect((await applyOutcomeFeedback(reviewed, cfg, env.home)).applied).toBe(1);
      const bullet = (await loadPlaybook(cfg.playbookPath)).bullets[0];
      expect(bullet.harmfulCount).toBe(1);
      expect(bullet.helpfulCount).toBe(0);
    });
  });
});

describe("Native canonical outcome owner path across filesystem aliases", () => {
  it("preserves the file-address while canonicalizing the real parent directory", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cass-owner-alias-"));
    try {
      const createdParent = await fs.realpath(root);
      const expected = path.join(createdParent, "future-playbook.yaml");
      expect(canonicalStoragePath(path.join(root, "future-playbook.yaml"))).toBe(expected);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
