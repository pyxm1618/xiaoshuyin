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
});
