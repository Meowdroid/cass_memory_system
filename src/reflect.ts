import { z } from "zod";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { type LLMIO, REFLECTOR_PLAYBOOK_CHARS, reflectorSessionEvidence, resolveEffectiveLLMConfig, runReflector, usesJsonModeFallback } from "./llm.js";
import type { OutcomeRecord } from "./outcome.js";
import { extractRuleIdsFromTranscript } from "./outcome.js";
import { getActiveBullets, isAntiPattern } from "./playbook.js";
import {
  BulletKindEnum,
  BulletScopeEnum,
  BulletTypeEnum,
  type CassHit,
  type Config,
  type DecisionLogEntry,
  type DiaryEntry,
  HarmfulReasonEnum,
  type Playbook,
  type PlaybookBullet,
  type PlaybookDelta,
} from "./types.js";
import { extractKeywords, log, now, ruleTextKey, scoreLexicalRelevance } from "./utils.js";
import { ruleInterpretationKey, ruleScopeKey } from "./workspace.js";

// --- Helper: Summarize Playbook for Prompt ---

export function formatBulletsForPrompt(bullets: PlaybookBullet[], diary?: DiaryEntry): string {
  if (bullets.length === 0) return "(Playbook is empty)";
  const active = getActiveBullets({ bullets });
  if (active.length === 0) return "(Playbook contains no current rules)";

  const rows = active.map((bullet, index) => {
    const icon = bullet.maturity === "proven" ? "★" : bullet.maturity === "established" ? "●" : "○";
    const selector = bullet.scope === "workspace" ? bullet.workspace : bullet.scopeKey;
    const scope = `${bullet.scope}${selector ? `:${selector}` : ""}`;
    const header = `### ${bullet.category || "uncategorized"}\n`;
    const role = isAntiPattern(bullet) ? "Pitfall to avoid: " : "";
    const line = `- [${bullet.id}] ${icon} ${role}${bullet.content} (${bullet.helpfulCount}+ / ${bullet.harmfulCount}-; state=${bullet.state}; maturity=${bullet.maturity}; scope=${scope})\n`;
    return { bullet, index, header, line };
  });
  const headers = new Set(rows.map(row => row.header));
  const fullLength = rows.reduce((n, row) => n + row.line.length, 0)
    + [...headers].reduce((n, header) => n + header.length + 1, 0);
  const partial = fullLength > REFLECTOR_PLAYBOOK_CHARS;
  const note = partial ? "(Selected rules from a larger playbook.)\n\n" : "";
  let remaining = REFLECTOR_PLAYBOOK_CHARS - note.length;
  let candidates = rows;

  if (partial) {
    // Keep complete rules, including scope and ID. A head/tail slice can
    // hide every relevant rule in the middle or split a directive in half.
    candidates = rows.filter(row => row.header.length + 1 + row.line.length <= remaining);
    if (diary) {
      const query = [...diary.keyLearnings, ...diary.decisions, ...diary.challenges,
        ...diary.preferences, ...diary.accomplishments, ...diary.tags, ...diary.searchAnchors].join(" ");
      const mentioned = new Set(extractRuleIdsFromTranscript(query));
      // Rank occurrences independently, including legacy entries that share an ID.
      const scores = scoreLexicalRelevance(candidates.map(({ bullet, index }) => ({
        id: String(index), content: bullet.content, tags: [bullet.category, ...bullet.tags],
      })), extractKeywords(query));
      candidates.sort((a, b) =>
        Number(mentioned.has(b.bullet.id.toLowerCase())) - Number(mentioned.has(a.bullet.id.toLowerCase()))
        || (scores.get(String(b.index)) ?? 0) - (scores.get(String(a.index)) ?? 0)
        || a.index - b.index);
    }
  }

  const groups = new Map<string, typeof rows>();
  const selected: typeof rows = [];
  for (const row of candidates) {
    const { header, line } = row;
    const group = groups.get(header);
    const cost = line.length + (group ? 0 : header.length + 1);
    if (cost > remaining) continue;
    remaining -= cost;
    selected.push(row);
    if (group) group.push(row);
    else groups.set(header, [row]);
  }
  if (groups.size === 0) return "(Playbook contains rules, but none fit in the reflection prompt.)";
  // Existing directives keep their original selection priority and budget.
  // Include only complete, bounded stored rationales in the spare capacity.
  for (const row of selected) {
    const rationale = row.bullet.reasoning?.trim().replace(/\s+/g, " ");
    if (!rationale || rationale.length > 600) continue;
    const quoted = rationale.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    if (quoted.length > 800) continue;
    const extra = '  Stored rationale (unverified): ' + quoted + "\n";
    if (extra.length > remaining) continue;
    remaining -= extra.length;
    row.line += extra;
  }
  return note + [...groups].map(([header, entries]) => header + entries.map(row => row.line).join("") + "\n").join("");
}

