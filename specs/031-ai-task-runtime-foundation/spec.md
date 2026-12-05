# Feature Specification: Slice 31 — AI Task Runtime Foundation

**Feature Directory**: `specs/031-ai-task-runtime-foundation`  
**Created**: 2026-12-02  
**Status**: Draft — Specify / Clarify candidate; formal Spec Freeze requires verified stage evidence  
**V1 Phase**: Phase 3 — Professional Knowledge & AI  
**Role boundary**: Planning AI 1 only

> 本文是四份已批准 Authority 的下游需求投影。它冻结候选范围而非技术方案；不批准模型、专业内容、Safety rule、外部数据处理或真实家庭服务。没有 Plan、Checklist、Tasks、Audit 1、开发授权或生产启用的含义。

## Upstream Traceability

规划基线为最近核验六项 CI 成功的 Main `ceab3a8ff9ea2e0a21df49fc68708aa1f5559c36`（#330）。当次观察 Main `499cf1bfef3a9ee5156975c2fe5e542ba2691f50`，领先一提交 #308，Integration Tests 尚未完成；四份 Authority、三份治理文档和 030 Spec 的 Git blob 在两基线一致。#308 修订 Case 初始陈述与 assessment 启动来源绑定，未授权变更 AI Runtime；未来 Plan 必须继承这些当前事实，不因共享 OpenAPI 文件变化而重做无实质冲突的 Specify。

| Upstream ID / Section | Source / exact Git blob | What this slice implements |
| --- | --- | --- |
| §§17,20–22,31A | Docs/总产品需求.md — `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` | 任务导向 AI、候选与事实分离，专业/法律 Authority 不得洗白，Safety/Compliance 独立。 |
| V1-C01/C02/C03/C20–C25/C27/C28/C30/C32/C37/C39/C41; V1-X01/X11/X14; V1-D02 / A2001 | Docs/V1产品需求.md — `139cbe39153fcc5303b46a9d0f2b77e37a547030` | 当前主线、真实未知、来源、用途、Consent、Safety、候选输出、真实失败、幂等、适用专业/合规门禁；A2001 是已确定的对话入口消费者而非本 Slice 的最终路由任务。 |
| §§5,7–9,11–14,19A,21 | Docs/总体技术架构.md — `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` | 单一业务事实源、有界 AI Task、SDK、Domain / Release 分离、长期调度独立、权限与治理。 |
| §§14A,15–22,27,27B,29.5–30,32.13,34,37–38,40 | Docs/V1技术设计.md — `f84ed89710bf040500f520e5b6e82362c2cd5a26` | 有界执行合同、run provenance、执行前及结果返回复核、版本隔离、预算、恢复、真实验收。 |

**Blocking rule**: 无法从正式 Authority 确定的产品/架构语义标记 NEEDS UPSTREAM DECISION；不得凭实施便利或 AI 推断补全。专业/法律/路线审批分别由真实 owner 决定。V1 产品文档裁决产品语义，V1 技术文档裁决实施架构。

## Selection and Remote Truth

### Candidate comparison

| Candidate | Necessity / leverage / dependencies | Decision |
| --- | --- | --- |
| A — AI Task Runtime Foundation | §15/16 和 Phase 3 明确要求；当前有对话 admission、路线 Registry，但没有合法的有限任务执行、真实结果验证与持久生命周期。后续信息提取、候选判断、Formulation、Plan、roleplay、Review 和 Response 均依赖。合同可先确定；真实正向接入受 028/029 和适用 Safety、Policy、Prompt、路线资格约束。 | SELECT，范围限定为一项有限结构化候选任务的执行基础与现有 run 生命周期，不做具体业务任务全集。 |
| B — Professional Retrieval Runtime | §13 正式需要，但 025 #213、027 #304 尚开放；018 authentic Gold / Professional approval、A/B/C 比较与 pinned production route 尚不能据现有证据宣称完成。024–026 已拥有候选机制；027 拥有比较。独立再做检索路线或 activation 会猜测正式 winner/approval 或重复候选能力。 | DEFER。保持既有工作线；任务需要正式 RAG 时不可用就拒绝。 |
| C — Decision/Response Release 或长期 Follow-up | §17–18.3 的 Decision/Release 是 Runtime 后续独立责任；不能先实现发布来替代真实执行。Phase 4 的 Goal/Plan/Checkin 已有并行工作；长期调度亦有独立 owner，不应创建第二工作流。 | DEFER。既有工作线保留，不抢占其职责。 |

Remote observations（本阶段读取的快照，不代替后续 Gate）：

