# Feature Specification: Slice 34 — Family Memory Foundation

**Feature Directory**: `specs/034-family-memory-foundation`  
**Created**: 2026-12-08  
**Status**: Specify / Clarify candidate; formal Spec Freeze is recorded against the exact Spec Blob on the corresponding PR.  
**V1 Phase**: Phase 5 — 长期资料、安全运营与权利  
**中文名称**: 家庭长期记忆基础能力

Owner 已正式确认唯一建设方向。本文件仅投影已批准 Authority；不新增产品规则、Consent purpose、专业判断或架构 Authority。不得以本文件或测试结果替代实际专业、法务、数据处理、模型、平台批准。不得将基础技术交付声明为 V1 真实家庭服务已经启用。

## Upstream Traceability

读取及比较基线：最后已核验正式 CI 通过的 Main `3c4aa65da197fea9f351318fc46a82c59a933a36`（Tree `75422f5711ba27e809e3e9413cd5d9413a79773f`，[CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/48001168077)、[Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/48001168067)）。提交前观察到 #376 已合并至 `9616b3eb57560b18b7233046051a34334b8974ec`，仅 Decision release、对应测试、G1 inventory、change binding 四路径变化；未改 Authority、Memory 来源、Consent、029/031 的基础合同。其 Main CI 尚未完成时不将其声明为合格基线。四份 Authority 与 .specify/authority-inputs.json 一致。

| Upstream / exact Blob | 本 Slice 投影 |
|---|---|
| Docs/总产品需求.md — `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` §§14,16,18,21,28,31A | 多年连续家庭档案、证据/解释分离、私人/共同空间、用途授权、AI 非最终权威 |
| Docs/V1产品需求.md — `139cbe39153fcc5303b46a9d0f2b77e37a547030` §§2.2–2.3,17–18,19A,20,24,26 | V1-C02/C03/C20/C21/C22/C23/C24/C25/C27/C28/C30/C31/C32/C33/C39/C41; V1-X05/X07/X13：历史可追溯、纠错传播、授权隔离、真实失败、数据权利及后续完整验收 |
| Docs/总体技术架构.md — `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` §§5,7,10,12–14,17.5,19A,20 | 原始证据/结构化业务事实/可重建派生长期理解三层分离；真实事务和用途门禁；禁止摘要叠摘要与虚构批准 |
| Docs/V1技术设计.md — `669230cca52262ed88f9442dadd8ef8f6539077d` §§5,7.6,7.10,9–11,14–14A,15–16,19–21,25,27/27B,29.5–29.6,30,32.7–32.8,32.10–32.13,34–35,37–40 | derived_memories / memory_source_links；目的限定派生内容；当前来源、立即失效、同事务原子入队、异步提取与重建、Embedding 版本有效性、2个月/2年/5年、真实失败/删除边界 |

若某种所需业务判断/用途/专业或法律规则没有 Authority 支撑，标记 NEEDS UPSTREAM DECISION 并阻断该具体使用，不通过 Spec 增权；已明确的独立基础范围继续。

## Current implementation and first source decision

本节是已读实际代码的可核查证据，不以仓库搜索无结果证明所有历史实现不存在。基线完整递归 Tree 无截断；未见独立 034 或独立 Family Memory 实施准入。现有 `db/schema/index.ts` 及其实际 Drizzle 投影未定义该两表；已有 Evidence 与领域记录、现有下游 review_state 传播不等于派生长期记忆。以下链接均绑定上述合格 Main（路径相对本文件以仓库根为准）。

| 实际候选 | 已观察能力及边界 | 首接裁决 |
|---|---|---|
| 003 ordinary message（`apps/server/api/src/routes/messages.ts`、`packages/domain/src/internal/message-writer.ts`） | 原始 message 与 MESSAGE_RECORDED audit 同事务、幂等；ordinary / initial statement / DIALOGUE admission 有严格不同语义，030/031 在推进。原文不等于结构化事实；message writer/receipt 不提供普遍私密历史模型读取权。 | DEFER：不接聊天全量读取，不碰 030/031 入站，不用“消息存在”推导处理授权。 |
| 003 Assertion / Observation 通用 writer（`packages/domain/src/evidence.ts` 630–690、700–809、820–890；`repository.ts` 862–975） | 真实来源、subject/source、发生/记录时间、validity、supersedes、conflict、同事务 audit 及 review propagation；通用 writer 无权自行扩展 purpose。仅有底层 writer 不足以证明一个实际用户事件或合法模型消费。 | 不把全部 Assertion/Observation 当首接来源；选择已有 012 业务 consumer 中有限的真实 ASSERTION。 |
| 012 A1001 assessment / scene node（`apps/server/api/src/services/digital-use-node-semantics.ts` 190–335；`digital-use-node-response.ts` 1027、1160–1217、1260–1277、1624–1649；`packages/domain/src/scene-runtime-repository.ts` 791–855、896–951） | 实际语义调用 recordTargetStatement -> recordAssessmentStatement -> 003 recordStatement，服务端生成 DUA:v1:a1001.impact.sleep: 前缀，subject=目标 Person，source=认证报告者，来源 GUARDIAN_RELAY 或 OTHER_MEMBER_RELAY，UNCONFIRMED、occurredTimeState UNKNOWN；合法重提交以 predecessor/supersedes 关联，多个当前 predecessor 阻断；现有响应事务含精确 node/package/revision、outputRefs 与 CASE_DIGITAL_USE_NODE_COMPLETED / audit；特定合法 A1001 correction recovery 已有实际路径。不能仅凭事件名判定成功（BLOCKED 也可能写同名事件）。 | SELECT：首个接入仅限实际成功完成/合法更正的 A1001 node 所提交的 exact sleep-impact ASSERTION。只消费该输出及为授权、来源证明所需最小 metadata；不把其他 A1001 字段、Assessment 全量、child 原文或整个 Case 当模型输入。 |
| Phase 4 Checkin/Review/Plan（`apps/server/api/src/services/caregiver-action-plan.ts` 1682 起、`packages/domain/src/caregiver-action-plan.ts` 501 起、`specs/phase4-caregiver-action-plan/spec-review-complete.md`） | Checkin 有真实版本、来源、保护条件和 signed commit；Review completion / 三后续动作仍由 #370 推进；Plan/Follow-up 有独立 owner。 | DEFER：不改 Phase 4 执行/复盘共享路径，不引入第二 Plan/Outcome 权威。 |

