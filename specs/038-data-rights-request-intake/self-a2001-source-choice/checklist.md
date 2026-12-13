# Requirements Quality Checklist: Slice 38 — 本人原案首答来源选择

**Feature** [spec.md](spec.md) · [plan.md](plan.md) · 2026-12-12

## Traceability

- [x] CHK001 FR-SRC-01–05 对照四份 Authority、当前 #399/080 和 #432/089。
- [x] CHK002 已接受的产品语义和架构执行使用原 Authority。
- [x] CHK003 AS1–4 逐项对应任务和实际观察。

## Scope

- [x] CHK004 从已有权 Case 获取本人原消息选择所需的最少资料。
- [x] CHK005 不进入新案、运营、核定、删除或 V2–V5。
- [x] CHK006 生产路径都已有 038 EXACT。本次无需迁移或 RLS 变更。

## Product Fidelity

- [x] CHK007 真实历史 visit、原消息和当前访问各用各的事实。
- [x] CHK008 同秒歧义、证据不足、无记录、权限失效及系统错误可分别验证。
- [x] CHK009 仅家长明确选择后再经原提交，读取无受理副作用。

## Architecture and Boundaries

- [x] CHK010 复用 089 身份会话和同案权限、080 数据库 RLS、原合同生成。
- [x] CHK011 资格、类型、UTC 秒分组与分页为确定性。
- [x] CHK012 应用权利用途、同案 RLS 和本人 Account/Person 同时成立，响应排除正文及其它主体事实。

## Verification

- [x] CHK013 AS1–4 有正常角色、PG18 与真实 TCP 的复演计划。
- [x] CHK014 保留原 001/089 严格合同、旧测试期望及业务事实。
- [x] CHK015 实际需求需隔离全链证据。真实家庭开放沿既有授权。

## Review Decision

- [x] CHK016 规格内无待裁决规则。实施依 Owner 授权。
- [x] CHK017 唯一按需读取扩展可独立实现及审核。
