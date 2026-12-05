# 原 T007：机械 Open/Read Analyze / Audit1 / Planning Freeze

## 结论与权限

Planning AI2本人按独立审查发现纠正generic storage三scope与命令限制的真实规划冲突，并完成受影响Analyze/Audit1。**当前有限 Planning Freeze：FROZEN，覆盖073拟forward的通用三scope存储表达、机械 CASE_OVERALL OPEN / exact READ及拒绝边界**，绑定§7五个实际Blob及原Spec；§2旧072tuple、§6旧073单scope规划tuple均为历史且被取代。公共命令/API仍仅CASE_OVERALL，无新增S15writer/route/Complete/worker权限；原单scope表级约束错误已明确撤回，不能以旧审阅未发现冲突推成功。

此Freeze是规划合同Freeze，不是有效路径准入或开发授权：**073候选/静态reviews准入、相关owner审阅、OwnerformalCImerge与developmentauthorization仍未完成**。旧072与#350冲突、Owner改073决定保持；本次genericstorage修正依据原FR007/技术7.3/8.4，见§7，不改Authority。不能当前开写SQL/production；实际受保护协议冲突需重开受影响Freeze，不自授。Complete/三动作producer、fence、nextnode、affectedconsumer与worker仍 **BLOCKED / NOT FROZEN / NOT AUTHORIZED**。原Spec/原T007完整验收继承，不销项。

用户已明确授权继续有限规划/准入准备，不重复请求开始规划。仅在新planningworktree创建六个附属文件；未编辑原四冻结文件、Docs、Registry、staticguard、production、tests，也未push/merge。不是原#345 feedback候选Audit2，#345独立继续其CI/Audit2，不触碰原工作树。

## 1. 原072规划阶段的历史exact输入与Main drift

审阅worktree：`/private/var/folders/fl/3drhw1k154zct4qrgjlqbn_r0000gn/T/opencode/t007-review-admission-20261205`。

| 输入 | actual Git identity |
|---|---|
| HEAD/Base/local origin/main | `ed63077ca7ba8853f6fdcd914ce0a81577ce45c3` |
| Base Tree | `ea30bba25d8ff7c2405bc4a3067c33837baa4f12` |
| 前次Main | `d7ae2d18dfe057afba55e3f16a14035540fe7480` |
| AGENTS / README | `59eded2a82db4d046b329f7d07044b24dbc40510` / `81dd80d8e7c216cf15927ce06ddab957f629d509` |
| 总产品 / 总体架构 | `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` / `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` |
| V1产品 / V1技术 | `139cbe39153fcc5303b46a9d0f2b77e37a547030` / `f84ed89710bf040500f520e5b6e82362c2cd5a26` |
| 原Spec（Spec Freeze继承） | `6959a42d6fd20070435ef0d7203e578b08ac288f` |
| 原Plan / Checklist / Tasks | `1d291989df39a597f18243c2e0b233d838633b1f` / `b3782c9c28e42ff04bc7c27d1a3c2704a013e369` / `26cc4bf2f7adb6c5c3cf741fdeeacecd4cee7e7c` |
| implementation ownership | `76a75edcfc986e1da1525fd6f47f00afa30a5dfd` |
| 原总YAML | `bf05e22ca475575c230599e18459a41507753169` |
| 008既有Formulation YAML | `16f5ae7eafb106b309424a005ea2c7158c3aac36` |
| 既有contracts/schemas.ts | `22989b000d632503fe843a1289a2448de478b5ae` |
| 既有generated/openapi.json | `9a51761fbe6693edc422c66b29b9cbd274cb669a` |
| caregiver service / domain | `f4689e97e5bedeac10f6bb7e29966a1633642304` / `5eb0d178dc12fec57bbbdd97f827dda6daa7bd89` |
| cases.ts / staticguard | `acba177b6fb1978a1b75eea8e83459cf716ff3b1` / `bdaf29d4188e0e5c72392627ec880e6433eb184c` |
| 053 / 062 | `db25dfb5e0ccecc370571926ad9c31f967c6b930` / `1cc46362458c51b6eba345edd3e39529a28fb65f` |