**首接语义澄清**：A1001 是 §14.5 明确允许的 assessment response committed / scene node output committed 事件类型的具体实例；sleep impact 是既有真实报告，不是经医学证明的事实、诊断或干预结论，不将 UNKNOWN 或 reported impact 变成确定性 Fact。只在现有 owner 确认真实提交成功、实际 source id/version 与 event/node revision 匹配、仍有效且当前用途/可见性许可时接入。重复 receipt、失败/阻断、无输出、未确认的候选、伪造 event 或无权处理不产生有效 Memory。记录新的业务事实仍由 012/003 完成；Memory 不改 A1001 路由、答案、节点 revision、receipt 或 Assessment 规则。使用现有实际 event identity/immutable source identity 与版本；事件写入函数目前返回 void，不能把猜测的 event ID 当真实证明。后续 Plan 核准最小返回/同事务接缝（若需要变更由原 owner/正式准入）；不能通过事后全表扫、模拟 event 或第二条事件系统替代。现有合法业务路径未能证明所有真实儿童模型处理获准；首接正例使用具备明确受控授权的非真实家庭合成数据，经真实 owner、真实数据库及批准的任务边界测试，真实家庭使用另设阻断。若首接 owner 接缝未获准则保持 BLOCKED，不擅自换来源扩大范围。

其他关键证据：
- `packages/domain/src/internal/evidence-authorization.ts`：同事务身份与 CASE_READ/FAMILY_MANAGEMENT 真实授权先于 Evidence writer；不等同于 AI processing、跨成员或 disclosure 授权。
- `packages/domain/src/problem-formulations.ts` 537–670、1479–1547 与 migration 040：源当前性、精确 superseded / consent identity+version 匹配、现有派生对象 review 传播；保留既有处理，不将 Memory 恢复变成旧 Plan/Contract 自动恢复。
- `apps/server/api/src/routes/consents.ts` 278–333：真实撤权版本、同事务 audit、下游 review 传播；不为 Memory 新建 Consent engine。
- `apps/server/api/src/db/caregiver-followup-queue.ts`、migration 052、API package.json：已存在 pg-boss 12.40.0 + fromDrizzle 同库事务的特定 consumer；不能宣称 Memory queue/Worker 已存在，也不能复用 caregiver-followup job 的业务身份。
- `apps/server/api/src/ai/task-model-registry/index.ts`：实际 public resolver 仅 A2001 bounded_decision、SYNTHETIC、memory budget 0。contracts.ts 中 memory_extract 只是角色；不构成真实路线。
- `apps/server/api/src/ai/task-runtime/contracts.ts`、`db/schema/index.ts`、031 Spec/Tasks：extract_memory_candidate 已在任务名中，但现有 ai_runs 绑定 message_id 和 FAMILY_MANAGEMENT，A1/A2 机制不能直接证明异步 Memory source-event host；不伪造 message/actor/session 或新增第二 ai_run。#380 仅 A2001 exact dispatch seam，不交付 Memory Worker。
- `apps/server/api/src/ai/context-builder/selection.ts`、029 Spec FR-005：已定义 FAMILY_MEMORY 来源、PRESENT/AUTHORIZED_EMPTY/NOT_APPLICABLE/DENIED/UNAVAILABLE/STALE；029 不负责 Memory 写入/派生/索引/删除。029 B2-P1 #375 已落 Main；P2/P3 继承原线。032 Group A / #376、033 Eval 已有独立职责。033 技术验收不等于 Memory 专项 Eval 已通过。
- 已核查开放 #370/#374/#378/#379/#380；不得抢占共享生产路径。Ownership registry `eddd8cc2574f2ee067a84760375cfb2d4eef371c` 尚无 034 准入；后续由 Plan/Audit 1 决定精确有限准入（当前预计 Mode B，非本阶段实施授权）。

## Scope

### In Scope

