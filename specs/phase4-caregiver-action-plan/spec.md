# Feature Specification: Caregiver Action Plan and Goal Review

**Feature Directory**: specs/phase4-caregiver-action-plan
**Status**: Proposed for independent plan review
**V1 Phase**: Phase 4 — 执行闭环

## Upstream Traceability

| Upstream | Authority projection |
|---|---|
| V1 Product §§2.6–2.12, 23–24; U07–U10/U12/U13/U15; V1-C01/C03/C05–C11/C15/C28/C30/C32/C37 | Confirmed Goal, Intervention choice, versioned Plan, truthful task execution, follow-up and evidence-based review |
| V1 Product §27 Case E; V1-X03/X04; V1-D29/D40; Authority Convergence §§F–G | Parent action after refusal to sign, no fabricated child agreement, independent A5001/A5002 scopes |
| V1 Technical §§6.7–6.8, 7.3, 9, 12.8, 23–25, 28.3–28.4; Phase 4 | Common Core transitions, formal reviewed Intervention, approved endpoints, RLS and atomic follow-up |
| Overall Product V1/V2; Overall Architecture §20 | Common Core reuse in V1, actual second Scene in V2 |

## Scope

One parent-led Digital Use execution path. A current primary Case in PLANNING with a confirmed/current Goal and Formulation can select one eligible, reviewed Family Alliance Intervention, propose an ACTION_PLAN with self-performed caregiver tasks and answer whether they can carry out that exact version before explicitly confirming it. The caregiver can return, record actual execution, and review evidence against that Goal. Task direction, burden, barriers, rationale, observation, Follow-up, Review, adjustment, pause and Safety conditions are required. This command path selects one exact independently eligible Intervention per Plan and binds every task to the confirming caregiver, with no required collaborators. This is a path-specific rule, not the Common Core storage cardinality, plan-format or task-assignment invariant. Common Core must represent the V1 §2.7/§2.8 and Technical §7.3 model, including multiple compatible Interventions, ACTION_PLAN/FAMILY_AGREEMENT and authorized task owners/collaborators. This slice adds no new multi-party runtime or second Scene.

A report of signing refusal retains its actual source. The existing Evidence and phone agreement owners retain their facts. The path is independently available when professional eligibility and normal Case gates permit and requires no declaration of refusal or refusal-specific write. This slice introduces no child task, signature or inferred agreement. It changes no A/010xx node. A5001 and A5002 remain independently eligible, versioned and professionally gated. A Common Core review uses CASE_OVERALL and leaves both A5001 and A5002 untouched. The slice excludes the next Scene, real reminder delivery, autonomous proposals and automatic Outcome classification.

The catalog can expose more than one independently displayable, applicable release when the existing approval/package owners can prove their current validity together as **alternatives**, not a combined prescription. A single exact release is selected; an unverified, coupled or contraindicated asset is not admitted. A caregiver's own authorized observation of a child is caregiver-sourced evidence, not the child's statement, agreement or authorization to access private records (V1 Product §§2.2,18; Technical §§7.2,9).

## User Scenarios & Testing

1. An authorized caregiver whose child declines signing arrives via ordinary Digital Use assessment, Formulation and ConfirmGoal. With a permitted professional Intervention, the caregiver can activate their own ACTION_PLAN and see exactly what they agreed to do and when to return. Test via authenticated HTTP and persist all expected rows on an isolated database, including zero contract writes.
2. The caregiver records actual completion, difficulty, observed changes and new concerns, or returns to review before any feedback exists. The system shows the historically exact Goal, Formulation, Plan and supporting observations. Test both meaningful feedback and UNKNOWN, including an adverse protective-condition observation.
3. The caregiver can continue an unchanged Plan, make an evidence-supported Plan adjustment, or revisit the primary problem with REASSESS. Test authorized transitions, the former Plan's stop/reuse state, historical readability and the unchanged GOALS-only SAVE/CONFIRM contract.

## Acceptance Scenarios

Boundary regressions supplement, rather than replace, the existing acceptance scenarios: (a) Common Core stores legal multi-intervention, format and responsibility snapshots without enabling a new route; parent-only writers reject every child obligation or missing participation authority; (b) two independently approved applicable alternatives are offered and either can be selected alone; inconsistent, expired, withdrawn or dependent releases remain fail closed; (c) authorized caregiver GUARDIAN_OBSERVATION about a child is usable without changing provenance; unapproved child processing, private evidence and impersonated SELF_STATEMENT are denied; (d) exact historical draft/read and same-person relogin/retry retain their prior receipts and version hashes under live disclosure authority.

