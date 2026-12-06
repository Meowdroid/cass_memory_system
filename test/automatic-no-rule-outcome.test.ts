import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { orchestrateReflection } from "../src/orchestrator.js";
import { classifySessionOutcome, loadOutcomes } from "../src/outcome.js";
import { createTestConfig, createTestDiary, createTestPlaybook } from "./helpers/factories.js";
import { createIsolatedEnvironment, cleanupEnvironment } from "./helpers/temp.js";
import { withLlmShim } from "./helpers/llm-shim.js";
import { getProcessedLogPath, ProcessedLog } from "../src/tracking.js";
import { expandPath } from "../src/utils.js";

describe("original automatic outcomes exist even without a rule in context", () => {
  test("native classifier retains an explicit failed diary with no rule exposure", () => {
    const diary = createTestDiary({
      status: "failure",
      sessionPath: "/tmp/original-work-no-rules.jsonl",
      challenges: ["Actual engineering test failure"],
    });
    expect(classifySessionOutcome(
      "Original test runner failed twice. Failed because the lock was held; retrying.",
      diary,
      [],
    )).toMatchObject({
      sessionId: diary.sessionPath,
      outcome: "failure",
      rulesUsed: [],
      autoGraded: true,
    });
  });

  test("native reflection of one real source session without any rules durably writes its outcome exactly once", async () => {
    const env = await createIsolatedEnvironment("no-rule-original");
    const prev = {
      home: process.env.HOME,
      profile: process.env.USERPROFILE,
      model: process.env.CASS_MEMORY_LLM,
      cwd: process.cwd(),
    };
    try {
      process.env.HOME = env.home;
      process.env.USERPROFILE = env.home;
      process.env.CASS_MEMORY_LLM = "none";
      process.chdir(env.home);
      writeFileSync(env.playbookPath, yaml.stringify(createTestPlaybook([])));
      const session = path.join(env.home, "sessions", "original-failed-investigation.jsonl");
      mkdirSync(path.dirname(session), { recursive: true });
      const messages = [
        { role: "user", cwd: env.home,
          content: "Investigate an OS-lock conflict in a native engineering repository. Independently run the existing acceptance tests and report only results supported by output." },
        { role: "assistant", cwd: env.home,
          content: "The original test suite failed twice while a concurrent owner retained the OS lock. The retry did not acquire the lock. The defect remains unresolved. No previous memory rule was retrieved or used." },
      ];
      writeFileSync(session, messages.map(m => JSON.stringify(m)).join("\n") + "\n");
      const config = createTestConfig({
        playbookPath: env.playbookPath,
        diaryDir: env.diaryDir,
        cassPath: "/__missing__/cass",
        validationEnabled: false,
      });
      writeFileSync(env.configPath, JSON.stringify(config));
      await withLlmShim({ reflector: { deltas: [] } }, async io => {
        const first = await orchestrateReflection(config, { session, io });
        expect(first.errors).toEqual([]);
        expect(first.sessionsProcessed).toBe(1);
        expect(first.autoOutcome?.outcomesRecorded).toBe(1);
        expect(first.autoOutcome?.feedbackApplied ?? 0).toBe(0);
        const outcomes = await loadOutcomes(config, 10, env.home);
        expect(outcomes).toHaveLength(1);
        expect(outcomes[0]).toMatchObject({
          sessionId: session,
          rulesUsed: [],
          autoGraded: true,
        });
        expect(outcomes[0].outcome).toMatch(/^(success|failure|partial|mixed)$/);
        expect(readFileSync(env.playbookPath, "utf8")).not.toContain("feedbackEvents:\n  -");
        expect(existsSync(expandPath(getProcessedLogPath()))).toBe(true);
        const log = new ProcessedLog(expandPath(getProcessedLogPath()));
        await log.load();
        expect(log.get(session)?.pendingOutcomes).toEqual([]);

        const again = await orchestrateReflection(config, { session, io });
        expect(again.errors).toEqual([]);
        expect(again.sessionsProcessed).toBe(0);
        expect(again.autoOutcome?.outcomesRecorded ?? 0).toBe(0);
        expect(await loadOutcomes(config, 10, env.home)).toEqual(outcomes);
      });
    } finally {
      process.chdir(prev.cwd);
      if (prev.home === undefined) delete process.env.HOME;
      else process.env.HOME = prev.home;
      if (prev.profile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prev.profile;
      if (prev.model === undefined) delete process.env.CASS_MEMORY_LLM;
      else process.env.CASS_MEMORY_LLM = prev.model;
      await cleanupEnvironment(env);
    }
  });
});