上述相关输入与d7ae2d18前次Main blob逐一相同，工作树actualhash亦相同。`git diff --stat d7ae2d18..HEAD`实际18文件/+4758/-58，018Goldtechnicalmechanisms专属contract/validator/spec/test/evidence，不涉及本路径/Authority/Registry/Case/Review合同，故保留不受影响规划判断，不无意义重做整个Phase4。原#345的f5e5候选未当作ed630的Main实现；Main没有054entity/Reviewroute，不宣称其feedback依赖已交付。

历史本地Registry实查071exact规则 `ai-task-runtime-migration-071-031` 归 `031-ai-task-runtime-foundation`；当时072无entry，worker0match。未新fetch/全pending扫描；旧072只是当时Main与有日期库存的candidate，不等未推送/线下无人预约。后续独立audit发现#350真实072冲突，旧库存不能当当前可用证明；Owner选择改073见§6。记录命名为20261205工作轮；原机器UTC实测时间 `2026-12-04T16:26:34Z`，不伪造另一天的测量。

## 2. 历史072有限 Planning Freeze tuple（被§6当前073tuple取代）

以下是原072规划阶段的实际 `git hash-object`（不带-w）历史记录；当时未创建commit、BaseTree不含新增附件。当前本session开工Head为11f2ff03，已包含协调人此前提交；本角色本次不创建commit。下表不再是当前候选Freeze，保留用于追溯，不能用于073新candidate合并。Audit文件自身不列入Freeze tuple，避免selfhash循环。

| 冻结附件（相对本feature） | bytes | actual Blob |
|---|---:|---|
| `plan-review-open-read.md` | 14430 | `37eab81da63fc3f3ccaf095b399173f11343be18` |
| `checklist-review-open-read.md` | 2279 | `2aa8e8b35eb0062e21c5ec1cdfcab3f3f70d17b3` |
| `tasks-review-open-read.md` | 4241 | `5be8779b99a5dc0d0c66a6d80b9fe1301757c029` |
| `contracts/caregiver-review-open-read.md` | 8161 | `094fe99cb22d4490ab9ed323c6d96bd9b9c0bd93` |
| `contracts/caregiver-review-open-read.openapi.yaml` | 21405 | `a4e74e0f15e7807cc761cfdaafdfd4f5cc02e3ae` |

原Spec/Plan/Checklist/Tasks在§1继承不改；本tuple只增加明确独立机械补充，不能将Complete带入Freeze。旧总YAML仍原Candidate，真正本有限API由新YAML单独freeze，未来实施Zod单源/生成相等必须验证；不手写生产第二DTO。

## 3. 原072阶段Analyze / Audit1 finding历史裁定