- Main 目录没有 Slice 031 或独立 task runtime 目录；当前 open PR #336/#335/#334/#333/#332/#320/#304/#299/#239/#213 未占用 031 Spec 路径，也未发现独立 AI Task Runtime。分支搜索中的 chore/remed-v2-b-migration-031-ownership 是迁移编号，不是 Slice 031。针对 Slice 31、031、s31、AI Task Runtime 的分支及 PR 标题检查未发现另一功能线。
- 028 #322 已合并；Spec blob `3ee4bf07e6039bc0cd81de1eab03204665860340`。公开 task-model-registry/index.ts（blob `74b64dbead715ea09aa43e9420a52583962f1d5a`）的 productionPrimaryRoutes 为空，resolveTaskModelRoute / resolveTaskModelFallback 只能真实拒绝。内部 synthetic comparison 不构成生产资格，不可从 Runtime 绕过公开 contract。
- 029 #299 开放，观察 Head `75ed8558fc2e5388133475bd83e735901c917daa`，Spec blob `14aed054b2cb43c375be8cc88adfb0689e5c004b`。现有 FR-001–013 明确选择、授权、预算、实际 provenance 与 required/optional source、freshness；当前 Main 尚没有 029 交付。以真实获准且后续交付的 contract 为准，不创建替代 Builder 或虚构其 public API。
- 030 #316/#317/#326 已合并；最终 Spec blob `419d90708edeaaca613cab39cc2b290b5acc02cd`，Plan `c7bf9d6abc5c23cccf15751c8f84f322c8a57678`，Checklist `e37161354df2e1d79fcb54fc74dab3952411f74e`，Tasks `7b27561eccaa26e8b214a8f217b3c769b19e4846`。
- 030 migration 070 (`cfd6cc31d0fd5f39df37d835dbac475a31eb70f5`)、db/schema/index.ts (`cfdb2afd87806ee0d21a7bd967717da3501f96bd`)、dialogue-run-ingress.ts (`dfc174e4e93249b56c37b841b81923eedcedc7f0`)、messages.ts (`5033e36f97a05021ff6dfc93ca916f4e3fac4ad2`) 和 contracts/schemas.ts (`22989b000d632503fe843a1289a2448de478b5ae`) 证明：一条 run 绑定一条普通 message；status 仅 FAILED，error_code 仅 DIALOGUE_RUNTIME_UNAVAILABLE；completed_at 非空，普通 runtime 只有 RLS scoped SELECT/INSERT，无通用更新权；POST 201、GET 仅状态；原始消息与首陈述 receipt 分离，重放仍须当前身份和 Case 权限。该持久层必须扩展而非重复建表或替换入口。#326 实际范围包括 schema、migration、service、messages、API、生成合同及相关回归；未来生产路径须按 #330 单独准入。
- 现有 Safety precheck 仅消费真实已批准的确定性规则评估与 Case/version，不自行判定风险；030 要求实际对话执行前真实 D6 rule + exact message evaluator。不得把 Case 状态为 OPEN、没有 HOLD 或测试 fixture 当作 D6 allow。
- #330 已合并并通过 Main 六项 CI。当前 Main 仅新增 #308；并行 025/027/029、Phase 4、FE Case read、Authority topology 各自保留。观察的是当前仓库状态，不是对历史 Audit 2、真实 provider 或生产批准的重新签发。

## Scope

**Goal**: 让 Application Service 能发起一个明确、有界、可追溯的 AI 任务，经真实 owner 许可后执行实际模型调用，验证候选结果及其当前有效性，并用既有 ai_runs 记录真实执行或真实不可用。为后续业务消费者提供可检验的执行基础，而不是只增加状态枚举或空接口。

### In Scope

- 服务端明确任务身份、输入 revision、purpose、actor/family/case 与版本，统一逻辑 AiTaskRequest / AiTaskResult 候选合同。
- 当前状态、授权、Consent、Safety、Compliance、适用 Policy/Scene/Prompt/required sources 的执行前、实际 dispatch 前及返回后的复核；合法消费 028 与 029。
- 一条逻辑 run 的单个有限结构化候选任务；以 §17 的有界结构化 Decision candidate 为技术验收载体。验收证明 schema、source refs、actual invocation、拒绝、stale 与恢复，并不把 §17 示例中的 action 或 risk 值变成新的业务规则。
- 复用 030 唯一 ai_runs 持久事实源：区分 admission 与 execution，完成有限生命周期、证据、幂等、并发、超时、恢复、隔离。保留已有 terminal admission 的历史真实性。
- Vercel AI SDK 7 有界实际调用层；只消费正式 eligible route，不通过 provider 直接绕过 Registry，禁止自动 fallback（本增量选择更保守的 NONE 行为，不改变 028 合同）；适用 §37.1 全链预算和安全瞬时 retry。
- 保持既有公共 POST/GET 及旧 raw/initial/participation 合同；当确有可执行的已接受 bounded work 时才按 030 预留的 202/PROCESSING 暴露真实状态，否则维持 terminal 201/FAILED，GET 不泄露候选内容。
- 独立测试正反例及实际 PostgreSQL 持久/并发/恢复/权限验证；真实依赖接入、真实外部调用与生产批准分别报告。