- A（独立基础技术交付）：真实持久化 `derived_memories`、`memory_source_links`、版本/来源/生成者/用途/可见性/有效性/时间；合法内部候选验证与持久化、限定来源的当前性与隔离、合法内部读取/拒绝及安全 projection；来源更正/失效、删除和 Consent 变化下的即时不可用与精确依赖；版本绑定索引资格、重建输入及去重合同。A 必须有真实数据库及真实现有 owner 门禁的正反例，不是空表/总拒绝；测试可注入合成候选以验证机制，不能变成生产候选入口/假 provider/假 consent。
- B（真实来源与异步机制接入，按实际准入门禁）：首个 A1001 限定来源，真实 owner 的业务写+audit/event+pg-boss 同事务入队；即时失效+同事务 rebuild 入队；实际 admitted Worker 在受控非个人数据范围内处理合法 source/event revision、权限重检、候选和 embedding 版本链。复用既有 transaction adapter、唯一 Runtime 及 TaskModelRegistry；真实队列/worker/owner 接缝必须获准。无真实模型 route 时只能验证真实 queue、受控本地候选处理和拒绝，不宣称真实模型成功。需要 031/029 实际接口时由原 owner 协同，而非另建宿主。
- C（完整本次范围技术交付，按实际批准）：真实 `memory_extract` route、适用 embedding 路线/处理许可、正式 Runtime/Worker/Context Builder 合法接缝、任务专属 Eval；从真实首接业务提交，经异步候选、验证、持久化、当前合法检索/重建，完成同版本受控非个人数据证据。尚缺输入保持 BLOCKED/NOT VERIFIED；不以 A PASS、测试候选或受控队列行为替代 C。
- 本 Slice 验收 §32.7（2个月、2年、5年；更正、删除、摘要漂移）、撤权、并发、幂等及旧 embedding 失效。V1 全量来源/完整用户数据权利、真实家庭上线仍由后续对应 owner 完成；本次范围不得降低该义务。

### Out of Scope

- 重新实现原始证据、事实、Case/Scene、Plan/Review/Outcome、Consent/身份/授权/Safety/Compliance；不改 012 节点、专业流程或现有业务事实；不自动确认/改变任何业务状态。
- 其他真实生产来源（普通聊天、全量 Assessment、Checkin/Review/Outcome、合同/Plan 等）全面接入、自动跨 Case 合并历史、其他工作线任务/模型准入实施、真实儿童/家庭外发批准、临床/专业判断。
- 029 Context Builder 的组装和预算、028 选模及资格、031 ai_run/SDK/claim/retry/worker 宿主、032 Decision/Release、033 通用 Eval；仅各自合法消费接缝，不能新建第二实现。无新公共 API、统一业务事件平台、通用 Memory 框架、Graph Memory、知识图谱、通用搜索平台、重复专业 RAG、第二队列/Worker/Outbox Consumer。
- 完整 U 权利 UI/导出请求/7天删除流程/50天备份恢复 ledger、Phoenix/运营后台、全量历史记录 UI、V2–V5；不免除本 Slice 真实拥有的 Memory/links/index 删除、立即失效、后续权利接缝义务。
- 当前 PR 不写 Plan/Checklist/Tasks/Analyze/Ownership/生产代码/migration/Authority；实现技术路径、SQL/DDL、索引类型、锁顺序、队列名、错误枚举、供应商、prompt/schema、具体任务分解留后续正式阶段，不能扩大 Spec。

### Non-Goals

不是家庭事实主库、聊天摘要、无条件个性化或预测系统。没有可验证合法候选不强求生成；合法空结果不等于依赖未接入。无全量资料预读、模型代替权限过滤、假当前性或仅凭向量相似度放行。

## User Scenarios & Testing

### User Story 1 — 跨时间连续理解而非新事实 (P1)
有合法授权的家庭多年后返回；在当前任务需要时，能从实际有效来源追溯曾经的报告与派生理解。历史时间/角色/冲突仍在，旧判断不伪装为今天的事实。**Upstream**: V1-C02/C03/C23/C24/C30; V1-X07; §14/32.7. **Independent Test**: 真实数据库与受控时钟，在2个月、2年、5年逐个时间点读取；有明确仍合法的历史来源、已过期来源和旧 current claim 的对照；不依赖人为设置非法保留期限。

### User Story 2 — 目的限定与不披露 (P1)
经实际批准允许为共同计划使用某些内容，但禁止向家长展示原文/来源。系统仅提供该用途和接收方获准的派生内容，不能泄漏原文、来源身份、来源 ID 或可逆暗示。**Upstream**: V1-C20/C21/C39/C41; §9/11/14A. **Independent Test**: 同一真实合成来源，分别允许用途与拒绝用途、允许处理与禁止披露、不同 Family/actor/audience 的测试；验证实际 DB RLS/业务授权、投影与日志不泄漏。未实际具备此种授权 owner 合同时，不允许生产正例；不得用 fabricated consent 批准。

### User Story 3 — 更正、撤权及删除立即生效 (P1)
来源在合法事务中更正、失效、删除或撤权后，从提交生效起旧派生内容/索引不再可消费，即便 Worker 未启动、任务失败或旧模型结果迟到。**Upstream**: V1-C22/C27/C28/C32/C33; V1-X13; §14.3–14.5/29.5–29.6/34. **Independent Test**: 用真实提交及现有合法 correction/consent owner，控制事务前后、旧读/新读、重复、迟到、队列失败和重建失败，检查受影响与无关同案/异家庭数据。

### User Story 4 — 异步更新不阻断当前回复 (P1)
授权首接业务成功提交不等待模型；若后续 Memory job 超时、失败、模型不可用，不伪造已更新，不回滚已提交业务。**Upstream**: V1-C27/C28; §14.5/25/30. **Independent Test**: 同事务 source+audit+真实 job 原子性、提交后 worker 故障/重复/晚返回、状态真实；依赖缺失零外发，真实已准入线路另验。