| Finding | 实际发现与处理 | 状态 |
|---|---|---|
| A1 旧Formulation仅ref | 旧总YAML/actualPlanprojection不含正文；新requiredFormulationSnapshot完整21字段/nestedexistingZod。第一次附件误写22字段，本次实际shape枚举后纠正21，不改上游。12nested与现有generated完全语义等价，nullable/bounds/formats严格保留；ConflictItem额外原superRefine14structureprobes覆盖。 | 本机械规划RESOLVED；不是新runtime生成PASS |
| A2 exactAPI scope | 两operations严格OPENbody，无Complete/目标phase/actor/PASS请求；currentETag与storedOpencaseVersion分别保留；basis/nextaction恒null、NOT_ASSESSED，原observations/history不丢。旧完整input未被删除，仅不属于本bounded接口。 | 本机械规划RESOLVED；Complete仍BLOCKED |
| A3 唯一Case authority | 当前cases.ts归002不能Phase4擅改；新CommonCoreSQLprimitive只有verifiedOPENproof→canonicalCaseRow，TS只请求，noScene/shadowphase。Case/Goalowner窄SQL协议审阅与formalpathgrant未有。 | 设计有限Freeze；admission/跨ownerreviewOPEN，未授权 |
| A4 rawreader auth spoof | 仅两个ID+contextsetter不能证明真实session。收敛为private READ-domain signedreader（与OPENdomain分离、samexact、30秒/expiry/epoch/actor），service拿待审snapshot后仍逐source披露/处理再HTTPreturn；签名不当sourcePASS。原稿两ID裸reader方案不再采用。 | 本有限协议RESOLVED；PGproof/角色攻击未来RO06 |
| A5 Open unknown/adverse | 只机械开立不专业判断，缺全保护PASS不封死adverse/PAUSED/NEEDS_REVIEW复核；真实confirmedexecutedlineage必要。空分类NOT_ASSESSED，不转Outcome/无不良；完整原Goal/Formulation/Plan及所有Checkin保存。 | 本机械规划RESOLVED |
| A6 源隐私/history | Formulationnested/完整conflictgroup、CHECKINDAG、currentConsent/processing/disclosure逐源；expiry不等失权；必需private失权整目标404不只藏姓名。sourceIndex原004enum、null仅原无字段，不造事实。 | 本机械规划RESOLVED；真实可用性/PG/HTTPNOT VERIFIED |
| A7 schedule/job | Open只exactrevision取消、REVIEWphasefence，不Taskpause/Planlifecyclechange/hashrewrite/新nextnode，不把activejobcancel当外部停止。 | 本机械规划RESOLVED；CONTINUE节点仍BLOCKED |
| A8 full Complete残项 | currentownerEvidencePASS是纯函数/fixture；三动作producer/release/fence/nextnode/affectedconsumer仍缺；053新due必须原plan.review_at，062PAUSEDsuccessor等未获新scope。 | NOT FROZEN / BLOCKED，不能机械Freeze偷覆盖 |
| A9 migration/Registry/static | 当时071occupied、旧072exact候选只reviews/privateproof/Open/Read；后续独立audit发现与#350真实冲突，Owner改选073，当前裁定见§6。static限制及无caseTS/schema/export/workergrant不变。 | 历史072绑定已被取代；当前073formalregistry/staticdelta/CI/merge仍OPEN |
| A10 原#345依赖 | Main无054，不能说candidate已合并；旧054checksum需真实bridge或explicitunsupported，noledgerrewrite。 | 实施准入依赖NOT VERIFIED，#345原CI/Audit2独立 |
| A11 process权限 | 用户授权本planning，不是新增development；原T007四suite保持、OR0–4子组REQ/VERIFY/RO01–12，不销项、不代生产。 | 本机械planningFROZEN；Owner开发/merge未授 |

Mapping：FR-004→Plan exactOpen/originalsnapshot/source/provenance→MD/YAML→OR1–3→RO01–04/09/10；FR-005→exacthistory/Goal不改/replay/完整Review保留→OR3–4→RO03–05/10–12；FR-006→singleSQLproof/auth/session/source/RLS/locks/idempotency/atomicity/admission→OR0–4→RO04–09/12。原T007四suite仍完整原文；A5001/A5002独立回归不代CASE_OVERALL。没有professionalcriteria题目/阈值/Gold答案新增；发布/Legal/Consent/技术fence缺项归对应工作线，不列“原稿缺认证”。

## 4. 原072阶段实际planning验证历史证据（不作073新验证）

| 执行 | actual结果 |
|---|---|
| Bun.YAML.parse + recursive localrefs + preserved bounds/formats comparison | exit0；2operations、161localrefs、12nestedgeneratedschema等价、Formulation21fields与actualZodshape相同；无外部refs/noCOMPLETE/nullbasis |
| Existing ProblemFormulation / ConflictItem / DependencyRef.safeParse | exit0；14structuralprobes：historicalSUPERSEDED/NEEDS_REVIEW/nullaccepted、四unknownstatesaccepted、strictmissing/extra/overflow/CHECKINinFormulation/wrongConsentversion拒绝、no-group单ref/UUID大小写重复拒绝、group-onlyaccepted；合成text仅schema占位非专业判断/答案 |
| `node scripts/guard-static.mjs` | exit0；PASS0violations（当前没有新SQL，不证明static准入已改/已生效） |
| `node .specify/scripts/validate-governance.mjs` | exit0；SpecgovernancePASS |
| `node .specify/scripts/tests/run-governance-tests.mjs` | exit0；19/19PASS；无生产/test文件编辑 |
| `git diff --check` / protectedBlob三方比较 | exit0；原四冻结文件/Authority/Registry/相关production equals d7ae2d18/HEAD/actual；当前只新增planning附件 |
| openapi-typescript in-memory generation尝试 | exit1：`Cannot find package 'typescript'` from installed openapi-typescript cache；没有生成文件/安装修复/改dependencies，typedclientgeneration NOT VERIFIED |

