import { describe, expect, it } from "bun:test";
import { scoreImplicitFeedback } from "../src/outcome.js";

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

  it("retains helpful auto-outcome signal separately from negative causality safety", () => {
    expect(scoreImplicitFeedback({
      sessionId: "automatic-success",
      outcome: "success",
      rulesUsed: ["b-one"],
      autoGraded: true,
    })?.type).toBe("helpful");
  });
});