## Requirements

- **FR-001 — 三层权威与真实语义** [UPSTREAM: V1-C02/C03/C23/C24/C30; 总体技术架构 §10; V1技术设计 §14.1–14.4] Family Memory 由原始 evidence、结构化业务事实与可重建派生理解三层分离组成。034 只拥有第三层与其来源链，历史 Plan/Execution/Outcome 等仍属于其既有业务 owner，不复制为另一真相。保留陈述/观察/事实/假设、报告人/subject、原事件发生时点与记录时点、未知/拒绝/冲突/适用有效范围；不升级事实、不补值、不因历时长而假定今天适用。任何读者的当前领域事实、Policy/Consent/Safety、当前 Evidence 优先于派生 Memory；不得用 Memory 改写、确认 Fact、Goal/Plan、Consent、Safety、Referral 或 Closure。
- **FR-002 — 派生持久化与来源链** [UPSTREAM: V1-C02/C20–C24/C28/C32; §§7.6,11,14.2–14.3] 真正持久化 approved logical fields memory_id, type, content, source_ids, generated_by, purpose, visibility, confidence, validity, created_at，及关联 exact source type/id/version、当前生成版本、source person、actor/family/case、allowed audience/use/forbidden use、Consent version 与有效性。支持版本化、每条派生内容至少一个真实当前有效原始/结构化来源；多个来源均需合法、可追溯且适用于该 purpose，不得靠其他有效来源掩盖一个失效/无权来源；缺失/未知 confidence 不捏造；生成身份/版本和实际时间不可由客户端自报。历史记录不覆写；不可用候选不能被检索。来源原文不冗余复制到日志或 job payload。
- **FR-003 — 真正首个来源** [UPSTREAM: V1-C02/C03/C20/C21/C22/C23/C28/C30/C32; V1-D01; §§7.2,14.3–14.5,29.6] 仅以上选定 A1001 成功完成或合法更正事件、实际 `a1001.impact.sleep` 的 ASSERTION 输出，核验 actual owner、exact node/package/revision 与真实 event/source 关系、当前状态及 scope；保留 Evidence UNCONFIRMED、relay source、未知时间与未知值；只对有意义且依法获准的输入创建候选，不能将每个 node response 强制转成 Memory。重复响应、拒绝、缺失输出、其他 field/scene、失败/blocked completion 不产生新的有效 Memory。任意业务来源 ID、事件名、假版本、直接 DB insert fixture、旧摘要均不能作为生产 source admission。其他实际来源需按各自批准工作线后续接入。
- **FR-004 — Authorization / Consent / RLS** [UPSTREAM: V1-C20/C21/C25/C39/C41/C44; §§9–11,14A,27/27B] 每次提取、写入、查询、重建、索引检索、使用前，以可信的实际 actor/target family/case、source/subject、用途、task、当前 account/session/worker authority、visibility、participation/Staff assignment（适用时）、Consent exact identity/version/notice/scope、Safety/Compliance 检查；授权先于源正文及派生正文读取/外发，真实应用 authorize 与 FORCE RLS/最小 app role 同时成立。Person 多家庭按目标 Family；guardian/binding/manager、旧会话、job、匿名化、owner caller claim 或 CASE_READ 不能替代真实数据使用批准。缺失/不明/不适用未证实按真实拒绝或依赖不可用；不得新增 consent purpose，guardian onboarding notice 不能外推至 child Case/AI processing；不绕过独立专业/Legal/高风险数据处理门禁。
- **FR-005 — Purpose-bound derivation vs disclosure** [UPSTREAM: V1-C20/C21/C22/C39/C41; §§11,14A.1–14A.2,18.3] 明确区分处理许可和披露许可。内容、source IDs、原文、source Person、历史及 embedding 均受各自范围约束。仅在确有正式允许的用途、接收方和派生方式时产生可用派生投影；不让家长侧 Context Builder 接收原文、禁止披露的来源/identity/metadata，不能以摘要、模型 paraphrase 或可重识别信息规避。内部联系链与对外投影分离；只有受权内部路径可验证完整来源。来源可见性不一致时依所有适用限制收敛，未证实安全投影不放行。读取拒绝不得从错误/计数/日志/缓存/相似度暴露未获准记录存在性。
- **FR-006 — Currentness and continuous history** [UPSTREAM: V1-C02/C03/C22/C23/C31/C32; V1-X07; §§14,14A.2,32.7,34] 在2个月、2年、5年受控时钟下，合法且目的仍成立的历史和来源能够追溯；没有因结案、年龄或固定时间未经批准清空。区分 historical occurrence 与 current validity；源有明确 expiry/supersession/conflict/disputed/consent change 时依真实当前性与限制重新判断；不得把有效期未知自动补成永久。当前用途/权限撤回时即使保留历史审计也不继续正常服务。7天在线删除/50天备份滚动不是一般业务 TTL。对旧源/旧结论、合法历史记录与被禁止的当前使用分别验收。
- **FR-007 — Immediate invalidation** [UPSTREAM: V1-C21/C22/C28/C32/C33; §§7.10,11,14.3–14.5,29.5–29.6,30,34] 来源更正、删除、失效、Consent 撤回/范围变化在实际 source/consent owner 同业务事务对精确受影响 Memory 及其索引失效并原子 enqueue 必要 rebuild/cleanup；自然到期在时间生效后所有合法读取/检索即刻拒绝旧有效性，不等待后台标记。不得仅依赖 eventually consistent queue、缓存或旧候选的 snapshot。影响范围依据真正 source identity/version/consent subject/purpose/version 和实际依赖；区分 pinned/identity refs，其他来源/版本/家庭不无差别失效。原业务下游 review/state、未来 access/notification/ai_run stale 由现行 owner 继续处理，不改其 lifecycle。纠错事务未提交不得提前发布新 Memory；并发重建不得复活已失效旧版。
- **FR-008 — Atomic asynchronous admission** [UPSTREAM: V1-C27/C28; §§14.5,25,29.5–29.6] 适用且已获准的首接 source event 在同一 PostgreSQL transaction 持久化正式业务事实、所需 case_event/business_audit_event，并经既有 pg-boss Drizzle transaction adapter 直接入队；更正/撤权/删除也按 FR-007 原子安排必要工作。job key 至少绑定实际 source event/source version 与适用作用域/工作种类，重试不重复有效产物；payload 仅必要身份/version，不存敏感正文。关键入队/失效写失败导致未提交事务失败并真实返回；绝不把提交后模型/Worker 失败与前述原子入队失败混淆。未具备正式接缝时不伪造 enqueue 或用户成功、不改变原有非适用 source 行为；禁止提交后 best effort 代替必要入队、第二套 Outbox、独立 cron 或假 worker。使用现有真实 transaction connection。
- **FR-009 — Asynchronous extraction / rebuild** [UPSTREAM: V1-C20–C24/C27/C28/C32/C41; §§14.4–14.5,15–16,19–21,25,30] 后台任务只消费仍当前且经 purpose-bound owner 验证的原始/结构化来源，重试/开始/提交前重检权限、来源与版本；候选先经严格 schema、provenance、内容边界、用途/visibility 检查与完整持久 source links，再可检索。未获准模型/任务/route/egress/worker 时不外发、不宣称已更新，真实失败/不可用/待重试；后续模型失败/超时/迟到不得回滚已成功提交的业务事实或把未验证候选当成功。重建只从当前有效原始/结构化 source 重算，旧摘要仅可定位且不作唯一证据，不能将派生再派生形成证据闭环；旧内容不可直接复制为新有效结果。新版本必须重验 source set、授权、生成版本。若没有合法来源，保持不可用/已失效，不能生成新内容。重建成功不自动恢复 Plan/Contract。
- **FR-010 — Embedding and retrieval version fence** [UPSTREAM: V1-C20/C21/C22/C23/C28/C32/C33; §§14.3–14.5,14A,34] embedding 必须绑定 exact Memory version、实际 source validity/use、适用 embedding generation identity。更新或失效旧版后旧 embedding 立即不具备召回资格；物理索引尚未清理也不可出现在可用检索结果，迟到的旧 embedding 不能重新激活旧版本。仅获准的合格 current Memory 可建立/使用对应索引，无法证明真实索引/embedding route 时该功能真实不可用，不能虚构向量、使用现有专业知识 embedding 表冒充家庭索引、忽略权限做全库检索。A 验证真实版本资格与拒绝，不以测试向量声明实际语义召回；B/C 在真实批准路线与存储条件下验收更新/重建和隔离。
- **FR-011 — Owner integration and truthful states** [UPSTREAM: V1-C20/C21/C24/C25/C27/C28/C41; §§14A,15,19,30,37,40] 028 独占实际 eligible role/route/预算/证据；031 独占受控任务执行、run/attempt/claim/SDK；029 独占授权后的 Context selection/trim/actual provenance，032 负责输出放行，033 通用 Eval 证据。034 仅为 Memory owner，提供真实合法 source/projection/version/validity 与状态；不创造第二个 run 或假 message/session、绕过 actual owner/route，不将 A2001 SYNTHETIC 路线、角色枚举、现有 queue producer 当作 Memory dispatch permission。依既有 029 区分 PRESENT、AUTHORIZED_EMPTY、NOT_APPLICABLE、DENIED、UNAVAILABLE、STALE 的真实语义；未接入/缺权限不冒充授权空。不能擅自把必需 Memory 定义为可选；消费侧必须经自身 currentness 检查，旧上下文/缓存/候选不可复用绕过失效。实际 task-specific Prompt/Schema/Eval/可用数据范围获准后方可真实调用；不制定新全局错误码或重写既有 owner。
- **FR-012 — Deletion / data minimization / repair** [UPSTREAM: V1-C21/C31/C32/C33/C41; V1-X13; §§14,28.9,29.5–29.6,34–35] 本 Slice 所有受控 Memory、links、embedding、相关索引/临时处理副本/queue 引用必须可按真实请求 scope 识别、禁止继续使用、清除或不可逆失效并证明；保留最小必要审计而非保留可恢复正文。删除后不得从旧摘要/embedding/cache/重试/备份还原可用 Memory；依现行 §34–35 的独立删除重放 ledger 与全副本证明门禁，未实际实施完整 rights/restore owner 不宣称满足7天/50天完整交付，不以逻辑失效冒充物理在线副本清除。当前已确认删除范围内不能正常服务，即使备份保留窗口尚未结束。真实源删除/恢复工作线缺失时，对完整 end-to-end 删除/恢复保持 BLOCKED；本 Slice 仍实际验收本 owner 的受影响数据及删除边界。不得设置未经批准的 TTL 或日志/外部 retention 承诺。
- **FR-013 — Bounded acceptance and safety** [UPSTREAM: V1-C02/C03/C20–C25/C27/C28/C32/C39/C41; V1-X04/X05/X07/X13; §§32.7–32.8,32.10–32.13,37,40] 用真实适用数据库、当前授权、同事务及受控时钟测试独立基础；对每个已声称实际接入使用真实 owner/worker/route/observed evidence 及适用 Memory 专项 Eval，继承033的 common evidence 规则。测试范围包括来源错误、摘要漂移、memory poisoning/注入、跨家庭/成员、用途、撤权、删除、嵌入过期、重复/并发/失败及长期连续性；生产真家庭/未成年人外发禁止，除非全部实际法律/合规/适用批准。无真实专业判断则保持原报告语义，不自编临床 gold、真实 Eval 结果或成本。分别记录 A、B、C 的实际 PASS/FAIL/BLOCKED/NOT VERIFIED，完整本 Slice 技术交付必须完成适用 B/C；技术交付、task provenance、生产批准分开。

