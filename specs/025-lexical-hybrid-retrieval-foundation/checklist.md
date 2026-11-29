# Requirements Quality Checklist: Slice 25 — Candidate B 词法混合检索基础

**Feature**: [冻结规格](spec.md) · [计划](plan.md) · [任务](tasks.md)
**Created**: 2026-11-29
**状态**: Plan AI 2 要求质量自检，待确切提交的独立 Audit 1。勾选只表示已在规划中核查该项。所有实现／真实验证仍未执行。

## Traceability

- [x] CHK001 FR-001–007 均遵循 Spec 中聚合引用的 Authority。Plan 保留 V1 Phase 3。
- [x] CHK002 复用 017/016 的资格与专业权威、实物 024 和现有 020/023。不创建另一个资格、词典或批准来源。
- [x] CHK003 AS-01–06 各回到 Spec 已引用的 Authority 以及下表对应证据。

## Scope

- [x] CHK004 规划范围是两个可单独验证的技术机制及有门槛的内部 Candidate B 集成。
- [x] CHK005 分支边界排除面向用户的功能、新路由、生产启用及 V2–V5 能力。
- [x] CHK006 机制路径分离且精确。022、024、017、schema、迁移、CI 和共享路径保持现有归属。

## Product Fidelity

- [x] CHK007 沿用现行 Scene、A/010xx、Intervention 和信息版本规则。
- [x] CHK008 空、拒绝、未知、阻断、错误、冲突和失效各有可验证行为。
- [x] CHK009 局部技术机制结果不改变业务状态。完整技术或正式生产成功有其独立门槛。

## Architecture and Boundaries

- [x] CHK010 Node/TypeScript/PG18 现有运行栈和受限扩展，不加新依赖／供应商协议。
- [x] CHK011 RRF 和词法仅采用确定性计算。023 排名是技术信号。
- [x] CHK012 先筛后排、当前权限/数据许可、同轮身份核验和受限内部重试有明确定义。

## Verification

- [x] CHK013 下表覆盖每个 FR、AS 与 SC。任务历史 [REQ]/[VERIFY] 固定到第一份含冻结 Spec 与任务的规划 PR，实际集成接口、生产路径与运行方式由 T2504 后的定向复审补齐。
- [x] CHK014 独立机制任务可在不削弱上游守卫、夹具和验收期望的前提下完成。
- [x] CHK015 G1 的默认 PG 真实用例显式 skip。正向仅由 S25_LEXICAL_PG_VERIFY=1 独立触发。PG18 两扩展、词典差异、runtime 角色及独立 oracle 的证据分开列明，业务 FORCE RLS 留在 T2505。真实外部与完整链结论留在 T2506。

## Review Decision

- [x] CHK016 就独立机制而言没有未解决 Authority 决策。024 实物与合法调用权未获证，需 T2504 与受影响的重新冻结。
- [x] CHK017 第一组路径独立，机制验证可以先在同一未合入的实现 PR 进行。最终实现和 schemaVersion 4 关闭须按计划用真实 merged PR、GOVERNANCE 登记树和有效证据完成。

## Cross-artifact coverage

| 冻结要求 | Acceptance / Success | Plan | Tasks |
|---|---|---|---|
| FR-001 | AS-01、AS-05，SC-001、SC-002 | V01/V04/V05 | T2504、T2505 |
| FR-002 | AS-01、AS-03、AS-06，SC-001、SC-003 | V01/V02/V05 | T2503、T2505 |
| FR-003 | AS-02、AS-03，SC-001 | V03/V07 | T2502、T2505、T2506 |
| FR-004 | AS-03、AS-04、AS-05，SC-002 | V03/V05 | T2502、T2503、T2505 |
| FR-005 | AS-02、AS-05，SC-001、SC-002 | V04/V05/V06/V07 | T2504、T2505、T2506 |
| FR-006 | AS-06，SC-003 | V02/V07 | T2503、T2506 |
| FR-007 | AS-06 证据边界，SC-003 | V04/V07/V08 | T2501、T2504、T2506、T2507 |

| Gate | 规划检查结果 |
|---|---|
| 确切规格与追溯 | 冻结 blob 4f8c8d3631403f4138d5d5e62e5b1e5fd24cac35。对应 7/7 FR、6/6 AS、3/3 SC。 |
| 独立机制准入 | 候选路径已核对无重叠且拟新增。未有独立 Audit 1、规划合入、生产归属预授权或 Developer 准入。 |
| 集成定向冻结 | BLOCKED，待 024 审计合入的兼容接缝、使用权和真实路径证据。 |
| 任务关闭计划 | 固定七条具体机器证据。PLANNING 初始四文件、GOVERNANCE 全部实际归属和 IMPLEMENTATION 单一完整 PR。通过提前合入的独立 provenance registry 记录之后，另开证据 PR。 |
| Stage A 和释放 | NOT_EVALUATED，本轮只有规划。正式 Gold 和生产由各自 owner 控制。 |
