// Usage: node prepare-sleep-intervention.mjs sleep-source-excerpts.json A.docx B.docx [sleep-source-supplement.json]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const [excerptPath, first, second, supplementPath, ...extra] = process.argv.slice(2);
if (!excerptPath || !first || !second || extra.length || supplementPath === '') {
  throw Error('Supply excerpts, A.docx, B.docx and optionally the frozen supplement');
}
const originals = [first, second];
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
const originalBytes = readFileSync(excerptPath);
const sources = JSON.parse(originalBytes);
const frozen = readFileSync(new URL('sleep-source-excerpts.json',import.meta.url));
const expected = JSON.parse(frozen);
const supplementBlob = 'c947756860194afbc17aa84d0b32698e0e02aa37';
const supplementBytes = supplementPath && readFileSync(supplementPath);
const supplement = supplementBytes && JSON.parse(supplementBytes);
if (supplementBytes && (!Array.isArray(supplement) || supplement.length !== expected.length)) {
  throw Error(supplementPath + ' source list mismatch');
}
const citations = [];
const cited = new Set();
for (const [i, source] of expected.entries()) {
  const bytes = readFileSync(originals[i]);
  if (blob(bytes) !== source.blob) throw Error(originals[i] + ' blob mismatch for ' + source.path);
  const paragraphs = JSON.parse(execFileSync('python3',['-c',readParagraphs],{input:bytes,encoding:'utf8'}));
  const supplied = sources[i]?.paragraphs ?? {};
  for (const n of new Set([...Object.keys(source.paragraphs), ...Object.keys(supplied)])) {
    if (!Object.hasOwn(source.paragraphs,n) || source.paragraphs[n] !== paragraphs[n-1] ||
        supplied[n] !== paragraphs[n-1]) throw Error(source.path + ' paragraph ' + n);
  }
  const added = supplement?.[i];
  if (supplementBytes && (added?.path !== source.path || added?.blob !== source.blob)) {
    throw Error(supplementPath + ' source mismatch for ' + source.path);
  }
  const numbers = Object.keys(source.paragraphs);
  for (const [n, text] of Object.entries(added?.paragraphs ?? {})) {
    if (Object.hasOwn(source.paragraphs,n) || !/^[1-9]\d*$/.test(n) || text !== paragraphs[n-1]) {
      throw Error(source.path + ' duplicate or mismatched paragraph ' + n);
    }
    numbers.push(n);
  }
  for (const paragraph of numbers.map(Number).sort((a,b) => a-b)) {
    const ref = (i === 0 ? 'A' : 'B') + paragraph;
    cited.add(ref);
    citations.push({ref,blob:source.blob,paragraph,text:paragraphs[paragraph-1]});
  }
}
if (blob(frozen) !== '4b0227f137330231c256bb2f2bb589a79f77664f' ||
    !isDeepStrictEqual(sources,expected)) throw Error(excerptPath + ' frozen excerpt mismatch');

