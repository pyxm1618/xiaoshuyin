import { errorHandler } from '../../apps/server/api/src/plugins/error-handler.js';
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import * as consumer from '../../apps/server/api/src/services/digital-use-review-professional-content.js';
import { TestPresentationProfessionalReviewProvider, TestProfessionalReviewContentProvider, testPresentationPackage, TEST_A5001_PACKAGE } from '../support/digital-use-review-professional-content.js';
const scope = {stream:'FAMILY_ALLIANCE_REVIEW' as const,scenePackageVersion:'v1'};
const scope2 = {...scope,stream:'PHONE_USE_CONTRACT_REVIEW' as const};
const read = (provider:consumer.ProfessionalReviewContentProvider, s: typeof scope|typeof scope2 = scope) => consumer.readCurrentProfessionalReviewPresentation(provider,s);
const unavailable = async (p:Promise<unknown>) => expect(p).rejects.toMatchObject({statusCode:503,code:'DEPENDENCY_UNAVAILABLE'});
function rebuild(provider:TestPresentationProfessionalReviewProvider, edit:(m:any)=>void, s:typeof scope|typeof scope2=scope){
  const value=provider.packages.get(s.stream)!;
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

  const reviewScopes=[scope,scope2] as const;
  const urlControls=[
    '合成选项 FTP://neutral.invalid/sample',
    '记录 review+sample.1://neutral.invalid/a',
    '记录 https://neutral.invalid/a',
    '记录 www.neutral.invalid',
    '记录 mailto:nobody@neutral.invalid',
  ];
  it.each(reviewScopes)('rejects complete URLs in both field and option labels, without disturbing plain text: $stream',async s=>{
    const p=new TestPresentationProfessionalReviewProvider();
    for(const toOption of [false,true]){
      for(const label of urlControls){
        rebuild(p,m=>{if(toOption)m.fields[0].options[0].label=label;else m.fields[0].label=label;},s);
        const id=(await p.selectCurrent(s))!;
        await unavailable(read(p,s));
        await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...id},'RESOLVE'));
        await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...id},'REVALIDATE'));
        p.packages.set(s.stream,testPresentationPackage(s.stream));
      }
    }
    const normal='普通记录：早上08:30；PM:7，项目 2.5（如实填写）';
    rebuild(p,m=>{m.fields[0].label=normal;m.fields[0].options[0].label=normal;},s);
    const ready=await read(p,s);
    expect(ready.fields[0].label).toBe(normal);
    expect(ready.fields[0].kind==='SINGLE_CHOICE'&&ready.fields[0].options[0].label).toBe(normal);
    for(const mode of ['RESOLVE','REVALIDATE'] as const)
      expect((await consumer.requireProfessionalReviewPackage(p,{...s,...ready.professionalPackage},mode)).validateAndNormalizeResponse({outcome:'SAME',note:'合成记录'})).toEqual({outcome:'SAME',note:'合成记录'});
  });
  async function platformTimeout():Promise<unknown>{
    const signal=AbortSignal.timeout(2);
    await new Promise<void>(resolve=>setTimeout(resolve,10));
    expect(signal.aborted).toBe(true);
    try{signal.throwIfAborted();}catch(error){
      expect(error).toBeInstanceOf(DOMException);
      expect(error).toMatchObject({name:'TimeoutError',code:DOMException.TIMEOUT_ERR});
      return error;
    }
    throw new Error('native timeout did not occur');
  }
  const providerStages=['selectCurrent','resolve','revalidate'] as const;
  for(const s of reviewScopes){
    it.each(providerStages)(`maps real native deadline in ${s.stream}: %s and preserves recovery/cancellation/error boundary`,async stage=>{
      const p=new TestPresentationProfessionalReviewProvider();
      const before=await read(p,s);
      const orig=p[stage].bind(p);
      const error=await platformTimeout();
      const cancel=new AbortController();cancel.abort();
      const fake=Object.assign(new Error('ordinary error with same name and number'),{name:'TimeoutError',code:23});
      const fakeRecord={name:'TimeoutError',code:23};
      const unexpected=new TypeError('unexpected bug');
      for(const [thrown,status,code] of [[error,503,'DEPENDENCY_UNAVAILABLE'],[cancel.signal.reason,500,'INTERNAL_ERROR'],[fake,500,'INTERNAL_ERROR'],[fakeRecord,500,'INTERNAL_ERROR'],[unexpected,500,'INTERNAL_ERROR']] as const){
        (p as any)[stage]=async()=>{throw thrown;};
        const mapped=await mappedFailure(()=>read(p,s));
        expect(mapped).toMatchObject({status,code});
        if(status===500)expect(mapped.original).toBe(thrown);
        if(stage!=='selectCurrent'){
          const mode=stage==='resolve'?'RESOLVE':'REVALIDATE';
          const write=await mappedFailure(()=>consumer.requireProfessionalReviewPackage(p,{...s,...before.professionalPackage},mode));
          expect(write).toMatchObject({status,code});
          if(status===500)expect(write.original).toBe(thrown);
        }else{
          for(const mode of ['RESOLVE','REVALIDATE'] as const){
            const write=await mappedFailure(()=>consumer.requireProfessionalReviewPackage(p,{...s,...before.professionalPackage},mode));
            expect(write).toMatchObject({status,code});
            if(status===500)expect(write.original).toBe(thrown);
          }
        }
      }
      (p as any)[stage]=orig;
      expect(await read(p,s)).toEqual(before);
    });
  }
  it.each(['RESOLVE','REVALIDATE'] as const)('retains legacy opaque native deadline behavior: %s',async mode=>{
    const p=new TestProfessionalReviewContentProvider(), error=await platformTimeout();
    p[mode==='RESOLVE'?'resolve':'revalidate']=async()=>{throw error;};
    const old=await mappedFailure(()=>consumer.requireProfessionalReviewPackage(p,{...scope,...TEST_A5001_PACKAGE},mode));
    expect(old).toMatchObject({status:500,code:'INTERNAL_ERROR'});
    expect(old.original).toBe(error);
  });

  for(const s of reviewScopes){
    for(const normalization of ['TRIM','PRESERVE'] as const){
      it.each(['RESOLVE','REVALIDATE'] as const)(`enforces only declared required text in ${s.stream}, ${normalization}: %s`,async mode=>{
        const p=new TestPresentationProfessionalReviewProvider();
        rebuild(p,m=>{
          m.fields=[
            {key:'statement',label:'隔离技术测试：明确记录',required:true,kind:'TEXT',maxLength:40},
            {key:'additional',label:'隔离技术测试：补充记录',required:false,kind:'TEXT',maxLength:40},
          ];
          m.responseContract.textNormalization=normalization;
        },s);
        const ready=await read(p,s);
        expect(ready.fields.map(f=>[f.key,f.required])).toEqual([['statement',true],['additional',false]]);
        const compiled=await consumer.requireProfessionalReviewPackage(p,{...s,...ready.professionalPackage},mode);
        for(const empty of [{},{additional:'可选内容'},{statement:''},{statement:'   '},{statement:'\t\n\r'},{statement:'\u00a0\u3000'},{statement:'\u0085\ufeff'},{statement:' '.repeat(41)}]){
          expect(()=>compiled.validateAndNormalizeResponse(empty)).toThrow('PROFESSIONAL_RESPONSE_INVALID');
        }
        const authored='  不知道  ';
        const normalized=normalization==='TRIM'?authored.trim():authored;
        expect(compiled.validateAndNormalizeResponse({statement:authored})).toEqual({statement:normalized});
        expect(compiled.validateAndNormalizeResponse({statement:'嗯'})).toEqual({statement:'嗯'});
        expect(compiled.validateAndNormalizeResponse({statement:authored,additional:'  '})).toEqual({statement:normalized,additional:normalization==='TRIM'?'':'  '});
        expect(compiled.validateAndNormalizeResponse({statement:'x'.repeat(40)})).toEqual({statement:'x'.repeat(40)});
        expect(()=>compiled.validateAndNormalizeResponse({statement:' '+ 'x'.repeat(40)})).toThrow('PROFESSIONAL_RESPONSE_INVALID');
      });
    }
  }
  it.each(['RESOLVE','REVALIDATE'] as const)('keeps the prior opaque response grammar unchanged: %s',async mode=>{
    const p=new TestProfessionalReviewContentProvider();
    const compiled=await consumer.requireProfessionalReviewPackage(p,{...scope,...TEST_A5001_PACKAGE},mode);
    expect(compiled.validateAndNormalizeResponse({outcome:'SAME',note:'  原回答  '})).toEqual({outcome:'SAME',note:'原回答'});
    // Existing opaque supplier remains independently responsible for its own grammar.
    expect(compiled.validateAndNormalizeResponse({outcome:'SAME',note:'  '})).toEqual({outcome:'SAME',note:''});
  });

  // The same fixed source carries manifest/display data plus the complete
  // proof identity which both existing review writers persist in PG JSONB.
  function fixedVariant(s:typeof scope|typeof scope2,kind:string,suffix:string){
    const p=testPresentationPackage(s.stream),m=p.manifest as any,proof:any=structuredClone(p.resolved.proof);
    const text='隔离技术来源'+suffix;
    switch(kind){
      case 'packageId':m.packageId=text;break;
      case 'packageVersion':m.packageVersion=text;break;
      case 'sourceRef':m.sourceRefs[0]=text;break;
      case 'optionValue':m.fields[0].options[1].value=text;break;
      case 'fieldLabel':m.fields[0].label=text;break;
      case 'optionLabel':m.fields[0].options[0].label=text;break;
      case 'otherScope':proof.scope.push({stream:s.stream,scenePackageVersion:text});break;
      case 'approvalProofRef':proof.approvalProofRef=text;break;
      case 'reviewerIdentity':proof.reviewerIdentity=text;break;
      case 'reviewerQualificationRef':proof.reviewerQualificationRef=text;break;
      case 'approvalBindingKey':proof.approvalBinding[text]='隔离技术元数据';break;
      case 'approvalBindingValue':proof.approvalBinding.metadata={note:text};break;
      case 'reviewedAt':proof.reviewedAt+=suffix;break;
      case 'publishedAt':proof.publishedAt+=suffix;break;
      case 'effectiveFrom':proof.effectiveFrom+=suffix;break;
      case 'effectiveTo':proof.effectiveTo='2028-01-01T00:00:00.000Z'+suffix;break;
      default:throw new Error('unknown fixed source control');
    }
    const bytes=Buffer.from(JSON.stringify(m),'utf8'),contentHash='sha256:'+createHash('sha256').update(bytes).digest('hex');
    Object.assign(p.identity,{packageId:m.packageId,packageVersion:m.packageVersion,contentHash});
    Object.assign(proof,{packageId:m.packageId,packageVersion:m.packageVersion,contentHash,sourceRefs:m.sourceRefs});
    Object.assign(proof.approvalBinding,p.identity);
    p.resolved={...p.resolved,proof,presentationBytes:bytes,loadedContentHash:contentHash};
    return p;
  }
  const fixedCases=['packageId','packageVersion','sourceRef','optionValue','fieldLabel','optionLabel','otherScope','approvalProofRef','reviewerIdentity','reviewerQualificationRef','approvalBindingKey','approvalBindingValue','reviewedAt','publishedAt','effectiveFrom','effectiveTo'];
  for(const s of reviewScopes){
    it.each(fixedCases)(`rejects nonrepresentable fixed ${s.stream} package data: %s`,async kind=>{
      for(const suffix of ['\0','\ud800']){
        const p=new TestPresentationProfessionalReviewProvider(),variant=fixedVariant(s,kind,suffix);
        p.packages.set(s.stream,variant);const id=variant.identity;
        await unavailable(read(p,s));
        for(const mode of ['RESOLVE','REVALIDATE'] as const)
          await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...id},mode));
        p.packages.set(s.stream,testPresentationPackage(s.stream));expect((await read(p,s)).fields.length).toBe(2);
      }
    });
    it(`does not replace an exact owner-selected identity via request DTO trimming: ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider();const original=await read(p,s);
      const selector=p.selectCurrent.bind(p);
      for(const key of ['packageId','packageVersion'] as const){
        p.selectCurrent=async scope=>{const id=await selector(scope);return id?{...id,[key]:' '+id[key]+' '}:null;};
        await unavailable(read(p,s));
        for(const mode of ['RESOLVE','REVALIDATE'] as const)
          await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...original.professionalPackage},mode));
      }
      p.selectCurrent=selector;expect(await read(p,s)).toEqual(original);
    });
    it(`preserves ordinary multilingual fixed boundaries and optional input: ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider(),variant=testPresentationPackage(s.stream),m=variant.manifest as any;
      m.packageId='包'.repeat(200);m.packageVersion='版'.repeat(200);
      m.sourceRefs=['源'.repeat(800)];m.fields[0].label='题'.repeat(200);
      m.fields[0].options[1]={value:'𐀀'.repeat(60),label:'选'.repeat(200)};
      m.fields.push({key:'x'.repeat(80),label:'可选补充',required:false,kind:'TEXT',maxLength:8000});
      m.responseContract.textNormalization='PRESERVE';
      const bytes=Buffer.from(JSON.stringify(m),'utf8'),contentHash='sha256:'+createHash('sha256').update(bytes).digest('hex');
      Object.assign(variant.identity,{packageId:m.packageId,packageVersion:m.packageVersion,contentHash});
      const proof:any=structuredClone(variant.resolved.proof);
      Object.assign(proof,variant.identity,{sourceRefs:m.sourceRefs,approvalProofRef:'审批来源'.repeat(120),reviewerIdentity:'真实隔离审核员标记',reviewerQualificationRef:'资格来源'});
      Object.assign(proof.approvalBinding,variant.identity,{metadata:{note:'完整中文扩展标记'}});
      variant.resolved={...variant.resolved,proof,presentationBytes:bytes,loadedContentHash:contentHash};
      p.packages.set(s.stream,variant);const ready=await read(p,s);
      expect(ready.professionalPackage).toStrictEqual(variant.identity);expect(ready.fields).toStrictEqual(m.fields);
      for(const mode of ['RESOLVE','REVALIDATE'] as const){
        const value=await consumer.requireProfessionalReviewPackage(p,{...s,...ready.professionalPackage},mode);
        expect(consumer.professionalReviewPackageProofIdentity(value.proof)).toStrictEqual(consumer.professionalReviewPackageProofIdentity(proof));
        expect(value.validateAndNormalizeResponse({outcome:m.fields[0].options[1].value,note:'  不知道  '})).toEqual({outcome:m.fields[0].options[1].value,note:'  不知道  '});
      }
      const restore=p.revalidate.bind(p);p.revalidate=async input=>{const v=await restore(input);return v?{...v,proof:{...v.proof,approvalProofRef:'来源\0'}}:null;};
      await unavailable(read(p,s));await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...ready.professionalPackage},'REVALIDATE'));
      p.revalidate=restore;expect(await read(p,s)).toEqual(ready);
    });
  }
  it('does not widen the new fixed-source rule into an opaque provider contract',async()=>{
    const p=new TestProfessionalReviewContentProvider(),resolve=p.resolve.bind(p);
    p.resolve=async input=>{const v=await resolve(input);return v?{...v,proof:{...v.proof,reviewerIdentity:'旧不透明来源\0'}}:null;};
    const value=await consumer.requireProfessionalReviewPackage(p,{...scope,...TEST_A5001_PACKAGE},'RESOLVE');
    expect(value.proof.reviewerIdentity).toBe('旧不透明来源\0');
  });

  const ordinaryLabels=[
    'Your family profile: a note in your own words',
    'Your family profile — a note in your own words',
    'Metadata: ordinary record',
    'Data: a family note',
    'Data: a family note, with detail',
    'File: a note',
    'File:',
    'Data:',
    'The quoted label "www." is not an address.',
    'A word wowww. Then a normal note',
    '这里写的是“www.”',
    'www.',
    'case-file: a note',
    'archive.file: a note',
    'family_file: a note',
    'record+data: ordinary note',
    '家庭档案：请用自己的话记录',
    '家庭 profile: 自己的话',
    '时间08:30；版本 v1.2.3；PM:7，普通记录',
    'Reference: ordinary punctuation (2.5)',
  ];
  const independentForbiddenLabels=[
    'file:/neutral', 'File: /neutral', 'Data:text/plain,neutral', 'Data: text/plain,neutral', 'JavaScript:neutral', 'JavaScript: neutral',
    'mailto:nobody@neutral.invalid', 'mailto: nobody@neutral.invalid', 'Note (file:/neutral)',
    '提示-data:text/plain,neutral', '1.file:/neutral', '中文FILE:/neutral',
    'Note: https://neutral.invalid/path', '说明 FTP://neutral.invalid/path',
    '说明 review+sample.1://neutral.invalid/path', '说明 www.neutral.invalid',
    '说明 www.例子.invalid', 'See pre.www.neutral.invalid', 'See newwww.neutral.invalid',
    '普通<标记>', '普通\u0000记录', '普通\n记录',
  ];
  for(const s of reviewScopes){
    it(`allows complete ordinary words, compound labels and multilingual punctuation unchanged: ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider();
      for(const label of ordinaryLabels){
        for(const position of ['FIELD','OPTION'] as const){
          p.packages.set(s.stream,testPresentationPackage(s.stream));
          rebuild(p,m=>{if(position==='FIELD')m.fields[0].label=label;else m.fields[0].options[1].label=label;},s);
          const ready=await read(p,s);
          expect(position==='FIELD'?ready.fields[0].label:(ready.fields[0] as any).options[1].label).toBe(label);
          for(const mode of ['RESOLVE','REVALIDATE'] as const){
            const value=await consumer.requireProfessionalReviewPackage(p,{...s,...ready.professionalPackage},mode);
            expect(value.validateAndNormalizeResponse({outcome:'SAME',note:'  不知道  '})).toEqual({outcome:'SAME',note:'不知道'});
          }
        }
      }
    });
    it(`retains the independent opaque marker and full URL/markup/control boundary in both labels: ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider();
      for(const label of independentForbiddenLabels){
        for(const position of ['FIELD','OPTION'] as const){
          p.packages.set(s.stream,testPresentationPackage(s.stream));
          rebuild(p,m=>{if(position==='FIELD')m.fields[0].label=label;else m.fields[0].options[1].label=label;},s);
          const id=(await p.selectCurrent(s))!;
          await unavailable(read(p,s));
          for(const mode of ['RESOLVE','REVALIDATE'] as const)
            await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...id},mode));
        }
      }
    });
  }

  // G8: literal display operators are not executable markup. Keep the same
  // package validation on the public read and both writer checks.
  const plainOperatorLabels=[
    '记录顺序示例：先出门，再到站。',
    '记录顺序示例：先出门 -> 再到站。',
    '本周填写的次数比上周少',
    '本周填写的次数 < 上周',
    '记录顺序 A <- B，A <-> B',
    '3 < 5；9 > 2；1 <= 2；6 >= 4',
    'a<b；A>B；x<5；5>y',
    '5 < 7 and 9 > 2',
    '5≤7；９＞２；〈普通记录〉；《记录》',
    '单独符号 < 和 >；<>；<<；>>',
    '<', '>', '->', '≤', '  <  ',
    '记录 < 说明 > 仍为普通文字',
    '记录 & 比较 < 2；“普通”',
    '普通记录\u3000<\u3000参考',
    '< 记录 >',
    '普通文字 **记录** 与 Unicode →',
    '中'.repeat(199)+'<',
  ];
  const excludedMarkupOrBounds=[
    '普通<b>记录</b>', '普通<item />', '普通</item>',
    '普通<item title="note">', '普通<标记>',
    '普通<!--记录说明-->', '普通<!DOCTYPE note>',
    '普通<?xml version="1.0"?>',
    'https://neutral.invalid/sample', 'www.例子.invalid',
    '记录\n说明', '记录\t说明', '普通\u007f说明',
    '普通\u0000说明', '', ' \u3000 ', '中'.repeat(200)+'<',
  ];
  for(const s of reviewScopes){
    it(`allows literal comparison signs and arrows as exact display text, not executable markup: ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider();
      for(const label of plainOperatorLabels){
        for(const position of ['FIELD','OPTION'] as const){
          p.packages.set(s.stream,testPresentationPackage(s.stream));
          rebuild(p,m=>{
            if(position==='FIELD')m.fields[0].label=label;else m.fields[0].options[1].label=label;
            m.responseContract.textNormalization='PRESERVE';
          },s);
          const ready=await read(p,s);
          expect(position==='FIELD'?ready.fields[0].label:(ready.fields[0] as any).options[1].label).toBe(label);
          for(const mode of ['RESOLVE','REVALIDATE'] as const){
            const v=await consumer.requireProfessionalReviewPackage(p,{...s,...ready.professionalPackage},mode);
            expect(v.validateAndNormalizeResponse({outcome:'SAME',note:'  我记下 A < B -> C  '})).toEqual({outcome:'SAME',note:'  我记下 A < B -> C  '});
          }
        }
      }
    });
    it(`retains static structured markup, URL, control bytes and declared display bounds: ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider();
      for(const label of excludedMarkupOrBounds){
        for(const position of ['FIELD','OPTION'] as const){
          p.packages.set(s.stream,testPresentationPackage(s.stream));
          rebuild(p,m=>{if(position==='FIELD')m.fields[0].label=label;else m.fields[0].options[1].label=label;},s);
          const id=(await p.selectCurrent(s))!;
          await unavailable(read(p,s));
          for(const mode of ['RESOLVE','REVALIDATE'] as const)
            await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...id},mode));
        }
      }
    });
  }

  // G9: ordinary loss and recovery of the same explicitly selected source.
  // Real TCP/HTTP connections use only our local test listener; no supplier,
  // professional publication or external resource is involved.
  async function localSource(){
    const {createServer}=await import('node:http');
    const {createConnection}=await import('node:net');
    const {lookup}=await import('node:dns/promises');
    const addresses=await lookup('localhost',{all:true});
    expect(addresses.length).toBeGreaterThan(0);
    expect(addresses.every(x=>x.address==='127.0.0.1'||x.address==='::1')).toBe(true);
    let listener:ReturnType<typeof createServer>|undefined,port=0;
    async function start(){
      const owned=createServer((_req,res)=>{res.setHeader('Connection','close');res.end('ready');});
      await new Promise<void>((resolve,reject)=>{owned.once('error',reject);owned.listen(port,'127.0.0.1',resolve);});
      port=(owned.address() as import('node:net').AddressInfo).port;listener=owned;
    }
    async function stop(){
      if(!listener)return;
      const owned=listener;listener=undefined;
      await new Promise<void>((resolve,reject)=>owned.close(error=>error?reject(error):resolve()));
    }
    async function contact(kind:'TCP_V4'|'HTTP_V4'|'TCP_LOCALHOST'|'HTTP_LOCALHOST'){
      const host=kind.endsWith('LOCALHOST')?'localhost':'127.0.0.1';
      if(kind.startsWith('TCP')){
        await new Promise<void>((resolve,reject)=>{
          const socket=createConnection({host,port,autoSelectFamily:true});
          socket.once('error',reject);socket.once('connect',()=>{socket.destroy();resolve();});
        });
      }else{
        const reply=await fetch('http://'+host+':'+port,{signal:AbortSignal.timeout(3000)});
        expect(reply.status).toBe(200);expect(await reply.text()).toBe('ready');
      }
    }
    await start();
    return {start,stop,contact};
  }
  const localWireKinds=['TCP_V4','HTTP_V4','TCP_LOCALHOST','HTTP_LOCALHOST'] as const;
  for(const s of reviewScopes){
    it.each(providerStages)(`distinguishes real local source refusal and intact peer/recovery in ${s.stream}: %s`,async stage=>{
      const p=new TestPresentationProfessionalReviewProvider(),other=s.stream===scope.stream?scope2:scope;
      const baseline=await read(p,s),peer=await read(p,other),original=p[stage].bind(p);
      const source=await localSource();
      try{
        for(const kind of localWireKinds){
          let transportError:unknown;
          (p as any)[stage]=async(input:typeof s)=>{
            if(input.stream===s.stream){
              try{await source.contact(kind);}
              catch(error){transportError=error;throw error;}
            }
            return original(input as any);
          };
          expect(await read(p,s)).toEqual(baseline);
          await source.stop();
          const result=await mappedFailure(()=>read(p,s));
          expect(result).toMatchObject({status:503,code:'DEPENDENCY_UNAVAILABLE'});
          // The actual local native error remains the evidence, not its name
          // or an Error synthesized with only a matching message.
          const wire=(kind.startsWith('HTTP')?(transportError as Error).cause:transportError) as any;
          expect(wire).toBeInstanceOf(Error);expect(wire.code).toBe('ECONNREFUSED');
          const members=wire instanceof AggregateError?wire.errors:[wire];
          const {getSystemErrorMap}=await import('node:util');
          expect(members.length).toBeGreaterThan(0);
          for(const item of members){
            expect(item).toBeInstanceOf(Error);expect(item).toMatchObject({code:'ECONNREFUSED',syscall:'connect'});
            expect(getSystemErrorMap().get(item.errno)?.[0]).toBe('ECONNREFUSED');
          }
          for(const mode of ['RESOLVE','REVALIDATE'] as const){
            if(stage==='selectCurrent'||(stage==='resolve'&&mode==='RESOLVE')||(stage==='revalidate'&&mode==='REVALIDATE')){
              await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...baseline.professionalPackage},mode));
            }
          }
          expect(await read(p,other)).toEqual(peer);
          await source.start();
          expect(await read(p,s)).toEqual(baseline);
        }
      }finally{(p as any)[stage]=original;await source.stop();}
    });
  }

  it('keeps actual refusal in legacy opaque provider and unrelated/self-described faults outside opt-in normalization',async()=>{
    const source=await localSource();
    let actual:unknown;
    try{await source.stop();await source.contact('TCP_V4');throw new Error('local source unexpectedly reachable');}
    catch(error){actual=error;}
    finally{await source.stop();}
    expect(actual).toBeInstanceOf(Error);
    expect(actual).toMatchObject({code:'ECONNREFUSED',syscall:'connect'});
    const fake=Object.assign(new Error('ordinary error with matching code'),{code:'ECONNREFUSED'});
    const unknown=new TypeError('ordinary programming fault');
    const unrelatedWrapper=new TypeError('unrelated computation failed',{cause:unknown});
    const otherWrapper=new Error('unexpected implementation fault',{cause:actual});
    const falseCause=new TypeError('unproven transport information',{cause:{code:'ECONNREFUSED',syscall:'connect'}});
    const unknownMixed=Object.assign(new AggregateError([actual,unknown],'ordinary mixed error'),{code:'ECONNREFUSED'});
    const explicit={code:'DEPENDENCY_UNAVAILABLE'};
    for(const error of [fake,{code:'ECONNREFUSED'},unknown,unrelatedWrapper,otherWrapper,falseCause,unknownMixed,explicit] as const){
      const p=new TestPresentationProfessionalReviewProvider();
      const previous=p.selectCurrent.bind(p);
      p.selectCurrent=async()=>{throw error;};
      const result=await mappedFailure(()=>read(p));
      const status=error===explicit?503:500;
      expect(result).toMatchObject({status,code:status===503?'DEPENDENCY_UNAVAILABLE':'INTERNAL_ERROR'});
      if(status===500)expect(result.original).toBe(error);
      p.selectCurrent=previous;
    }
    for(const mode of ['RESOLVE','REVALIDATE'] as const){
      const legacy=new TestProfessionalReviewContentProvider(),stage=mode==='RESOLVE'?'resolve':'revalidate';
      legacy[stage]=async()=>{throw actual;};
      const result=await mappedFailure(()=>consumer.requireProfessionalReviewPackage(legacy,{...scope,...TEST_A5001_PACKAGE},mode));
      expect(result).toMatchObject({status:500,code:'INTERNAL_ERROR'});expect(result.original).toBe(actual);
    }
  });

  // G11: a name followed by whitespace does not itself prove a complete tag.
  // All examples are literal display text or neutral, ordinary static markup;
  // do not evaluate, render, fetch or rewrite either kind.
  const ordinaryDisplayStructureLabels=[
    '记录次数：本周少于上周 / 周末多于平日',
    '记录次数：本周 < 上周 / 周末 > 平日',
    '记录次数：本周<上周 / 周末>平日',
    '今週<先週 / 週末>平日',
    'Review count: thisWeek<lastWeek / weekend>weekday',
    'A<B / C>D',
    '本周<上周 与 周末>平日',
    'a< b + c>d',
    'a<b × c / d>e',
    'a<b / >c',
    'a<b/c>d',
    'a<b；A>B；x<5；5>y',
    '范围：A<b，c>d',
    '本周<上周；周末>平日',
    '范围：A<=B / C>=D；A<-B；A<->B',
    '数字记录：n<4 / 5>m',
    '本周＜上周／周末＞平日',
    '普通符号：<! 提示 > 与 <? 说明 >',
    '记录 < 说明 > / < 参考 >',
  ];
  const completeStaticMarkupLabels=[
    '普通<b>记录</b>',
    '普通<item />',
    '普通</item >',
    '普通<item disabled>',
    '普通<item title="A > B">',
    "普通<item title='A < B'>",
    '普通<item title=ordinary>',
    '普通<item path=one/two>',
    '普通<item title = "A > B" flag />',
    '普通<item-title>',
    '普通<记录 属性="A > B" />',
    "普通<记录 属性='普通文字'>",
    '普通</记录>',
    '普通<记录:项 属性="普通">',
    '普通<!--记录说明-->',
    '普通<!DOCTYPE note>',
    '普通<?xml version="1.0"?>',
    '普通<![CDATA[记录说明]]>',
    '普通<!ELEMENT note (#PCDATA)>',
    // These byte shapes really are regular tags; ambiguous author intent
    // cannot decide whether a syntactically complete tag is allowed.
    'a<b and c>d',
    'a<b + c>d',
    'a<b × c>d',
    '本周<上周>平日',
    '普通<标记>',
    '记录 FTP://neutral.invalid/example',
  ];
  for(const s of reviewScopes){
    it(`keeps actual ordinary comparison and separator syntax as exact display text in ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider();
      for(const label of ordinaryDisplayStructureLabels){
        for(const position of ['FIELD','OPTION'] as const){
          p.packages.set(s.stream,testPresentationPackage(s.stream));
          rebuild(p,m=>{
            if(position==='FIELD')m.fields[0].label=label;else m.fields[0].options[1].label=label;
            m.responseContract.textNormalization='PRESERVE';
          },s);
          const ready=await read(p,s);
          expect(position==='FIELD'?ready.fields[0].label:(ready.fields[0] as any).options[1].label).toBe(label);
          for(const mode of ['RESOLVE','REVALIDATE'] as const){
            const v=await consumer.requireProfessionalReviewPackage(p,{...s,...ready.professionalPackage},mode);
            expect(v.validateAndNormalizeResponse({outcome:'SAME',note:'  记录次数：本周<上周 / 周末>平日  '})).toEqual({outcome:'SAME',note:'  记录次数：本周<上周 / 周末>平日  '});
          }
        }
      }
    });
    it(`keeps complete ordinary static markup and independent actual URL out of both display positions in ${s.stream}`,async()=>{
      const p=new TestPresentationProfessionalReviewProvider();
      for(const label of completeStaticMarkupLabels){
        for(const position of ['FIELD','OPTION'] as const){
          p.packages.set(s.stream,testPresentationPackage(s.stream));
          rebuild(p,m=>{if(position==='FIELD')m.fields[0].label=label;else m.fields[0].options[1].label=label;},s);
          const id=(await p.selectCurrent(s))!;
          await unavailable(read(p,s));
          for(const mode of ['RESOLVE','REVALIDATE'] as const)
            await unavailable(consumer.requireProfessionalReviewPackage(p,{...s,...id},mode));
        }
      }
    });
  }
});