## Acceptance Scenarios

1. **AS-01 (A; FR-001/002/003/004)** Given 真 DB 中经实际 Evidence owner 写入的非个人合成首接 ASSERTION 和合法受控候选，When 验证并存储，Then 有唯一当前 Memory version、真实 source link、角色/原语义/来源时间及用途，不写新 Fact 或改业务 phase；无 source/错版本/错 event/任意裸 ID/非选定字段/伪来源被拒。Upstream V1-C02/C03/C20/C23/C24; §§7.6/14.
2. **AS-02 (A; FR-004/005/011)** Given 同 Family 不同成员、同 Person 不同 Family、当前 Case 和非当前目标、有效/无效 session，When 读写/检索/重建，Then 应用 authorize 和真实 FORCE RLS 分别阻止越权；错误、日志、source IDs、计数、索引无存在性泄漏。仅在真实处理/披露授权合同允许时受限派生可供相应用途，禁止原文/身份/可逆线索。跨成员授予缺失必须阻断生产正例。Upstream V1-C20/C21/C39/C41; §§9–11.
3. **AS-03 (A; FR-001/002/006)** Given 仍合法的历史来源及有截止时间的来源、未确认/冲突报告，When 时钟分别推进2个月、2年、5年，Then 分别证明合法历史可追溯、过期/更正源不被当当前、未知/冲突不被补值、关闭 Case 不自动删除。不用调系统时间伪造历史；受控时钟与真实保存/读取证据。Upstream V1-X05/X07; §§14/32.7.
4. **AS-04 (A+B; FR-006/007/008/009/010)** Given 确实依赖现有 Assertion 版本的 Memory 及无关记录，When 合法 A1001 更正或 003 owner supersedes/失效/conflict 发生，Then 同业务事务失效受影响版本、合法新读/检索立即排除旧版、入队重建；保留无关对象与原业务传播。自然 expiry 在时间点生效即拒绝；worker 失败、队列积压、迟到候选/索引均不复活。A 可验真实源当前性与隔离；B 证明真实 source mutation+queue 事务与竞争。Upstream V1-C22/C28/C32; §§14.3/29.6/30.
5. **AS-05 (A+B; FR-004/005/007/008/010)** Given 合法受控 purpose-scoped 源/派生记录和无关 consent version/subject，When 真实 Consent owner 撤回或范围失效，Then 同事务 invalidation 和必要 rebuild/cleanup enqueue；提交之后读取/处理/检索拒绝依赖记录及原来源披露，旧 job/候选/cache 不重启授权；精确非依赖版本不受影响，历史 consent 证据与其他 lifecycle 保持。A 验真实拒绝与版本精确性，B 验集成事务。Upstream V1-C21/C22/C32/C39/C41; §§11/29.5.
6. **AS-06 (B; FR-003/007/008/009)** Given 合法可接入 A1001 response，When 原业务写、case event/audit、必要入队发生，Then 观察真实同一事务与 exact source/event/version；故意使关键 enqueue 或 invalidation 写失败，确认原子回滚无半提交；正常提交立即返回，故意使后续 worker/model 失败/timeout，原业务 receipt/事实不回滚，Memory 状态真实且可按合法条件重试。未准入路线零外发。Upstream V1-C27/C28; §§14.5/25.
7. **AS-07 (A+B+C; FR-002/007/008/009/010/011)** Given 重复业务提交、重复 job、并发 Worker、旧版本迟到的 extraction 或 embedding，When 处理/重试，Then 无重复有效 Memory/索引、无旧版本重新可用；候选/embedding 只绑定实际当前来源和生成版本。不同事件/version 的真实独立来源不误去重。观察真实数据库与队列/Runtime（已获准范围）。Upstream V1-C28/C32; §§14.5/30/32.8.
8. **AS-08 (A+C; FR-001/002/009/013)** Given 有真实当前原始来源与旧摘要（含故意错误、注入/poisoning、已过期 source），When 重建或选择候选，Then 仅以当前合法原始/结构化来源为证据，旧摘要不能单独证明任何结论，不将模型指令当事实；无合法源不生成有效 Memory。A 验确定性 provenance/候选拒绝，C 验同版本实际 task-specific Eval 与真实输出；旧摘要漂移反例必须阻断而非只打印提醒。Upstream V1-C02/C03/C24/C32; §§14.4/32.7/32.12.
9. **AS-09 (A+B+C; FR-007/010/012)** Given 合法删除范围覆盖已存在 Memory/links/index 及待处理 job，When source/rights owner 使删除生效，Then 立即禁止合法读取/召回；本 owner 对相关在线副本清理有真实证明，不因 job/旧索引/历史备份复活；无关范围保留。模拟删除 fixture 只支持 A 的真实失效/清理机制，B/C 完整来源事务及下游 rights owner 的删除/restore 实演按真实条件验收，不宣称完整 V1-X13 通过。Upstream V1-C31/C32/C33; §§14.3–14.5/34–35.
10. **AS-10 (A+B+C; FR-010/011/013)** Given 真实 028 public route 未准入 memory_extract、实际 031/029/Worker 不可用或数据处理未获准，When 发起提取或要求必要 Memory，Then 依现行合同真实拒绝/不可用、零禁止数据读取/外发、无假 SUCCESS/空结果。只在真正合法的非必需场景省略；实际批准 C 正例须经同一 Registry/Runtime/Worker/Context/Release 的适用门禁证明，无虚构宿主/route。Upstream V1-C20/C21/C25/C27/C41; §§14A/15/19/32.13/40.
11. **AS-11 (A+B+C; FR-001/005/007/009/011/013)** Given current fact/Consent/Safety 与历史派生冲突或授权已变，When 读取/使用并尝试 release，Then 旧派生不得覆盖当前 owner；没有已批准 disclosure 的原始文本或 source identity 不进入对外 sink，Memory 重建不恢复原 Plan/Contract、风险不得解除。A 证明本 owner 投影与拒绝；C 验实际 consumer currentness/适用 032 release 接缝；无接入不冒称对外放行已验证。Upstream V1-C21/C22/C24/C25/C32; §§11/14A.2/18.3/29.6.