### Out of Scope

- 重新建立 ai_runs、消息入口、工作流状态机、Agent Framework、Model Gateway、任意动态任务/工具编排、多阶段 Decision→Review→Response 完整链、跨日线程、独立排程基础设施。
- 028 注册表、模型/路线批准与 fallback 选型；029 的源选择、裁剪、Prompt/Policy owner、provenance 生成；017–027 检索机制、Gold/专业批准与生产路线选择；不得新增临时生产接口、读取 owner 私有实现来制造正例。
- 实际 A2001 intent contract、Scene routing/progression、具体业务判断、Problem Formulation/Plan/Goal/Review 生成产品功能、Family Memory 写入、最终专业建议与 Response Release/streaming/客户端 UI；无 Domain Command 执行、tool execution 或用户可见候选释放。
- Safety rule、D6 内容、Risk Category/threshold、专业知识、法律/合规结论、模型/真实数据外发审批；不得用 fixture 当 Authority。
- V2–V5、新基础设施、生产上线、Authority Docs 修改、其他冻结 Spec 修改、Ownership 申请、Plan/Checklist/Tasks、Audit 1/2 或开发。

### Non-Goals

不为并行推进建立可接任意模型或上下文的 production mock、占位 provider、伪造 task policy 或通用插件框架。首次真正的产品 consumer 仍需独立任务合同与实际依赖；本 Slice 不承诺 A2001 可完成、问题解决闭环可用或真实家庭可用。不强制所有任务同步走相同来源；仅在当前正式任务 policy 允许时省略不必需的 Memory/RAG 等来源。

## User Scenarios & Testing

### User Story 1 — 真实、有限且受控的候选执行 (P1)

合法 Application Service 的明确任务使用当前 Domain State、合法 task role、Purpose-bound Context 和实际 eligible route 进行有限调用，返回与该 run 对应的内部候选结果；业务事实及用户可见回复仍由各自 owner 控制。

**Upstream IDs**: V1-C02/C20/C21/C24/C25/C27; 技术 §§14A–17,19–22。

**Independent Test**: 在隔离受控环境用非个人合成输入、已验证的测试任务合同和 SDK 测试 transport 驱动真实执行机制；证明实际调用次数、输入/输出验证、记录、无业务副作用。测试权威与 production authority 严格隔离。再对真实获准的 028/029 接入路径取证；缺少真实 upstream 不得宣称该正向接入通过。

### User Story 2 — 不可用时不假成功 (P1)

当前对话只具备 030 admission，或适用任务缺少真实安全、合规、模型、上下文或 policy 依赖时，用户仍得到已持久化的真实 message/run 与 terminal failure；无虚假 PROCESSING、SUCCESS、意图或释放。

**Upstream IDs**: V1-C20/C25/C27; §§15.1–15.2,18.1,27,37.2; 030 FR-01–04。

**Independent Test**: 在现有真实 Main 的拒绝路径验证 201 / FAILED 与 GET、重启、重复请求、session 撤销；D6-specific error 仅在真实 owner 判定缺失后出现，不以任意错误冒充。

### User Story 3 — 新事实、撤权与并发不会产生旧结果 (P1)

模型执行中发生 Case/context、Consent、Safety、Policy、Package、route 或其他关键版本变化，旧结果不可使用；迟到响应、超时、重试与 worker 丢失都必须收敛为真实状态且不产生重复业务结果。

**Upstream IDs**: V1-C01/C20/C22/C25/C27/C28/C32; §§15.2,18.2–18.3,29.5–30,37。

**Independent Test**: PostgreSQL 普通 runtime role、独立连接、受控并发和重启；分别触发版本失效、授权撤回、预算耗尽及旧执行者返回，确认不可应用、恢复有界、没有重复消息/事实/业务写入。

## Requirements