// Check raw bytes too. JSON.parse alone would silently discard duplicate keys.
if (supplementBytes && (blob(supplementBytes) !== supplementBlob || blob(originalBytes) !== blob(frozen))) {
  throw Error('Frozen input blob mismatch for ' + excerptPath + ' or ' + supplementPath);
}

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
if (supplementBytes) {
  // Only this ordered array, serialized with JSON.stringify and UTF-8 (no newline),
  // is covered by the compilation digest. It conveys no release authority.
  report.scope = '仅限两份原稿的原 30 段及新增 19 段，不能替代定义、家庭事实或批准。';
  report.compilationId = 'D6-T011-Case-A-' + report.excerptBlob + '-' + supplementBlob;
  report.supplementBlob = supplementBlob;
  report.supplement = supplement;
  report.citations = citations;
  report.compilationSha256 = createHash('sha256').update(JSON.stringify(citations),'utf8').digest('hex');
  Object.assign(report.identity, {sceneId:'DIGITAL_USE',interventionCode:null,version:null,predecessor:null,
    missing:'016 资产代码与版本，修订时还须核实前驱。编制标识不能充当资产身份。'});
  report.productConstraints = 'V1产品需求 777–779。手机、平板、电脑、游戏设备等按学习、必要联系、娱乐、游戏、视频、社交等用途记录时长和功能影响，保留睡眠、冲突和现实活动挤占。不设统一六岁准入线，不以总时长决定干预或推定发展范围。';
  report.caseFacts = entry(problem + ' A1698 A1703 A1707 A1729 A1752 A1754 A1799 A1807 A1815',
    'V1 Case A。注明本人表达、家长理解与其他成员转述，保留未知与分歧。',
    '同案实际使用及影响、需要、起居、目标、基线、观察、参与、拒绝、暂缓及授权，睡眠、必要学习联系和冲突保护。',['APPLICABILITY']);
  report.review.missing = '017 独立评审状态、角色及时间，有效资格与批准、发布、场景包和 Knowledge 精确版本绑定、收录及使用期间撤回保护。';
  fields.professional_source_refs.known = '49 段位置及原文已核，B 为合约示例和问答。';
  fields.professional_source_refs.missing = '定义级来源适格性及正式来源集绑定。编制摘要不替代 016 内容或 017 来源集摘要。';
  fields.formulation_dependencies = entry(problem + ' A1698 A1703 A1707 A1729',
    '具体描述使用现状，区分孩子想得到的与家长理解，对照使用和睡眠可能满足的共同需要。A1698 保留原字“完手机”。',
    '定义的理解依赖及未知处理');
  fields.supporting_evidence_requirements = entry(observations + ' A1698 A1752 A1754',
    '家长填现状、评分，同源复制不增加独立证据。沟通结果、孩子反馈、本人观察与他人反馈分别记录。',
    '来源组合、充分性与同案引用',['CANDIDATE','APPLICABILITY']);
  fields.applicable_conditions = entry(problem + ' A1841',
    '晚睡晚起未必有影响，学生通常需早起，周末也强调作息一致，必要补觉可例外。不能只按晚睡或时长判断。',
    '本项适用判据与具体设备范围');
  fields.participation_and_consent_requirements = entry('A1484 A1527 A1711 A1752 A1754 A1762 A1844',
    '协商而不强制，未达一致可暂缓。家长填现状、评分，第二行评分不含 AA6。评分不能替代孩子同意。',
    '逐步骤本人参与及同意条件');
  fields.intervention_steps = entry('A1724 A1725 A1726 A1727 A1754 A1767 A1844',
    '家长少催促，可共同讨论。AA6 另写具体作息，沿用已填措施，不从评分代填。','本案作息与分工',['APPLICABILITY']);
  fields.burden_and_barriers = entry('A1739 A1740 A1745 A1756 A1758 A1760 A1762 A1782 A3036 A3038',
    '区分心理能力、现实条件及两类阻力。逐项评估，可调整具体时间后重评，家长决定，不设分数门槛。','本案负担',['APPLICABILITY']);
  const goals = 'A2996 A2997 A2998';
  fields.baseline_and_observation = entry(observations + ' A1841 ' + goals + ' B218 B316',
    '每日睡眠时长及起止时间是目标维度，与实际基线、执行观察、次日主观感受分开。不得代答或套用统一达标线。',
    '基线及观察定义、取值、时效与有效来源');
  fields.expected_observable_change = entry(problem + ' A1838 A1841 ' + goals,
    '对照入睡、起床、睡眠时长、催促冲突与使用变化，另记次日感受。目标不能充当已发生事实。','改善与保护判据');
  fields.review_window_and_criteria = entry('A1823 A1828 A1831 A1832 A3036 A3038',
    '可修改或继续。逐项可行性重评、记录频率不决定复盘窗口。','复盘窗口及各结果判据');
  fields.adverse_or_worsening_signals = entry(problem + ' B523 B525',
    '保留睡眠更差及冲突升级。合约问答只提示纯外部奖励下可能回退，不推断本案动机，不新增奖励措施。','恶化判据');
  report.maintenance = entry('A1807 B97 B100 B523 B525 B527 B529',
    'A1807 仅标识本人观察，逐条件同案有效引用须本人选取。CHECKIN、合约期限或分流标签不能替代观察、维持或 Safety 判断。合约回退可能性不定义复发。结果未知、恶化或保护恶化均不得直接进入维持。',
    '受保护规则核实可接受值、有效期、改善、稳定条件、保留行为、低频观察节点、复发信号和重入条件。',['ENTER_MAINTENANCE']);
}
const candidateGaps = Object.entries({ ...fields, identity:report.identity })
  .filter(([,value]) => value.missing && value.blocks.includes('CANDIDATE'))
  .map(([field]) => field);
// Even a fully transcribed excerpt requires separate definition evidence.
const status = candidateGaps.length ? 'INCOMPLETE' : 'TRANSCRIBED';
console.log(JSON.stringify({ status, candidateGaps, ...report },null,2));
