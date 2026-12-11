# Slice 12 本版首述后的评估对象选择 | 规格

## 依据与已核实合同

V1 Phase 2，连接 U05 / V1-D01 的 A1001 首次评估。V1-C02、C21、C25、C27、C28、C39 和 C41 界定陈述来源、用途、Safety、失败、并发及未成年人资格。U20 / V1-C14 和技术设计 §§6.4、6.6–6.7、28.11 要求复发用关联新 Case、按本轮授权和新首述进入评估。《总产品需求》§21A 与多问题边界、《总体技术架构》§13 约束未成年人、用途与 RLS。四份权威文件在 Main `3c1c2e90c843ceb27a1139a187fe54d865c17967` 与 authority snapshot 的 Blob 一致。[V1 技术 §6.7](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L581-L587) · [既有复发规格](../../037-case-recurrence/spec.md#requirements)

已建档孩子在家长的新会话里缺少本次评估对象的合法列表。现行 `getCurrentFamily` 只返回家庭摘要和人数，`createMember` 返回一次建档对象，`updateMemberProfile` 需已知 `personId`。本人、受邀参与与 W2 回执各按自己的作用域。原 W2 回执恢复要求持原命令键，换会话时可能已丢失。#407 读取要求旧 W2 与真实切出切回证据，候选资格与名称规则可复用。现有本版起评命令要求 `targetPersonId`、`expectedCaseVersion` 和同案当前 `initialStatementId`。[现行起评请求](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/packages/contracts/src/digital-use-assessment-schemas.ts#L311-L325) · [#407 切回依据](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/apps/server/api/src/services/problem-formulations.ts#L965-L990) · [003 W2 恢复](../../003-evidence-core/spec.md#w2-首份问题陈述与恢复)

## 功能要求

| 要求 | 行为与可观察结果 |
| --- | --- |
| CT-01 本版首述 | 已获当前 `CASE_READ` 与 `CASE_START_ASSESSMENT` 的家庭管理主体对明确的 Case 请求候选。仅当 Case 为当前 `OPEN/INTAKE` 主案、尚未首次起评，且存在该 Account/Person 在同 Family/Case 保存的唯一、当前可使用的标记 W2，提交时案版本等于当次 Case 版本，才继续判定候选。复发案只按自己的当前案和 W2 判断。 |
| CT-02 当前候选及可辨称呼 | 使用 001 当前家庭成员的 Person 和当前有效 `DISPLAY_NAME`，按既有 008/012 评估用途资格及当前适用 Consent/Compliance 决定哪些孩子可披露。按 #407 同一规范化规则识别空白、缺名、多个冲突称呼及同名。多个独名按现有顺序返回。若两名合格孩子同名且第三名独名，只返回第三名，`hasUnidentifiedChoices=true`。缺名者也不返回 ID。唯一一名可辨孩子仍由家长明确选择。 |
| CT-03 最小读取 | 复用 `getCaseReturnSummary` 的新 `include=CURRENT_ASSESSMENT_TARGET_CHOICES`，使用现有 `assessmentTargetChoices` 三态。只有本次按需读为 `AVAILABLE` 时才同时返回顶层 UUID `initialStatementId`，值取同一授权读取内核实的本案本版 W2 标记行。已获准但不可辨为 `IDENTIFICATION_REQUIRED`，无本版 W2、共同资格或任何合格对象为 `UNAVAILABLE`。两种状态只给原 state，不披露 W2 引用、孩子 ID、人数或拒绝原因。普通七键、#407 两次读、原 W2 持键回执和既有读取保护各沿原合同。GET 业务写入为零，投影限本次可辨候选与必要 W2 引用。 |
| CT-04 原命令与变化 | 家长核对当前 W2 记录已存在并亲自选定目标，从同一按需读取得案 ID、`case.version`、`initialStatementId` 和实际所选 `targetPersonId`，提交既有 `INITIAL_PROBLEM_STATEMENT`。当次刚写的 W2 若已持 201，按需回的引用须对应其 `id`。无旧键或回执的新会话也可用同一按需读起评。POST 在原事务重核 Case、目标、资格、Consent/Compliance、Safety 和可追溯来源。状态变化沿原错误后重读，仍可推进才由家长重新核对和选择。标签变化影响下一次辨认，既有确认的稳定 Person ID 不自动变更。网络结果未知沿原键和原请求重试。 |

## 验收

1. **普通新主案。** 家长的家庭已有多位孩子，经真实 `START_PRIMARY`、本案本版的 `W1_CREATED` W2 进入本次选择。检查默认和按需读，家长从获准且可辨对象明确选一位，原 POST 在同案开始 A1001，来源为本案 W2。验证单候选、多位独名、同名一对加独名及缺名/无资格三态。混合用例只给独名孩子且 `hasUnidentifiedChoices=true`，与 #407 一致。[现有混合用例](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/tests/integration/digital-use-return-initial-statement-confirmation.test.ts#L309-L326)
2. **结案后关联新案。** 从获准的真实结案生成关联候选，合法切为主案后才在新案写本版 `CASE_SCOPED` W2，重新选择家庭已建档的孩子，可与旧案对象不同。原 POST 只在新案进入 A1001，旧案版本、结案结果、原目标和首述逐项比对。候选、旧 W2、历史选择或历史专用许可均无本次可用资格。真实复发联验以 #411 可联验实现为前置。[复发 FR-005](../../037-case-recurrence/spec.md#requirements)
3. **两种会话证据。** 上述两条路径分别用独立合成案验证刚写 W2 持 201 和上次已存 W2 后换会话且丢失旧键与回执。第一种核按需引用等于 201 的 `id`。第二种以同一 Account/Person 的新会话只凭新 Case ID 请求一次，从响应取原 POST 所需的当前版本、W2 引用及所选目标，客户端没有旧 W2 资料与已存目标 ID。测试核对 A1001 保存的准确 W2 引用与实际选中的 Person。
4. **授权、过期与兼容。** 覆盖无本版 W2、不同提交者、案不可见、非当前主案、Safety 阻断、成年/年龄未知及缺少当前同意。通过读后正常切换、并发已起评或资格变化核原写入守卫。旧、不可辨或失效状态应缺少 `initialStatementId`。验证原三种 POST 入参、#407 和默认七键。