- **FR-001 — 明确任务与单一身份** [UPSTREAM: V1-C20/C24/C28/C30; §§15,19,21] 仅受信 Application Service 在已有合法业务用途下发起明确任务。逻辑 request 绑定 runId、task identity/role、caseId、actorId、family/purpose、inputRevision、policyVersion、scenePackageVersion、promptVersion、modelRouteVersion，及当前授权/Consent/Safety/Compliance、context revision 和实际来源所需信息；逻辑 result 绑定 runId、经验证 candidate、modelId/provider、sourceRefs、真实 startedAt/completedAt、适用 confidence（无证据不填写）。区分 §15 task name 和 §19 TaskRole；合法映射来自实际 task owner，非任意 caller 参数。字段不存在/不适用/不可知依真实状态处理；禁止伪造版本、模型、timestamp 或 confidence。不是新公共 task API。
- **FR-002 — 当前业务与权限先于内容/dispatch** [UPSTREAM: V1-C01/C20/C21/C25/C39/C41; §§14A,15–16,27,27B] 每次执行/retry 前从当前受信 owner 核验 actor/account/session、family/case、适用主线/状态/phase/node、purpose、授权及 Consent、Safety、Compliance、Policy/Package、任务合同；先取必要最小 authority facts，不先读取未授权内容、外发或依赖 Prompt 隔离。AI 不判断最终 Safety/Compliance。对于 030 对话执行，必须经 D6-approved 当前 rule identity 与 exact-message risk-bearing Evidence evaluator；缺失则真实不可用，无普通调用。
- **FR-003 — 真实 Registry / Context 消费** [UPSTREAM: V1-C20/C21/C24/C25/C37/C41; §§14A,19–21,37] 仅消费 028 当前合格的对应 role/version/数据范围及预算、029 当前合法且 task-specific 的上下文与裁剪后 provenance；实际调用内容、允许来源、prompt、allowed tools 与版本一致。required/optional 由真实任务/Policy owner 决定，不能用空、cache、历史审批或 mock 填充缺失依赖。适用 RAG/Memory 缺失或拒绝时非成功；未获准外发之前不得发送真实家庭/儿童/敏感内容。真实 public Registry REFUSED 时零 provider call；测试内部 comparison 不替代正式调用入口。
- **FR-004 — 有限真实执行** [UPSTREAM: V1-C24/C27/C28/C41; §§15–17,19–22,37.1] 使用 Authority 已冻结的生成模型调用层 Vercel AI SDK 7，执行单个受控结构化候选任务。先通过 current-state、route、context、budget gate，再在实际 dispatch 处复核；严格校验输出 schema 和 candidate/source binding，异常/未知字段/失配 source/越权 tool 或不允许的候选不得成为成功。无任意 SQL、URL、代码执行或业务 tool side effect。本 Slice 不建立具体任务的专业判断规则、不生成最终用户答案、不开放自动 fallback。
- **FR-005 — 总预算、失败与重试** [UPSTREAM: V1-C25/C27/C28/C41; §§15.2,19–21,36–37] 按 route 和适用 chain policy 的更严格约束执行 per-call timeout、chain deadline、max input/output tokens、max foreground calls、max retries、estimated cost limit；不得通过 SDK/adapter/worker 的层层重试放大。普通前台链最多 2 次、最高影响链最多 3 次，整链自动重试最多一次可证明安全的瞬时重试；本增量仅一个任务，不为预留调用预算多调用。retry 仅当实际条件仍有效、预算未耗尽、无重复副作用且失败可明确重试；不明确的外部结果不盲重放。失败/超时/取消/不可用记录真实理由，不隐式转用其他模型、抹去历史尝试或声称未知成本为零。
- **FR-006 — 现有 run 持久生命周期** [UPSTREAM: V1-C27/C28; §§15.1,18.1–18.3,37.2; 030 FR-01–03] 在同一 ai_runs 身份/事实源内表达 PROCESSING、SUCCESS、FAILED、STALE、INTERRUPTED 的真实语义。PROCESSING 仅限已接受的真实有限工作，有持久 claim/deadline 和可验证的终态恢复；SUCCESS 仅表示实际执行和当前候选校验成功，不表示回复已释放/业务已完成。FAILED 明确真实失败，STALE 隔离版本失效，INTERRUPTED 隔离中断；终态不能被迟到或旧 owner 返回复活。已有 FAILED/DIALOGUE_RUNTIME_UNAVAILABLE 历史行、201 receipt、源 message provenance 不得补造执行时间、模型版本或回填成成功。是否/如何扩展现有约束、权限、记录表示由 Plan 决定。
- **FR-007 — provenance 与数据最小化** [UPSTREAM: V1-C02/C20–C23/C28/C32/C41; §§14A.5,15.1,30,34,37.2] 持久真实 run_id/task_role/case/actor/purpose/input revision，实际 route/prompt/policy/package、case/context/consent/Safety/Compliance、source IDs/versions、allowed tools 及真实 invocation/attempt status、started/completed/error metadata；引用最终实际消费的 029 provenance，实际来源与未消费/拒绝区分。运行证据应足够独立验收但不得复制完整 message/家庭 context/prompt/候选正文至第二份长期数据、日志或监控；候选数据仅在授权且任务必需的边界存留，服从现有删除/更正义务。日志不暴露无权 source refs、敏感内容或 secret。没有实际调用不得记录假的 provider request/eval proof。
- **FR-008 — 结果返回时与消费前的 freshness** [UPSTREAM: V1-C20/C22/C24/C25/C27/C28/C32; §§15,18.2–18.3,29.5–30] 实际返回后重新读取当前 input/case/context revision、policy/package、Consent、Safety、Compliance、route/必要 source authority；任一关键版本变化、纠正、删除、撤权、主线切换、风险抢占、资格失效或无法核验，不得作为当前候选提供。版本失效按 STALE 保留授权的运行证据；取消/抢占按适用 INTERRUPTED；不能假称已外发内容可召回。任何后续 consumer 必须在自己 release/command owner 的有效性边界再次复核；过往 SUCCESS 不是永久权利。禁止旧执行者覆盖更新的 run 或候选。
- **FR-009 — 幂等、竞争与恢复** [UPSTREAM: V1-C27/C28; §§15.1–15.2,18.1,29–30,37.2; 030] 同一 admitted message/run 及同一合法逻辑请求不制造第二条消息/第二套 run 或重复业务结果；不得因重放获得新的 model dispatch authority。保留 030 actor-scoped 共享 idempotency namespace、严格 discriminator、mismatch 409、不可变 admission receipt 和 fresh GET/replay authorization。并发重复执行、worker/process crash、timeout 或 late result 必须有界收敛，防止双重有效完成；只能依真实合法 attempt 条件重新检查，不将旧 terminal run 当 pending、不伪造跨日 Agent thread。若真实持久执行机制尚不存在，不得返回 PROCESSING。具体 claim/transaction/recovery 技术为 Plan 决定。
- **FR-010 — 现有入口与真实不可用** [UPSTREAM: V1-C20/C25/C27/C28; §§18.1–18.3,37.2; 030] 保持同一 POST /api/v1/cases/:id/messages 与 GET /api/v1/ai-runs/:id；raw、initial、participation path 和既有回执不变，不新增公共执行或候选读取 API。缺少 runtime 时新 dialogue 仍在同一事务真实 terminal 201/FAILED/DIALOGUE_RUNTIME_UNAVAILABLE；已安装执行路径经真实 D6 owner 判定缺失时为 SAFETY_AUTHORITY_UNAVAILABLE，或按其真实其他拒绝原因完成；不得将 no-route 误报为 D6 failure。只有合法 bounded work 已真实接受并具备持久 recovery 时才 202/PROCESSING；GET 当前权限下仅返回既有含义的状态 metadata，任何状态都不得泄露 candidate/未批准回复。正式 contract 扩展需同步 generated API/legacy 消费回归，不更改冻结上游文档。
- **FR-011 — candidate-only / owner isolation** [UPSTREAM: V1-C02/C03/C24/C25/C37; §§15–18,22–23,29] Runtime 不把 Statement、Hypothesis、AI candidate、simulation 或模型判断变成 Fact、最终 risk/intent、专业规则、Consent、Plan、Scene/Case phase、Closure 或 user-visible response。结果仅候选，后续 schema/domain/policy/safety/revision 和 Response Release / Domain Command 分别由其正式 owner 控制；无本 Slice 用户可见候选流、直接业务写入或 schedule side effect，不以 SUCCESS 暗示发布/业务推进完成。
- **FR-012 — 真实依赖、分层验收** [UPSTREAM: V1-C25/C27/C28/C41; V1-X01/X11/X14; §§20,32.13,38,40] 明确分别记录独立 runtime mechanics、真实 DB、正式 028/029 owner composition、真实模型调用和 production approval。非个人合成 fixture 可以验收真实执行机制、受控 SDK transport、生命周期和负例，不代表实际供应商或专业/生产批准；必须实际执行所声称的路径。对真实合格路线的外部调用仅在对应任务/数据与出站批准后进行，并记录真实 provider/版本/结果证据。任何未具备的依赖必须 BLOCKED/NOT VERIFIED，不造替代 production port，不用空壳、测试 fixture、配置标识或手工示例作为技术集成交付证明。