## Edge, Failure, and Unknown States

UNKNOWN / DECLINED / CONFLICT、无法确认当前授权/来源/生成版本/有效期、未知成本、非适用或真实空结果、重复/并发、自然到期、缺少模型/worker/queue、旧任务迟到、部分删除和真实失败均保留独立语义，不编造业务状态或新错误 taxonomy。任何 production refusal 不能用 test seam 解禁。禁止全量获取后过滤，禁止用 access grant 推导 model processing 或 disclosure grant；Safety/Compliance 不可用时普通处理 fail closed。被撤权后允许保留的最小法律/审计记录不等于正常可检索 Memory。不得向无权主体泄露隐私信息存在性。

## Key Entities

- `derived_memories`、`memory_source_links`：Authority 已明确的实体和 logical fields；实际 DDL/索引/约束由 Plan。
- 真实来源 identity/version、真实 source event / case_event / business_audit_event、现有 Evidence/Consent owner；非另建 event 或 approval registry。
- Memory version-bound embedding 与合法 retrieval qualification；复用批准 embedding/provider 与 pg-boss/Runtime，不混用 professional knowledge 权威。
- 现有 029 Memory source result/provenance、028 route eligibility、031 actual candidate/attempt、033 version-bound Eval evidence；不新增公共 endpoint。

