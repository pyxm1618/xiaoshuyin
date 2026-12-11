# Slice 12 本版首述后的评估对象选择 | 实施规划候选

沿用现有 Fastify、Zod、PostgreSQL RLS 和 002 的授权回访读取。范围见[同目录 Spec](spec.md)。Mode A 在同一 Draft 接续 002/012 已登记路径，按现有分工完成独立 Planning Freeze 和 Owner 开发授权。

## 1. 接口和客户端衔接

| 操作 | 精确合同 |
| --- | --- |
| 现有 `getCaseReturnSummary` | `GET /api/v1/cases/{id}/return-summary` 默认保留严格七键 `case`、`understanding`、`scene`、`comparison`、`actions`、`safety`、`support`。`include=ASSESSMENT_START_CONFIRMATION` 及其可选 `targetPersonId` 保持原 #407 合同。 |
| 本版首述候选 | 同一 GET 带唯一 `include=CURRENT_ASSESSMENT_TARGET_CHOICES`。200 保留七键、`actions:{state:'UNKNOWN'}`，另有 `assessmentTargetChoices`。仅该 opt-in 且返回 `AVAILABLE` 时，同时必有顶层 `initialStatementId: UUID`。 |
| 200 候选值 | `{state:'AVAILABLE',items:[{targetPersonId:UUID,displayName:string}],hasUnidentifiedChoices:boolean}`，非空 items。无可辨且有获准披露其存在的合格候选时是 `{state:'IDENTIFICATION_REQUIRED'}`。其它已获 Case 读权限但没有本次候选资格是 `{state:'UNAVAILABLE'}`。两个无列表分支严格只给 state，外层省略 `initialStatementId`。 |
| 查询与授权错误 | `targetPersonId` 仅适用于 #407 原 opt-in。新 opt-in 带该参数、重复参数或无效值沿 `422 VALIDATION_ERROR`。当前认证 401、案访问遮蔽 404、获准来源到期/时点冲突 409、真实故障 500 和 `Cache-Control: no-store` 沿现状。 |
| W2 引用与起评 | `getInitialProblemStatementReceipt` 仍按原 W2 键恢复 `{id,caseId,recordedAt}`。本次专属按需读给的顶层引用可在无旧键的会话直接使用。若有同案 201，回执 `id` 与该引用须吻合。家长明确选择后由 `startDigitalUseAssessment` 按原 `POST /api/v1/cases/{id}/assessments` 发送 `{mode:'INITIAL_PROBLEM_STATEMENT',initialStatementId:<同响应根字段>,targetPersonId:<所选项>,expectedCaseVersion:<同响应 case.version>}` 和新起评的 `Idempotency-Key`。路径 ID 等于返回的 `case.id`，成功为原 200 Scene 与 A1001。 |

保留原严格 `CaseReturnSummaryResponse` component 和原三态定义。增加严格 `CaseReturnCurrentAssessmentStartChoicesResponse` component，使用同一七键、`actions` 的 UNKNOWN 分支、`assessmentTargetChoices` 的 AVAILABLE 分支及必填 UUID `initialStatementId`。生成 OpenAPI 200 用两个严格 component 的 `anyOf`，原 component 无 `initialStatementId`。查询参数 enum 和 200 描述注明新分支属于 `CURRENT_ASSESSMENT_TARGET_CHOICES`。运行时按 include 与状态分别解析精确的组件，新 include 的 AVAILABLE 必须通过新组件解析，默认、#407 及本次非 AVAILABLE 走原严格组件。HTTP 合同用例核对请求与出参分支。生成 TypeScript 的 200 为两分支类型，原 component 和旧请求的严格 body 兼容。

