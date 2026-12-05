import { describe,it,expect } from 'vitest';
// @ts-expect-error - plain .mjs verification helper without type declarations
import { canonicalReviewSchema } from '../../scripts/lib/review-openapi-equivalence.mjs';

// OR3/RO12: the bounded comparator never strips constraints to get GREEN.
const canonical=(schema:unknown)=>canonicalReviewSchema(schema,{});
describe('T007 Review strict contract equivalence',()=>{
  it('preserves nullable enum semantics instead of folding a literal across null',()=>{
    expect(canonical({enum:['UNKNOWN',null]})).toEqual(canonical({anyOf:[{type:'string',enum:['UNKNOWN']},{type:'null'}]}));
    expect(canonical({enum:['UNKNOWN',null]})).not.toEqual(canonical({type:'string',const:'UNKNOWN'}));
    expect(canonical({oneOf:[{enum:['UNKNOWN']},{enum:['UNKNOWN']}]})).not.toEqual(canonical({enum:['UNKNOWN']}));
  });
  it.each(['minLength','maxLength','minimum','maximum','minItems','maxItems','uniqueItems','contains','pattern','format','additionalProperties'])
    ('retains %s rather than treating a weakened schema as equivalent',keyword=>{
      const value=keyword==='contains'?{const:'NOT_ASSESSED'}:keyword==='pattern'?'\\S':keyword==='format'?'uuid'
        :['uniqueItems','additionalProperties'].includes(keyword)?false:1;
      expect(canonical({[keyword]:value})).not.toEqual(canonical({}));
    });
  it('does not ignore an arbitrary UUID pattern or unknown format restriction',()=>{
    expect(canonical({type:'string',format:'uuid',pattern:'^forged$'})).not.toEqual(canonical({type:'string',format:'uuid'}));
  });
  it('only intersects the frozen Error code restriction and retains strictness/required',()=>{
    const base={type:'object',required:['code','message'],additionalProperties:false,properties:{code:{type:'string'},message:{type:'string'}}};
    const composed={allOf:[base,{properties:{code:{const:'CASE_NOT_FOUND'}}}]};
    expect(canonical(composed)).toEqual(canonical({...base,properties:{...base.properties,code:{type:'string',enum:['CASE_NOT_FOUND']}}}));
    expect(canonical(composed)).not.toEqual(canonical({...base,additionalProperties:true}));
  });
});
