import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import { loadOutcomes, recordOutcome, type OutcomeRecord } from "../src/outcome.js";
import { savePlaybook, loadPlaybook } from "../src/playbook.js";
import { createTestBullet, createTestConfig, createTestPlaybook } from "./helpers/factories.js";
import { withTempCassHome } from "./helpers/temp.js";

type Scenario = { name: string; mutate: (line: string) => string; auto?: boolean };

const cases: Scenario[] = [
  {
    name: "two opposing top-level outcome verdicts",
    mutate: text => text.replace('"outcome":"success"', '"outcome":"failure","outcome":"success"'),
  },
  {
    name: "escaped alias of the exact same outcome key",
    mutate: text => text.replace('"outcome":"success"', '"outc\\u006fme":"failure","outcome":"success"'),
  },
  {
    name: "two workspace owners in the same signed record",
    mutate: text => text.replace('"workspace":', '"workspace":"C:/foreign-owner","workspace":'),
  },
  {
    name: "explicit auto-grading demotion by duplicate autoGraded key",
    auto: true,
    mutate: text => text.replace('"autoGraded":true', '"autoGraded":true,"autoGraded":false'),
  },
  {
    name: "nested duplicate rule target could redirect its feedback owner",
    mutate: text => text.replace('"ruleId":"b-original1"', '"ruleId":"b-foreign1","ruleId":"b-original1"'),
  },
];

describe("frozen original source ambiguity in native durable CASS outcomes", () => {
  test.each(cases)("$name fails closed rather than taking JSON.parse last-wins", async scenario => {
    await withTempCassHome(async env => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([createTestBullet({
        id: "b-original1", content: "Only source-qualified original records may attribute this memory rule.",
      })]), cfg.playbookPath);
      const prior = await fs.readFile(cfg.playbookPath, "utf8");
      const record = await recordOutcome({
        sessionId: "ses_original_durable_01",
        outcome: "success",
        workspace: env.home,
        rulesUsed: ["b-original1"],
        ...(scenario.auto ? { autoGraded: true } : {}),
      }, cfg);
      const original = JSON.stringify(record);
      const ambiguous = scenario.mutate(original);
      expect(ambiguous).not.toBe(original);
      expect(() => JSON.parse(ambiguous)).not.toThrow();
      await fs.writeFile(record.path, ambiguous + "\n", "utf8");
      // A complete but ambiguous stored record is not a malformed line to
      // silently skip; it must block use and require ledger repair.
      await expect(loadOutcomes(cfg, 20, env.home))
        .rejects.toThrow(/ambiguous|duplicate|corrupt/i);
      const after = await loadPlaybook(cfg.playbookPath);
      expect(after.bullets[0].helpfulCount).toBe(0);
      expect(after.bullets[0].harmfulCount).toBe(0);
      expect(await fs.readFile(cfg.playbookPath, "utf8")).toBe(prior);
    }, "native-json-ambiguity");
  });

  test("valid owner-qualified original JSON log remains readable", async () => {
    await withTempCassHome(async env => {
      const cfg = createTestConfig({ playbookPath: env.playbookPath });
      await savePlaybook(createTestPlaybook([createTestBullet({ id: "b-original1" })]), cfg.playbookPath);
      const record = await recordOutcome({
        sessionId: "ses_original_durable_02", workspace: env.home,
        outcome: "failure", rulesUsed: ["b-original1"], autoGraded: true,
      }, cfg);
      const loaded = await loadOutcomes(cfg, 5, env.home);
      expect(loaded).toHaveLength(1);
      expect(loaded[0]).toMatchObject({
        id: record.id, outcome: "failure", autoGraded: true,
        rulesUsed: ["b-original1"], sessionId: record.sessionId,
      });
    }, "native-json-ambiguity-valid");
  });
});