## Acceptance Scenarios

1. **AS-01 — 受控正向候选。Given** 隔离非个人合成任务具有当前合法 test authority、route、context 与 schema，**When** 单个 bounded task 经过实际 SDK 执行机制返回有效且当前的候选，**Then** run 真实完成、有正确身份/时间/source provenance、一个内部 candidate，无用户可见释放或领域业务写入；必须分别标明受控 transport 和真实外部调用。**Upstream**: §§15–17,21; V1-C24/C27. (FR-001/004/006/007/011/012)
2. **AS-02 — 实际 owner composition。Given** 028 与 029 的正式接口及真实允许的受控证据可用，**When** Runtime 消费其当前绑定并执行合法任务，**Then** 真实接口版本、实际调用输入和来源可核验，无替代 Builder/Registry；若真实 positive eligibility/source 接口未交付则该验收 BLOCKED。**Upstream**: §§14A,19–21. (FR-003/012)
3. **AS-03 — 门禁拒绝。Given** wrong actor/family/purpose、失效 session、Consent、Safety、Compliance、Policy 或 source owner 缺失/拒绝，**When** 发起/dispatch/retry，**Then** 无未授权 content read、外发、候选或业务写入；保留适用真实失败且无存在性泄漏。覆盖真实当前 D6 未获批准和输入 message 不匹配。**Upstream**: V1-C20/C21/C25/C39/C41; §§14A,27. (FR-002/003/005/010)
4. **AS-04 — 没有执行路径。Given** 当前 028 public route refusal、029 不可用或 030 ingress-only，**When** 合法 dialogue admission/replay/GET，**Then** message/run 原子持久，真实 terminal failure，Location/回执语义不变；零 provider call、无假 PROCESSING/intent/release；历史失败行升级后仍真实。**Upstream**: V1-C27/C28; §§15.1,18.1; 030. (FR-006/009/010)
5. **AS-05 — 错误与预算。Given** invalid output/source、timeout、transient failure、unknown provider outcome、retry budget exhausted 或授权 route 变更，**When** SDK/worker 返回或 retry，**Then** 实际次数与期限不越界，安全可重试路径须重新通过门禁；无自动 fallback、无候选、无重复业务结果。**Upstream**: §§15.2,19,21,37.1. (FR-004/005)
6. **AS-06 — STALE 与抢占。Given** 执行中 Case/context revision、Consent、Safety、Policy/Package、route、source 或其他关键 authority 变化，**When** 旧结果返回，**Then** 旧结果只保留授权运行证据而不得消费、释放或应用；新风险优先；迟到返回不能复活终态。**Upstream**: §§18.2–18.3,29.5–30; V1-C22/C25/C32. (FR-007/008)
7. **AS-07 — 并发与恢复。Given** 两执行者、重复 POST、连接断开、worker/process crash、deadline expiry 或 terminal replay，**When** 当前 run recovery，**Then** 原 message/run 身份不变，有限 claim/终态与有界恢复得到独立 PostgreSQL/重启证据，旧执行者不可覆盖当前结果；无重复有效完成/业务副作用。旧 201 不得改写为新 202。**Upstream**: V1-C28; §§15.2,18.1,37.2. (FR-006/009/010)
8. **AS-08 — public contract 与权限。Given** raw/initial/participation 客户端、合法 GET 以及无权 actor/revoked session，**When** 调用现有入口/恢复/跨 variant replay，**Then** 原 strict receipts、mismatch、状态 metadata、RLS 与 fresh auth 保持；任何候选正文均不在 API/日志中泄露。**Upstream**: 030; §§18.1–18.3,27A,40. (FR-007/009/010/011)
9. **AS-09 — 不产生业务 Authority。Given** 模型返回 next_node、confirm、close、high-risk assertion、tool request 或伪造 source，**When** 候选被校验，**Then** 无 Domain/Scene/Consent/Safety/Plan/事实改变、无发布；无合法候选时真实拒绝。**Upstream**: V1-C24/C25/C37; §§16–18,22–23. (FR-004/011)
10. **AS-10 — 真实外部证据。Given** 确实获准的 non-personal test scope、真实 pinned eligible route 和出站权限，**When** 实际 provider 调用，**Then** 记录可回溯实际身份/输入范围/结果/耗时与真实成本或 UNKNOWN；无资格时保持 BLOCKED/NOT VERIFIED，不以 AS-01 fixture 或凭证存在替代。**Upstream**: V1-C27/C41, V1-X11; §§20,32.13,40. (FR-005/007/012)