1. Given current confirmed Formulation and Goal and a currently eligible, approved parent-performable Intervention, a current affirmative caregiver answer and satisfied protective conditions allow exact Plan confirmation, which commits ACTIVE Plan, parent-owned tasks, next scheduled Review, required pg-boss job, audit and PLANNING → EXECUTION atomically. Case E; U08–U10/U12; V1-C06–C08/C15/C37.
2. Given unavailable professional, authorization, consent, compliance, age/development, Evidence or Safety authority as applicable, plan proposal/activation fails truthfully. A retired, out-of-scope or child-dependent Intervention cannot be activated on this pathway and no child agreement is synthesized. Case E; V1-C02/C03/C37.
3. Given active execution with sparse feedback or worsening protection conditions, opening Review preserves UNKNOWN or known adversity, keeps sources, compares actual execution and observations against the exact Goal and does not record improvement automatically. U13/U15; V1-C03/C09/C10.
4. Given material evidence and the permitted command, ADJUST_PLAN moves REVIEW → PLANNING; REASSESS moves REVIEW → ASSESSMENT. The prior execution basis ceases ordinary use as required and the original Goal remains historically readable. CONTINUE returns to EXECUTION only when existing gates allow. V1-C10/C11/C32; Technical §§6.7–6.8.
5. Given stale versions, reversals of current authority, an outsider or racing/retried requests, mutations yield no duplicate effects, activation, schedule, job or disclosure. V1-C27/C28; Technical §§7.3, 9, 25.

6. Given the caregiver needs an adjustment, is unsure, or has yet to answer, the Case stays in PLANNING, the Plan stays a draft and the reason remains available for revision. A protective condition that fails or cannot be verified also prevents activation. A revised Plan needs its own answer and confirmation. Case G; U09; V1-C05/C07/C10/C28; Technical §§6.7, 7.3, 25.

## Edge, Failure, and Unknown States

- A parent's account of a refusal, authentic child input, and formal signature are distinct source facts. Absence of any response does not prove refusal. Contact authorization is independent of the ability to plan and return.
- Missing feedback stays UNKNOWN, even after the agreed Review date. Adverse observations, missing evidence, protective-condition changes and workload problems are retained independently.
- Upstream material change affects execution-basis validity, separately from object lifecycle. Historical rows remain readable to currently authorized actors. A requested next action whose authoritative owner is unavailable must fail truthfully, preserve already recorded evidence, and cannot silently become CONTINUE.
- Safety and referral signals use their authoritative commands. A plan or review cannot resolve Safety, create a clinical conclusion, or substitute for a reviewed professional assessment.

## Requirements

- **FR-001** [UPSTREAM: Case E; U07/U08/U12; V1-C05/C37; V1-D40] Select an exact, published and currently eligible parent-performable Intervention using the current Case/Formulation/Goal, Scene Package and reviewed professional version.
- **FR-002** [UPSTREAM: U09/U10/U12; V1-C06–C08/C15; Technical §7.3] Persist versioned Plan drafts, confirmation states, rationale and a complete parent-only execution contract independently of phone agreements.
- **FR-003** [UPSTREAM: Case G; U09/U12; V1-C05/C06/C07/C15/C28/C37; Technical §§6.7, 7.3, 23–25] Before confirmation, record the actual caregiver's answer for the exact Plan version and validate its current protective conditions. An affirmative answer with verified conditions permits confirmation. Adjustment, uncertainty or invalid dependencies keep the Plan in its planning state. Common Core activation rechecks that result and all applicable gates and atomically creates execution, audit, next Follow-up/Review and same-database work.
- **FR-004** [UPSTREAM: U13/U15; V1-C03/C09/C10; Technical §§6.7, 7.3, 28.4] Persist actual execution and sources for the exact Plan and review against its Goal, baseline, Formulation, execution, observed change and protective conditions.
- **FR-005** [UPSTREAM: U15; V1-C10/C11/C32; V1-D29; Technical §§6.7–6.8] Expose exact-scope history and authorized completion transitions. No direct Goal mutation from PLANNING/REVIEW or special Scene phase writer.
- **FR-006** [UPSTREAM: V1-C01/C02/C07/C20/C27/C28/C32/C37; Technical §§7.3, 9, 12.8, 24–25] Enforce ownership, Case/Family isolation, lifecycle and dependency locks, idempotency, truthfulness and authority indirection.
- **FR-007** [UPSTREAM: V1-C30; Technical §§7.3, 28.3–28.4; Overall Architecture §20] Keep Digital Use stream selection and caregiver-path restrictions out of generic Common Core persistence invariants and generic commands; enforce them in the Scene/authorized caregiver command boundary. Do not add a second Scene.