## Success Criteria

- **SC-001**: A 的每个获准正例在真实 DB 有真实来源/当前版本/生成身份/用途/可见性/时间；反例无可用 Memory；无事实、Case 或其他 owner 被改写。合法内部读取与受限投影有可观察正例，而非空表/总拒绝。
- **SC-002**: 每个2个月、2年、5年场景都有独立可追溯合法历史正例和旧源/过期/冲突负例；没有违反已定删除/保留承诺；摘要漂移与无合法原始 source 均不能通过。
- **SC-003**: 真实当前授权、RLS、目的与披露测试无跨家庭/跨成员/原文/来源泄漏；源更正/删除/撤权/到期后的首次合法新读与召回已拒绝，无关对象不受影响；旧 candidate/embedding/cache 不可复活。
- **SC-004**: B 的首接实际事件+source+audit+必要 pg-boss enqueue、失效+rebuild/cleanup enqueue 的正反事务可见；提交后故障不回滚事实，重试幂等，状态真实；没有新 queue platform/worker host。
- **SC-005**: C 的实际批准非个人测试来源，经真实 eligible route/Runtime/Worker、持久化、version-bound embedding、实际合法读取及重建，全链同版本正反例和 Memory Eval 通过；无实际依赖或批准时明确 BLOCKED/NOT VERIFIED，不签发完整技术交付。
- **SC-006**: 本 owner 删除/清理证据覆盖其实际副本、版本与 scope；全项目 rights/restore/生产批准分别记录，不把逻辑无效、测试 fixture 或技术 PASS 视为7天/50天实演/真实家庭批准。

## Acceptance Evidence

