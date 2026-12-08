import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { verifiedOriginalEvidenceQuote, reflectOnSession } from "../src/reflect.js";
import { reflectorSessionEvidence } from "../src/llm.js";
import { createTestBullet, createTestConfig, createTestDiary, createTestPlaybook } from "./helpers/factories.js";

const sourceQuote = "Verified original Windows tests:\r\n  Ran 4 tests, OK;\r\n  REAL_STALE_RECEIPT_WINDOW_CONFIRMED.";
const modelQuote = "Verified original Windows tests: Ran 4 tests, OK; REAL_STALE_RECEIPT_WINDOW_CONFIRMED.";

describe("source-bound whitespace-only original evidence", () => {
  test("locates exact original bytes, never hashes model reflowed whitespace", () => {
    const config = createTestConfig();
    expect(verifiedOriginalEvidenceQuote(sourceQuote, modelQuote, config)).toBe(sourceQuote);
    expect(verifiedOriginalEvidenceQuote(sourceQuote, sourceQuote, config)).toBe(sourceQuote);
  });

  test("refuses changed words, numbers, punctuation, hidden text, short and oversized quotes", () => {
    const config = createTestConfig();
    for (const forged of [
      modelQuote.replace("4 tests", "5 tests"),
      modelQuote.replace("OK;", "OK!"),
      modelQuote.replace("REAL_STALE", "FAKE_STALE"),
      "Ran 4 tests",
      "X".repeat(1001),
    ]) {
      expect(verifiedOriginalEvidenceQuote(sourceQuote, forged, config)).toBeUndefined();
    }
    const oversized = "Test original output:" + " ".repeat(1500) + "Ran 4 tests, OK.";
    expect(verifiedOriginalEvidenceQuote(oversized,
      "Test original output: Ran 4 tests, OK.", config)).toBeUndefined();

    // A quote in the original that is outside the model-visible evidence
    // cannot be used to justify a correction.
    const shortWindow = createTestConfig({
      diaryMaxInputChars: 900,
      reflectorSourceMaxChars: 900,
      diaryMiddleScanChars: 100,
    });
    const source = "A".repeat(10000) + sourceQuote + "Z".repeat(10000);
    expect(reflectorSessionEvidence(source, shortWindow)).not.toContain("REAL_STALE_RECEIPT_WINDOW_CONFIRMED");
    expect(verifiedOriginalEvidenceQuote(source, modelQuote, shortWindow)).toBeUndefined();
  });

  test("actual reflected delta binds SHA256 to visible literal source span", async () => {
    const original = "/sessions/old-original.json";
    const fresh = "/sessions/new-independent.json";
    const b = createTestBullet({
      id: "b-g5-rationale",
      content: "Use OS locks for exclusion and PID receipts for diagnostics.",
      reasoning: "The stale-PID owner window had not been observed at the prior checkpoint.",
      state: "active", maturity: "candidate",
      helpfulCount: 1, harmfulCount: 0,
      feedbackEvents: [{ type: "helpful", timestamp: "2026-11-28T00:00:00Z", sessionPath: original }],
      sourceSessions: [original], sourceAgents: ["opencode"],
    });
    let passes = 0;
    const r = await reflectOnSession(
      createTestDiary({ sessionPath: fresh }),
      createTestPlaybook([b]),
      createTestConfig({ prioritizeSourceCorrections: true, maxReflectorIterations: 2 }),
      { generateObject: async <T>() => {
        passes++;
        return { object: { deltas: passes === 1 ? [{
          type: "replace", bulletId: b.id, newContent: b.content,
          reason: "Independently observed original result",
          provenanceCorrection: {
            newReasoning: "The later original Windows test observed exactly this one previously unverified gap.",
            evidenceQuote: modelQuote,
          },
        }] : [] } as T };
      }},
      sourceQuote,
    );
    expect(passes).toBe(2);
    expect(r.failure).toBeUndefined();
    expect(r.deltas).toHaveLength(1);
    expect(r.deltas[0].type).toBe("replace");
    if (r.deltas[0].type === "replace") {
      expect(r.deltas[0].provenanceCorrection?.evidenceSha256)
        .toBe(createHash("sha256").update(sourceQuote, "utf8").digest("hex"));
      expect(r.deltas[0].provenanceCorrection?.sourceSession).toBe(fresh);
      expect(r.deltas[0].newContent).toBe(b.content);
    }
  });
});