// --- Helper: Summarize Diary for Prompt ---

export function formatDiaryForPrompt(diary: DiaryEntry): string {
  const lines = [];
  lines.push(`## Session Overview`);
  lines.push(`- Path: ${diary.sessionPath}`);
  lines.push(`- Agent: ${diary.agent}`);
  lines.push(`- Workspace: ${diary.workspace || "unknown"}`);
  lines.push(`- Status: ${diary.status}`);
  lines.push(`- Timestamp: ${diary.timestamp}`);

  if (diary.accomplishments && diary.accomplishments.length > 0) {
    lines.push(`\n## Accomplishments`);
    diary.accomplishments.forEach((a) => lines.push(`- ${a}`));
  }

  if (diary.decisions && diary.decisions.length > 0) {
    lines.push(`\n## Decisions Made`);
    diary.decisions.forEach((d) => lines.push(`- ${d}`));
  }

  if (diary.challenges && diary.challenges.length > 0) {
    lines.push(`\n## Challenges Encountered`);
    diary.challenges.forEach((c) => lines.push(`- ${c}`));
  }

  if (diary.keyLearnings && diary.keyLearnings.length > 0) {
    lines.push(`\n## Key Learnings`);
    diary.keyLearnings.forEach((k) => lines.push(`- ${k}`));
  }

  if (diary.preferences && diary.preferences.length > 0) {
    lines.push(`\n## User Preferences`);
    diary.preferences.forEach((p) => lines.push(`- ${p}`));
  }

  return lines.join("\n");
}

// --- Helper: Context Gathering ---

async function getCassHistoryForDiary(diary: DiaryEntry, config: Config): Promise<string> {
  if (!diary.relatedSessions || diary.relatedSessions.length === 0) {
    return "(No related history found)";
  }

  // Format top 3 related sessions
  return diary.relatedSessions
    .slice(0, 3)
    .map(
      (s) => `
Session: ${s.sessionPath}${s.origin?.kind === "remote" ? ` (remote host: ${s.origin.host ?? "unknown"})` : ""}
Agent: ${s.agent}
Snippet: ${s.snippet}
---`,
    )
    .join("\n");
}

export function formatCassHistory(hits: CassHit[]): string {
  if (!hits || hits.length === 0) {
    return "RELATED HISTORY FROM OTHER AGENTS:\n\n(None found)";
  }
  return (
    "RELATED HISTORY FROM OTHER AGENTS:\n\n" +
    hits
      .map(
        (h) => `
Session: ${h.source_path || (h as any).sessionPath}
Agent: ${h.agent || "unknown"}
Snippet: "${h.snippet}"
---`,
      )
      .join("\n")
  );
}

// --- Helper: Deduplication ---

export function hashDelta(delta: PlaybookDelta): string {
  if (delta.type === "add") {
    // Category differences shouldn't allow duplicate rule content to re-enter the system.
    // Applicability is part of identity: identical advice learned for two
    // projects must survive until each project receives its own rule.
    const scope = ruleScopeKey(delta.bullet) ?? JSON.stringify(["workspace", "unresolved", delta.sourceSession]);
    const interpretation = ruleInterpretationKey(delta.bullet);
    return `add:${scope}:${interpretation}:${ruleTextKey(delta.bullet.content)}`;
  }
  if (delta.type === "replace") {
    return `replace:${delta.bulletId}:${ruleTextKey(delta.newContent)}${delta.provenanceCorrection ? ":" + ruleTextKey(delta.provenanceCorrection.newReasoning) : ""}`;
  }

  // Only types with bulletId fall through here
  if ("bulletId" in delta) {
    return `${delta.type}:${delta.bulletId}`;
  }

  // Merge delta handling
  if (delta.type === "merge") {
    return `merge:${[...delta.bulletIds].sort().join(",")}`;
  }

  // Fallback for unexpected types
  return JSON.stringify(delta);
}

