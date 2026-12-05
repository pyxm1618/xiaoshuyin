// T007/OR3: bounded comparison for the self-contained 3.1 Review attachment.
// Unlike the legacy normalizer, retain all validation bounds/patterns. Only
// the exact UUID/UTC generator patterns recorded by Audit 1 are acknowledged.
import { isDeepStrictEqual } from 'node:util';

const UUID_PATTERN = '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$';
const UTC_PATTERN = '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$';
const presentation = new Set(['description','title','$schema','examples','example']);
function resolve(node, root) {
  if (!node?.$ref) return node;
  if (!node.$ref.startsWith('#/')) throw new Error('Review contract requires local refs');
  const value=node.$ref.slice(2).split('/').reduce((value,key)=>value?.[key.replace(/~1/g,'/').replace(/~0/g,'~')],root);
  if (!value) throw new Error(`Unresolved Review reference: ${node.$ref}`);
  return resolve(value,root);
}
function sorted(values) { return [...values].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))); }

export function canonicalReviewSchema(input, root, differences = []) {
  const node=resolve(input,root);
  if (Array.isArray(node)) return node.map(value=>canonicalReviewSchema(value,root,differences));
  if (node===null || typeof node!=='object') return node;
  // The attachment uses exactly this Error + code intersection. Merge only
  // its code properties, retaining the base's strict object/required contract.
  if (node.allOf?.length===2) {
    const base=resolve(node.allOf[0],root), restriction=resolve(node.allOf[1],root);
    if (base.type==='object' && Object.keys(restriction).length===1 &&
      Object.keys(restriction.properties??{}).join(',')==='code') {
      return canonicalReviewSchema({...base,properties:{...base.properties,code:{...base.properties.code,...restriction.properties.code}}},root,differences);
    }
  }
  const result={};
  for(const [key,value] of Object.entries(node)) {
    if(presentation.has(key) || key.startsWith('x-')) continue;
    if(key==='pattern' && ((node.format==='uuid' && value===UUID_PATTERN) || (node.format==='date-time' && value===UTC_PATTERN))) {
      differences.push({format:node.format,pattern:value});continue;
    }
    result[key]=canonicalReviewSchema(value,root,differences);
  }
  if(Object.hasOwn(result,'const')) { result.enum=[result.const];delete result.const; }
  if(result.enum) {
    result.enum=sorted(result.enum);
    const matches=value=>result.type==='integer'?Number.isInteger(value):result.type==='number'?typeof value==='number'
      :result.type==='null'?value===null:typeof value===result.type;
    if(result.type && result.enum.every(matches)) delete result.type; // redundant, not relaxed
  }
  for(const keyword of ['anyOf','oneOf']) {
    const branches=result[keyword];
    if(!branches) continue;
    // enum + null is precisely a nullable enum, NOT a nullable literal type.
    const enumerations=branches.map(branch=>Object.keys(branch).join(',')==='type' && branch.type==='null'?{enum:[null]}:branch);
    if(enumerations.every(branch=>Object.keys(branch).join(',')==='enum')) {
      const values=enumerations.flatMap(branch=>branch.enum);
      if(keyword==='anyOf' || new Set(values.map(JSON.stringify)).size===values.length) {
        delete result[keyword];result.enum=sorted([...new Map(values.map(value=>[JSON.stringify(value),value])).values()]);
      }
    } else result[keyword]=sorted(branches);
  }
  if(Array.isArray(result.required)) result.required=sorted(result.required);
  if(result.propertyNames?.type==='string' && Object.keys(result.propertyNames).length===1) delete result.propertyNames;
  if(result.additionalProperties && typeof result.additionalProperties==='object' && Object.keys(result.additionalProperties).length===0)
    result.additionalProperties=true;
  return Object.fromEntries(Object.entries(result).sort(([a],[b])=>a.localeCompare(b)));
}

export const REVIEW_GENERATED_SCHEMAS=['CaregiverOpenReviewRequest','CaregiverReviewOpenView','CaregiverReviewCollection',
  'CaregiverReviewPlanSnapshot','CaregiverReviewSourceIndexEntry','CaregiverReviewNotFound','CaregiverReviewInvalid','CaregiverReviewConflict',
  'CaregiverReviewUnauthenticated','CaregiverReviewInternalError'];

export function compareReviewOpenApi(frozen,generated) {
  const path='/api/v1/cases/{id}/reviews',fpath=frozen.paths?.[path],gpath=generated.paths?.[path];
  if(!fpath || !gpath) throw new Error('Missing Review path');
  const differences=[];
  const compare=(a,b,where)=>{
    const left=canonicalReviewSchema(a,frozen),right=canonicalReviewSchema(b,generated,differences);
    if(!isDeepStrictEqual(left,right)) throw new Error(`Review ${where} differs\nfrozen: ${JSON.stringify(left)}\ngenerated: ${JSON.stringify(right)}`);
  };
  for(const method of ['get','post']) {
    const f=fpath[method],g=gpath[method];
    if(!f || !g || f.operationId!==g.operationId) throw new Error(`Review ${method} operation differs`);
    compare(f.security??frozen.security,g.security??generated.security,`${method} security`);
    const params=(operation,pathItem,root)=>[...pathItem.parameters??[],...operation.parameters??[]].map(p=>resolve(p,root))
      .sort((a,b)=>`${a.in}:${a.name}`.localeCompare(`${b.in}:${b.name}`));
    compare(params(f,fpath,frozen),params(g,gpath,generated),`${method} parameters`);
    compare(f.requestBody??null,g.requestBody??null,`${method} request`);
    if(!isDeepStrictEqual(Object.keys(f.responses).sort(),Object.keys(g.responses).sort())) throw new Error(`Review ${method} status set differs`);
    for(const status of Object.keys(f.responses)) {
      const fr=resolve(f.responses[status],frozen),gr=resolve(g.responses[status],generated);
      compare(fr.content,gr.content,`${method} ${status} body`);
      if(status==='200') compare(fr.headers.ETag,gr.headers.ETag,`${method} ETag`);
    }
  }
  if(Object.keys(fpath).some(key=>['put','patch','delete'].includes(key)) || Object.keys(gpath).some(key=>['put','patch','delete'].includes(key)))
    throw new Error('Review Open/Read has an extra operation');
  return {operations:[`GET ${path}`,`POST ${path}`],schemas:REVIEW_GENERATED_SCHEMAS,
    acknowledgedPatterns:[...new Map(differences.map(value=>[value.format,value])).values()]};
}