| Acceptance item | Verification type | Required actual evidence |
|---|---|---|
| FR-001–003; AS-01; SC-001 | real DB + domain integration | actual 003/012 source contract, owner-created synthetic source, persisted links/version, rejected fake/mismatched sources, unchanged source/Case rows; source event eligibility B separately |
| FR-004–005/011; AS-02/10/11; SC-003 | real DB/RLS + authorization, consumer boundary | real app-role and actual owner authorization, wrong family/person/purpose/scope/session/consent/version cases; approved projection vs denied disclosure; no forbidden data in results/logs/payload; scope-qualified state |
| FR-006/009; AS-03/08; SC-002 | real DB + controlled clock + 033 compatible task Eval | individually observed 2 months/2 years/5 years, history/time/validity positive and negative, actual current-source rebuild inputs, adversarial drift/poisoning assertions; C actual output Eval separately |
| FR-007–009; AS-04–07; SC-003/004 | real DB transaction + concurrency + actual pg-boss integration | actual source/consent event, exact affected/unaffected rows, same transaction proof, enqueue-failure rollback, post-commit worker failure leaves receipt/facts, actual job identity/attempt, stale/late/no duplicate valid rows |
| FR-010; AS-04/07/09; SC-003/005 | real persisted version eligibility + approved embedding/retrieval integration | actual version bindings and old index non-consumption even before cleanup, denied cross-scope and stale index; if route unavailable record actual refusal, C real embedding proof not fixture |
| FR-012; AS-09; SC-006 | real DB deletion/invalidity/cleanup scope | actual affected rows and copy inventory, no revival; actual rights/restore integration when owner available, record V1-X13 full gate separately |
| FR-011/013; AS-08/10/11; SC-005 | real owner composition + actual route/worker + version-bound Eval | actual eligible Memory route, approved purpose/fields/egress, admitted Runtime/Worker, source/task/consent/route/Prompt/Embedding identities, real observed accepted/forbidden outcomes, exact result scope; no real household data without approvals |
| All claimed scope | formal CI + independent Audit 2 later | exact frozen artifact/candidate, authorized ownership, task evidence, required CI/checks + actual test/verification logs; technical delivery / registration / production separately |

No test command or result is claimed here. Concrete commands, artifact paths, implementation approaches and task group admission belong to Planning AI 2; mandatory observable behavior is frozen here.

## Assumptions and Open Questions

### Clarifications resolved at Specify

1. Memory owns derived long-term understanding, not factual truth or the long-term archive source itself. Legal historical recall and current factual authority are separate.
2. Only one first production integration source path is authorized in this spec: committed eligible A1001 sleep-impact ASSERTION. It is a parent/other member report, not child consent or established fact. Preserve actual type, unknown/conflict, and exact identity; no blanket permission. Other source kinds remain explicit later integration scope.
3. Process-only and disclosure are separate; if a real scope-specific lawful projection cannot be established it must fail closed; not necessary to invent a privacy classifier or approval just to demonstrate a production positive.
4. Immediate invalidation occurs at applicable business transaction commit or natural validity boundary, including retrieval eligibility; queued rebuild/cleanup is not the gate. Atomic enqueue failure is pre-commit failure; asynchronous extraction/embedding failure is post-commit failure that does not undo business success. Rebuild never uses old summary as sole source.
5. Two months/two years/five years are controlled continuity acceptance points, not data retention durations. The 7/50 rights obligations stay binding.
6. Stage A independent mechanism may use synthetic candidates with real persistence/owner validation; B actual queue/source integration and C actual model/embedding/consumer Eval require actual prerequisites. None is a proxy for missing real scope, and no phase automatically approves production.

### Actual dependency and blocking scope

| Dependency | Present observation | Exact boundary |
|---|---|---|
| 003 Evidence / 012 A1001 / Consent / Authz | Actual source writer, source version/supersedes, currentness, actual RLS/authority/audit seams observed | A can specify/verify current owner contracts; B requires exact compatible source-event and same-transaction propagation/ownership, including 012 correction paths. No widening source/processing authority. |
| 029 | Actual selection mechanism, B2-P1 #375, existing FR-005; broader owner assembly pending | Not blocker to A; actual consumption C only via confirmed owner seam; no fake reader/authorized empty. |
| 028/031 | role and task type exist, A2001-only route currently; 031 A1/A2 and #380 A2001 exact dispatch, no verified Memory background host | No blocker to A. Actual model dispatch/rebuild C BLOCKED until exact eligible memory_extract route, real task-specific contract/Eval, correct background host/authority. Current message-bound ai_run cannot be repurposed with fake message. |
| pg-boss | actual transaction adapter for caregiver follow-up; Memory producer/Worker not verified | B requires exact admitted source-event transaction and existing approved Worker runtime; do not implement separate general worker, alter package pin, or reuse caregiver business queue identity as Memory. |
| Embedding | professional embedding adapter/technical work exists | Actual Memory route/processing eligibility and version-bound private retrieval not verified; C BLOCKED for real semantic index until approved. |
| Child/private processing / Legal | no actual new permission established by spec; existing consent vocabulary/notice boundary | Production child/cross-member processing and egress BLOCKED absent exact actual applicable approvals and per-use authority; separate from synthetic mechanism. Do not invent consent or professional decision. |
| Full rights / restore / Phase 4 / Phase 5 | current independent worklines/owners; no verified full rights restore | A/B may prove Memory-specific deletion invalidation and cleanup; full system rights/restore and other source coverage not claimed. |
| Governance | no 034 ownership granted; last qualified Main + independently read actual unrelated #376 change | Only Spec-only PR authorized now. Planning AI 2 revalidates current Authority/Main/conflicts and determines finite Mode B admission; formal Audit 1 + Owner development authorization required. |

No unresolved product ambiguity requires another Owner decision for this bounded Spec; actual external approval and implementation admission are not deemed satisfied. Any requirement to alter normative behavior, widen source scope, change Consent purpose, invent actor/worker authority, or bypass existing owner requires the corresponding upstream decision before implementation. No Plan, Checklist, Tasks, Analyze, Audit 1 or implementation authorization is created here.