本机Bun1.4.2（项目要求1.4.4）；只用于只读schema probes，缺依赖与toolversion不是产品/架构歧义，不虚构A1runtime生成成功。上述12schema比较**不使用**仓库normalize丢弃minimum/format的方法；自包含compare保留minimum/maximum/minLength/minItems/format/uniqueItems，只去描述类metadata，解析refs并把3.0nullable losslessly变3.1anyOf。初次whole-document检查脚本对booleanrequired误做sort而exit1，已修正为仅arrayrequired排序；最后完整检查exit0，未修改任何test期待以掩错。

可复现A1主要比较命令（worktree根运行，纯内存）：

```sh
bun - <<'JS'
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {ProblemFormulation} from './packages/contracts/src/schemas.ts';
const y=Bun.YAML.parse(readFileSync('specs/phase4-caregiver-action-plan/contracts/caregiver-review-open-read.openapi.yaml','utf8'));
const g=JSON.parse(readFileSync('packages/generated/openapi.json','utf8'));
function norm(n,r){
 if(Array.isArray(n))return n.map(v=>norm(v,r));
 if(!n||typeof n!=='object')return n;
 if(n.$ref){let v=r;assert(n.$ref.startsWith('#/'));for(const k of n.$ref.slice(2).split('/'))v=v[k];assert(v);return norm(v,r)}
 let v={...n};if(v.allOf?.length===1){v={...norm(v.allOf[0],r),...v};delete v.allOf}
 if(v.nullable===true){delete v.nullable;return norm({anyOf:[v,{type:'null'}]},r)}
 const o={};for(const k of Object.keys(v).sort()){
  if(['description','example','examples','title','$schema'].includes(k)||k.startsWith('x-'))continue;
  const a=norm(v[k],r);o[k]=k==='required'&&Array.isArray(a)?a.sort():a;
 }return o;
}
for(const n of ['ProblemFormulation','PrimaryProblem','KeyFactor','UnknownItem','ConflictItem','TextCondition','UserResponse','EvidenceRef','DependencyRef','EvidenceDependencyRef','ConsentDependencyRef','VersionedKeyDependencyRef'])assert.deepEqual(norm(y.components.schemas[n],y),norm(g.components.schemas[n],g),n);
assert.deepEqual(Object.keys(ProblemFormulation.shape).sort(),y.components.schemas.ProblemFormulation.required.toSorted());
let refs=0;function walk(n){if(!n||typeof n!=='object')return;if(n.$ref){norm(n,y);refs++}for(const v of Object.values(n))walk(v)}walk(y);
assert.deepEqual(y.components.schemas.OpenReviewRequest.properties.operation.enum,['OPEN']);
assert.equal(y.components.schemas.ReviewOpenView.properties.nextAction.type,'null');
assert.equal(y.components.schemas.ReviewOpenView.properties.completionBasis.type,'null');
assert.deepEqual(Object.keys(y.paths['/api/v1/cases/{id}/reviews']).filter(k=>['get','post','put','patch','delete'].includes(k)).sort(),['get','post']);
console.log('planning A1 PASS: 12 nested schemas, 21 fields, '+refs+' refs, OPEN-only');
JS
```

没有运行Review新PG/RLS/migration/真实TCP/ROmatrix，没有运行openapi:generate覆盖现有generated，没有取得remoteCI/实现Audit2/生产approved。所有实现/平台/production条件NOT VERIFIED，不用本planningtool结果替代。

## 5. Draft Mode B PR / finite delta handoff

