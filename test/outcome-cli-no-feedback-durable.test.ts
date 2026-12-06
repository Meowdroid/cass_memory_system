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

  it("persists the outcome through actual bun cm CLI and replays a keyed retry exactly once", async () => {
    await withTempCassHome(async env => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([createTestBullet({ id: "b-actual-cli" })]), cfg.playbookPath);
      await fs.writeFile(path.join(env.cassMemoryDir, "context-log.jsonl"), JSON.stringify({
        session: "ses_cli_trace_01", workspace: env.home, ruleIds: ["b-actual-cli"],
        timestamp: "2026-12-05T00:00:00.000Z",
      }) + "\n");
      const before = await fs.readFile(cfg.playbookPath, "utf8");
      const args = [process.execPath, path.join(import.meta.dir, "../src/cm.ts"),
        "outcome", "success", "--session", "ses_cli_trace_01",
        "--workspace", env.home, "--request-id", "native-cli-original-episode-01", "--json"];
      const first = Bun.spawnSync(args, { cwd: env.home, stdout: "pipe", stderr: "pipe" });
      expect(first.exitCode).toBe(0);
      const recorded = JSON.parse(first.stdout.toString());
      expect(recorded.success).toBe(true);
      expect(recorded.data.recorded).toBe(true);
      expect(recorded.data.feedbackRecorded).toBe(false);
      const second = Bun.spawnSync(args, { cwd: env.home, stdout: "pipe", stderr: "pipe" });
      expect(second.exitCode).toBe(0);
      const replay = JSON.parse(second.stdout.toString());
      expect(replay.data.outcomeId).toBe(recorded.data.outcomeId);
      const rows = await loadOutcomes(cfg, 10, env.home);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        sessionId: "ses_cli_trace_01", outcome: "success",
        autoGraded: true, rulesUsed: ["b-actual-cli"],
      });
      expect((await loadPlaybook(cfg.playbookPath)).bullets[0].helpfulCount).toBe(0);
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(before);

      const unkeyed = Bun.spawnSync([
        process.execPath, path.join(import.meta.dir, "../src/cm.ts"),
        "outcome", "failure", "--session", "ses_cli_unkeyed_failure",
        "--workspace", env.home, "--errors", "2", "--json",
      ], { cwd: env.home, stdout: "pipe", stderr: "pipe" });
      expect(unkeyed.exitCode).toBe(0);
      const unkeyedResult = JSON.parse(unkeyed.stdout.toString());
      expect(unkeyedResult.success).toBe(true);
      expect(unkeyedResult.data.recorded).toBe(true);
      expect(unkeyedResult.data.feedbackRecorded).toBe(false);
      expect(unkeyedResult.data.outcomeId).not.toBe(recorded.data.outcomeId);
      const bothEvents = await loadOutcomes(cfg, 10, env.home);
      expect(bothEvents).toHaveLength(2);
      expect(bothEvents.some(event => event.id === unkeyedResult.data.outcomeId
        && event.outcome === "failure" && event.errorCount === 2)).toBe(true);
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(before);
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