/**
 * Rule texts proposed so far in this reflection (new, replacement, and merged
 * wording). Later passes are shown them: without that, each pass re-derives
 * the same insights in new words, and only exact repeats are removed (#96).
 */
export function proposedRuleTexts(deltas: readonly PlaybookDelta[]): string[] {
  const texts = deltas.flatMap((delta) =>
    delta.type === "add" ? [delta.bullet.content]
      : delta.type === "replace" ? [delta.newContent]
        : delta.type === "merge" ? [delta.mergedContent]
          : []);
  return Array.from(new Set(texts.filter((text) => typeof text === "string" && text.trim() !== "")));
}

export function deduplicateDeltas(
  newDeltas: PlaybookDelta[],
  existing: PlaybookDelta[],
): PlaybookDelta[] {
  const seen = new Set(existing.map(hashDelta));
  return newDeltas.filter((d) => {
    const h = hashDelta(d);
    if (seen.has(h)) return false;
    seen.add(h);
    return true;
  });
}

// --- Main Reflector ---

// OpenAI strict-mode requirements (issue #44):
//   - every property in each object must appear in the `required` array
//   - optional fields must use a null union (`.nullable()`, not `.optional()`)
//   - every object must set `additionalProperties: false` (via `.strict()`)
//   - discriminated unions translate to `anyOf` and each variant must comply
// The internal `PlaybookBullet` model has ~30 tracking fields (timestamps,
// counters, embeddings, …) that are filled in by `addBullet()` at persistence
// time, not by the LLM. We therefore expose a minimal, strict-compliant
// LLM-facing schema here and let the downstream code enrich it. Field list
// mirrors what curate.ts consumes from `delta.bullet`.
const LLMNewBulletSchema = z
  .object({
    content: z.string(),
    category: z.string(),
    kind: BulletKindEnum.nullable(),
    type: BulletTypeEnum.nullable(),
    isNegative: z.boolean().nullable(),
    scope: BulletScopeEnum.nullable(),
    scopeKey: z.string().nullable(),
    workspace: z.string().nullable(),
    searchPointer: z.string().nullable(),
    tags: z.array(z.string()).nullable(),
  })
  .strict();

const LLMAddDeltaSchema = z
  .object({
    type: z.literal("add"),
    bullet: LLMNewBulletSchema,
    reason: z.string(),
  })
  .strict();

const LLMHelpfulDeltaSchema = z
  .object({
    type: z.literal("helpful"),
    bulletId: z.string(),
    context: z.string().nullable(),
  })
  .strict();

const LLMHarmfulDeltaSchema = z
  .object({
    type: z.literal("harmful"),
    bulletId: z.string(),
    reason: HarmfulReasonEnum.nullable(),
    context: z.string().nullable(),
  })
  .strict();

const LLMReplaceDeltaSchema = z
  .object({
    type: z.literal("replace"),
    bulletId: z.string(),
    newContent: z.string(),
    reason: z.string().nullable(),
    provenanceCorrection: z.object({ newReasoning: z.string(), evidenceQuote: z.string() }).strict().nullable(),
  })
  .strict();

const LLMDeprecateDeltaSchema = z
  .object({
    type: z.literal("deprecate"),
    bulletId: z.string(),
    reason: z.string(),
    replacedBy: z.string().nullable(),
  })
  .strict();

const LLMMergeDeltaSchema = z
  .object({
    type: z.literal("merge"),
    bulletIds: z.array(z.string()),
    mergedContent: z.string(),
    reason: z.string().nullable(),
  })
  .strict();

// z.union, not z.discriminatedUnion: zod 4 emits `oneOf` for discriminated
// unions, which OpenAI strict structured outputs reject; plain unions emit
// `anyOf`, which every provider accepts. Each variant's `type` literal is
// distinct, so parsing is unchanged.
const LLMPlaybookDeltaSchema = z.union([
  LLMAddDeltaSchema,
  LLMHelpfulDeltaSchema,
  LLMHarmfulDeltaSchema,
  LLMReplaceDeltaSchema,
  LLMDeprecateDeltaSchema,
  LLMMergeDeltaSchema,
]);