六个补充文件供独立只读审计，原四冻结文件不进入本次delta。当前PR#351已Draft，Owner选择073候选后，必要拟治理delta已在Plan给出exactRegistryJSON与static两固定声明/forbiddenproofname/有限负测；**本PlanningAI2本次不修改Registry/static/tests，实际delta由协调人汇合**。Owner协调073与单SQLCase/Goalownerreview，再经独立审计和新candidate formal六CI后决定merge。旧11f2ff03六CI通过不覆盖编号更新，旧072冲突未解决时不可Merge。不要在人类approval数量上创建额外门禁；独立AI审阅是过程证据不是GitHubAPPROVED。

正式PR1的sameFreezeBlobs若修改scope/DTO/ownerprotocol必须复核受影响Analyze/Audit1；只有无实质Main漂移可carryforward。#345候选不因新PR行政拆分重开；后续本mechanicalPR2须真实依赖/oldchecksum可用、有效grant与Owner绑定有限Freeze开发授权，再OR1真实RED→OR2/3实现→OR4verify/newAudit2/六CI/Ownermerge/postmerge。原T007/GOAL-R完整Review及producer/nextnode/affectedconsumer仍独立BLOCKED，production/taskprovenance分别登记。

## 6. 历史073编号受影响 Analyze / Audit1 / Planning Freeze（被§7修正tuple取代）— 2026-12-05

### 6.1 输入、真实冲突与最小变更

- 本session开工实际planningHead `11f2ff03bf46fd4632734ad3c8a95b91dee4f7c0` / Tree `d129126052c9b76ae5ce977da75dda35c31f8b2f`，开工工作树clean。本角色不创建commit、不sync/push/merge，原#345不变。
- Owner输入：PR#351已Draft、旧Head六CI通过；独立Review准入audit发现并行#350真实072冲突、机械协议无重大矛盾。Owner经question明确选择Review改073、#350保留072。这些是本次授权/审计协调输入，不冒充本角色重跑独立audit或新CI。
- 协调人提供freshfetch与425refs/79RegistryBlobs实扫，`2026-12-05T00:48:16Z`未发现073实体/登记；本角色未重新fetch/扫描，库存不等reservation/grant。新版Main `322c117a` 待协调人给delta；本次不自行同步，也不宣称已核验其保护契约/CI基线影响。
- 唯一现行拟path：`db/migrations/073_phase4_caregiver_case_review.sql`；rule：`phase4-caregiver-case-review-migration-073`。六附件仅候选编号、历史追溯和相关Freeze/evidence记录更新；YAML只新增三个 `x-admission-*` metadata keys（包括历史记录），全部paths/components/API schema与11f2ff03字节解析后的语义相同。旧072拟path仅保留在明确历史说明中，不再是Review当前申请项。
- Registry/static/tests实际073delta由协调人汇合；本角色不改这些文件。核验途中工作树出现并发修改 `tests/architecture/phase4-review-admission.test.ts`，该文件不是本角色patch范围，未编辑/覆盖/回滚；本Freeze不覆盖其实际实现或验证，也不据总工作树diff声称“全部变化仅六文件”。

### 6.2 历史073单scope存储规划Freeze tuple（不再当前有效）

以下五文件实际 `git hash-object`（不带-w），在本session已重新计算；原Spec仍 `6959a42d6fd20070435ef0d7203e578b08ac288f`，原四冻结文件与Docs均未改。Audit自身不纳入tuple。11f2ff03原Tree不含本次未提交更新，协调人汇合后的新candidateHead/Tree必须另行绑定，不能用旧Head/旧六CI表示新candidate已经验证。

| 当前冻结附件（相对本feature） | bytes | actual Blob |
|---|---:|---|
| `plan-review-open-read.md` | 15282 | `eedbb316db80a17814af0fcda412900abda8e53d` |
| `checklist-review-open-read.md` | 2716 | `fdbed11520bfdba50bf52a6551912f151d715077` |
| `tasks-review-open-read.md` | 4744 | `d861816f0ce084c3fde726278e84271ec6d1664e` |
| `contracts/caregiver-review-open-read.md` | 8720 | `1ae1ce5de0ed6879c5b9089ce9260766bd64ca2a` |
| `contracts/caregiver-review-open-read.openapi.yaml` | 22045 | `9e25277951e5953bf18e6c483a463921b82c077d` |