## Key Entities

Goal, Problem Formulation, InterventionInstance, PlanVersion, Task, Checkin, Review, Schedule and artifact dependencies. The Case aggregate owns phase. Existing Evidence, phone agreement versions and A5001/A5002 artifacts keep their current owners.

## Success Criteria

- **SC-001** A normal positively authorized path produces exactly one active plan version with parent-owned tasks, evidence, follow-up and valid Case progression, without contract or signature changes.
- **SC-002** An authorized caregiver sees the exact Goal with actual evidence and reaches a supported next action without false certainty. Lifecycle and reusable-basis state remain independent.
- **SC-003** Missing authority or a failed write leaves the business state unchanged. A real release claim requires effective professional and applicable legal approvals and platform validation.

## Acceptance Evidence

| Requirements | Required evidence |
|---|---|
| FR-001–003 | Authenticated HTTP, real app-role/PostgreSQL writes, reviewed test-only definition gated like a live version, ordinary Digital Use entry, exact confirmation and zero phone agreement rows |
| FR-004–005 | Exact snapshot/read, UNKNOWN and adverse feedback, review transition and preserved history |
| FR-006 | RLS/upgrade and rollback, authority revocation, concurrent stale and retry scenarios, no production approval fixture |
| FR-007 | Static dependency and route inventory; A5001/A5002 and Goal contract regressions |

## Assumptions and Open Questions

- No upstream decision is required to compare the exact original Goal with execution evidence and route a material primary-problem change into REASSESS. Direct Goal editing or reconfirmation from PLANNING/REVIEW requires an explicit upstream decision and is outside the slice.
- The current production professional Intervention provider reports unavailable. Applicable professional/legal artifacts and current age, evidence and Compliance owner inputs are required before activation can be considered operational.

## 问题 2：旧主线普通随访调度取消

**Feature**：现有 `specs/phase4-caregiver-action-plan`，不新建 Slice。**Phase**：V1 Phase 4。**状态**：Mode B 有限准入，实施须等准入生效和 Owner 授权。

原 Spec / Plan / Tasks / 已冻结 T006/T007 及 #370 保持；本候选只把已批准、但未落实的主线降级副作用投影到既有执行 owner。按[081 正式保留与准入裁决](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7570827962)投影到现有 Phase 4。正式阶段记录绑定准入 PR 的实际 Blob。

### 上游追溯

- V1 产品 §2.1、V1-C01：一家庭一个普通执行主线，切换保留原案历史并说明任务 / 提醒如何处理。
- V1 技术 §5 不变量 14/17/19/20、§24–25、§29.4：Schedule 为真相、同事务一致性、仅 primary 推进、安全不绕过；**旧主线未来普通 Schedule 取消**。
- 007 FR-006/007/010/011/012/015/016/019、Downstream §13.7：不隐式恢复、不删历史、幂等与整体回滚、Phase 4 同事务取消 / 不补发。
- 现有 Phase 4 FR-003/006、T002/T006/T008：真实 Schedule/job、同库事务、权限 / 锁 / 依赖 / 完整证据。

### 有限接受合同（P4-SW）