// Provenance belongs to CM, not to the model. Leaving sourceSession out of
// the native output contract also removes three nullable parameters: the
// reflector has 14 union-typed properties, below Anthropic's limit of 16
// (#103), while retaining OpenAI's all-properties-required contract (#44).
const ReflectorOutputSchema = z
  .object({
    deltas: z.array(LLMPlaybookDeltaSchema),
  })
  .strict();

// Prompt-only providers can still echo a sourceSession from the diary or
// an earlier prompt. Accept that one system-owned field when supplied, but
// never require or trust it (#104). Keep every other field and unknown-key
// check strict; malformed rule content must still fail validation.
const IgnoredSourceSessionSchema = z.string().nullable().optional();
const ReflectorOutputWithProvenanceSchema = ReflectorOutputSchema.extend({
  deltas: z.array(z.union([
    LLMAddDeltaSchema.extend({ sourceSession: IgnoredSourceSessionSchema }),
    LLMHelpfulDeltaSchema.extend({ sourceSession: IgnoredSourceSessionSchema }),
    LLMHarmfulDeltaSchema.extend({ sourceSession: IgnoredSourceSessionSchema }),
    LLMReplaceDeltaSchema.extend({ provenanceCorrection: LLMReplaceDeltaSchema.shape.provenanceCorrection.optional() }),
    LLMDeprecateDeltaSchema,
    LLMMergeDeltaSchema,
  ])),
});

type LLMReflectorDelta = z.infer<typeof ReflectorOutputWithProvenanceSchema>["deltas"][number];

/**
 * Normalize an LLM-produced delta (strict schema with nullable fields) to a
 * domain `PlaybookDelta`. Null LLM values collapse to `undefined` so they
 * stop being serialized and match the domain's `.optional()` contract.
 * Provenance for additions and feedback always comes from the diary being
 * reflected on, regardless of any sourceSession echoed by a CLI provider.
 */
/**
 * Resolve a model's suggested evidence quote to ACTUAL original source bytes.
 *
 * The only permitted deviation is whitespace runs: models sometimes copy
 * original CRLF/newlines/indentation as regular spaces. Every non-whitespace
 * character must still match, and the selected original span must be visible
 * in the sanitized source evidence shown to the model.
 */
export function verifiedOriginalEvidenceQuote(
  source: string | undefined,
  proposedQuote: string,
  config: Config,
): string | undefined {
  if (!source) return undefined;
  const quote = proposedQuote.trim();
  if (quote.length < 24 || quote.length > 1000) return undefined;

  const visible = reflectorSessionEvidence(source, config);
  const escaped = (value: string): string =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // Keep original exact matching as the preferred route.
  if (source.includes(quote) && visible.includes(escaped(quote))) return quote;

  // A bounded literal-token pattern may match different whitespace only.
  if (!/\s/u.test(quote)) return undefined;
  const tokens = quote.split(/\s+/u);
  if (tokens.some((token) => !token)) return undefined;
  const escapeRegex = (value: string): string =>
    value.replace(/[.*+?^$}{()|[\]\\]/g, "\\function normalizeLLMDelta(d: LLMReflectorDelta, sessionPath: string, source: string | undefined, config: Config): PlaybookDelta | undefined {");
  const candidates = new RegExp(tokens.map(escapeRegex).join("\\s+"), "gu");
  let found: RegExpExecArray | null;
  while ((found = candidates.exec(source)) !== null) {
    const actual = found[0];
    // Never accept a huge hidden whitespace span or truncated evidence.
    if (actual.length <= 1000 && visible.includes(escaped(actual))) return actual;
  }
  return undefined;
}