### 6.3 受影响Analyze / Audit1裁定

| 受影响项 | 当前裁定 |
|---|---|
| A9/OR0候选号与path/rule绑定 | 旧072冲突是真实阻塞，不可用旧“当次无entry”消除；Owner改选073后六附件当前申请path/rule一致。此次仅规划绑定修正，无产品新scope/SQL实体/Registryselfgrant。 |
| 静态例外与有限Ownership | Plan中RegistryJSON与PHASE4_REVIEW_MIGRATION拟常量均指073，reviews/privateproof有限声明/负测边界不变；协调人实际Registry/static/tests必须另行审查并取得新exactcandidateCI。当前路径准入仍未有效，不消费073。 |
| A1/A2 schema与机械协议 | 本次实际比较当前YAML去掉新增三个admissionmetadata后，与11f2ff03原YAML完全deepEqual；所有paths/components/request/response/constraints不变。原21字段/12nested/14Zod结构probe结果只作为不受影响历史证据carryforward，不称本次重新跑过全部测试。 |
| 原Case/源/事务/历史条件 | 编号不改ownerprotocol/phasewriter/SQL效果/授权与sourcefence/receipt/历史语义，原有限技术Audit1判断保留；新增独立audit“无重大矛盾”是Owner协调输入，不变成implementationAudit2。 |
| Gate/Scope | 073机械scope有限PlanningFreeze更新到上述tuple；Complete/三动作producer/fence/nextnode/affectedconsumer、worker仍BLOCKED/NOT FROZEN/NOT AUTHORIZED。正式准入、Owner开发/merge、新candidateCI与独立审计仍待协调人完成。 |

结论：本PlanningAI2完成编号变更受影响Analyze/Audit1；当前机械Open/Read **Planning Freeze：FROZEN（073tuple）**。这不是“073已登记/预约”、开发许可或合并许可。旧072tuple/旧CI仅历史，不覆盖当前候选。实际Registry/static/tests或待提供Main delta若改变受保护协议/验证基线，再对受影响部分重验/重审，不先猜Main无影响。

### 6.4 本次实际验证与未验证边界

- 当前YAML解析、path/rule073精确值检查、去除新增三admissionmetadata的全文deepEqual比较：exit0，paths/components/schema与11f2ff03完全一致。
- 当前YAML全部161个本地refs解析、OPEN-only、nextAction/completionBasis恒null检查：exit0。仅planningmetadata/scope验证，不是PG/HTTP/临床判断/CI结果。
- 实际重新hash五Freeze文件：上述bytes/blobs；`git diff --check` exit0。HEAD仍11f2ff03，无本角色commit/sync/push/merge。
- 当前Registry/static073delta与并发test变化未由本角色执行/验证，不运行旧suite并伪称新candidateCI。原§4验证保留为历史，当前不能声明新六CI通过；等待协调人汇合、独立审计重验CI。

## 7. 当前073 generic三scope存储修正 / Analyze / Audit1 / Planning Freeze

### 7.1 真正冲突、来源与最小纠正

独立准入AI确认上一轮遗漏：技术7.3 L922–946及8.4 L1286–1296要求genericpublic.reviews受控三scope；原SpecFR007要求caregiver路径限制不施加通用persistence。旧Plan“表级scope仅CASE_OVERALL/version1/nullbasis”是真实下游规划冲突，不是Authority不清楚，也不能用S15已有scene_artifacts或023来当genericReviewowner。旧§6的“协议无重大矛盾”输入只作为当时审阅历史，**不覆盖本次发现**。

已最小修正五附件及本Audit：generic表controlled三scope、nullablePlan、scope+真实subject/revision+Reviewidentity隔离、唯一未决CaseReview仅CASE_OVERALL；selfcaregiver/version1/NOT_ASSESSED/nullnextaction/basis与exactGoal/Formulation/Plan条件只施于本机械typedpayload/command，不套generic其他row。公共paths/components/API/私有OPEN/READ/proof保持CASE_OVERALL，只新增YAMLstorage metadata，不增加运行writer/route/S15迁移/专业判断。新增RO13存储正例与RO14命令负例进入原OR2/3，不改原四冻结文档、Docs、Registry/static/tests；073Owner选择与#350保留072不变。