| ID | 要求 | 验收 |
|---|---|---|
| P4-SW-01 | 合法 SwitchPrimaryCase 的实际 true→false 降级，与该 Case / Family 的普通未结 Schedule 取消位于同一物理事务 | 真实 HTTP 激活→切换、PG app role、Schedule CANCELLED / cancelled_at、exact job cancelled |
| P4-SW-02 | job 仅按 queue=`caregiver-followup`、exact schedule UUID、revision、singleton 与完整 payload 共同关联；不处理别的队列 / scope / revision / 畸形关联 / 已终态 job | 负向绑定矩阵、相关 job created/retry/active，终态 / 无关行字节保持 |
| P4-SW-03 | 不改 Case status/phase、Plan/Intervention/Task lifecycle 或 review_state，不创建 / 迁移 / 恢复 / 删除 / 补发；版本、事件、审计、回执合同保持 | A→B→A 和精确 replay 对照、完整前后快照、零外部发送 |
| P4-SW-04 | 取消或切换任一写失败，primary、版本、Schedule/job、事件、审计与回执全部回滚；重放不得二次取消或改写取消时间 | 每个受影响写点的故障注入、稳定失败后同 key retry、replay 无重复 |
| P4-SW-05 | forward upgrade 处理“仍降级”和“已经切回但初始旧调度早于降级”的真实遗留；保留切回后首次合法激活的新调度。所有需要先后判断的初始行须明确分类；来源缺失、重复/矛盾或版本异常使本迁移事务失败，不得静默跳过 | owner-created predecessor 数据、可信激活 Case version 与 revoke version、切回后首次真实激活对照、异常整事务回滚、upgrade + zero-new replay；不猜时间顺序 |
| P4-SW-06 | 沿用 RLS / 最小权限及固定锁序。consumer 无 app/PUBLIC EXECUTE、无新 table DML / Queue Admin 权限，不替 actor 授权 | 真实 ACL / FORCE RLS / 无上下文 / 跨 Family / 两序列并发 / 原 guard 回归 |

**普通未结**在当前实际表里指尚为 SCHEDULED 的 ordinary REVIEW / USER_INITIATED_RETURN 调度；包括已到期但未取消的待执行调度，不能因为 due_at 已过而留下补发通路。已 cancelled 历史不可重写；completed/failed/cancelled 等终态 job 不复活。

#### P4-SW-05 的有限历史判定

- 当前仍非 primary：受锁 Case/Family 的所有 ordinary SCHEDULED 应取消，不要求历史 validation 或专业 proof 当前仍有效。
- 当前 primary 的已交初始 producer（revision=1 / CAREGIVER_PLAN_ACTIVATED）：Schedule/Plan/validation 的 Case、Family、owner 与唯一 activation event 的 exact Plan ID、Plan version、hash、validationId、parent confirmation 必须一致。activation event 的 `metadata.version` 是 **Plan version**，不是 Case version。
- `validation_basis.caseVersion` 与所有参与判断的 revoke version 必须为 JSON 数值正整数且在 Case 整数域内；安全计算 `activationCaseVersion = validationCaseVersion + 1`，不得溢出或大于当前 Case.version。存在更晚 revoke 则 CANCEL；只有更早 revoke 或没有后继 revoke 才 KEEP；相等、越界、缺失、重复/矛盾来源均 ERROR。
- 所有需先后判断的候选先完成上述分类，ERROR 使整个新迁移事务失败并报告具体 Case/Schedule 范围；不能用 inner JOIN、NULL 比较、当前 proof liveness 或时间戳把异常静默漏成 KEEP。未合入的新 producer 不作为当前前置；真实 Main 引入时只定向重核受影响历史范围。
- 保留对照固定为独立 Case 经现有 `activeFixture(false)` 到 OPEN/PLANNING + DRAFT，合法切走/切回，以响应当前版本和新 key 重新 feasibility，再 exact Plan version/hash confirm 后首次产生的 Schedule/job；不把旧 ACTIVE Case 管理员改回 PLANNING，不依赖 #370 cycle。此路径尚未执行，结果 **NOT VERIFIED**。

### 不在范围

问题 1 / R-01 的语义调整、#370 的 Review Complete 和 017 性能前置、F-01/F-02、R-02；Worker / 通知发送 / 新联系渠道；自动 Plan 恢复、任务暂停、专业规则或 Gold、新 Consent / authorization / Case action、RAG / 模型 / SDK / 依赖、V2–V5。

### 未闭门禁

[081 正式保留与准入裁决](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7570827962)已确定 `db/migrations/081_phase4_primary_switch_followups.sql` 的唯一 Phase 4 EXACT 归属。有限 Spec Freeze、正式 Audit 1 与 Planning Freeze 以本准入 PR 的阶段记录为准。实施须等独立 Mode B PR-1 合入生效及 Owner 开发授权。原 RED 有效不意味着可以直接编码。问题 1 / R-01 的语义阻塞不牵连本项已明文批准的取消义务。