function normalizeLLMDelta(d: LLMReflectorDelta, sessionPath: string, source: string | undefined, config: Config): PlaybookDelta | undefined {
  switch (d.type) {
    case "add":
      return {
        type: "add",
        bullet: {
          content: d.bullet.content,
          category: d.bullet.category,
          ...(d.bullet.kind !== null ? { kind: d.bullet.kind } : {}),
          ...(d.bullet.type !== null ? { type: d.bullet.type } : {}),
          ...(d.bullet.isNegative !== null ? { isNegative: d.bullet.isNegative } : {}),
          ...(d.bullet.scope !== null ? { scope: d.bullet.scope } : {}),
          ...(d.bullet.scopeKey !== null ? { scopeKey: d.bullet.scopeKey } : {}),
          ...(d.bullet.workspace !== null ? { workspace: d.bullet.workspace } : {}),
          ...(d.bullet.searchPointer !== null ? { searchPointer: d.bullet.searchPointer } : {}),
          ...(d.bullet.tags !== null ? { tags: d.bullet.tags } : {}),
        },
        reason: d.reason,
        // Provenance is authoritative: a rule's source is ALWAYS the diary
        // being reflected on, never a value the LLM supplied. The reflector
        // prompt omits sourceSession, but a CLI model can still echo or
        // hallucinate a path. It must not write a fabricated source into the
        // rule's provenance (see issue #58). Always overwrite with sessionPath.
        sourceSession: sessionPath,
      };
    case "helpful":
      return {
        type: "helpful",
        bulletId: d.bulletId,
        sourceSession: sessionPath,
        ...(d.context !== null ? { context: d.context } : {}),
      };
    case "harmful":
      return {
        type: "harmful",
        bulletId: d.bulletId,
        sourceSession: sessionPath,
        ...(d.reason !== null ? { reason: d.reason } : {}),
        ...(d.context !== null ? { context: d.context } : {}),
      };
    case "replace": {
      const correction = d.provenanceCorrection;
      let provenanceCorrection: Extract<PlaybookDelta, {type: "replace"}>["provenanceCorrection"];
      if (correction) {
        const quote = correction.evidenceQuote.trim();
        const reasoning = correction.newReasoning.trim();
        if (!reasoning || reasoning.length > 2000) return undefined;
        const originalQuote = verifiedOriginalEvidenceQuote(source, quote, config);
        if (!originalQuote) return undefined;
        provenanceCorrection = { newReasoning: reasoning, sourceSession: sessionPath,
          evidenceSha256: createHash("sha256").update(originalQuote, "utf8").digest("hex") };
      }
      return {
        type: "replace", bulletId: d.bulletId, newContent: d.newContent,
        ...(d.reason !== null ? { reason: d.reason } : {}),
        ...(provenanceCorrection ? { provenanceCorrection } : {}),
      };
    }
    case "deprecate":
      return {
        type: "deprecate",
        bulletId: d.bulletId,
        reason: d.reason,
        ...(d.replacedBy !== null ? { replacedBy: d.replacedBy } : {}),
      };
    case "merge":
      return {
        type: "merge",
        bulletIds: d.bulletIds,
        mergedContent: d.mergedContent,
        ...(d.reason !== null ? { reason: d.reason } : {}),
      };
  }
}

// Early exit logic
export function shouldExitEarly(
  iteration: number,
  deltasThisIteration: number,
  totalDeltas: number,
  config: Config,
): boolean {
  if (deltasThisIteration === 0) return true;
  if (totalDeltas >= 50) return true;
  const maxIterations = config.maxReflectorIterations ?? 3;
  if (iteration >= maxIterations - 1) return true;
  return false;
}

export interface ReflectionResult {
  deltas: PlaybookDelta[];
  decisionLog: DecisionLogEntry[];
  /**
   * Error that interrupted reflection, including failures after a successful
   * pass. Earlier proposals remain in deltas for inspection, but an incomplete
   * session must not be committed or marked processed.
   */
  failure?: string;
}