本次实际定位subject：

| 实际source | 来源Blob / 已定subject |
|---|---|
| `packages/contracts/src/digital-use-review-schemas.ts` L61–95 | `18338d64deec9aa00a98a3b97dd1f39d9974f689`；A5001selectionRevision+selectedTargets(targetId/code/revision)，A5002contractId/version/revision（当前提交ACTIVE是writer条件） |
| `apps/server/api/src/services/digital-use-family-alliance-review.ts` L83–105/L168–225 | `23bc6bf4fed63ec4795de4c6bea9f47b62761db2`；A5001真实selfAssessmentArtifactId/revision、targetSelectionNodeRevision、selectionRevision、所有selectedtarget身份与revision；targetIdentity稳定排序 |
| `apps/server/api/src/services/digital-use-phone-contract-review.ts` L133–154/L232–249 | `7c166359a3e0777f58f6b12115f98c01b35e2ec8`；A5002exactContractId/version/draft_revision、status/template/termsfingerprint/dependencies/supersedes/lineage |
| S15 `plan.md` §§A5001/A5002 Subject Design / Artifact Design | 已读真实subject与其独立scene_artifacts边界，未改S15文件，未假设其已实现genericreviews |
| 015/016/017/056现有migration scopekeys | actualscene_artifacts(id,case,family)、target(id,case,family,target_code)、Contract(id,case,family)、Plan(id,case,family)用于identity/FK；revision在INSERT按owner锁序核对并存immutable snapshot，不对mutablelive revision加FK损坏历史 |

没有临时发明targetListVersionUUID、通用polymorphicworkflow或clinicalcriteria；Plan已给出三个有限subject的scalar/typedarray绑定、sourceidentityFK/INSERTrevisioncheck与canonicalsubjectidentity，不新增关联表或sourceowner表修改。genericReview逻辑version与subjectrevision分开，同subject不同Review事件可保留；拒绝重复同Review/version与错误scope/subject，不能把同Case两stream覆盖。需要未来真实genericwriter时另行规划准入，本次仅storage representability。

### 7.2 actual currentBase / Tree / unaffected carryforward

协调人已合Main，本角色实际核对：

| 当前identity | 实际值 |
|---|---|
| planning HEAD | `cf34a269f86dba7f5f3d600343fd1ff5909dac1c` |
| HEAD Tree | `17e422ec8053f57c313d11f970b53c2f7ac7392d` |
| actual current Base / merge-base | `322c117a69862b293957f37c063725ac66c9fc3f` |
| current Base Tree | `8fe7bb57ad4af754aa2826b6265b450328f0a2e7` |

ed630历史输入保留§1。`git diff --name-only ed63077c..322c117a`实际仅4files：018Goldexpirychange-binding、professional-retrieval-gold.ts、Goldlifecycletest、Goldexpiry evidence。四Authority、原Spec、S15三sourcefiles、既有schemas.ts、cases.ts actualGitblob与ed630相同；相关源码无需因无影响Main同步重审。**本次存储纠正是单独的实质规划变更，不能拿Main无影响掩盖**。

上述HEADTree不包含本次六附件及协调人未提交073Registry/static/tests；工作树仍有并发未提交修改，不标clean。#345已由Owner确认verified-ready，不重复其开发/审计；当前记录仅保留其真正满足的相关依赖，不推生产批准。协调人报告 `review-073-green.log` 中073guard17+原23scope PASS：作为协调输入，不冒充本角色重跑或genericSQL存储验证；未来SQL实体仍未创建/未测试。

### 7.3 当前修正后Freeze tuple（取代§2/§6）

五文件实际重新 `git hash-object`（不带-w）；原Spec仍 `6959a42d6fd20070435ef0d7203e578b08ac288f`，本Audit不自纳tuple。协调人commit后的newcandidateHead/Tree另行绑定，不能说cf34的已提交Tree含此Freeze。

