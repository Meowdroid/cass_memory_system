import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { recordOutcome } from "../src/outcome.js";
import { orchestrateReflection } from "../src/orchestrator.js";
import { createTestConfig, createTestPlaybook } from "./helpers/factories.js";
import { createIsolatedEnvironment, cleanupEnvironment } from "./helpers/temp.js";
import { withLlmShim } from "./helpers/llm-shim.js";

async function originalSession(run: (ctx: {
  config: ReturnType<typeof createTestConfig>; session: string; workspace: string;
  reflect: (reviewNote?: string) => Promise<{ processed: number; newPrompts: string[] }>;
  record: (outcome: "success" | "failure", opts?: { automatic?: boolean; foreign?: boolean }) => Promise<void>;
}) => Promise<void>) {
  const env = await createIsolatedEnvironment("late-review-source");
  const old = { home: process.env.HOME, profile: process.env.USERPROFILE, cwd: process.cwd(), model: process.env.CASS_MEMORY_LLM };
  try {
    process.env.HOME = env.home;
    process.env.USERPROFILE = env.home;
    process.env.CASS_MEMORY_LLM = "none";
    process.chdir(env.home);
    writeFileSync(env.playbookPath, yaml.stringify(createTestPlaybook([])));
    const session = path.join(env.home, "sessions", "original-task.jsonl");
    mkdirSync(path.dirname(session), { recursive: true });
    const records = [
      { role: "user", cwd: env.home, content: "Repair a corrupt transaction and prove the error case is actually fixed." },
      { role: "assistant", cwd: env.home, content: "Compiled, but no independent acceptance test was performed yet." },
    ];
    writeFileSync(session, records.map(value => JSON.stringify(value)).join("\n") + "\n");
    const config = createTestConfig({
      playbookPath: env.playbookPath, diaryDir: env.diaryDir,
      cassPath: "/__missing__/cass", validationEnabled: false,
    });
    writeFileSync(env.configPath, JSON.stringify(config));
    const prompts: string[] = [];
    await withLlmShim({ reflector: (prompt: string) => {
      prompts.push(prompt);
      return { deltas: [] };
    } }, async io => {
      const reflect = async () => {
        const start = prompts.length;
        const result = await orchestrateReflection(config, { session, io });
        expect(result.errors).toEqual([]);
        expect(result.autoOutcome?.feedbackApplied ?? 0).toBe(0);
        return { processed: result.sessionsProcessed, newPrompts: prompts.slice(start) };
      };
      const record = async (outcome: "success" | "failure", opts?: { automatic?: boolean; foreign?: boolean }) => {
        await recordOutcome({
          sessionId: opts?.foreign ? path.join(env.home, "sessions", "foreign.jsonl") : session,
          workspace: env.home, outcome, rulesUsed: [],
          ...(opts?.automatic ? { autoGraded: true } : {}),
          notes: opts?.foreign ? "FOREIGN_ORIGINAL_SHOULD_NOT_TRIGGER_REVIEW" : "LATE_ORIGINAL_VERIFIED_TEST_FAILED",
          errorCount: outcome === "failure" ? 2 : 0,
        }, config, opts?.foreign ? "foreign-reviewed-outcome" : opts?.automatic ? "automatic-newer-outcome" : "original-reviewed-failure");
      };
      await run({ config, session, workspace: env.home, reflect, record });
    });
  } finally {
    process.chdir(old.cwd);
    if(old.home === undefined) delete process.env.HOME; else process.env.HOME = old.home;
    if(old.profile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = old.profile;
    if(old.model === undefined) delete process.env.CASS_MEMORY_LLM; else process.env.CASS_MEMORY_LLM = old.model;
    await cleanupEnvironment(env);
  }
}

describe("new explicit native original outcome must reopen its own completed reflection without --force", () => {
  test("one later independent review is reflected on the next native session pass and then remains idempotent", async () => {
    await originalSession(async ({ reflect, record }) => {
      const first = await reflect();
      expect(first.processed).toBe(1);
      expect(first.newPrompts.join("\n")).not.toContain("<reviewed_outcome>");
      await new Promise(resolve => setTimeout(resolve, 15));
      await record("failure");
      const reviewed = await reflect();
      expect(reviewed.processed).toBe(1);
      expect(reviewed.newPrompts.join("\n")).toContain("LATE_ORIGINAL_VERIFIED_TEST_FAILED");
      expect(reviewed.newPrompts.join("\n")).toContain("<reviewed_outcome>");
      const repeated = await reflect();
      expect(repeated.processed).toBe(0);
      expect(repeated.newPrompts).toEqual([]);
    });
  });

  test("a later autoGraded successful guess cannot reopen previously reflected original source", async () => {
    await originalSession(async ({ reflect, record }) => {
      expect((await reflect()).processed).toBe(1);
      await new Promise(resolve => setTimeout(resolve, 15));
      await record("success", { automatic: true });
      const replay = await reflect();
      expect(replay.processed).toBe(0);
      expect(replay.newPrompts).toEqual([]);
    });
  });

  test("a later explicit outcome belonging to a foreign session cannot reopen this original", async () => {
    await originalSession(async ({ reflect, record }) => {
      expect((await reflect()).processed).toBe(1);
      await new Promise(resolve => setTimeout(resolve, 15));
      await record("failure", { foreign: true });
      const replay = await reflect();
      expect(replay.processed).toBe(0);
      expect(replay.newPrompts).toEqual([]);
    });
  });
});
