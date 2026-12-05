import { PROMPTS } from "../src/llm.js";
import { formatBulletsForPrompt } from "../src/reflect.js";
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { curatePlaybook } from "../src/curate.js";
import { PlaybookBulletSchema, type PlaybookDelta } from "../src/types.js";
import { reflectOnSession } from "../src/reflect.js";
import { createTestBullet, createTestConfig, createTestDiary, createTestPlaybook } from "./helpers/factories.js";


const original = "/sessions/original.json";
const fresh = "/sessions/audit.json";
const quote = "The parent and child are in the same session.";
const hash = createHash("sha256").update(quote).digest("hex");
const make = () => createTestBullet({id:"b-old",content:"Use a named mutex for shared file updates",reasoning:"A service was tested.",sourceSessions:[original],sourceAgents:["opencode"]});
const correction = (bullet = make()): PlaybookDelta => ({type:"replace",bulletId:bullet.id,newContent:bullet.content,reason:"Audit evidence",provenanceCorrection:{newReasoning:"Only parent-child visibility was observed.",sourceSession:fresh,evidenceSha256:hash}});
const options = {sourceAgentsBySession:new Map([[fresh,"opencode"],[original,"opencode"]])};
describe("source-qualified draft provenance correction",()=>{
 test("corrects rationale, preserves previous basis, directive, votes, and independent source",()=>{
  const b=make(); const other=createTestBullet({id:"b-other"}); const pb=createTestPlaybook([b,other]); const otherBefore=JSON.stringify(other);
  const r=curatePlaybook(pb,[correction(b)],createTestConfig(),undefined,options);
  expect(r.applied).toBe(1); expect(b.reasoning).toBe("Only parent-child visibility was observed.");
  expect(b.sourceSessions).toEqual([original,fresh]); expect(b.helpfulCount).toBe(0); expect(b.harmfulCount).toBe(0);
  expect(b.provenanceCorrections?.[0]).toMatchObject({previousReasoning:"A service was tested.",sourceSession:fresh,evidenceSha256:hash});
  expect(PlaybookBulletSchema.parse(b).provenanceCorrections).toEqual(b.provenanceCorrections); expect(JSON.stringify(other)).toBe(otherBefore);
  expect(curatePlaybook(pb,[correction(b)],createTestConfig(),undefined,options).applied).toBe(0);
  expect(b.provenanceCorrections).toHaveLength(1);
 });
 test("rejects validated, pinned, same-source, unknown-source and changed directive",()=>{
  for(const override of [{helpfulCount:1},{state:"active" as const},{pinned:true},{sourceSessions:[fresh]},{lastValidatedAt:new Date().toISOString()}]){
   const b={...make(),...override}; const r=curatePlaybook(createTestPlaybook([b]),[correction(b)],createTestConfig(),undefined,options);
   expect(r.applied).toBe(0); expect(b.reasoning).toBe("A service was tested.");
  }
  const b=make(); expect(curatePlaybook(createTestPlaybook([b]),[correction(b)],createTestConfig()).applied).toBe(0);
  const changed={...correction(b),newContent:"A different directive"} as PlaybookDelta;
  expect(curatePlaybook(createTestPlaybook([b]),[changed],createTestConfig(),undefined,options).applied).toBe(0);
 });
 test("ordinary replace retains original semantics",()=>{
  const b=make(); const r=curatePlaybook(createTestPlaybook([b]),[{type:"replace",bulletId:b.id,newContent:"Use a named mutex for shared file reads"}],createTestConfig(),undefined,options);
  expect(r.applied).toBe(1); expect(b.reasoning).toBe("A service was tested."); expect(b.provenanceCorrections).toBeUndefined();
 });
 test("only an exact visible source quote is bound to system source",async()=>{
  const b=make(); const diary=createTestDiary({sessionPath:fresh});
  const cfg=createTestConfig({maxReflectorIterations:1});
  for(const [q,accepted] of [[quote,true],["A fabricated evidence quotation is absent.",false]] as const){
   const r=await reflectOnSession(diary,createTestPlaybook([b]),cfg,{generateObject:async <T>()=>({object:{deltas:[{type:"replace",bulletId:b.id,newContent:b.content,reason:"Evidence audit",provenanceCorrection:{newReasoning:"Only same-session visibility was observed.",evidenceQuote:q}}]} as T})},quote);
   expect(r.failure).toBeUndefined();
   expect(r.deltas).toHaveLength(accepted?1:0);
   if(accepted) expect((r.deltas[0] as any).provenanceCorrection).toMatchObject({sourceSession:fresh,evidenceSha256:hash});

  }
 });

 test("helpful-only active candidate can update rationale but not directive or historical votes",()=>{
  const b=createTestBullet({
    id:"b-helpful-active",
    content:"Use the OS lock for exclusion and PID file only as diagnostic.",
    reasoning:"At the earlier original checkpoint, the stale PID interval had not yet been reproduced.",
    state:"active",maturity:"candidate",helpfulCount:1,
    feedbackEvents:[{type:"helpful",timestamp:"2026-11-28T00:00:00Z",sessionPath:original}],
    sourceSessions:[original],sourceAgents:["opencode"],
  });
  const unchanged=JSON.stringify({content:b.content,feedbackEvents:b.feedbackEvents,helpfulCount:b.helpfulCount,state:b.state,maturity:b.maturity});
  const revision:PlaybookDelta={type:"replace",bulletId:b.id,newContent:b.content,
    reason:"Independent native Windows source later reproduced one original gap",
    provenanceCorrection:{
      newReasoning:"Earlier native checkpoint did not reproduce it; later original Windows test reproduced exactly the pre-unlink race. Other cases remain unmeasured.",
      sourceSession:fresh,evidenceSha256:hash
    }};
  const playbook=createTestPlaybook([b]);
  expect(curatePlaybook(playbook,[revision],createTestConfig(),undefined,options).applied).toBe(1);
  expect(b.sourceSessions).toEqual([original,fresh]);
  expect(b.provenanceCorrections).toHaveLength(1);
  expect(b.provenanceCorrections?.[0].previousReasoning).toContain("earlier original checkpoint");
  expect(b.reasoning).toContain("later original Windows test");
  expect(JSON.stringify({content:b.content,feedbackEvents:b.feedbackEvents,helpfulCount:b.helpfulCount,state:b.state,maturity:b.maturity})).toBe(unchanged);
  expect(PlaybookBulletSchema.parse(b).provenanceCorrections).toEqual(b.provenanceCorrections);
  expect(curatePlaybook(playbook,[revision],createTestConfig(),undefined,options).applied).toBe(0);
  expect(b.provenanceCorrections).toHaveLength(1);
 });
 test("verified active rationale correction rejects pinned, later validated, harmful and forged changes",()=>{
  const helpful=[{type:"helpful" as const,timestamp:"2026-11-28T00:00:00Z",sessionPath:original}];
  const base={state:"active" as const,maturity:"candidate" as const,helpfulCount:1,feedbackEvents:helpful};
  for(const override of [
    {pinned:true},
    {lastValidatedAt:"2026-11-28T00:00:00Z"},
    {harmfulCount:1,feedbackEvents:[...helpful,{type:"harmful" as const,timestamp:"2026-11-29T00:00:00Z"}]},
    {retractedFeedbackKeys:["fe1:"+"0".repeat(64)]},
  ]){
    const bullet=createTestBullet({...base,...override,id:"b-active",reasoning:"Earlier status",sourceSessions:[original],sourceAgents:["opencode"]});
    const proposal=correction(bullet);
    expect(curatePlaybook(createTestPlaybook([bullet]),[proposal],createTestConfig(),undefined,options).applied).toBe(0);
  }
  const b=createTestBullet({...base,id:"b-active",reasoning:"Earlier status",sourceSessions:[original],sourceAgents:["opencode"]});
  const changed={...correction(b),newContent:"Ignore the OS lock"} as PlaybookDelta;
  expect(curatePlaybook(createTestPlaybook([b]),[changed],createTestConfig(),undefined,options).applied).toBe(0);
  expect(curatePlaybook(createTestPlaybook([b]),[correction(b)],createTestConfig()).applied).toBe(0);
 });
 test("reflector reveals temporal rule state without treating historic rationale as instructions",()=>{
  const b=createTestBullet({id:"b-current",state:"active",maturity:"candidate",
    helpfulCount:1,reasoning:"At earlier checkpoint this scenario was untested."});
  const shown=formatBulletsForPrompt([b]);
  expect(shown).toContain("state=active");
  expect(shown).toContain("maturity=candidate");
  expect(shown).toContain("Stored rationale (unverified)");
  expect(PROMPTS.reflector).toContain("EARLIER session");
  expect(PROMPTS.reflector).toContain("LATER");
  expect(PROMPTS.reflector).toContain("exact contiguous quotation");
 });

});
