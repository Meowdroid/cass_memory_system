import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { orchestrateReflection } from "../src/orchestrator.js";
import { loadOutcomes, recordOutcome } from "../src/outcome.js";
import { loadPlaybook } from "../src/playbook.js";
import { createTestBullet, createTestConfig, createTestPlaybook } from "./helpers/factories.js";
import { createIsolatedEnvironment, cleanupEnvironment } from "./helpers/temp.js";
import { withLlmShim } from "./helpers/llm-shim.js";

describe("explicit late outcome revision must not become a duplicate original experiment", () => {
  test("native --force re-examines a completed original after explicit review but does not auto-grade previously seen rules", async () => {
    const env = await createIsolatedEnvironment("late-reviewed-original");
    const beforeEnv = {
      home: process.env.HOME, userprofile: process.env.USERPROFILE,
      model: process.env.CASS_MEMORY_LLM, cwd: process.cwd(),
    };
    try {
      process.env.HOME = env.home;
      process.env.USERPROFILE = env.home;
      process.env.CASS_MEMORY_LLM = "none";
      process.chdir(env.home);
      const id = "b-force1";
      writeFileSync(env.playbookPath, yaml.stringify(createTestPlaybook([
        createTestBullet({ id, content: "Do not treat a build success as equivalent to a passing original test suite." }),
      ])));
      const session = path.join(env.home, "sessions", "original-candidate.jsonl");
      mkdirSync(path.dirname(session), { recursive: true });
      writeFileSync(session, [
        { role: "user", cwd: env.home,
          content: "Use b-force1 to check a source correction. The compiler succeeds, but verify the actual original test receipt before declaring it fixed." },
        { role: "assistant", cwd: env.home,
          content: "The source compiles, but I did not run the original integration checks. The work is unverified. No source-qualified helpful or harmful judgement is available." },
      ].map(row => JSON.stringify(row)).join("\n") + "\n");
      const config = createTestConfig({
        playbookPath: env.playbookPath, diaryDir: env.diaryDir,
        cassPath: "/__missing__/cass", validationEnabled: false,
      });
      writeFileSync(env.configPath, JSON.stringify(config));
      const originalPrompts: string[] = [];
      await withLlmShim({ reflector: (prompt: string) => {
        originalPrompts.push(prompt);
        return { deltas: [] };
      } }, async io => {
        const first = await orchestrateReflection(config, { session, io });
        expect(first.errors).toEqual([]);
        expect(first.sessionsProcessed).toBe(1);
        expect(first.autoOutcome?.feedbackApplied ?? 0).toBe(0);
      });
      expect(originalPrompts.join("\n")).not.toContain("<reviewed_outcome>");
      const initial = await loadOutcomes(config, 10, env.home, session);
      expect(initial).toHaveLength(1);
      expect(initial[0]).toMatchObject({ sessionId: session, autoGraded: true });

      const correction = await recordOutcome({
        sessionId: session, workspace: env.home, rulesUsed: [],
        outcome: "failure", notes: "LATE_REVIEW_REPORTS_TWO_ORIGINAL_TEST_FAILURES",
        errorCount: 2, hadRetries: true,
      }, config, "late-review-frozen-original-v1");

      const reviewedPrompts: string[] = [];
      await withLlmShim({ reflector: (prompt: string) => {
        reviewedPrompts.push(prompt);
        // Deliberately attempt to award a vote by reprocessing the original:
        // a forced re-read of the same source cannot count as new evidence.
        return { deltas: [{ type: "helpful", bulletId: id }] };
      } }, async io => {
        const ordinary = await orchestrateReflection(config, { session, io });
        expect(ordinary.errors).toEqual([]);
        expect(ordinary.sessionsProcessed).toBe(0);
        expect(reviewedPrompts).toHaveLength(0);

        const forced = await orchestrateReflection(config, { session, force: true, io });
        expect(forced.errors).toEqual([]);
        expect(forced.sessionsProcessed).toBe(1);
        expect(forced.autoOutcome?.feedbackApplied ?? 0).toBe(0);
        expect(reviewedPrompts.length).toBeGreaterThan(0);
        expect(reviewedPrompts.every(prompt => prompt.includes("<reviewed_outcome>"))).toBe(true);
        for (const prompt of reviewedPrompts) {
          const block = prompt.split("<reviewed_outcome>")[1]?.split("</reviewed_outcome>")[0] ?? "";
          expect(block).toContain("outcome: failure");
          expect(block).toContain("LATE_REVIEW_REPORTS_TWO_ORIGINAL_TEST_FAILURES");
          expect(block).toContain("unverified");
          const sourceBlock = prompt.split("<session_evidence>")[1]?.split("</session_evidence>")[0] ?? "";
          expect(sourceBlock).not.toContain("LATE_REVIEW_REPORTS_TWO_ORIGINAL_TEST_FAILURES");
        }
      });
      const saved = await loadPlaybook(env.playbookPath);
      const unchanged = saved.bullets.find(b => b.id === id)!;
      expect(unchanged.helpfulCount).toBe(0);
      expect(unchanged.harmfulCount).toBe(0);
      expect(unchanged.feedbackEvents).toEqual([]);
      const events = await loadOutcomes(config, 50, env.home, session);
      expect(events.some(event => event.id === correction.id && event.autoGraded !== true)).toBe(true);
      expect(events.every(event => event.sessionId === session)).toBe(true);
      expect(readFileSync(session, "utf8")).toContain("The compiler succeeds");
    } finally {
      process.chdir(beforeEnv.cwd);
      if (beforeEnv.home === undefined) delete process.env.HOME;
      else process.env.HOME = beforeEnv.home;
      if (beforeEnv.userprofile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = beforeEnv.userprofile;
      if (beforeEnv.model === undefined) delete process.env.CASS_MEMORY_LLM;
      else process.env.CASS_MEMORY_LLM = beforeEnv.model;
      await cleanupEnvironment(env);
    }
  });
});