[原回访 Schema](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/packages/contracts/src/schemas.ts#L1030-L1058) · [W2 恢复入口](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/apps/server/api/src/routes/messages.ts#L590-L641)

## 2. 来源、资格和时点

1. **当前用途。** 在 002 `withAuthorizedCaseRead` 的现有账号、Family 和 Case 锁内分流新 include，复用 008/012 的 `CASE_START_ASSESSMENT`、普通主案生命周期与未启动 Scene/目标检查。用现有 `getAssessmentInitialStatement` 和 `resolveEvidenceRefs` 核 055 一案唯一标记 W2 的同 Family、Case、本人 Account/Person、可用来源和案版本相等，再复用共同源/参与人的 Case Compliance 检查。得到本案本版标记行 ID。只读源议定范围为既有起评用途，原持键回执和 #407 旧版来源独立判定。
2. **列表只按现行资格。** 复用 `readAssessmentCandidates`、`identifiableAssessmentTargets` 与原三态投影，计算范围是具备当前用途权限的家庭非本人候选。复用 001 已有成员锁读和 `RECORDED DISPLAY_NAME`，先过 008 的当前 Case 处理资格与 012 的 `ASSESSMENT` 用途 Policy，再读称呼。成年或年龄未知、适用的同意缺失/失效、其他 Policy 拒绝不进入披露计数。用原 #407 的同名/无名、冲突或非辨识字符规则。无历史案目标、参与凭据、监护身份细节、生日、W2 正文或额外人群字段投影。
3. **释放时点。** 同一授权读取内取到 Case/version、W2 引用和候选，在现有数据库 release clock 过滤到期依据并登记最早有效性边界。通过所有资格并有可辨候选时才将标记行 ID 填到新分支的顶层。无 W2 原文、作者字段、回执数据或旧命令键。在同一范围沿 002 会话与来源时限、零写入和原 onSend 验证。仅明确的业务阻断投影为 `UNAVAILABLE`，真实数据库或依赖失败继续传播。
4. **原提交负责写入。** 保留现有 POST 三种变体和入参。读到的名单只提供本次选择的 Person ID。原 008 事务在请求时以 Case 状态、版本及同案本版 W2 复验来源，012 重验选中目标的当前同 Family/非本人、当前处理资格与适用同意，沿原 Safety、幂等、绑定与 A1001 原子写入。新选择遇原 409、目标/Consent/Compliance 或 422 源拒绝后重读并尊重实际状态，后续新决定用新键。传输结果未知的原命令沿同一请求和键重试。名称更新/冲突影响新读取的可辨集合，已核对选中的 Person ID 仍由同一当前业务权限控制，故既有合法已知 ID 的提交可继续使用。

[当前候选判定](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/apps/server/api/src/services/digital-use-assessment.ts#L221-L277) · [现有读事务](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/apps/server/api/src/routes/cases.ts#L596-L680) · [已有本版 W2 核验](https://github.com/pyxm1618/xiaoshuyin/blob/3c1c2e90c843ceb27a1139a187fe54d865c17967/apps/server/api/src/services/problem-formulations.ts#L869-L884)

## 3. 归属与并行分工

| 生产路径或契约 | 交付归属 |
| --- | --- |
| `apps/server/api/src/routes/cases.ts`、`packages/contracts/src/schemas.ts` | 002。解析新 opt-in、调用 012 和既有释放适配。查询增唯一枚举值并限定原参数组合，新增严格成功分支与原 component 联合。 |
| `apps/server/api/src/services/digital-use-assessment.ts`、`apps/server/api/src/services/problem-formulations.ts` | 012（第一项有 002 共享权，第二项有 008 共享权）。当前 W2 的窄只读资格和共用候选判定。原指令、业务写入口与既有幂等签名各沿原责任。 |
| `apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts` | 002/012 已登记共享。只同步回访 operation，002 的镜像 `specs/002-case-core/contracts/cases-api.openapi.yaml` 同步。精确变更绑定每条生产路径只选一个 owner。 |

001 成员和称呼、003 W2、007 主案切换、008 的现行写事务、037 复发创建由已有批准入口提供。计划迁移数为零。普通新案与现行 007 `CASE_SCOPED` 主案路径可在本基线并行实现。#411 的真实产物只用于实际结案后发起关联候选、切换和起评的联合验收。与 #411/#370 的共用 OpenAPI、测试或生成件按原合并顺序收敛。[#411 现有候选](https://github.com/pyxm1618/xiaoshuyin/pull/411)