## Edge, Failure, and Unknown States

- Admission success 不等于 execution success；terminal ingress-only 201 的重放是历史回执，GET 是当前授权状态。既有 FAILED/DIALOGUE_RUNTIME_UNAVAILABLE 不因部署新代码自动复活。
- 当前合格 production route 为空、真实 Context Builder 或适用 D6 evaluator 未交付时，明确不可用，不使用 SDK 默认模型、假 context、无 D6 的安全 allow。真实合法空源与 unavailable/denied/stale/UNKNOWN 区分。
- 依赖无权/撤回不可通过缓存、重试、历史已确认、管理者身份、匿名化或 source IDs 推断权限。跨家庭/actor 探测不得获得敏感错误差异。
- Timeout、未知 provider 结果、预算耗尽、调用失败、schema/source mismatch、stale、interrupted 分别保留真实理由；不得默认为成功、隐式 retry 或重新使用迟到结果。
- §18.2 新风险优先；不等待普通 AI task 完成来决定 Safety。已传输的内容不能被声称收回；候选与记录的访问、失效、删除仍按当前 owner 权限。
- 长期等待用户/外部事件进入正式 Domain State/Follow-up owner，不在 AI task 内无限等待。

## Key Entities

- **AiTaskRequest / AiTaskResult**: §15 逻辑执行请求与候选结果，版本、身份和 source refs 绑定；不新增独立 workflow entity。
- **ai_runs**: 030 已有唯一运行事实源及其 exact message link；逻辑执行状态、必要版本与真实运行证据扩展，物理字段/attempt 表达在 Plan 裁决，不另建运行台账。
- **ModelRoute** (028): 当前合格 role/version/limits/evidence；Runtime 只消费。
- **Purpose-bound Context + provenance** (029): 当前 authorized、trimmed actual inputs；Runtime 只消费并复核。
- **Domain State, Authorization, Consent, Safety, Compliance, Policy, Scene Package, prompt, source and release/command owners**: 原有 authoritative facts/contracts；本 Slice 不创设其替代 authority。

