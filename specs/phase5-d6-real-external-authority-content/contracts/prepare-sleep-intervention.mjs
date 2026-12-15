// Usage: node prepare-sleep-intervention.mjs sleep-source-excerpts.json A.docx B.docx
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const [excerptPath, ...originals] = process.argv.slice(2);
if (!excerptPath || originals.length !== 2) throw Error('Supply excerpts, A.docx and B.docx');
const readParagraphs = `
from zipfile import ZipFile
from io import BytesIO
from xml.etree.ElementTree import fromstring
import sys, json
with ZipFile(BytesIO(sys.stdin.buffer.read())) as doc:
    root = fromstring(doc.read("word/document.xml"))
w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
print(json.dumps(["".join(t.text or "" for t in p.iter(w+"t")) for p in root.iter(w+"p")]))
`;
function blob(bytes) {
  return createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
}
const sources = JSON.parse(readFileSync(excerptPath,'utf8'));
const frozen = readFileSync(new URL('sleep-source-excerpts.json',import.meta.url));
const expected = JSON.parse(frozen);
const cited = new Set();
for (const [i, source] of expected.entries()) {
  const bytes = readFileSync(originals[i]);
  if (blob(bytes) !== source.blob) throw Error(originals[i] + ' blob mismatch for ' + source.path);
  const paragraphs = JSON.parse(execFileSync('python3',['-c',readParagraphs],{input:bytes,encoding:'utf8'}));
  const supplied = sources[i]?.paragraphs ?? {};
  for (const n of new Set([...Object.keys(source.paragraphs), ...Object.keys(supplied)])) {
    if (!Object.hasOwn(source.paragraphs,n) || source.paragraphs[n] !== paragraphs[n-1] ||
        supplied[n] !== paragraphs[n-1]) throw Error(source.path + ' paragraph ' + n);
    cited.add((i === 0 ? 'A' : 'B') + n);
  }
}
if (blob(frozen) !== '4b0227f137330231c256bb2f2bb589a79f77664f' ||
    !isDeepStrictEqual(sources,expected)) throw Error(excerptPath + ' frozen excerpt mismatch');

const fields = {};
function entry(refs, known, missing, blocks = ['CANDIDATE']) {
  const list = refs ? refs.split(' ') : [];
  for (const ref of list) if (!cited.has(ref)) throw Error('Unknown paragraph ' + ref);
  return { refs:list, known, missing, blocks };
}
const problem = 'A1685 A1686 A1843 A1844';
const observations = 'A1791 A1799 A1807 A1815 A1838';
fields.target_problem_or_mechanism = entry(problem,'晚间使用或拖延影响入睡，伴催促冲突','本案机制须核实',['APPLICABILITY']);
fields.formulation_dependencies = entry(problem,'Case A 入睡、家庭应对与使用行为','依赖项与未知处理');
fields.supporting_evidence_requirements = entry(observations,'分列家长报告、孩子反馈与本人观察','证据要求及同案引用',['CANDIDATE','APPLICABILITY']);
fields.applicable_conditions = entry(problem,'不能按时长归因','适用判据及设备范围');
fields.exclusion_or_contraindication_conditions = entry('',null,'禁忌及排除条件');
fields.age_and_development_scope = entry('',null,'年龄及发展阶段');
fields.rationale = entry(problem,'兼顾使用和睡眠，减少催促','本案解释须核实',['APPLICABILITY']);
fields.intervention_steps = entry('A1724 A1725 A1726 A1727 A1767 A1844','家长少催促，可共同讨论并沿用 AA6 具体作息','本案作息与分工',['APPLICABILITY']);
fields.participation_and_consent_requirements = entry('A1711 A1762 A1844','共同讨论需本人参与，保留拒绝','参与及同意条件');
fields.baseline_and_observation = entry(observations + ' B218 B316','分来源记录，合约仅为例，次日感受不可代答','基线和观察定义、值域、时效');
fields.expected_observable_change = entry(problem,'对照入睡、催促冲突、使用变化','改善与保护判据');
fields.burden_and_barriers = entry('A1756 A1758 A1760 A1762 A1782','了解阻力，可调整，由家长决定，无分数门槛','本案负担',['APPLICABILITY']);
fields.adverse_or_worsening_signals = entry(problem,'保留睡眠更差及冲突升级','恶化判据');
fields.review_window_and_criteria = entry('A1823 A1828 A1831 A1832','可修改或继续，记录频率不决定窗口','复盘窗口及各结果判据');
fields.stop_reassess_safety_referral_conditions = entry('',null,'停止、重评、安全与转介条件');
fields.allowed_combinations = entry('',null,'并用及顺序');
fields.conflicting_interventions = entry('',null,'冲突及互斥');
fields.professional_source_refs = entry([...cited].join(' '),'原稿位置已核，B 仅例示','正式来源集绑定');
const maintenance = entry('B97 B100 B527 B529','合约个例不可推广，回答未给期限','稳定、保留措施、检查点、复发、重入、有效期、改善判据',['ENTER_MAINTENANCE']);
const report = {
  scope:'仅限本版两份原稿的 30 段摘录。不是定义、个案事实或授权。',
  excerptBlob:blob(frozen), sources, fields, maintenance,
  identity:entry('',null,'资产代码及 016 版本'),
  review:entry('',null,'017 评审状态、角色、时间、批准与收录',['RELEASE','USE']),
  caseFacts:entry(problem,'V1 Case A','同案理解、争议、目标及睡眠、必要学习联系、冲突保护',['APPLICABILITY'])
};
const candidateGaps = Object.entries({ ...fields, identity:report.identity })
  .filter(([,value]) => value.missing && value.blocks.includes('CANDIDATE'))
  .map(([field]) => field);
// Even a fully transcribed excerpt requires separate definition evidence.
const status = candidateGaps.length ? 'INCOMPLETE' : 'TRANSCRIBED';
console.log(JSON.stringify({ status, candidateGaps, ...report },null,2));
