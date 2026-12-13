# 017／D6：01002、01003 同事务发布使用接点（有限规划附录）

状态：**待独立有限 Audit 1；尚未 Planning Freeze，尚未实施。**

本附录承接 Owner 对 #354 评论 7664732226 的共享 service 有限技术实施授权，并继承 #442 已冻结规格。它只补现有 017 feature 中尚缺的两题外层事务接点，不重新规划题面、评估引擎、发布平台或 staging runner。产品授权不能替代专业批准。

## 1. 候选、写者与继承身份

生产核查原基线 Main：`ac4d669577bb9eb95380ef7b9f14eee86e5be8dd`。Owner 随后合入 #444，根协调席已核当前 Main／候选 Base 为 `678e7787fb5b24adee972dfe5b57c6b3b475c0a9`，Tree 为 `851fb4f4d8622b6de4e72d40fff347ce9e4501b0`。#444 仅改变两项测试及 G1，生产文件及本附录继承的冻结 blob 不变。
012 消费候选：#442 `caf88becf70ba5017199f81e9cb719723d17c2e9`。
原协调入口：[#354 / 7664732226](https://github.com/pyxm1618/xiaoshuyin/pull/354#issuecomment-7664732226)。
截至本次核查，该线程未见后续实际 017 writer 接单或新共享接点候选；开放 PR 为 #442、#444。不能据此声称远端之外没有任何个人工作。

根协调席已指定本轮唯一代码执行席 `/root/intake017_writer`，独立规划席为 `/root/intake017_candidate`。两者不冒充原 017／D6 专业发布责任人。远端分支 `feat/s017-intake-question-publication-transaction` 已实际创建，初始 Head 为 `ac4d669577bb9eb95380ef7b9f14eee86e5be8dd`；在尚无开发提交时，根协调席已以 expected-SHA lease 将其 fast-forward 到当前 Base `678e7787fb5b24adee972dfe5b57c6b3b475c0a9`。writer 已接单并准备 `/workspace/scratch/19b4dbb991d9/work/017-intake-writer`。根协调席已在 [#354 / 7665092655](https://github.com/pyxm1618/xiaoshuyin/pull/354#issuecomment-7665092655) 登记并回读确认。该候选采用同一 Mode A PR：本有限规划附录、随后实现、独立 Audit 2；不另开行政性规划 PR。写者等独立 Audit 1 和根协调席确认后才开始生产编辑。

原本地交接库 `work/xiaoshuyin` 是干净 detached `7bdec2c9`，无 remote；保留原样，不作为本候选基线。

### 继承工件（Git blob）

| 工件 | 准确 blob |
|---|---|
| AGENTS.md | 59eded2a82db4d046b329f7d07044b24dbc40510 |
| Docs/总产品需求.md | 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29 |
| Docs/总体技术架构.md | f2e1589e3f87d1970f5ce342887fc7d3bf95dee4 |
| Docs/V1产品需求.md | 139cbe39153fcc5303b46a9d0f2b77e37a547030 |
| Docs/V1技术设计.md | 6e4f449bffb4aa776479b9ffbd82b9bf493113a2 |
| specs/017-professional-knowledge-foundation/spec.md | f98157a73c6f2cb486180a2407cf5e306afd6247 |
| 同目录 plan.md | 5677693b4f10cdc1db9888d87820b21e9d3e4886 |
| 同目录 tasks.md | fd3a1bb5b5f20292beebdb68805fa0d39cef7e9a |
| 同目录 checklist.md | d2c46063e601d4636549226fa56fff6ab4be2361 |
| D6 contracts/internal-publication-use-plan.md | 9fde8ed664cceccf073f6e4eb1dba5e312bf3fe2 |
| #442 published-intake-questions/spec.md | 3438689fdd690cde6aeccc689a53e4927cbf020f |
| #442 published-intake-questions/plan.md | e7d8d918eae3ce1a5248f960d3d7e3d4f39a6743 |
| #442 published-intake-questions/checklist.md | 5985c4bf8759a59d83ee653a0fb5e9d2ea54f352 |
| #442 published-intake-questions/tasks.md | 0f65989a3a8903a006b97ec5d3287a898cab869a |
| #442 published-intake-questions/analysis.md | e210ae8ff144c469b462905bdff7a39ae1d13471 |
| .specify/implementation-ownership.json | 0f70b1b4df1d623f2f2709fdb598d27ed76d17c8 |
| professional-knowledge.ts | 4832730cfcdf6363e3a74b21bd4fe4d53ae91e16 |
| packages/domain/src/professional-knowledge.ts | 4dc72da639a3a2819e4bb17dcd834b0963887a30 |
| packages/domain/src/professional-knowledge-repository.ts | d12ecd09cc640861780f689f06cadbd0ef9ff0e5 |
| apps/server/api/src/db/tx.ts | c373400d4465fbb809a8c7f4d67656d5f259eef3 |
| #320 模式：intervention-professional-authority.ts | 471962bc7e7820399c107d3e20c07f948210d507 |
| tests/professional-publication-use-guard.integration.test.ts | 63f4882ea18b0aa64cd60aee93e0e3e977cae7b2 |

#442 五件完整路径前缀为 `specs/012-digital-use-assessment-runtime/published-intake-questions/`。D6 工件前缀为 `specs/phase5-d6-real-external-authority-content/`。上表中的服务短名均位于 `apps/server/api/src/services/`。

## 2. 有限 Spec 增量与上游对应

继承 V1-C34／C35／C37、01002／01003、V1-X01，以及《V1技术设计》§7、§12.6、§13.1、§28.10、§32.9A、§40 和 #442 FR-0102-001～004。原 Word、题面、A–F 选项、路由、F 优先、Evidence 语义均不修改。01000 不在本增量。

- **IPQ-01**：向 012 提供两题专用的 FAMILY_MANAGEMENT、RC、同连接外层事务入口；现有内部发布／Staff guard 继续担保其原范围。
- **IPQ-02**：逐题选择必须唯一，精确绑定 node、DIGITAL_USE、scene package、正常发布的 version/revision、完整内容及来源 hash、完整语义 hash、批准 proof、reviewer、Staff 和资格。旧版本、错用途、另一题、另一资产或歧义均拒绝。
- **IPQ-03**：外部资格和批准各有独立可执行 protected-use 来源。取得第一项即登记其 release，再取得下一项；两者在进入内部 guard 前均有效，持续到同一物理事务确认 COMMIT／ROLLBACK 后才允许释放。内部 Staff 锁不能冒充外部保障。
- **IPQ-04**：012 在 use 前完成所需 owner locks；首次解析题目答案／读取 Evidence 进行该题预判前才进入 guard。受保护 callback 内不增加网络等待、阻塞锁、第二事务、身份切换或事务控制。错误黏住，调用方吞掉错误也不能提交。
- **IPQ-05**：默认生产 authority 不可用；测试通过可信服务端构造参数注入合成来源，无环境开关，无假批准落入生产。没有真实两题发布及 current/revoke/use 来源时产品继续 unavailable。
- **IPQ-06**：只读披露、新写入均在保护窗口内完成，结果在物理 COMMIT 成功后才对外返回。已结算旧幂等回执可以在原授权和原 hash 检验后直接重放，不以旧回执执行新受保护使用。
- **IPQ-07**：保护能力仅在本事务、本连接、本 RC xid 内使用一次；结束后失效。边界时间使用数据库时钟与现有保守单调计时模式，不能只依赖应用机时钟。
- **IPQ-08**：外部 current 选择和批准证明必须属于同一权威一致决定；最后一次查询内撤下／换版也不能因引用不变而放行。正常内部发布事实仍由已有数据库 guard 检查。
- **IPQ-09**：资产和 proof 的 scope 相符不等于适用于当前家庭。实际 stage、ageBand、locale、riskLevel、applicabilityFacts、exclusionFacts 由 012 在本 guard 内依真实已授权 Case／当前节点和既有事实取得，复用现有 deterministic eligibility；UNKNOWN／缺失拒绝，不从待用资产 scope 倒填事实或发明专业评估规则。

## 3. 最小 Plan 与拟冻结函数签名

所有新增类型与实现均留在现有 `professional-knowledge.ts`。以下是服务端内部类型，不新增 HTTP／OpenAPI 契约；012 仍在其已冻结候选中定义并校验对外有限字段。

```ts
type IntakeQuestionNodeCode = '01002' | '01003';

interface IntakeQuestionFamilyScope {
  readonly accountId: string;
  readonly personId: string;
  readonly familyId: string;
}

interface IntakeQuestionPublicationIdentity {
  readonly nodeCode: IntakeQuestionNodeCode;
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
  readonly versionId: string;
  readonly revision: number;
  readonly knowledgeId: string;
  readonly semanticVersion: string;
  readonly contentHash: string;
  readonly sourceSetHash: string;
  readonly semanticBindingHash: string;
  readonly approvalProofId: string;
}

type IntakeQuestionUseRequest = {
  readonly caseId: string;
  readonly nodeCode: IntakeQuestionNodeCode;
  readonly nodeVersion: number;
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
} & (
  | { readonly operation: 'READ'; readonly expectedPublication?: never }
  | { readonly operation: 'ANSWER';
      readonly expectedPublication: IntakeQuestionPublicationIdentity }
);

interface IntakeQuestionPublicationCandidate {
  readonly nodeCode: IntakeQuestionNodeCode;
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
  readonly version: ProfessionalKnowledgeVersionSnapshot;
  readonly proof: ProfessionalApprovalProof;
}

type IntakeQuestionCurrentCandidate =
  | { readonly status: 'CURRENT';
      readonly candidate: IntakeQuestionPublicationCandidate }
  | { readonly status: 'UNAVAILABLE'; readonly reason: string }
  | { readonly status: 'INVALID'; readonly reason: string };

type IntakeQuestionUseLease<T> =
  | { readonly status: 'ACQUIRED'; readonly value: T;
      readonly validFrom: string; readonly validUntil: string | null;
      release(): Promise<void> }
  | { readonly status: 'UNAVAILABLE'; readonly reason: string };

interface IntakeQuestionPublicationAuthority {
  resolveSceneBinding(
    scenePackageVersion: string,
  ): ScenePackageKnowledgeBindingResult;
  selectCurrent(
    request: IntakeQuestionUseRequest, tx: pg.PoolClient
  ): Promise<IntakeQuestionCurrentCandidate>;
  acquireQualification(
    candidate: IntakeQuestionPublicationCandidate, tx: pg.PoolClient
  ): Promise<IntakeQuestionUseLease<
    Extract<ProfessionalQualificationResult, { readonly status: 'RESOLVED' }>
  >>;
  acquireApproval(
    candidate: IntakeQuestionPublicationCandidate, tx: pg.PoolClient
  ): Promise<IntakeQuestionUseLease<IntakeQuestionPublicationCandidate>>;
}

interface PublishedIntakeQuestion {
  readonly identity: IntakeQuestionPublicationIdentity;
  readonly content: Readonly<Record<string, unknown>>;
}

// Reuse the current domain function's real input type, without a domain edit.
type IntakeQuestionEligibilityFacts = Pick<
  Parameters<typeof evaluateProfessionalKnowledgeLocalEligibility>[0],
  | 'stage' | 'ageBand' | 'locale' | 'applicabilityFacts'
  | 'exclusionFacts' | 'riskLevel'
>;

type ResolveIntakeQuestionEligibilityFacts = (
  tx: pg.PoolClient,
  input: IntakeQuestionFamilyScope & Pick<IntakeQuestionUseRequest,
    'caseId' | 'nodeCode' | 'nodeVersion' | 'sceneCode' | 'scenePackageVersion'>,
) => Promise<IntakeQuestionEligibilityFacts>;

type UseCurrentIntakeQuestion = <Result>(
  request: IntakeQuestionUseRequest,
  resolveEligibilityFacts: ResolveIntakeQuestionEligibilityFacts,
  localUse: (
    tx: pg.PoolClient,
    question: PublishedIntakeQuestion,
    checkBoundary: () => Promise<void>,
  ) => Promise<Result>,
) => Promise<Result>;

export function withIntakeQuestionPublicationTransaction<T>(
  pool: pg.Pool,
  scope: IntakeQuestionFamilyScope,
  run: (
    tx: pg.PoolClient,
    useCurrentQuestion: UseCurrentIntakeQuestion,
  ) => Promise<T>,
  authority?: IntakeQuestionPublicationAuthority,
): Promise<T>;
```

### 签名的安全与责任含义

1. `scope` 是现有登录／服务端授权流程的输入，不是调用者声明后自动成为许可。root 使用 `withRlsTransaction` 固定 FAMILY_MANAGEMENT、默认 RC，继承真实 account→person 和 family context 验证。授权到该 Case／动作以及 Consent／Compliance／Safety 仍由 012 的原流程执行；guard 内现有 `requireFamilyAction` 继续生效。
2. `selectCurrent` 由受信 DI 来源实现；没有生产实现时返回 UNAVAILABLE。它不是客户端传入的任意资产。服务只接受一个 CURRENT，核完整内容、来源和语义 hash；QUESTION 题型、A–F 及节点用途必须与冻结 #442 语义一致，不能从通用 Knowledge 内容猜测用途。候选正文不能在 guard 外交给 012 解释或披露。

   `resolveEligibilityFacts` 为 012 原执行线提供的可信内部 callback，不是 HTTP 字段或客户端自证。它只在内部 guard 已取得后调用，使用传入的同一受限 tx，以当前已授权 Case、其真实 target、节点版本、现有 Case／Evidence／Safety 事实及已定的上下文解析结果提供六项 facts。调用参数不含 candidate、version.scope 或 proof.scope，不得据资产要求选择一个“可匹配”的值。012 仍负责依据真实 target 正确取得 ageBand；017 不新增年龄分档、风险推断、专业判断或默认值。nullable／UNKNOWN 按原 domain 规则拒绝；空数组仅代表有真实依据的已知空集合，不能把未知转换为空。

   受保护 callback 内用 `evaluateProfessionalKnowledgeLocalEligibility({ version, ...facts, sceneBinding, intervention: { status: 'NOT_REQUIRED' }, now: databaseNow })` 验证，只接受 ELIGIBLE；原 guard 另外验证批准与 Staff。`sceneBinding` 来自原 Scene owner 的准确 package resolver，按 request 的真实 scenePackageVersion 调用，必须为 RESOLVED，匹配 DIGITAL_USE、准确 package 和该 Knowledge 的四项 refs；不能从候选 scope 派生真实 package。默认 production 使用现有 `resolveDigitalUseProfessionalKnowledgeBinding`（现为空 refs），合成测试仅通过可信 DI 注入合成 registry。两题不属于 Intervention；version 带 interventionDefinitionRef 时由原 deterministic eligibility 拒绝，不新建解析器。这里复用的真实字段类型与函数出自 domain blob `4dc72da639a3a2819e4bb17dcd834b0963887a30`；既有消费服务的同义六字段接口为 `VerifiedKnowledgeEligibilityFacts`（blob `b019d9459187e566be0de21be9c829957f17df09`），无需改该文件或新增公开 domain 类型。
3. `acquireQualification` 和 `acquireApproval` 是两项分别获得的持有保障。二者在任意失败／异常下均不得漏登记已获得的 release。批准 acquisition 的 `candidate` 必须是该来源在受保护一致决定中返回的唯一 current selection + proof；必须与最初选择逐字段相符，否则整笔拒绝。冻结映射如由不可变编译期资产提供也需明确证明不可变边界，不能把两次普通查询拼成保障。
4. external lease 的 `release` 不是 freshness 证明；只有真实提供方确实将撤回／撤下操作与同一使用保障互锁时才可用于正式路径。合成测试协议不构成真实提供方或正式批准。此接口复用现有领域 proof、qualification、version，不建立第二批准账本。
5. 新 ANSWER 必须逐字段比较 expectedPublication，但该值仅为比对输入，不能授予发布资格。READ 不需要客户端携带版本。nodeVersion 用于准确消费请求和调用方 Case/node/recovery 边界，不替代 012 真实版本校验。
6. `localUse` 收到复制／不可变的有限 identity 和已核完整题面；原 proof／qualification 不直接泄露给前端。回调开始、结束、每次潜在异步使用边界后、最终根回调退出前执行 `checkBoundary` 或等价的不可绕过检查。检查 xid／client／RC／时间及 sticky failure；保存 callback 或 capability 到事务外必须失败。

   capability 创建时即绑定本次 root 和唯一使用状态。root 返回或抛错时先关闭新增使用入口，确认唯一 use 及其所有 acquisition、eligibility callback、localUse 已实际完成；不得有悬挂 promise 越过物理结算。run 在 use 尚未结束时返回／抛出则记录 sticky failure，等待已启动操作结束并登记其实际取得的 release 后再整笔回滚；不会因未 await 而先 COMMIT。seal 后返回的 acquisition 仍必须被 root 收纳为待释放保障，不准进入新的材料使用。并发／重复 use 在开始前拒绝并黏住失败，不能开启第二次 acquisition。根退出完成后不允许再登记新的 lease 或调用 callback。
7. 原 #354 guard 的数据库事实、已发布见证、current revision、Staff、时间和锁保持原样；新增外层根只补外部保护和 root 结算。正常 create→review→release 合成夹具继承原服务，不能直接伪造一个 released 行作为成功证据。
8. 外部 acquire 可发生在进入内部 guard 前；owner locks 均由 012 先取得。guard 内只做现有必要、同连接、不会追逐新阻塞 owner 锁的操作。root 不重跑 Present，不改变原 requestHash、slot、savepoint、幂等或回滚语义。
9. root 在开始时捕获 `pg_current_xact_id()`，验证 RC、物理连接。把任何 tx 交给 run、authority、facts resolver 或 localUse **之前**，在本 service 的私有实现中建立同一底层连接的受限 query capability：只暴露本调用需要的 pg query 形态，不暴露原始 connection、底层 client、release／end／连接管理或绕过检查的方法。原始 tx 只留给 root 的既有事务管理；不改 tx.ts、不增加通用 SQL 沙箱或新事务模块。

   root 事务边界／会话身份控制 SQL 在发往数据库**之前**拒绝，包括 COMMIT／END／ROLLBACK／ABORT／BEGIN／START TRANSACTION、两阶段事务、SET／RESET 事务或角色／会话配置、身份／family context 改写，以及动态或多语句执行中夹带这些控制的形态。支持的 query string／config 需先规范化并完整检查；无法可靠分类的形态拒绝，不把查后 xid 当拦截。违规先记不可被吞掉的 sticky failure，再抛错；没有提前物理 COMMIT／ROLLBACK 或身份切换副作用。用原 xid／RC／身份复核防御遗漏，不把复核等同于预防。

   原 owner 的 hash、slot、savepoint 原语继续使用同一连接：只能管理本次 root 内由调用方实际创建、可追踪的 savepoint，不得碰 root 事务边界。SAVEPOINT／RELEASE 不改变 sticky failure；ROLLBACK TO 不能回退到 guard 取得前的旧 savepoint 后继续受保护使用或成功提交。原 owner 在已发生失败时的 savepoint 清理仍可按原语义执行，前提是 root 已黏住失败且仅走整笔回滚，不再披露／使用材料。guard 之后建立的局部 savepoint 不得恢复已经失效的 capability。上述限制应在执行前或原错误清理路径中确定，保留原合法业务 savepoint 的成功、失败、回滚语义。
10. `withRlsTransaction` 失败可能包含未知物理结算（原 wrapper 会吞二次 rollback 错误）。仅在其返回成功时确认 COMMIT；失败时沿 #320 模式以独立 pool 查询 `pg_xact_status(xid8)` 确认 committed／aborted 后释放。unknown 或查询失败不得盲释放、不得报成功；已提交但 ack 丢失需明确提交不确定／已提交异常，与确认回滚区分。该查询只用于既有事务结算，不开第二个业务事务。
11. release 恰好一次；释放失败如实报告并保留已结算事实，不能改称回滚。未 acquired 不释放；第二项失败时第一项在已确认 abort 后释放。不得把 finally 本身当作 rollback 已完成。
12. 所有时间窗同时生效。原内部发布／Staff guard 的 `valid_until`、version.effectiveTo、proof.effectiveTo、qualification.validTo、两项 acquired lease.validUntil 必须取最早有限截止；null 仅表示该单项无额外截止，不能覆盖别项有限值。version／proof／qualification／lease 的起始时刻也分别验证，不接受未来或格式未知窗口。必要的内部 `valid_until` 由现有 guard 保护中同连接调用原 `app.validate_professional_publication_use` 取得，沿 #320 的既有模式，不修改 SQL 函数或新建事实表。now 使用同连接数据库 clock_timestamp，保守单调计时扣除往返／调度时间；在异步边界和 root 最终使用边界不可绕过地重验最早期限。外部持有 lease 只提供撤回互锁，**不会延长批准、资格、版本或 Staff 的自然有效期**。时间到期必须使当前使用失败并整笔回滚，不能把仍未 release 当成仍在期限内。
13. 本签名与有界实现允许内部私有 helper；不调用 Intervention SELF_IDENTITY root，也不伪造 Intervention definition／request／ledger／type。

### 012 接续边界

- POST：原 008 候选无关 PRESENT 幂等串行化预锁 → Family → Case → 当前 formulation，再由 012 准备 Scene 阻塞锁，然后首次解析 01003／Evidence 预判前调用 use。公共与同事务 Present 仍服从 #443／#442 已核同一边界。
- GET：仅两题用本专用 RC root；在同连接保护窗口内读取一致 Case/node/recovery/Evidence 投影，复用既有 reducer，并在最终披露处保留 CASE_READ_ASSESSMENT_SCENE。不得把多条 RR envelope 读取搬来冒充 RC 一致快照。其他节点保持原 RR。
- 这两项实际 API 接线与真实 TCP 组合由 012 #442 负责；017 候选不编辑其生产路径，也不抢占其 writer。

## 4. 写集与有限任务

生产路径只有 `apps/server/api/src/services/professional-knowledge.ts`。当前 ownership 规则 `professional-knowledge-service` 为 EXACT SHARED（017、D6），表示允许归属集合，不要求两 feature 重复绑定同一路径。采用单一 `schemaVersion: 1`、`FEATURE_IMPLEMENTATION` change-binding；唯一 binding 为 `017-professional-knowledge-foundation` 及 `specs/017-professional-knowledge-foundation/spec.md`，唯一 implementationPaths 为上述现有 service。D6 共享协调授权引用继续继承，不重复绑定同一生产路径。`TASK PROVENANCE REGISTRATION = DEFERRED`，保留原 Spec／Tasks，不为 v3 证据升级修改冻件。没有新增生产目录或 path，没有迁移，没有 Registry／tx 模块／staging runner 改动。

允许的伴随文件：
- 本附录，最终位于 `specs/017-professional-knowledge-foundation/intake-question-publication-transaction.md`。
- 继承的 `tests/professional-publication-use-guard.integration.test.ts`，追加本机制验收；如测试规模确需拆分，先在本附录有限补记并由协调席确认，不新增生产 path。
- 同一候选的实现归属 manifest、G1 测试库存及真实验证 evidence，只按实际差量更新。不得为授权本候选而修改 ownership registry。

| 任务 | 要求／上游 | 完成证据 |
|---|---|---|
| IPQ-T1：冻结有限签名和写集 | IPQ-01～09；#442 FR-0102-001～004 | 独立有限 Audit 1、准确附录 blob、既有 Owner 授权引用 |
| IPQ-T2：默认不可用与精确选择验证 | IPQ-02／05／08／09；V1-C34／35／37 | 默认拒绝、错题／用途／版本／hash／scope／歧义拒绝、真实 facts 的原 eligibility、完整 content 与正常发布夹具 |
| IPQ-T3：同事务 root 与两外部保障 | IPQ-01／03／04／06／07；§28.10／§32.9A | 物理 xid／RC／身份、原 guard、双 release 顺序、失败黏住、结算证据 |
| IPQ-T4：最小实库故障／竞态验证 | IPQ-02～09；V1-X01 | 合成资产、宿主 PG18.6、已有 guard 测试增量、撤回与实际结算顺序 |
| IPQ-T5：交付接口给 012 和独立 Audit 2 | #442 冻结；017 原流程 | 准确 Head／tree、CI／治理、签名引用、主线后验；真实发布仍单列阻断 |

所有任务当前均未实施完成，不勾选 PASS。每一项代码任务在实际候选中记录准确验证证据；旧 tasks 的 [VERIFY:...] 合同继续继承，任务 provenance 按上述 DEFERRED 状态登记，不以升级 v3 为由修改原冻件。本附录不预填运行结果。

## 5. 必要验证矩阵（不重做既有全量审计）

新增验证限本接缝，旧测试继承：
- 默认来源不可用，两个题分别正常 create/review/release 合成成功，其他题和另一题资产拒绝。
- 完整题面／选项／来源／语义 hash、版本、revision、package、scope、proof、reviewer、qualification 任一错配拒绝；POST expectedPublication 陈旧拒绝。
- 真实 Case／012 facts 的 stage、ageBand、locale、riskLevel、applicabilityFacts、exclusionFacts 分别匹配、错配、UNKNOWN／缺失；来自 asset scope 的人为反填不得作为夹具真源。准确 Scene refs 缺失／错题、package 变动及意外 Intervention binding 拒绝；facts callback 在原 guard 内，不能先读受保护 Evidence。
- current 选择／批准一致，最终 acquisition 内撤下但引用不变仍拒绝；换版和恢复有效可再次在新事务使用。
- qualification 与 approval 独立失败、第二项 throw、callback throw、callback 吞 guard 错误、过期、Staff／内部发布撤下，均不留下部分业务结果。
- acquire／release 实际顺序：两保障先于内部 guard；物理 COMMIT 或确认 ROLLBACK 前不 release；成功／abort 后各恰好一次。
- 同 client／xid／RC；跨连接、回调事务控制、重复 use、事务外保存后再调用、假 scope 拒绝。run／authority／localUse 发起事务／身份控制时在执行前拒绝；调用方吞错也不得提前 COMMIT、改变身份或留下已提交业务结果。覆盖支持的 query string／config、规范化边界以及不支持形态拒绝；不在本增量新增动态 SQL 能力。
- 正常 owner savepoint 成功及原失败清理；旧 savepoint 不能回滚掉 guard 后继续成功，sticky failure 不能被 SAVEPOINT／ROLLBACK TO／RELEASE 或 catch 清掉。未 await、并发 use、acquisition 延迟结束、run 提前失败：必须等已启动操作结清并登记 release，再物理回滚，不得结算后晚获新 lease。
- 数据库时间与应用时钟偏差；内部发布／Staff、version、proof、qualification、approval／qualification lease 各自成为最早有限截止，跨 acquisition／facts／localUse／最终边界均拒绝过期；null、未来或非法期限检查。仍持有 lease 也不得延长其他项有效期。
- rollback 失败／断连、commit ack 丢失、pg_xact_status unknown：不得盲 release 或回成功；confirmed abort 与 committed 分别保留事实。确认物理结算使用真实 PG；仅协议故障可用既有测试替身，记录覆盖范围。
- 已授权原幂等结果无新材料消费可以不调用 use；缺发布不得生成新的答题结果。
- 012 在 #442 自行验证 GET 一致投影、最终 disclosure action、008 owner locks、首次 Evidence 前 guard、真实 TCP；不是本候选可单独宣称已完成的结果。

当前容器未声明已有 Bun／PostgreSQL；本规划席未运行测试，也没有生产或真实家庭数据。宿主 PG18.6 验证可交原统一后端按准确 Head 执行，原始日志／JSON 身份必须可核验。没有日志时写 NOT VERIFIED，不能用未来 CI 或信心替代。

## 6. 有限交叉分析与冻结检查

已确认：
- 上游题面、路由、法规用途、模型和平台架构不变；共享 service 增量已有 #442 Plan 和 Owner 窄授权承接。
- 单一 service ownership 已存在，不需要 Mode B 或新迁移。
- #354 的内部保护与 #320 的物理结算模式可继承，但两者不能单独证明两题已有真实专业批准。
- 012 保留原授权／Evidence／Present／恢复；本候选不重新实现这些能力。
- 技术机制可独立于真实 provider／staging runner进行合成实库验证。

待独立 Audit 1 必须核定：
- 签名是否足以证明 current 选择与批准同源一致且完整题面语义可验证；如果实际现有类型不能表达，限该类型和 service 内收口，不扩平台。
- 两项外部保障、物理结算未知、sticky failure、最早有效期、final boundary、单次 use 及无在途操作的实现约束没有遗漏；控制语句执行前拒绝而非事后 xid 补查；合法 owner savepoint 保留。
- 原 #442 冻结与本附录是否相容，task／ownership／G1 差量是否可按现行仓库规则登记。

外部真实发布剩余材料只交对应责任方：
- D6：01002、01003 各自精确专业批准、用途、有效期／撤回、真实发布引用。
- 017／实际运行提供方：既有服务环境／操作入口、具备真实资格和 Staff 权限的操作角色引用，以及可执行的 current/revoke/use 来源。
- Owner：仅在上述真实接单渠道／运行角色仍无人承担时指定责任入口，不索要凭据秘密。
这些材料影响真实家庭启用，不阻止本有限技术候选建立和合成验证。