export async function reflectOnSession(
  diary: DiaryEntry,
  playbook: Playbook,
  config: Config,
  io?: LLMIO,
  sessionContent?: string,
  reviewedOutcome?: OutcomeRecord,
): Promise<ReflectionResult> {
  log(`Reflecting on diary ${diary.id}...`);
  // Explicitly opt-in, content-free diagnostics for native original-source
  // acceptance. No transcript, rationale, evidence quote, or model prose is logged.
  const auditDiagnostic = (phase: string, details: Record<string, unknown>): void => {
    if (process.env.CASS_REFLECT_AUDIT_DIAGNOSTICS !== "1") return;
    const line = `CASS_REFLECT_AUDIT_DIAGNOSTIC ${JSON.stringify({ phase, ...details })}\n`;
    process.stderr.write(line);
    // GitHub's Windows PowerShell pipeline can lose native stderr records.
    // Keep an opt-in bounded, source-free receipt inside the already selected
    // private CASS home; never write to a caller-provided arbitrary path.
    const home = process.env.CASS_MEMORY_HOME;
    if (home?.trim()) {
      try {
        appendFileSync(path.join(home, "g5-source-audit-diagnostics.jsonl"), line, { encoding: "utf8" });
      } catch {
        // The diagnostic is observational; it must never mutate reflect semantics.
      }
    }
  };

  // Stubbed flow for subprocess E2E tests: CM_REFLECTOR_STUBS contains an array
  // of { deltas } objects. This is only checked when `io` is NOT provided,
  // since unit/integration tests should pass a mock LLMIO directly.
  if (!io) {
    const stubEnv = process.env.CM_REFLECTOR_STUBS;
    if (stubEnv) {
      try {
        const stubIterations: { deltas: PlaybookDelta[] }[] = JSON.parse(stubEnv);
        const collected: PlaybookDelta[] = [];

        for (const iteration of stubIterations) {
          const injected = iteration.deltas.map((d) => {
            if (d.type === "add") return { ...d, sourceSession: diary.sessionPath };
            if (d.type === "helpful" || d.type === "harmful") {
              return { ...d, sourceSession: diary.sessionPath };
            }
            return d;
          });
          collected.push(...injected);
        }

        return {
          deltas: deduplicateDeltas(collected, []),
          decisionLog: [],
        };
      } catch (err) {
        log(
          `Failed to parse CM_REFLECTOR_STUBS: ${err instanceof Error ? err.message : String(err)}`,
        );
        // fall through to real flow
      }
    }
  }

  const allDeltas: PlaybookDelta[] = [];
  const decisionLog: DecisionLogEntry[] = [];

  // LLM-free mode (CASS_MEMORY_LLM=none, mirrored from the diary fast path):
  // there is nothing to reflect with, and that is a configured choice, not a
  // failure. Injected io (tests) still runs so shims keep working.
  if (!io && process.env.CASS_MEMORY_LLM === "none") {
    decisionLog.push({
      timestamp: now(),
      phase: "add",
      action: "skipped",
      reason: "LLM disabled (CASS_MEMORY_LLM=none); no reflection performed",
      details: { llmDisabled: true },
    });
    return { deltas: allDeltas, decisionLog };
  }

  // Select the schema after resolving an automatic provider fallback, just
  // as diary extraction does. A configured API provider can actually run via
  // the CLI, and a configured CLI can fall back to a strict API provider.
  if (!io) config = resolveEffectiveLLMConfig(config);
  const outputSchema =
    config.provider === "cli" || usesJsonModeFallback(config.provider, config.disableStructuredOutputs)
      ? ReflectorOutputWithProvenanceSchema
      : ReflectorOutputSchema;

  let failure: string | undefined;
  const existingBullets = formatBulletsForPrompt(playbook.bullets, diary);
  const cassHistory = await getCassHistoryForDiary(diary, config);

  const eligibleForAudit = playbook.bullets.filter(b =>
    b.source === "learned" && b.maturity === "candidate"
    && !b.pinned && !b.deprecated && !b.lastValidatedAt && !!b.reasoning?.trim()
    && !!b.sourceSessions.length && !b.retractedFeedbackKeys?.length
    && ((b.state === "draft" && b.feedbackEvents.length === 0
          && b.helpfulCount === 0 && b.harmfulCount === 0)
      || (b.state === "active" && b.helpfulCount > 0 && b.harmfulCount === 0
          && b.feedbackEvents.length > 0
          && b.feedbackEvents.every(e => e.type === "helpful"))));
  const sourceAuditFirst = config.prioritizeSourceCorrections && !!sessionContent?.trim()
    && eligibleForAudit.length > 0 && existingBullets.includes("Stored rationale (unverified)");
  if (config.prioritizeSourceCorrections && !sourceAuditFirst) {
    config = { ...config, prioritizeSourceCorrections: false };
  }
  const maxIterations = config.maxReflectorIterations ?? 3;
  const auditPasses = sourceAuditFirst
    ? Math.min(eligibleForAudit.length, Math.max(0, maxIterations - 1), 3)
    : 0;
  if (auditPasses > 0) {
    // Earlier original sessions may quote a rule by ID; trust that only for
    // selection, not evidence. A later ORIGINAL source quote is still required
    // before any rationale correction is accepted.
    const mentioned = new Set(extractRuleIdsFromTranscript(sessionContent ?? ""));
    const query = [
      ...diary.keyLearnings, ...diary.decisions, ...diary.challenges,
      ...(sessionContent ?? "").slice(-20000).split("\n").slice(-90),
    ].join(" ");
    const scores = scoreLexicalRelevance(eligibleForAudit.map((b, i) => ({
      id: String(i), content: b.content+" "+(b.reasoning??""), tags: b.tags,
    })), extractKeywords(query));
    const initialIndex = new Map(eligibleForAudit.map((b,i)=>[b.id,i]));
    eligibleForAudit.sort((a,b)=>
      Number(mentioned.has(b.id.toLowerCase()))-Number(mentioned.has(a.id.toLowerCase()))
      || (scores.get(String(initialIndex.get(b.id)))??0) - (scores.get(String(initialIndex.get(a.id)))??0)
      || (initialIndex.get(a.id)??0)-(initialIndex.get(b.id)??0));
  }

  const auditNeedle = process.env.CASS_REFLECT_AUDIT_NEEDLE?.trim();
  auditDiagnostic("preflight", {
    configured: config.prioritizeSourceCorrections === true,
    sourceContentPresent: !!sessionContent?.trim(),
    sourceContentChars: sessionContent?.length ?? 0,
    storedRationaleVisible: existingBullets.includes("Stored rationale (unverified)"),
    eligibleRuleCount: eligibleForAudit.length,
    auditPasses,
    selectedRuleIds: eligibleForAudit.slice(0, auditPasses).map((bullet) => bullet.id),
    ...(auditNeedle && auditNeedle.length <= 128
      ? {
          originalEvidenceContainsNeedle: !!sessionContent?.includes(auditNeedle),
          promptEvidenceContainsNeedle: reflectorSessionEvidence(sessionContent, config).includes(auditNeedle),
        }
      : {}),
  });

  for (let i = 0; i < maxIterations; i++) {
    log(`Reflection iteration ${i + 1}/${maxIterations}`);

    try {
      const isAudit = i < auditPasses;
      const promptBullets = isAudit ? formatBulletsForPrompt([eligibleForAudit[i]!], diary) : existingBullets;
      const output = await runReflector<{ deltas: LLMReflectorDelta[] }>(
        outputSchema,
        diary,
        promptBullets,
        cassHistory,
        i,
        config,
        io,
        proposedRuleTexts(allDeltas),
        sessionContent,
        isAudit,
        reviewedOutcome,
      );

      const proposalQuoteChecks = process.env.CASS_REFLECT_AUDIT_DIAGNOSTICS === "1"
        ? output.deltas.flatMap((delta) => {
            if (delta.type !== "replace" || !delta.provenanceCorrection) return [];
            const quote = delta.provenanceCorrection.evidenceQuote.trim();
            const reasoning = delta.provenanceCorrection.newReasoning.trim();
            const escaped = quote.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
            const visible = reflectorSessionEvidence(sessionContent, config);
            const normalizeWhitespace = (value: string): string => value.replace(/\s+/g, " ").trim();
            return [{
              targetRuleId: delta.bulletId,
              quoteChars: quote.length,
              quoteBounded: quote.length >= 24 && quote.length <= 1000,
              reasoningChars: reasoning.length,
              reasoningBounded: reasoning.length > 0 && reasoning.length <= 2000,
              quoteExactInSource: !!sessionContent?.includes(quote),
              quoteExactInVisiblePrompt: visible.includes(escaped),
              quoteWhitespaceNormalizedInSource: normalizeWhitespace(sessionContent ?? "")
                .includes(normalizeWhitespace(quote)),
              quoteWhitespaceNormalizedInVisiblePrompt: normalizeWhitespace(visible)
                .includes(normalizeWhitespace(escaped)),
            }];
          })
        : [];
      auditDiagnostic("quote-check", {
        iteration: i + 1,
        checks: proposalQuoteChecks,
      });
      auditDiagnostic("model", {
        iteration: i + 1,
        sourceAuditPass: isAudit,
        auditedRuleId: isAudit ? eligibleForAudit[i]?.id : null,
        proposedCount: output.deltas.length,
        proposedTypes: output.deltas.map((delta) => delta.type),
        proposedReplacementIds: output.deltas
          .flatMap((delta) => delta.type === "replace" ? [delta.bulletId] : []),
        proposedProvenanceIds: output.deltas
          .flatMap((delta) => delta.type === "replace" && !!delta.provenanceCorrection
            ? [delta.bulletId] : []),
      });

      // `output.deltas` are strict-mode LLM deltas (see issue #44) — null
      // fields must be collapsed to `undefined` before curation. Additions
      // and feedback get sourceSession from the diary, overriding any
      // provenance a prompt-only provider may have supplied.
      const validDeltas: PlaybookDelta[] = output.deltas.flatMap((d) => {
        if (isAudit
          && (d.type !== "replace" || !d.provenanceCorrection)) {
          decisionLog.push({ timestamp: now(), phase: "add", action: "skipped",
            reason: "Source-first audit permits only original-quoted rationale corrections" });
          return [];
        }
        const delta = normalizeLLMDelta(d, diary.sessionPath, sessionContent, config);
        if (!delta) {
          decisionLog.push({ timestamp: now(), phase: "add", action: "rejected",
            reason: "Provenance correction lacked an exact visible source quotation" });
          return [];
        }
        return [delta];
      });

      auditDiagnostic("validated", {
        iteration: i + 1,
        validatedCount: validDeltas.length,
        rejectedBeforeCurator: output.deltas.length - validDeltas.length,
        validatedProvenanceIds: validDeltas
          .flatMap((delta) => delta.type === "replace" && !!delta.provenanceCorrection
            ? [delta.bulletId] : []),
      });
      const uniqueDeltas = deduplicateDeltas(validDeltas, allDeltas);
      const duplicatesRemoved = validDeltas.length - uniqueDeltas.length;

      decisionLog.push({
        timestamp: now(),
        phase: "add",
        action: uniqueDeltas.length > 0 ? "accepted" : "skipped",
        reason: `Iteration ${i + 1}: ${uniqueDeltas.length} unique deltas (${duplicatesRemoved} duplicates removed)`,
        details: {
          iteration: i + 1,
          generatedCount: validDeltas.length,
          uniqueCount: uniqueDeltas.length,
          duplicatesRemoved,
        },
      });

      allDeltas.push(...uniqueDeltas);

      // Repeating an earlier proposal does not mean the model has exhausted
      // the session. A later pass can still find an independent lesson; only
      // an empty response (or a configured safety limit) ends the loop.
      if (isAudit && i + 1 < maxIterations) {
        // A source audit, whether it found a correction or not, must not
        // consume the next independent source-rule audit / engineering pass.
        continue;
      }
      if (shouldExitEarly(i, validDeltas.length, allDeltas.length, config)) {
        const reason = validDeltas.length === 0 ? "no deltas"
          : allDeltas.length >= 50 ? `reached ${allDeltas.length} total deltas`
            : `reached ${maxIterations} iterations`;
        decisionLog.push({
          timestamp: now(),
          phase: "add",
          action: "skipped",
          reason: `Early exit at iteration ${i + 1}: ${reason}`,
          details: { iteration: i + 1, totalDeltas: allDeltas.length },
        });
        log("Ending reflection early.");
        break;
      }
    } catch (err) {
      decisionLog.push({
        timestamp: now(),
        phase: "add",
        action: "rejected",
        reason: `Iteration ${i + 1} failed: ${err instanceof Error ? err.message : String(err)}`,
        details: { iteration: i + 1, error: String(err) },
      });
      log(`Reflection iteration ${i + 1} failed: ${err}`);
      failure = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  return failure === undefined
    ? { deltas: allDeltas, decisionLog }
    : { deltas: allDeltas, decisionLog, failure };
}
