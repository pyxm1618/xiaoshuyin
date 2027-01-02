import { errorHandler } from '../../apps/server/api/src/plugins/error-handler.js';
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import * as consumer from '../../apps/server/api/src/services/digital-use-review-professional-content.js';
import { TestPresentationProfessionalReviewProvider, TestProfessionalReviewContentProvider, testPresentationPackage, TEST_A5001_PACKAGE } from '../support/digital-use-review-professional-content.js';
const scope = {stream:'FAMILY_ALLIANCE_REVIEW' as const,scenePackageVersion:'v1'};
const scope2 = {...scope,stream:'PHONE_USE_CONTRACT_REVIEW' as const};
const read = (provider:consumer.ProfessionalReviewContentProvider, s: typeof scope|typeof scope2 = scope) => consumer.readCurrentProfessionalReviewPresentation(provider,s);
const unavailable = async (p:Promise<unknown>) => expect(p).rejects.toMatchObject({statusCode:503,code:'DEPENDENCY_UNAVAILABLE'});
function rebuild(provider:TestPresentationProfessionalReviewProvider, edit:(m:any)=>void){
  const value=provider.packages.get(scope.stream)!;
  edit(value.manifest);
  const bytes=Buffer.from(JSON.stringify(value.manifest),'utf8');
  const contentHash='sha256:'+createHash('sha256').update(bytes).digest('hex');
  Object.assign(value.identity,{contentHash});
  value.resolved={...value.resolved,presentationBytes:bytes,loadedContentHash:contentHash,proof:{...value.resolved.proof,contentHash,approvalBinding:{...value.resolved.proof.approvalBinding,contentHash}}};
}
describe('M2 015 exact loaded presentation contract',()=>{
  it('derives the ordered fields and actual writer validator from the same bytes; stream identities independent',async()=>{
    const p=new TestPresentationProfessionalReviewProvider();
    const a=await read(p), b=await read(p,scope2);
    expect(a.professionalPackage).not.toEqual(b.professionalPackage);
    expect(a.fields.map((f:any)=>f.key)).toEqual(['outcome','note']);
    const compiled=await consumer.requireProfessionalReviewPackage(p,{...scope,...a.professionalPackage},'RESOLVE');
    expect(compiled.validateAndNormalizeResponse({outcome:'BETTER',note:'  sample  '})).toEqual({outcome:'BETTER',note:'sample'});
    for(const bad of [{outcome:'OTHER',note:'x'},{outcome:'SAME'},{outcome:'SAME',note:'x',unrelated:true},{outcome:['SAME'],note:'x'},{outcome:'SAME',note:'x'.repeat(8001)}])
      expect(()=>compiled.validateAndNormalizeResponse(bad)).toThrow();
    p.packages.delete(scope.stream);await unavailable(read(p));expect(await read(p,scope2)).toEqual(b);
  });
  it('rejects legacy presentation but keeps exact legacy writer and production default',async()=>{
    const p=new TestProfessionalReviewContentProvider();
    await unavailable(read(p));await unavailable(read(consumer.unavailableProductionProfessionalReviewContentProvider));
    expect((await consumer.requireProfessionalReviewPackage(p,{...scope,...TEST_A5001_PACKAGE},'RESOLVE')).validateAndNormalizeResponse({outcome:'SAME',note:'  x  '})).toEqual({outcome:'SAME',note:'x'});
  });
  it.each([
    ['changed byte/label while original proof', (p:TestPresentationProfessionalReviewProvider)=>{const v=p.packages.get(scope.stream)!;v.resolved.presentationBytes=Buffer.from(v.resolved.presentationBytes.toString().replace('填写记录','伪造文字'));}],
    ['UTF-8 byte-order mark is not canonical',(p:TestPresentationProfessionalReviewProvider)=>{
      const v=p.packages.get(scope.stream)!;
      const bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),v.resolved.presentationBytes]);
      const contentHash='sha256:'+createHash('sha256').update(bytes).digest('hex');
      Object.assign(v.identity,{contentHash});v.resolved={...v.resolved,presentationBytes:bytes,loadedContentHash:contentHash,proof:{...v.resolved.proof,contentHash,approvalBinding:{...v.resolved.proof.approvalBinding,contentHash}}};
    }],
    ['missing bytes with correct proof',(p:TestPresentationProfessionalReviewProvider)=>{delete (p.packages.get(scope.stream)!.resolved as any).presentationBytes;}],
    ['unknown normalization',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.responseContract.textNormalization='AI')],
    ['duplicate key',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.fields[1].key=m.fields[0].key)],
    ['prototype key',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.fields[1].key='constructor')],
    ['unsupported field',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.fields[1].kind='HTML')],
    ['default answer',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.fields[0].default='SAME')],
    ['URL label',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.fields[0].label='https://bad.example')],
    ['source mismatch',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.sourceRefs=['other-source'])],
    ['scope mismatch',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.stream=scope2.stream)],
    ['audience mismatch',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.audience='CHILD')],
    ['duplicate option',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.fields[0].options[1].value=m.fields[0].options[0].value)],
    ['unknown descriptor',(p:TestPresentationProfessionalReviewProvider)=>rebuild(p,m=>m.responseContract.extra='other')],
    ['unpublished proof',(p:TestPresentationProfessionalReviewProvider)=>{(p.packages.get(scope.stream)!.resolved.proof as any).publicationStatus='UNPUBLISHED';}],
    ['retired proof',(p:TestPresentationProfessionalReviewProvider)=>{(p.packages.get(scope.stream)!.resolved.proof as any).lifecycleStatus='RETIRED';}],
    ['revoked qualification',(p:TestPresentationProfessionalReviewProvider)=>{(p.packages.get(scope.stream)!.resolved.proof as any).reviewerProofStatus='REVOKED';}],
    ['approval hash mismatch',(p:TestPresentationProfessionalReviewProvider)=>{const v=p.packages.get(scope.stream)!;v.resolved.proof={...v.resolved.proof,approvalBinding:{...v.resolved.proof.approvalBinding,contentHash:'sha256:'+'0'.repeat(64)}};}],
    ['revoked proof',(p:TestPresentationProfessionalReviewProvider)=>{(p.packages.get(scope.stream)!.resolved.proof as any).reviewStatus='REVOKED';}],
    ['expired proof',(p:TestPresentationProfessionalReviewProvider)=>{(p.packages.get(scope.stream)!.resolved.proof as any).effectiveTo='2025-01-01T00:00:00Z';}],
  ] as const)('does not disclose or silently accept malformed opt-in: %s',async(_name,damage)=>{
    const p=new TestPresentationProfessionalReviewProvider();damage(p);const identity=(await p.selectCurrent(scope))!;
    await unavailable(read(p));await unavailable(consumer.requireProfessionalReviewPackage(p,{...scope,...identity},'RESOLVE'));await unavailable(consumer.requireProfessionalReviewPackage(p,{...scope,...identity},'REVALIDATE'));
  });
  it('does not use substituted arbitrary callable, selector drift, or the previously displayed package',async()=>{
    const p=new TestPresentationProfessionalReviewProvider();const first=await read(p);
    const v=p.packages.get(scope.stream)!;v.resolved.validateAndNormalizeResponse=()=>({misleading:true});
    const compiled=await consumer.requireProfessionalReviewPackage(p,{...scope,...first.professionalPackage},'RESOLVE');
    expect(compiled.validateAndNormalizeResponse({outcome:'UNCERTAIN',note:'x'})).toEqual({outcome:'UNCERTAIN',note:'x'});
    p.packages.set(scope.stream,testPresentationPackage(scope.stream,'test-readable-v2'));
    await unavailable(consumer.requireProfessionalReviewPackage(p,{...scope,...first.professionalPackage},'RESOLVE'));
    expect((await read(p)).professionalPackage.packageVersion).toBe('test-readable-v2');
    const oldResolve=p.resolve.bind(p);p.resolve=async input=>{const r=await oldResolve(input);p.packages.delete(scope.stream);return r;};
    await unavailable(read(p));
  });

  it('honors actual owner field order and optional absence without default or arbitrary keys',async()=>{
    const p=new TestPresentationProfessionalReviewProvider();
    rebuild(p,m=>{m.fields.reverse();m.fields[0].required=false;});
    const value=await read(p);expect(value.fields.map(f=>f.key)).toEqual(['note','outcome']);
    const compiled=await consumer.requireProfessionalReviewPackage(p,{...scope,...value.professionalPackage},'RESOLVE');
    expect(compiled.validateAndNormalizeResponse({outcome:'WORSE'})).toEqual({outcome:'WORSE'});
    expect(()=>compiled.validateAndNormalizeResponse({outcome:'WORSE',unknown:'x'})).toThrow();
  });
  it('an opt-in provider cannot become a legacy opaque provider after losing selection',async()=>{
    const p=new TestPresentationProfessionalReviewProvider();const entry=await read(p);
    (p as any).selectCurrent=undefined;
    await unavailable(consumer.requireProfessionalReviewPackage(p,{...scope,...entry.professionalPackage},'RESOLVE'));
    await unavailable(consumer.requireProfessionalReviewPackage(p,{...scope,...entry.professionalPackage},'REVALIDATE'));
  });
  it('rejects ambiguous selector and proof or byte drift during release',async()=>{
    const p=new TestPresentationProfessionalReviewProvider();
    const original=p.selectCurrent.bind(p);p.selectCurrent=async (s)=>[await original(s),await original(s)] as any;
    await unavailable(read(p));p.selectCurrent=original;
    const previous=p.revalidate.bind(p);
    p.revalidate=async input=>{const v=await previous(input);if(v)(v.proof as any).reviewerProofStatus='REVOKED';return v;};
    await unavailable(read(p));
  });

  async function mappedFailure(action:()=>Promise<unknown>){
    try {await action();throw new Error('expected refusal did not occur');}
    catch(err){
      const reply:any={status(n:number){this.statusCode=n;return this;},send(body:any){this.body=body;return this;}};
      errorHandler(err as Error,{method:'GET',url:'/probe',routeOptions:{url:'/probe'},log:{error(){}}} as any,reply);
      return {status:reply.statusCode,code:reply.body?.code,original:err};
    }
  }
  it.each(['selectCurrent','resolve','revalidate'] as const)('maps the same typed provider timeout to 503 and allows recovery: %s',async stage=>{
    const p=new TestPresentationProfessionalReviewProvider();
    const before=await read(p);
    const original=p[stage].bind(p);
    (p as any)[stage]=async()=>{throw Object.assign(new Error('synthetic transport timeout'),{code:'ETIMEDOUT'});};
    const mapped=await mappedFailure(()=>read(p));
    expect(mapped).toMatchObject({status:503,code:'DEPENDENCY_UNAVAILABLE',original:{statusCode:503,code:'DEPENDENCY_UNAVAILABLE'}});
    (p as any)[stage]=original;
    expect(await read(p)).toEqual(before);
  });
  it.each(['selectCurrent','resolve','revalidate'] as const)('does not conceal a programming fault as dependency outage: %s',async stage=>{
    const p=new TestPresentationProfessionalReviewProvider();
    const bug=new TypeError('synthetic programming error');
    (p as any)[stage]=async()=>{throw bug;};
    const mapped=await mappedFailure(()=>read(p));
    expect(mapped).toMatchObject({status:500,code:'INTERNAL_ERROR'});
    expect(mapped.original).toBe(bug);
  });
  it.each(['RESOLVE','REVALIDATE'] as const)('retains legacy opaque supplier error and classifies opt-in timeout during writer lookup: %s',async mode=>{
    const stage=mode==='RESOLVE'?'resolve':'revalidate';
    const legacy=new TestProfessionalReviewContentProvider();
    const error=Object.assign(new Error('synthetic transport timeout'),{code:'ETIMEDOUT'});
    legacy[stage]=async()=>{throw error;};
    const old=await mappedFailure(()=>consumer.requireProfessionalReviewPackage(legacy,{...scope,...TEST_A5001_PACKAGE},mode));
    expect(old).toMatchObject({status:500,code:'INTERNAL_ERROR'});
    expect(old.original).toBe(error);
    const p=new TestPresentationProfessionalReviewProvider();
    const id=(await p.selectCurrent(scope))!;
    p[stage]=async()=>{throw error;};
    const next=await mappedFailure(()=>consumer.requireProfessionalReviewPackage(p,{...scope,...id},mode));
    expect(next).toMatchObject({status:503,code:'DEPENDENCY_UNAVAILABLE',original:{statusCode:503,code:'DEPENDENCY_UNAVAILABLE'}});
  });
});