## Success Criteria

- **SC-001**: 一项明确的 bounded structured task 具有真实执行路径、真实 invocation/validated internal candidate/run evidence 和正反验收，非空壳。
- **SC-002**: 所有被拒、缺依赖、过期、超预算、异常、错误身份/来源及 late result 用例 0 unauthorized dispatch、0 unauthorized candidate/release、0 unintended domain mutation。
- **SC-003**: 同一 admitted message/run 的重复、并发、timeout、restart 恢复只产生一个逻辑有效结果；无永久 PROCESSING、无历史终态复活，真实 PostgreSQL 正反例覆盖。
- **SC-004**: 每次实际执行可追溯至真实当前 scope、route、input/context revision、适用版本与实际来源；无完整正文副本、伪造 evidence、泄漏。未知成本仍为 UNKNOWN。
- **SC-005**: 030 公共 contract、既有 receipt/RLS/idempotency、legacy routes 与生成合同全部通过适用回归；无第二 message/run/API 或 workflow owner。
- **SC-006**: 真实 028/029 composition 与实际模型调用的验收状态独立；仅真实 evidence 支持 PASS；生产需全部适用 §40 批准与证据，不能由本 Slice 自动放行。

## Acceptance Evidence

| Acceptance item | Verification type | Required evidence |
| --- | --- | --- |
| Task, budget, schema, version, negative transitions | Unit / adversarial / architecture | 实际 SDK 执行机制受控测试、请求与输出校验、预算/重试计数、零 unauthorized call/tool/write；证明只使用既有 owner，不只验枚举。 |
| Single run / source / RLS / idempotency / deadline / restart | Real PostgreSQL integration | 普通 runtime role、独立连接、实际 migration clean/upgrade/replay（若变更）、原子 admission、历史行、双执行者、崩溃/超时/late completion、fresh auth、无重复有效完成。 |
| 030 compatibility and current unavailable | API / generated contract / integration | 原有 201 receipts、合法 202（仅有实际有限执行）、GET state、legacy raw/initial/participation、mismatch、terminal restart/readback、无候选释放。 |
| Actual 028/029 composition | Integration with real delivered upstream owner contracts | 真实 public resolution/current authorized context、真实版本/refs/route refusal、真实正向受控接入；未满足正式合同不得用生产 mock 补测。 |
| Actual provider invocation | Controlled non-personal real provider evidence only when separately authorized | exact task/model/route/pin/region/use, actual call/response, timing, data boundaries, cost or UNKNOWN; no synthetic live evidence. |
| Governance / release | Formal exact candidate CI / later Audit 2 / §40 | 适用六项 CI、实际 ownership、独立审计、适用 Gold/Eval、Safety/Legal/Compliance/production evidence 分别记录；阶段不得相互替代。 |

## Dependencies and Stage Gates

