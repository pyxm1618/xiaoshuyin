# Slice 36 · 本人主动结案历史核对清单

审查对象为 [冻结规格](spec-withdrawal-history.md)、[Plan](plan-withdrawal-history.md)、[Tasks](tasks-withdrawal-history.md) 及[单操作合同](contracts/withdrawal-history-api.openapi.yaml)。本清单核对规划质量。

## Traceability

- [x] H01 · U16 的本人退出回看及 U20 的旧案保真可追到 V1 原文、三条 FR 和三组验收。
- [x] H02 · 事件与原决定、原版本、原主体和原时间均有实际数据库锚点，独立 Outcome 保持原来源。

## Scope

- [x] H03 · 局限到已结原案的本人 `USER_WITHDREW` 事实。同案资料、其它理由、其他主体及复发新案均依实际权限和事实判断。
- [x] H04 · 专属领域文件的有限准入解决 R4 边界。使用既有 SQL 迁移、权限、RLS、身份绑定与 Case 读组合。
- [x] H05 · 单独操作和最小严格回传保全原 Case GET 和原关案 POST 的合同。独立工作与共有生成件有明确责任。

## Product Fidelity

- [x] H06 · 退出决定、未结案、缺少来源和运行失败分别留在其真实状态。等待、暂停或失联本身无关案证据。
- [x] H07 · 正向响应只给 Case ID、本人退出理由与事件原时间。重登无需旧键，复发不改写旧案事实。

## Architecture and Boundaries

- [x] H08 · 读取者是当前唯一 Family 下经过现有 `CASE_READ` 的可验证成人管理人。原 Account 与当前锁内绑定一致才进入本人事实分支。
- [x] H09 · Account、Person、Family、Membership、Case 和本人资料保护与响应释放时点均有实现及真库并发验证要求。
- [x] H10 · 只由 runtime role 在原 RLS 下消费 Case 事件。私有 Closure 仅可在隔离测试中作为对照证据。

## Verification

- [x] H11 · AS-WH-01–03 分别有真库、真 TCP、确切行、故障、角色、合同和零业务写入证据任务。
- [x] H12 · 确定预期空缺与真实故障的独立判据。禁止以降级现有测试、权限或验收要求形成通过。

## Review Decision

- [x] H13 · Mode B 归属候选为单条 EXACT，保持现有归属规则。需求语义及技术方案无未决选择。

后续门禁依序为受保护 Main 上的归属生效、Owner 开发授权、PR 2 实施验证与新独立 Audit 2。真实环境发布使用原批准与验收流程。
