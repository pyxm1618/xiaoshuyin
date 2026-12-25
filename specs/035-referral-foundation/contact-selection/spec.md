# Feature Specification: Slice 35 增量 — 工作人员核对真实联系尝试（CONTACT_SELECTION）

**Feature Directory**: `specs/035-referral-foundation`
**Stage**: Mode A，有限的下游合同增量; private engineering planning record, 2026-12-26 (UTC+08).
**Verified baseline**: integration/dot-v1 `f26a7dbeadea972b8e1554ed3e9be27be5390a1f`, Tree `13e7a09b2d53c4394ae175859fc8ad52483b4044`.

当前小树荫掌门批准 035 专属私有工程增量; 本文依该裁决明确合同，不追溯签发旧审批，不替代四份 Authority，不批准真实专业来源、实际联系、正式 PR、合并或运营上线。原 [035 R-01 规格](../spec.md) 与 [原冻结 API](../contracts/referrals-api.openapi.yaml) 完整保留。

## Upstream Traceability

| 上游（当前基线精确 Blob） | 本组投影 |
|---|---|
| Docs/总产品需求.md `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` | 真实支持及其事实边界；不发明运营资源。 |
| Docs/V1产品需求.md `41a04a12db3d3a6ce59141e136de968f8a4944ee` §22.2、U19、V1-C26 | 当前显式 grant/scope、独立 Staff 资格；查看真实支持，记录真实阶段。 |
| Docs/总体技术架构.md `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` | 复用用途授权、既有事务和 RLS；来源可核验。 |
| Docs/V1技术设计.md `27a5960fc9b2a8adeb4ce9b44082d0af627ce05e` §§6.6、28.11 | ACCEPTED --真实联系尝试--> CONTACTED；真实衔接另证，不由点击、发送、工单推导。 |
| 原 035 spec `5c71804eb5472ee875e8cdb733f11ac44c6f1fb0` FR-005/008/009/010、R-01（含 S35-R01-02/04）; 原冻结 YAML `a3823c31238dda8f0c029c8e0390001c6726cc4c` | 原 Staff 默认读合同只给四项，缺少足以区别两个同状态资源的经授权识别依据。原 CONTACTED 写端已具独立真实事实验证；新增仅一项显式读视图。 |

## Scope

- 仅现有 `GET /api/v1/staff/cases/{id}/referrals?view=CONTACT_SELECTION`。同次当前有效会话、同 Account/Person、同 Case/Family 和有约束的现行 EXCEPTION_SUPPORT assignment；先原授权，再取同案 ACCEPTED 候选；仅实际获准披露且经独立 ATTEMPTED 证据核验的真实记录。
- 服务称呼、联系发生时点、短说明及原证据引用，令有权工作人员在无旧会话缓存、同案两项状态均 ACCEPTED 时可识别哪条支持服务及哪次真实联系。仅实际存在且可披露的记录；已知完整的合法空结果为空，不把来源缺失或授权不明表示成空结果。无回复不等于已衔接；真实联系尝试可以尚未获得回复。
- 不改变现有默认 GET 严格四字段，原 CONTACTED、CONNECTED、UNREACHABLE 等写合同、权限、版本、幂等与事实规则原样，不新增 URL、状态、权限、用途、持久字段、迁移、审核或工单平台，不执行外部联系，不新增专业/临床规则。不得披露家庭姓名、联系方式、正文、私密材料、未经批准的自由文字或其他案例；家庭资源展示许可不等于 Staff 披露许可。

## Requirements

- **FR-CS-01** [UPSTREAM: U19 / V1-C26; §22.2] 只有显式合法选择 `CONTACT_SELECTION` 才走此投影。默认 GET 无选择器则仍只返回 `{caseId, items:[{referralId,status,version,recordedAt}]}`，状态仍 ACCEPTED/CONTACTED，不接触新来源；严格拒绝非法选择器/额外参数，保留原认证与错误合同。
- **FR-CS-02** [UPSTREAM: U19 / V1-C26; §6.6] 新视图严格返回 `{caseId,items:[{referralId,status:"ACCEPTED",version,serviceLabel,contactEvents:[{occurredAt,description,evidenceRef:{sourceId,recordId,recordVersion}}]}]}`。仅独立且完整的当前获准来源所枚举的候选；每个证据绑定 exact Case/Family/Referral/resourceId/resourceVersion/assignment/actor，并沿原适用 processing 与 evidence verifier 核真实 ATTEMPTED、真实发生时点及证据版本。身份、许可、状态、证据或来源不得由调用者自编。无合法候选时 `items:[]`；每个返回项至少一条真实获准事件。
- **FR-CS-03** [UPSTREAM: U19 / V1-C26; §22.2、§6.6] 原 Staff 身份/作用域与用途许可先于处理；新 source 同现有身份事务并将来源及许可锁定至事务结束。核当前实际权限、来源及许可有效期，披露前再核相同 assignment 和释放时限。非授权案沿原 404 遮蔽，无效会话 401，缺真实来源、范围/许可不明、证据无法验证、当前依赖不可用则 503，不出部分貌似可用的列表。
- **FR-CS-04** [UPSTREAM: U19 / V1-C26; §6.6] 新 GET 零业务写入。任何实际状态改变仍只能发生于原 POST，严格原 `If-Match`、幂等键、同案身份、当前权限及独立真实 evidence resolver；读取不能授予写权限，不因 UI 选择本身自动记录联系，不把联系尝试标成 CONNECTED。未知真实 source 的正式环境保持不可用。

## Acceptance Scenarios

1. 在隔离普通应用角色真实 PostgreSQL、实际 HTTP 中，当前获准 Staff 对同案两条相同 ACCEPTED 支持服务，冷读分别辨识实际合成来源的服务和真实发生记录，提交原 CONTACTED 写端用原证据与版本。真实状态只推进该项一次；同键重放旧回执，旧版本新键冲突，另一项不被替代。
2. 分别核错人/错案/错分派/错资源或版本/无实际发生/不可披露、缺源和不完整证据；期限和授权在读前、释放前及读后写入时变化；无凭据或不在授权范围不给信息，未证实的来源/许可不可假空，确知合法空才 200。无副作用、无真实外部联系。
3. 同一 HTTP 入口无 view，原四字段及旧权限/状态不变。新 view 严格字段，空数组同时符合两视图的容器（正式 OpenAPI 使用 anyOf，不使用 oneOf）。其它 GET/POST、原状态机和冻结契约不被改写。

## Acceptance Evidence

工程范围：真实隔离 PostgreSQL 18.6/普通 NOBYPASSRLS 应用角色与 TCP HTTP；`tests/integration/referral.test.ts`、`tests/db/referral.test.ts`、`tests/integration/referral-openapi.test.ts`。私有已审源候选 `19482f8c384a16629d2cba09920cff381307f813` / Tree `595c43868d64e2f699496711a73175cc03934c22` 有开发及全新独立复审的 37/37 隔离回执; 它不是正式生成合同、合成分支的最终审计或真实来源的运营验收。后续需完成严格生成契约、真实变更绑定、G1 及准确集成候选的正式审计和 CI。T3518/T3519 的真实来源与人员准入和实际运营证据仍单独成立；未有真实配置时 503。本组不扩大原产品范围。
