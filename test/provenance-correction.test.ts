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
});
