import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { reflectOnSession } from "../src/reflect.js";
import { createTestBullet, createTestConfig, createTestDiary, createTestPlaybook } from "./helpers/factories.js";

describe("opt-in original-source audit diagnostics", () => {
  test("reports model omission vs quotation rejection without disclosing source text", async () => {
    const target = createTestBullet({
      id: "b-g5-target",
      source: "learned",
      state: "active",
      maturity: "candidate",
      reasoning: "At the earlier checkpoint, owner PID transition was not reproduced.",
      helpfulCount: 1,
      harmfulCount: 0,
      feedbackEvents: [{ type: "helpful", timestamp: "2026-11-28T00:00:00Z", sessionPath: "/sessions/old.json" }],
      sourceSessions: ["/sessions/old.json"],
      sourceAgents: ["opencode"],
    });
    const diary = createTestDiary({ sessionPath: "/sessions/new.json" });
    const source = "ORIGINAL_SECRET_CANARY observed 4 tests, OK, with a stale receipt owner window.";
    const temporaryHome = mkdtempSync(path.join(tmpdir(), "cass-g5-audit-"));
    const oldHome = process.env.CASS_MEMORY_HOME;
    const oldDiagnostic = process.env.CASS_REFLECT_AUDIT_DIAGNOSTICS;
    const oldNeedle = process.env.CASS_REFLECT_AUDIT_NEEDLE;
    const originalWrite = process.stderr.write;
    let emitted = "";
    let calls = 0;
    try {
      process.env.CASS_MEMORY_HOME = temporaryHome;
      process.env.CASS_REFLECT_AUDIT_DIAGNOSTICS = "1";
      process.env.CASS_REFLECT_AUDIT_NEEDLE = "ORIGINAL_SECRET_CANARY";
      process.stderr.write = ((chunk: any) => {
        emitted += String(chunk);
        return true;
      }) as typeof process.stderr.write;
      const result = await reflectOnSession(
        diary, createTestPlaybook([target]),
        createTestConfig({ prioritizeSourceCorrections: true, maxReflectorIterations: 2 }),
        { generateObject: async <T>() => {
          calls++;
          return { object: { deltas: [{
            type: "replace", bulletId: target.id, newContent: target.content,
            reason: "Audit", provenanceCorrection: {
              newReasoning: "Source disproves the earlier factual limit.",
              evidenceQuote: "A fabricated quotation not present in the source.",
            },
          }] } as T };
        } },
        source,
      );
      expect(calls).toBe(2);
      expect(result.deltas).toHaveLength(0);
      const details = emitted.split("\n")
        .filter((line) => line.startsWith("CASS_REFLECT_AUDIT_DIAGNOSTIC "))
        .map((line) => JSON.parse(line.slice("CASS_REFLECT_AUDIT_DIAGNOSTIC ".length)));
      expect(details.map((event: any) => event.phase)).toEqual(["preflight", "quote-check", "model", "validated", "quote-check", "model", "validated"]);
      expect(details[0]).toMatchObject({
        configured: true, sourceContentPresent: true, auditPasses: 1,
        selectedRuleIds: ["b-g5-target"],
        originalEvidenceContainsNeedle: true, promptEvidenceContainsNeedle: true,
      });
      expect(details[1].checks[0]).toMatchObject({ quoteBounded: true, quoteExactInSource: false, quoteExactInVisiblePrompt: false });
      expect(details[2]).toMatchObject({
        sourceAuditPass: true, proposedCount: 1,
        proposedProvenanceIds: ["b-g5-target"],
      });
      expect(details[3]).toMatchObject({ validatedCount: 0, rejectedBeforeCurator: 1 });
      expect(details[4].checks[0]).toMatchObject({ quoteExactInSource: false });
      expect(details[5]).toMatchObject({ sourceAuditPass: false, proposedCount: 1 });
      expect(details[6]).toMatchObject({ validatedCount: 0, rejectedBeforeCurator: 1 });
      expect(emitted).not.toContain("ORIGINAL_SECRET_CANARY");
      expect(emitted).not.toContain("A fabricated quotation");
      expect(emitted).not.toContain(target.reasoning);
      const saved = readFileSync(path.join(temporaryHome, "g5-source-audit-diagnostics.jsonl"), "utf8");
      expect(saved).toContain("CASS_REFLECT_AUDIT_DIAGNOSTIC ");
      expect(saved).toContain("proposedProvenanceIds");
      expect(saved).not.toContain("ORIGINAL_SECRET_CANARY");
      expect(saved).not.toContain("A fabricated quotation");
      expect(saved).not.toContain(target.reasoning);
    } finally {
      process.stderr.write = originalWrite;
      if (oldHome === undefined) delete process.env.CASS_MEMORY_HOME;
      else process.env.CASS_MEMORY_HOME = oldHome;
      rmSync(temporaryHome, { recursive: true, force: true });
      if (oldDiagnostic === undefined) delete process.env.CASS_REFLECT_AUDIT_DIAGNOSTICS;
      else process.env.CASS_REFLECT_AUDIT_DIAGNOSTICS = oldDiagnostic;
      if (oldNeedle === undefined) delete process.env.CASS_REFLECT_AUDIT_NEEDLE;
      else process.env.CASS_REFLECT_AUDIT_NEEDLE = oldNeedle;
    }
  });
});