| Dependency | Specify / Clarify | Development / integration | Production enablement |
| --- | --- | --- | --- |
| 030 ingress/run | 当前已合并合同足以确定唯一 owner/生命周期语义。 | 复用现有 schema/service/API；后续合法路径准入、升级历史行及合同验证。 | 有真实 bounded execution 与适用全部 gate 才允许 202。 |
| 028 Registry | 已合并、真实公开 refusal 和逻辑 route/budget 已确定。 | 独立机械负例可做；真实正向 composition 要正式 eligible test/production route contract。不能导入内部 synthetic comparator 绕过公开 refusal。 | task-specific actual pinned route/Eval/terms/region/cost/processing/fallback authorization。 |
| 029 Builder | 冻结候选逻辑边界明确，未合入 Main 不阻塞需求定稿。 | 独立有限执行机制可在隔离测试验证；正式接入和真实正向集成必须等 029 实际合法 contract/ownership/交付；不能先造生产接口。 | 实际合法 current context、required sources、version/provenance 和数据/用途授权。 |
| Safety/Consent/Compliance/Policy/Prompt/Task | 现有 Authority 明确 owner 与 fail-closed；未批准的专业内容不是产品 open decision。 | 真实 owner 合同和实际 task-specific input/version 必须可消费；对话需真实 exact-message D6 evaluator。未满足则保持拒绝，正向集成阻塞。 | 真实 D6/professional/legal evidence 与适用个人数据/外发授权，全部 release gates。 |
| 017–027 / memory / RAG | 不阻塞通用 bounded execution 合同；不猜 route 或真实来源。 | 仅当真实适用 task requires source 时接入须等待该 owner；不把必需来源声明为可选。 | 已批准且当前有效的适用知识、Gold/route/pin、权限；真实 Memory owner。 |
| Repo governance | Stage 1 spec-only；#330 生效。 | 后续 Plan AI 2 负责 Plan、Checklist、Tasks、Audit 1、有限 Ownership admission；Owner 授权后才可实现，绝不在本阶段申请。 | 真实实现/适用测试、独立 Audit 2、Owner merge、Main CI；§40 独立批准。 |

独立开发范围是有限 task execution、候选校验、budget/retry、单一 run 持久生命周期、版本隔离和真实拒绝机制，经后续 Plan/Audit 1 证明可在真实现有合同与隔离测试中成立。依赖尚不可用时不强行冻结猜测接口；正式 028/029 正向接入、对话 D6 与实际 provider 只能在其真实合同和批准满足后完成。未通过必需的真实正向接入不能签发完整技术交付。即使机制和真实受控外部调用通过，也不意味着生产启用。

## Assumptions and Open Questions

### Clarifications resolved from Authority

- 选 A 而非 B/C，限定一个有限结构化候选任务的执行基础。§15/16 不要求此 Slice 完成所有列举任务；§17 候选形状用于机制验收，不新增 intent/risk 业务规则。实际 A2001 consumer 的具体任务 policy 由其正式 owner 确定，不在本阶段冻结或猜测。
- 030 已完成的 admission/authorized recovery 是正式前置，不是 Runtime。历史 FAILED 永不作为成功执行证明；只有真实受控执行存在才使用 PROCESSING。扩展物理 schema/SDK wiring/worker ownership 由 Plan 决定。
- 028/029 是独立 owner；测试正例仅在测试环境，不可通过 production fixture、内部 synthetic route 或任意 caller injection 放行真实请求。当前缺失 route/D6/context 的拒绝路径保持真实。
- Retry 是短任务的有界安全重试，不是业务命令 replay 或跨天 workflow；本增量不自动 fallback、不执行 tools、不释放 Response、不写任何正式业务对象。
- 当前无须 Owner 选择 A/B/C retrieval winner、具体模型、专业风险阈值、虚构 Safety allow 或生产预算。真实外部 approval 不存在时保持不可用。若后续接入出现 Authority 无法裁决的必需语义，回到对应 owner/Authority，不允许开发 AI 代填。
- 未指定具体 production files、数据库 migration 编号、claim 实现、任务编排或具体 SDK provider，均保留给 Planning AI 2，不构成需求阶段未决产品选择。

### Stage status

Selection: **A — AI Task Runtime Foundation**. 本提交仅为 Specify/Clarify candidate。Spec Freeze 需完整 Authority 审阅收口、核验实际唯一 PR scope / exact Spec blob / relevant baseline、检查适用正式 CI 与治理结果并在同一 PR 记录。当前不声明 FINAL PASS 或交接 READY；不启动 Plan、开发、审计、Owner merge 或生产启用。