| 当前冻结附件（相对本feature） | bytes | actual Blob |
|---|---:|---|
| `plan-review-open-read.md` | 20917 | `0d24c3474dd45ee0192f76a5ca0460e65c43281d` |
| `checklist-review-open-read.md` | 3931 | `30c97ef11db43415159dd65e265f730effa62d32` |
| `tasks-review-open-read.md` | 5741 | `334458b3551cf605fcff8a2c2c537c060e37d818` |
| `contracts/caregiver-review-open-read.md` | 12071 | `7d72ab592b2a5470461d32eac7b8268276d82ed6` |
| `contracts/caregiver-review-open-read.openapi.yaml` | 22912 | `90965b075ff335b69393646bb8abb2be6b228199` |

### 7.4 受影响Analyze / Audit1裁定

| Finding | 本次裁定 |
|---|---|
| G1 表级scope与FR007 | 原CASE_OVERALL-only表级约束撤回；三controlledscope/nullablePlan与条件机械payload明确，真实冲突在规划产物RESOLVED，不改Authority或声称SQL已实现。 |
| G2 subject identity / version / unique | 从S15真实source定位A5001anchor/selection/targetrevisions、A5002exactContract/version/revision；与Reviewversion分开，scope+真实subject绑定隔离，未决Caseunique仅CASE_OVERALL，保mutable来源历史。没有必须猜新subject类型才能冻结的剩余歧义。 |
| G3 generic表达不等运行授予 | generic合法row可无Plan、version>1/有其真实专业记录；本caseoverallpayload约束不泛化。私有proof/OPEN/READ/API仍只机械CASE_OVERALL；other-scope库存或nested伪造不得披露/写入，bareapp三scope均拒绝。新RO13/14强制正/负实证，未执行NOT VERIFIED。 |
| G4 Case/S15owner | 同一canonicalCaseSQLprimitive不变，无第二Casewriter/其他streamwriter/route/S15migration。existingsourceowner只读subject/锁验证，不凭storagegrant赋予其运行权限；正式有限owner/admission审阅仍需协调。 |
| G5 073 / Main / gate | Owner073决定保持；Main322c四files对真实source无影响已查，可carryforwardschema/机械协议不受影响历史，但genericstorage新增约束必须独立重新审计与新CI。旧072/旧073tuple均历史；Complete/worker仍BLOCKED。 |

**当前Planning Freeze：FROZEN（§7.3五Blob，073通用三scope存储表达+机械CASE_OVERALL命令）**。本次不再存在靠猜subject类型解决的产品/架构BLOCKER；剩余真实gate：Owner有限准入/跨owner审阅、协调人汇合073Registry/static/tests、新candidate独立audit/CI、未来SQL实体/PG正负矩阵与开发授权。不存在其他scope运行/专业发布/Complete/worker授权，原T007完整Review仍OPEN。

### 7.5 本次实际验证 / 明确未验证

- YAML实际parse；`paths`、`components`与当前HEAD中原冻结两操作全文deepEqual，公共CASE_OVERALL/OPEN-only/version1/NOT_ASSESSED/nullbasis不变；新增metadata声明generic三controlledscope和条件payload，073path精确保持。161本地refs全部解析，exit0。
- 现有S15 `A5001FamilyAllianceSubjectExpectation / A5002PhoneUseContractSubject` 6个结构probe：合法selection/targetrevision与Contractversion/revision接受；duplicate target identity、zero selectionRevision、null Contractversion、zero draftrevision拒绝，exit0。仅核验已有shape，不是SQLFK/subject授权、临床答案或productionreviewcriteria测试。
- 真实sourceblobs与ed630→cf34比较、actualBase/Tree/四fileMainDelta检查完成；五附件actualhash重新计算；`git diff --check` exit0。
- 原§4/§6历史Schema/CI不改称本轮新genericstorage验证；RO13/14真实PG正例/命令负例、migration/RLS/SQLentity/HTTP/新candidateCI均未执行。Coordinator73guard日志非未来SQL成功证据。本角色只patch六附件、不改Registry/static/tests/Docs/原四冻结文档、不commit/push/merge。
