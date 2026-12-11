# 家长补交已约定的本人观察，再回到本次复盘

**阶段** Specify / Clarify / Spec Freeze，Mode B。
**归属** 原 Phase 4 家长行动计划 T007 的 CASE_OVERALL。
**对账基线** `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`。

## 家庭路径

家长已在原主案开启本人方案的复盘。已有本人记录的部分执行或完成情况，家长核对后明确决定等自己补交一项先前已约定的观察。家长可以先离开，后来从同案重登，看到该项的原意和为何等待。本人补报以后，再明确选择回到同一次复盘。实际变化和不知道仍按各自的来源保留。
[总产品需求 §§8.4–8.6](../../Docs/总产品需求.md#84-每次跟踪不是简单问做了吗) · [总体技术架构 §§12–13](../../Docs/总体技术架构.md#12-durable-service-orchestration长期服务不是一次请求) · [V1 产品需求 §§2.3、2.7–2.12、24](../../Docs/V1产品需求.md#211-review) · [V1 技术设计 §§6.6–6.8](../../Docs/V1技术设计.md#66-case-status-转换合同)

现有 CASE_OVERALL 开启快照已有精确 Plan、本人 Task、原观察方式及当时的反馈。现行 OPEN 从 EXECUTION 进入 REVIEW，并取消相应普通随访。现行 COMPLETE 仅处理 CONTINUE、ADJUST_PLAN、REASSESS，原 Checkin 也只收 OPEN／EXECUTION 的普通执行报告。已有 Safety ResolveRisk 可以进入 WAITING，权源是独立的 Safety 处置。因普通复盘等一项报告，需独立记录原 WAIT 决定、真实补报与本人恢复。
[Review 开启](../../db/migrations/073_phase4_caregiver_case_review.sql#L627-L663) · [既有复盘动作](../../packages/contracts/src/caregiver-action-plan-schemas.ts#L294-L324) · [原 Checkin 入口限制](../../apps/server/api/src/services/caregiver-action-plan.ts#L1566-L1572) · [Safety 转 WAITING](../../apps/server/api/src/safety/resolve-risk.ts#L387-L442)

## 冻结要求

1. **等待确切一项本人观察。** 当前有效成年家长是原案有权管理并确认该 Plan 的本人，当前主案为 OPEN／REVIEW，存在同一位家长已开启且尚未正式结算的 CASE_OVERALL。家长通过原复盘入口明确选择 WAIT，指出该次复盘快照中同一 Plan 的一条本人 Task 和已约定的观察方式。服务端核对该版真实 Task、本人已保存的部分执行或完成反馈与该项已留存的观察说明，保持原意。执行报告仍按原权源表示本人反馈。家长在核对已有资料后明确确认还需自己补报这一项。空数组、未收到任意消息或模糊描述不能替家长作这一决定。等待条件限于「尚未收到本人针对该项的本次报告」。原约定无法准确辨认时，此入口无可用目标。
   **追溯** U10/U13/U15、V1-C08/C09/C10/C11、V1 技术 §§6.6–6.8、7.3、23。

2. **记录真实 WAIT 并可重登。** `WaitForInformation` 在一次受保护的结算中令 Case 从 OPEN／REVIEW 进入 WAITING／REVIEW，持久保存同一 Review 的 `nextAction = WAIT` 决定、原因、预期补充项、恢复条件、本人身份及时间。WAIT 决定属于该 Review 的可追溯历史。保留已有开启快照和正式 COMPLETE 的一次结算边界，WAIT 期间停止该案不适用的普通推进，原任务的实际状态和旧已取消日程保留。本人重登仅凭 Case ID 通过原 Review GET 的独立按需视图查看本次可披露的等待、原观察说明、是否已有本人补报和当次 Case 版本。当前状态和历史都按实际权源返回。对相关原资料、补报内容及来源权限各自核验；无可披露事实时走原遮蔽与错误边界。
   **追溯** U15/U17、V1-C11/C15/C16/C18/C20/C21/C28/C32、V1 技术 §§6.6–6.8、9、24–25、28.4。

3. **由本人追加本次真实答复。** 同一位已认证家长用原 Review 入口的明确补报意图提交本次内容。服务端以 Case、WAIT 决定、Review、Plan、Task、原观察项和当前 Case 版本核对，主体及来源由实际会话和权源确定。区分明确报告的已知实际变化或确实无变化、已观察但不知道结果、明确未做该次观察。未提交与已提交的 UNKNOWN／未观察分别保留，均保留实际提交人和时间。带本人实际正文的答复沿原 003 `recordStatement` 保存为本人陈述，Phase 4 同事务追加报告凭据并绑定合法来源；只有明确状态的答复直接保留本人的选择。旧陈述、旧反馈及原快照保持原值，补报后 Case 仍在 WAITING／REVIEW。该答复满足的是收集本次报告的条件，真实变化、基线或专业判定继续按可获得证据表达。
   **追溯** U13/U15、V1-C02/C03/C09/C10/C20/C21/C25/C28、V1 技术 §§6.6、7.2–7.3、9、23。
   [既有本人陈述 writer](../../packages/domain/src/evidence.ts#L542-L549) · [来源归属与 Observation 的现行限制](../../packages/domain/src/provenance.ts#L85-L114)

4. **本人复核后明确恢复这一复盘。** `ResumeAfterInformation` 仅消费本次 WAIT 的实际本人报告。本人从重登读取核对后明确提交，服务端核对最新 Case 版本、持久 WAIT 和报告引用、同一复盘和方案、当前主案、身份、家庭和本人管理权、来源及适用 Consent、Safety 和当前 Package／依赖有效性。保持独立的 Safety Hold 处置权源。Safety 介入后的新 WAITING 延续其原处置，原等待决定及报告继续作为历史。恢复成功原子返回 OPEN／REVIEW，继续已经开启的同一 CASE_OVERALL。在该次复盘可读原等待决定、获准补报和恢复记录。补报在复盘开启快照之后追加且保持本人 provenance，真实可用的 Evidence 引用仍按原来源规则供正式 COMPLETE 使用。继续适用原 COMPLETE 的一次结算、专业依据和幂等条件。恢复时重新判定当前适用节点为本次 REVIEW，旧任务状态和已取消工作保持原值。后续合法的 CONTINUE 有其本次新约定和调度。
   **追溯** U13/U15/U17、V1-C02/C03/C10/C11/C15/C16/C20/C21/C28/C32、V1 技术 §§6.6–6.8、9、23–25、27.3。
   [复盘已有补充真实来源入口](../../apps/server/api/src/services/caregiver-action-plan.ts#L2224-L2233) · [原 COMPLETE 的精确复盘与幂等守门](../../apps/server/api/src/services/caregiver-action-plan.ts#L2193-L2217)

## 验收

1. 使用隔离 PostgreSQL 的正式 app role 和真实 TCP HTTP，按正常业务确认及激活本人方案，记录原版同一 Task 的本人 PARTIAL 或 COMPLETED 执行反馈，再开启 CASE_OVERALL。选择已存在的一项本人观察进入 WAIT。退出后同一人从同一 Case 读回 WAIT、原观察说明及未补状态。逐值核对 `WAITING/REVIEW`、Case 版本、准确 Review／Plan／Task、实际本人决定与已取消的旧调度。
2. 缺实际报告时恢复被拒绝。以本人新会话实际补报，再读回同一次等待与报告，确认仅补报仍为 WAITING。分别验证已知报告无变化、UNKNOWN、明确未观察，状态可追溯。本人明确恢复后取得原 Case 的 OPEN／REVIEW 与同一已开 Review，能看到原 WAIT、当次补报和恢复记录。真实正文仍为本人陈述，可按原来源门禁用于本次复盘。沿已获准的原 COMPLETE 路径核对至多一次正式结算。比较原 Review 开启快照、Task、Checkin、旧日程及旧 job，等待、补报及恢复期间核对原工作仍已取消、没有新普通任务或随访工作。
3. 越权主体、他案或他版、失效会话、过时 Case 版本、适用来源或 Consent 失效、主案改变、Safety 或 Package 阻断、非本动作来源的 WAITING，以及并发重复写时，按实际权源验证不产生跨范围披露、错误恢复或重复补报。同意失效、保护先于写入等竞争用真实数据库事务核验。故障时核对不可留下半条报告、解释或成功回执。

## 交接到 Plan

沿原 `GET/POST /api/v1/cases/{id}/reviews`。规划为独立等待读取和 WAIT、本人补报、本人恢复三种显式写意图，沿当前 Case 版本及既有幂等合同。待定传输字段与受保护结算细节由 Plan 冻结。

预留唯一 forward 文件 `db/migrations/091_phase4_caregiver_review_wait.sql` 待独立 EXACT 准入。复用原 Phase 4 caregiver 路由、服务、Domain、Zod 合同，及已含 Phase 4 的共享授权、幂等、OpenAPI 源和两份生成件。沿原 003 公共领域 writer 写合法本人陈述，沿原 Evidence 来源门禁读回，不需为此扩大 003 权属。新结算限定同一 Phase 4 Review 的等待、补报和恢复，不改变已有 Safety 路径、Checkin 合同或专业评估。#425 可并行按其原边界实施，共享路径走既定合流窗口。
[既有 Evidence 授权边界](../../packages/domain/src/internal/evidence-authorization.ts#L53-L107) · [既有复盘来源核对](../../packages/domain/src/caregiver-action-plan.ts#L402-L446)
