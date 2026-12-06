import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProcessedLog } from "../src/tracking.js";

async function withOriginalLog(run: (logPath: string, sessionPath: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "cass-g6-processed-log-"));
  try {
    await run(join(dir, "processed.log"), join(dir, "source-session.jsonl"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const processedAt = "2026-12-06T02:30:00.000Z";

test("original control: a unique original source session remains a durable processed record", async () => {
  await withOriginalLog(async (logPath, sessionPath) => {
    await writeFile(logPath, JSON.stringify({ sessionPath, processedAt, deltasGenerated: 0 }) + "\n");
    const log = new ProcessedLog(logPath);
    await log.load({ strictRecovery: true });
    expect(log.has(sessionPath)).toBe(true);
    expect(log.get(sessionPath)?.processedAt).toBe(processedAt);
  });
});

test("original trust boundary: duplicate sessionPath must not silently rebind processed source", async () => {
  await withOriginalLog(async (logPath, sessionPath) => {
    const foreign = join(tmpdir(), "foreign-owner.jsonl");
    const raw = `{"sessionPath":${JSON.stringify(foreign)},"sessionPath":${JSON.stringify(sessionPath)},"processedAt":"${processedAt}","deltasGenerated":0}\n`;
    await writeFile(logPath, raw);
    await expect(new ProcessedLog(logPath).load({ strictRecovery: true })).rejects.toThrow();
  });
});

test("original recovery boundary: duplicate pendingOutcomes must not silently erase queued original work", async () => {
  await withOriginalLog(async (logPath, sessionPath) => {
    const raw = `{"sessionPath":${JSON.stringify(sessionPath)},"processedAt":"${processedAt}","deltasGenerated":0,"pendingOutcomes":[{"id":"original-pending-work"}],"pendingOutcomes":[]}\n`;
    await writeFile(logPath, raw);
    await expect(new ProcessedLog(logPath).load({ strictRecovery: true })).rejects.toThrow();
  });
});
